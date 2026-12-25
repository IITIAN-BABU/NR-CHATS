import { useCallback, useEffect, useRef, useState } from 'react';
import { formatNrNumber, isValidTenDigitNumber } from '../lib/formatters';
import {
  getNotificationPermission,
  isNotificationSoundEnabled,
  playIncomingMessageSound,
  showBrowserNotification,
  unlockAudioContext,
} from '../lib/notifications';
import type { DecryptedChatThread } from '../types/chat';

export interface IncomingBannerAlert {
  chatId: string;
  peerUid: string;
  peerName: string;
  peerNumber: string;
  preview: string;
  isLocked: boolean;
  timestampMs: number;
}

interface UseIncomingMessageNotifierOptions {
  currentUid: string;
  threads: DecryptedChatThread[];
  threadsLoading: boolean;
  activeChatId: string | null;
  notificationEnabled: boolean;
  mutedChats: Record<string, boolean>;
  onOpenChat: (chatId: string) => void;
}

function getMillisSafe(ts?: { toMillis?: () => number } | null): number {
  try {
    return typeof ts?.toMillis === 'function' ? ts.toMillis() : 0;
  } catch {
    return 0;
  }
}

/**
 * Isolated, read-only incoming message watcher.
 * Watches the existing `threads` list without creating extra Firestore listeners
 * or modifying sendMessage / Firestore rules.
 */
export function useIncomingMessageNotifier({
  currentUid,
  threads,
  threadsLoading,
  activeChatId,
  notificationEnabled,
  mutedChats,
  onOpenChat,
}: UseIncomingMessageNotifierOptions) {
  const [banner, setBanner] = useState<IncomingBannerAlert | null>(null);

  const initializedRef = useRef(false);
  const lastUidRef = useRef<string>(currentUid);
  const lastSeenTsRef = useRef<Map<string, number>>(new Map());
  const notifiedEventKeysRef = useRef<Set<string>>(new Set());
  const dismissTimerRef = useRef<number | null>(null);
  const activeChatIdRef = useRef<string | null>(activeChatId);
  const notificationEnabledRef = useRef<boolean>(notificationEnabled);
  const mutedChatsRef = useRef<Record<string, boolean>>(mutedChats);
  const onOpenChatRef = useRef(onOpenChat);
  const handledUrlChatRef = useRef(false);

  activeChatIdRef.current = activeChatId;
  notificationEnabledRef.current = notificationEnabled;
  mutedChatsRef.current = mutedChats;
  onOpenChatRef.current = onOpenChat;

  const dismissBanner = useCallback(() => {
    if (dismissTimerRef.current !== null) {
      window.clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = null;
    }
    setBanner(null);
  }, []);

  const showBannerAlert = useCallback((alert: IncomingBannerAlert) => {
    if (dismissTimerRef.current !== null) {
      window.clearTimeout(dismissTimerRef.current);
    }
    setBanner(alert);
    dismissTimerRef.current = window.setTimeout(() => {
      dismissTimerRef.current = null;
      setBanner((curr) => (curr && curr.timestampMs === alert.timestampMs ? null : curr));
    }, 4000);
  }, []);

  // Reset baseline whenever the signed-in account changes
  useEffect(() => {
    if (lastUidRef.current !== currentUid) {
      lastUidRef.current = currentUid;
      initializedRef.current = false;
      lastSeenTsRef.current = new Map();
      notifiedEventKeysRef.current = new Set();
      dismissBanner();
    }
  }, [currentUid, dismissBanner]);

  // Unlock Web Audio context safely on the user's first pointer or key tap inside the app
  useEffect(() => {
    try {
      const unlockOnce = () => {
        unlockAudioContext();
      };
      window.addEventListener('pointerdown', unlockOnce, { once: true, passive: true });
      window.addEventListener('click', unlockOnce, { once: true, passive: true });
      window.addEventListener('keydown', unlockOnce, { once: true, passive: true });
      return () => {
        window.removeEventListener('pointerdown', unlockOnce);
        window.removeEventListener('click', unlockOnce);
        window.removeEventListener('keydown', unlockOnce);
      };
    } catch {
      return undefined;
    }
  }, []);

  // Clear banner timer on unmount
  useEffect(() => {
    return () => {
      if (dismissTimerRef.current !== null) {
        window.clearTimeout(dismissTimerRef.current);
      }
    };
  }, []);

  // Dismiss banner immediately if the user manually opens that same chat
  useEffect(() => {
    if (activeChatId && banner?.chatId === activeChatId) {
      dismissBanner();
    }
  }, [activeChatId, banner?.chatId, dismissBanner]);

  // Watch threads for genuinely new incoming messages (never fire on initial load/refresh)
  useEffect(() => {
    if (threadsLoading) return;

    try {
      const nextSeen = new Map<string, number>();

      if (!initializedRef.current) {
        for (const thread of threads) {
          const ts = Math.max(
            getMillisSafe(thread.updatedAt),
            getMillisSafe(thread.lastMessageAt)
          );
          nextSeen.set(thread.chatId, ts);
        }
        lastSeenTsRef.current = nextSeen;
        initializedRef.current = true;
        return;
      }

      const prevSeen = lastSeenTsRef.current;
      let latestAlert: IncomingBannerAlert | null = null;

      for (const thread of threads) {
        const currentTs = Math.max(
          getMillisSafe(thread.updatedAt),
          getMillisSafe(thread.lastMessageAt)
        );
        const prevTs = prevSeen.get(thread.chatId) ?? 0;
        nextSeen.set(thread.chatId, Math.max(currentTs, prevTs));

        const senderUid = thread.lastSenderId || thread.lastMessageSenderId || '';
        const hasNewerTimestamp = currentTs > prevTs;
        const isFromOtherUser = Boolean(senderUid) && senderUid !== currentUid;
        const isMuted = Boolean(mutedChatsRef.current[thread.chatId]);
        const isAppHidden =
          typeof document !== 'undefined' &&
          (document.hidden || document.visibilityState !== 'visible');
        const isDifferentThread = activeChatIdRef.current !== thread.chatId;

        if (
          notificationEnabledRef.current &&
          !isMuted &&
          hasNewerTimestamp &&
          isFromOtherUser &&
          (isDifferentThread || isAppHidden)
        ) {
          const eventKey = `${thread.chatId}:${currentTs}:${senderUid}`;
          if (notifiedEventKeysRef.current.has(eventKey)) {
            continue;
          }
          notifiedEventKeysRef.current.add(eventKey);
          if (notifiedEventKeysRef.current.size > 250) {
            const firstKey = notifiedEventKeysRef.current.values().next().value;
            if (firstKey) notifiedEventKeysRef.current.delete(firstKey);
          }

          const preview = thread.isLocked
            ? 'New locked message'
            : thread.lastMessage
            ? thread.lastMessage
            : thread.lastMessageOk
            ? thread.lastMessagePreview
            : 'New message';

          const cleanNr = (thread.peerNumber || '').replace(/\D/g, '');
          const notifTitle = isValidTenDigitNumber(cleanNr)
            ? formatNrNumber(cleanNr)
            : thread.peerName;

          const alert: IncomingBannerAlert = {
            chatId: thread.chatId,
            peerUid: thread.peerUid,
            peerName: thread.peerName,
            peerNumber: thread.peerNumber,
            preview,
            isLocked: thread.isLocked,
            timestampMs: currentTs || Date.now(),
          };

          if (!latestAlert || alert.timestampMs >= latestAlert.timestampMs) {
            latestAlert = alert;
          }

          // Native system / OS / PWA notification when permission is granted and (hidden or other chat)
          if (
            getNotificationPermission() === 'granted' &&
            (isAppHidden || isDifferentThread)
          ) {
            try {
              showBrowserNotification(notifTitle, preview, thread.chatId, () => {
                onOpenChatRef.current(thread.chatId);
              });
            } catch {
              // Ignore native notification failures
            }
          }
        }
      }

      lastSeenTsRef.current = nextSeen;

      if (latestAlert) {
        if (isNotificationSoundEnabled()) {
          try {
            playIncomingMessageSound();
          } catch {
            // Ignore sound playback errors
          }
          try {
            navigator.vibrate?.(100);
          } catch {
            // Ignore vibration API errors
          }
        }
        showBannerAlert(latestAlert);
      }
    } catch {
      // Never let notification watcher affect messaging
    }
  }, [threads, threadsLoading, currentUid, showBannerAlert]);

  // Handle clicks from Service Worker native notifications
  useEffect(() => {
    try {
      if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
        return;
      }
      const handleSwMessage = (event: MessageEvent) => {
        try {
          const data = event.data as { type?: string; chatId?: string } | null;
          if (data?.type === 'NR_CHATS_OPEN_CHAT' && data.chatId) {
            dismissBanner();
            onOpenChatRef.current(data.chatId);
          }
        } catch {
          // Ignore malformed SW messages
        }
      };
      navigator.serviceWorker.addEventListener('message', handleSwMessage);
      return () => {
        navigator.serviceWorker.removeEventListener('message', handleSwMessage);
      };
    } catch {
      return undefined;
    }
  }, [dismissBanner]);

  // Handle cold PWA launch via /?chatId=<id> from a notification click
  useEffect(() => {
    if (handledUrlChatRef.current || threadsLoading || threads.length === 0) return;
    try {
      const params = new URLSearchParams(window.location.search);
      const targetChatId = params.get('chatId');
      if (!targetChatId) {
        handledUrlChatRef.current = true;
        return;
      }
      if (threads.some((t) => t.chatId === targetChatId)) {
        handledUrlChatRef.current = true;
        onOpenChatRef.current(targetChatId);
        params.delete('chatId');
        const nextQuery = params.toString();
        const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${
          window.location.hash
        }`;
        window.history.replaceState({}, '', nextUrl);
      }
    } catch {
      handledUrlChatRef.current = true;
    }
  }, [threads, threadsLoading]);

  return { banner, dismissBanner };
}
