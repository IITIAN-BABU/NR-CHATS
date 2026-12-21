import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  ArrowLeft,
  Check,
  CheckCheck,
  Copy,
  Lock,
  MessageSquarePlus,
  Search,
  Send,
  Settings,
  Shield,
} from 'lucide-react';
import {
  decryptMessageText,
  encryptMessageText,
  getCanonicalChatId,
} from '../lib/crypto';
import { db } from '../lib/firebaseConfig';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import {
  formatChatListTime,
  formatDayDivider,
  formatMessageTime,
  formatNrNumber,
  getAvatarTone,
  getInitials,
} from '../lib/formatters';
import type {
  ChatThread,
  DecryptedChatThread,
  DecryptedMessageView,
  EncryptedMessage,
  NumberClaim,
  ThemeMode,
  UserProfile,
  ViewportMode,
} from '../types/chat';
import { BrandLogo } from './BrandLogo';
import { ChatSecurityModal } from './ChatSecurityModal';
import { NewChatModal } from './NewChatModal';
import { ProfileSettingsModal } from './ProfileSettingsModal';
import { PWAInstallButton } from './PWAInstallButton';
import { ThemeToggle, ViewportSwitcher } from './ViewportControls';

interface ChatWorkspaceProps {
  profile: UserProfile;
  emailVerified: boolean;
  isAdmin: boolean;
  theme: ThemeMode;
  viewportMode: ViewportMode;
  onToggleTheme: () => void;
  onChangeViewport: (mode: ViewportMode) => void;
  onOpenAdmin: () => void;
  onRefreshAuth: () => Promise<void>;
  onSignOut: () => void;
}

export const ChatWorkspace: React.FC<ChatWorkspaceProps> = ({
  profile,
  emailVerified,
  isAdmin,
  theme,
  viewportMode,
  onToggleTheme,
  onChangeViewport,
  onOpenAdmin,
  onRefreshAuth,
  onSignOut,
}) => {
  const [threads, setThreads] = useState<DecryptedChatThread[]>([]);
  const [threadsLoading, setThreadsLoading] = useState(true);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [messages, setMessages] = useState<DecryptedMessageView[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [draftText, setDraftText] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [copiedOwn, setCopiedOwn] = useState(false);
  const [showNewChat, setShowNewChat] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showSecurity, setShowSecurity] = useState(false);
  const [cryptoRevision, setCryptoRevision] = useState(0);

  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  // Real-time chat list listener scoped strictly to participantIds containing current UID
  useEffect(() => {
    const uid = profile.uid;
    const chatsQuery = query(
      collection(db, 'chats'),
      where('participantIds', 'array-contains', uid),
      limit(50)
    );

    const unsubscribe = onSnapshot(
      chatsQuery,
      async (snapshot) => {
        const rawThreads = snapshot.docs.map((d) => d.data() as ChatThread);
        const decryptedList = await Promise.all(
          rawThreads.map(async (thread) => {
            const peerUid = thread.participantIds.find((id) => id !== uid) ?? uid;
            const peerName = thread.participantNames?.[peerUid] || 'NR User';
            const peerNumber = thread.participantNumbers?.[peerUid] || '';
            const previewResult = thread.lastMessageCiphertext
              ? await decryptMessageText(
                  thread.lastMessageCiphertext,
                  thread.lastMessageIv,
                  thread.chatId,
                  thread.participantIds
                )
              : { text: 'No messages yet', ok: true };
            return {
              ...thread,
              peerUid,
              peerName,
              peerNumber,
              lastMessagePreview: previewResult.text,
              lastMessageOk: previewResult.ok,
              unreadCount: Number(thread.unreadCounts?.[uid] ?? 0),
            } satisfies DecryptedChatThread;
          })
        );
        decryptedList.sort((a, b) => {
          const timeA = a.lastMessageAt?.toMillis() ?? 0;
          const timeB = b.lastMessageAt?.toMillis() ?? 0;
          return timeB - timeA;
        });
        setThreads(decryptedList);
        setThreadsLoading(false);
      },
      (error) => {
        setThreadsLoading(false);
        handleFirestoreError(error, OperationType.LIST, 'chats');
      }
    );

    return unsubscribe;
  }, [profile.uid, cryptoRevision]);

  const activeThread = useMemo(
    () => threads.find((t) => t.chatId === activeChatId) ?? null,
    [threads, activeChatId]
  );

  // Real-time messages listener for the active conversation
  useEffect(() => {
    if (!activeChatId || !activeThread) {
      setMessages([]);
      return;
    }

    setMessagesLoading(true);
    const messagesPath = `chats/${activeChatId}/messages`;
    const q = query(
      collection(db, messagesPath),
      orderBy('createdAt', 'asc'),
      limit(150)
    );

    const participantIds = activeThread.participantIds;
    const unsubscribe = onSnapshot(
      q,
      async (snapshot) => {
        const rawMsgs = snapshot.docs.map((d) => d.data() as EncryptedMessage);
        const decrypted = await Promise.all(
          rawMsgs.map(async (m) => {
            const res = await decryptMessageText(
              m.ciphertext,
              m.iv,
              m.chatId,
              participantIds
            );
            return {
              ...m,
              plaintext: res.text,
              decryptedOk: res.ok,
            } satisfies DecryptedMessageView;
          })
        );
        setMessages(decrypted);
        setMessagesLoading(false);

        // Mark incoming unread messages as read (double emerald ticks)
        const unreadIncoming = rawMsgs.filter(
          (m) => m.recipientId === profile.uid && m.status !== 'read'
        );
        if (unreadIncoming.length > 0) {
          const batch = writeBatch(db);
          unreadIncoming.slice(0, 25).forEach((m) => {
            batch.update(doc(db, messagesPath, m.id), {
              status: 'read',
              readAt: serverTimestamp(),
            });
          });
          batch.update(doc(db, 'chats', activeChatId), {
            unreadCounts: {
              ...activeThread.unreadCounts,
              [profile.uid]: 0,
            },
            updatedAt: serverTimestamp(),
          });
          batch.commit().catch((err) => {
            console.warn('Could not update read receipts:', err);
          });
        } else if ((activeThread.unreadCounts?.[profile.uid] ?? 0) > 0) {
          updateDoc(doc(db, 'chats', activeChatId), {
            unreadCounts: {
              ...activeThread.unreadCounts,
              [profile.uid]: 0,
            },
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        }
      },
      (error) => {
        setMessagesLoading(false);
        handleFirestoreError(error, OperationType.LIST, messagesPath);
      }
    );

    return unsubscribe;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeChatId, profile.uid, cryptoRevision]);

  // Auto-scroll to latest message
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, activeChatId]);

  const handleCopyOwnNumber = async () => {
    if (!profile.nrNumber) return;
    try {
      await navigator.clipboard.writeText(profile.nrNumber);
      setCopiedOwn(true);
      window.setTimeout(() => setCopiedOwn(false), 1600);
    } catch {
      // Ignore clipboard error
    }
  };

  const handleStartChatWithPeer = useCallback(
    async (peer: NumberClaim) => {
      const chatId = getCanonicalChatId(profile.uid, peer.ownerUid);
      const chatRef = doc(db, 'chats', chatId);
      const existing = await getDoc(chatRef);
      if (!existing.exists()) {
        const sortedIds = [profile.uid, peer.ownerUid].sort();
        await setDoc(chatRef, {
          chatId,
          participantIds: sortedIds,
          participantNames: {
            [profile.uid]: profile.displayName,
            [peer.ownerUid]: peer.displayName,
          },
          participantNumbers: {
            [profile.uid]: profile.nrNumber,
            [peer.ownerUid]: peer.nrNumber,
          },
          lastMessageCiphertext: '',
          lastMessageIv: '',
          lastMessageSenderId: '',
          lastMessageAt: serverTimestamp(),
          unreadCounts: {
            [profile.uid]: 0,
            [peer.ownerUid]: 0,
          },
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      setActiveChatId(chatId);
      window.setTimeout(() => inputRef.current?.focus(), 60);
    },
    [profile.uid, profile.displayName, profile.nrNumber]
  );

  const handleSendMessage = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!activeThread || sending) return;
    const text = draftText.trim();
    if (!text) return;
    if (text.length > 2000) {
      setSendError('Message is too long (maximum 2,000 characters).');
      return;
    }

    setSending(true);
    setSendError(null);
    const previousDraft = draftText;
    setDraftText('');

    try {
      const encrypted = await encryptMessageText(
        text,
        activeThread.chatId,
        activeThread.participantIds
      );
      const previewSnippet = text.length > 80 ? `${text.slice(0, 80)}…` : text;
      const encryptedPreview = await encryptMessageText(
        previewSnippet,
        activeThread.chatId,
        activeThread.participantIds
      );

      const messageRef = doc(collection(db, 'chats', activeThread.chatId, 'messages'));
      const peerUid = activeThread.peerUid;
      const currentPeerUnread = Number(activeThread.unreadCounts?.[peerUid] ?? 0);

      const batch = writeBatch(db);
      batch.set(messageRef, {
        id: messageRef.id,
        chatId: activeThread.chatId,
        senderId: profile.uid,
        recipientId: peerUid,
        ciphertext: encrypted.ciphertext,
        iv: encrypted.iv,
        status: 'sent',
        createdAt: serverTimestamp(),
      });
      batch.update(doc(db, 'chats', activeThread.chatId), {
        participantNames: {
          ...activeThread.participantNames,
          [profile.uid]: profile.displayName,
        },
        participantNumbers: {
          ...activeThread.participantNumbers,
          [profile.uid]: profile.nrNumber,
        },
        lastMessageCiphertext: encryptedPreview.ciphertext,
        lastMessageIv: encryptedPreview.iv,
        lastMessageSenderId: profile.uid,
        lastMessageAt: serverTimestamp(),
        unreadCounts: {
          [profile.uid]: 0,
          [peerUid]: currentPeerUnread + 1,
        },
        updatedAt: serverTimestamp(),
      });

      await batch.commit();
      inputRef.current?.focus();
    } catch (err) {
      setDraftText(previousDraft);
      const msg = err instanceof Error ? err.message : 'Failed to send message.';
      if (msg.includes('permission') || msg.includes('Missing or insufficient')) {
        setSendError('Message blocked by security rules. Please check if your account is active.');
      } else {
        setSendError('Could not deliver message. Please check your connection.');
      }
      console.error(err);
    } finally {
      setSending(false);
    }
  };

  const filteredThreads = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return threads;
    return threads.filter(
      (t) =>
        t.peerName.toLowerCase().includes(q) ||
        t.peerNumber.includes(q.replace(/\s+/g, ''))
    );
  }, [threads, searchTerm]);

  // Group messages by day divider
  const messageGroups = useMemo(() => {
    const groups: { label: string; items: DecryptedMessageView[] }[] = [];
    for (const msg of messages) {
      const label = formatDayDivider(msg.createdAt);
      const last = groups[groups.length - 1];
      if (!last || last.label !== label) {
        groups.push({ label, items: [msg] });
      } else {
        last.items.push(msg);
      }
    }
    return groups;
  }, [messages]);

  const isForcedMobile = viewportMode === 'mobile';
  const isForcedDesktop = viewportMode === 'desktop';

  const sidebarVisibilityClass = isForcedMobile
    ? activeChatId
      ? 'hidden'
      : 'flex w-full'
    : isForcedDesktop
    ? 'flex w-[340px] lg:w-[380px] shrink-0'
    : activeChatId
    ? 'hidden md:flex md:w-[340px] lg:w-[380px] shrink-0'
    : 'flex w-full md:w-[340px] lg:w-[380px] shrink-0';

  const chatPaneVisibilityClass = isForcedMobile
    ? activeChatId
      ? 'flex w-full flex-1'
      : 'hidden'
    : isForcedDesktop
    ? 'flex flex-1 min-w-0'
    : activeChatId
    ? 'flex flex-1 min-w-0'
    : 'hidden md:flex flex-1 min-w-0';

  return (
    <div className="h-screen w-full bg-slate-200/70 dark:bg-slate-950 flex flex-col overflow-hidden">
      {/* Compact Workspace Toolbar when viewing in Mobile Preview Mode on a wide screen */}
      {isForcedMobile && (
        <div className="hidden sm:flex items-center justify-between gap-4 px-5 py-2.5 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 shrink-0">
          <BrandLogo size="sm" />
          <div className="flex items-center gap-2">
            <ViewportSwitcher mode={viewportMode} onChange={onChangeViewport} />
            <ThemeToggle theme={theme} onToggle={onToggleTheme} />
          </div>
        </div>
      )}

      <div
        className={`flex-1 flex overflow-hidden mx-auto w-full ${
          isForcedMobile
            ? 'max-w-[430px] sm:my-4 sm:rounded-[32px] sm:border sm:border-slate-300 dark:sm:border-slate-800 sm:shadow-2xl bg-white dark:bg-slate-900'
            : 'bg-white dark:bg-slate-900'
        }`}
      >
        {/* LEFT SIDEBAR: Conversations, Search, Identity */}
        <aside
          className={`${sidebarVisibilityClass} flex-col border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 h-full`}
        >
          {/* Sidebar Header */}
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
            <BrandLogo size="sm" />
            <div className="flex items-center gap-1">
              {isAdmin && (
                <button
                  type="button"
                  onClick={onOpenAdmin}
                  title="Open Admin Dashboard"
                  aria-label="Open Admin Dashboard"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-emerald-700 bg-emerald-50 hover:bg-emerald-100 dark:text-emerald-400 dark:bg-emerald-950/60 dark:hover:bg-emerald-950 transition-colors"
                >
                  <Shield className="h-4 w-4" />
                </button>
              )}
              <PWAInstallButton compact />
              <ThemeToggle theme={theme} onToggle={onToggleTheme} />
              <button
                type="button"
                onClick={() => setShowSettings(true)}
                aria-label="Profile and settings"
                title="Profile & settings"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white transition-colors"
              >
                <Settings className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Own NR Number Quick Strip + New Chat CTA */}
          <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-2 shrink-0 bg-slate-50/70 dark:bg-slate-900/60">
            <button
              type="button"
              onClick={handleCopyOwnNumber}
              title="Click to copy your 10-digit NR Number"
              className="group flex items-center gap-2 min-w-0 text-left rounded-lg px-1.5 py-1 hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors"
            >
              <div className="min-w-0">
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  My NR Number
                </p>
                <p className="font-mono text-xs font-semibold tracking-wider tabular-nums text-slate-900 dark:text-white flex items-center gap-1.5">
                  <span>{formatNrNumber(profile.nrNumber)}</span>
                  {copiedOwn ? (
                    <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Copy className="h-3 w-3 text-slate-400 group-hover:text-emerald-600 dark:group-hover:text-emerald-400" />
                  )}
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setShowNewChat(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors whitespace-nowrap shrink-0"
            >
              <MessageSquarePlus className="h-3.5 w-3.5" />
              <span>New Chat</span>
            </button>
          </div>

          {/* Search & Viewport switcher */}
          <div className="px-3.5 pt-3 pb-2 space-y-2 shrink-0">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                type="search"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search by name or 10-digit number"
                className="w-full rounded-xl bg-slate-100 dark:bg-slate-800/80 pl-9 pr-3 py-2 text-sm text-slate-900 dark:text-white placeholder:text-slate-500 dark:placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
              />
            </div>
            {!isForcedMobile && (
              <div className="hidden sm:flex items-center justify-between px-0.5">
                <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Chats · {threads.length}
                </span>
                <ViewportSwitcher mode={viewportMode} onChange={onChangeViewport} compact />
              </div>
            )}
          </div>

          {/* Chat Thread List */}
          <div className="flex-1 overflow-y-auto nr-scroll divide-y divide-slate-100 dark:divide-slate-800/60">
            {threadsLoading ? (
              <div className="p-4 space-y-3">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="flex items-center gap-3">
                    <div className="h-11 w-11 rounded-full bg-slate-200 dark:bg-slate-800 animate-pulse shrink-0" />
                    <div className="flex-1 space-y-2">
                      <div className="h-3.5 w-2/5 rounded bg-slate-200 dark:bg-slate-800 animate-pulse" />
                      <div className="h-3 w-3/4 rounded bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
                    </div>
                  </div>
                ))}
              </div>
            ) : filteredThreads.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center p-8 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-400">
                  <MessageSquarePlus className="h-5 w-5" />
                </div>
                <p className="mt-3 text-sm font-semibold text-slate-800 dark:text-slate-200">
                  {searchTerm ? 'No matching chats' : 'No conversations yet'}
                </p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-[230px]">
                  {searchTerm
                    ? 'Try another name or 10-digit NR Number.'
                    : 'Start a private chat by entering another user’s 10-digit NR Number.'}
                </p>
                {!searchTerm && (
                  <button
                    type="button"
                    onClick={() => setShowNewChat(true)}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors"
                  >
                    Start First Chat
                  </button>
                )}
              </div>
            ) : (
              filteredThreads.map((thread) => {
                const active = thread.chatId === activeChatId;
                return (
                  <button
                    key={thread.chatId}
                    type="button"
                    onClick={() => setActiveChatId(thread.chatId)}
                    className={`w-full px-4 py-3.5 flex items-center gap-3 text-left transition-colors ${
                      active
                        ? 'bg-emerald-50/90 dark:bg-emerald-950/40'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <div
                      className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm font-bold ${getAvatarTone(
                        thread.peerUid
                      )}`}
                    >
                      {getInitials(thread.peerName)}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                          {thread.peerName}
                        </span>
                        <span
                          className={`text-[11px] shrink-0 tabular-nums ${
                            thread.unreadCount > 0
                              ? 'font-semibold text-emerald-600 dark:text-emerald-400'
                              : 'text-slate-400 dark:text-slate-500'
                          }`}
                        >
                          {formatChatListTime(thread.lastMessageAt)}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-2">
                        <p className="text-xs text-slate-500 dark:text-slate-400 truncate flex items-center gap-1">
                          {!thread.lastMessageOk && <Lock className="h-3 w-3 shrink-0" />}
                          <span className="truncate">{thread.lastMessagePreview}</span>
                        </p>
                        {thread.unreadCount > 0 && (
                          <span className="inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-emerald-600 px-1.5 text-[11px] font-bold text-white tabular-nums shrink-0">
                            {thread.unreadCount}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* RIGHT PANEL: Active Conversation */}
        <section className={`${chatPaneVisibilityClass} flex-col h-full nr-chat-canvas relative`}>
          {!activeThread ? (
            <div className="flex-1 flex flex-col items-center justify-center p-10 text-center">
              <div className="rounded-3xl border border-slate-200/80 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 backdrop-blur-sm p-10 max-w-md shadow-xs">
                <div className="flex justify-center">
                  <BrandLogo size="lg" showWordmark={false} />
                </div>
                <h2 className="mt-5 font-display text-xl font-bold text-slate-900 dark:text-white">
                  End-to-End Encrypted Messaging
                </h2>
                <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                  Select a conversation from the left or start a new private thread using any
                  10-digit NR Number. All messages are encrypted on-device with AES-GCM 256-bit.
                </p>
                <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setShowNewChat(true)}
                    className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 transition-colors"
                  >
                    <MessageSquarePlus className="h-4 w-4" />
                    <span>New Chat</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyOwnNumber}
                    className="inline-flex items-center gap-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-4 py-2.5 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                  >
                    {copiedOwn ? (
                      <Check className="h-4 w-4 text-emerald-600" />
                    ) : (
                      <Copy className="h-4 w-4" />
                    )}
                    <span className="font-mono text-xs tabular-nums">
                      {copiedOwn ? 'Copied!' : formatNrNumber(profile.nrNumber)}
                    </span>
                  </button>
                </div>
                <p className="mt-6 text-[11px] text-slate-500 dark:text-slate-400 flex items-center justify-center gap-1.5">
                  <Lock className="h-3 w-3" />
                  <span>Text-only · Encrypted in Firestore</span>
                </p>
              </div>
            </div>
          ) : (
            <>
              {/* Active Chat Header */}
              <header className="px-4 py-3 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={() => setActiveChatId(null)}
                    aria-label="Back to chats"
                    className={`${
                      isForcedMobile ? 'inline-flex' : 'inline-flex md:hidden'
                    } h-9 w-9 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 shrink-0`}
                  >
                    <ArrowLeft className="h-4 w-4" />
                  </button>
                  <div
                    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-bold ${getAvatarTone(
                      activeThread.peerUid
                    )}`}
                  >
                    {getInitials(activeThread.peerName)}
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                      {activeThread.peerName}
                    </h2>
                    <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
                      {formatNrNumber(activeThread.peerNumber)} · Encrypted
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setShowSecurity(true)}
                  title="Encryption info & shared passphrase"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                >
                  <Lock className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span className="hidden sm:inline">Security</span>
                </button>
              </header>

              {/* Messages Feed */}
              <div className="flex-1 overflow-y-auto nr-scroll px-4 sm:px-6 py-5 space-y-4">
                <div className="mx-auto max-w-md text-center rounded-xl bg-white/85 dark:bg-slate-900/80 border border-slate-200/70 dark:border-slate-800 px-4 py-2 text-[11px] text-slate-600 dark:text-slate-400">
                  Messages are end-to-end encrypted with AES-GCM 256-bit before saving. Only you and{' '}
                  <strong className="text-slate-800 dark:text-slate-200">
                    {activeThread.peerName}
                  </strong>{' '}
                  can read them.
                </div>

                {messagesLoading ? (
                  <div className="py-10 flex justify-center">
                    <span className="h-6 w-6 rounded-full border-2 border-emerald-600/30 border-t-emerald-600 animate-spin" />
                  </div>
                ) : messages.length === 0 ? (
                  <div className="py-12 text-center text-xs text-slate-500 dark:text-slate-400">
                    No messages yet. Say hello — your first message is encrypted instantly.
                  </div>
                ) : (
                  messageGroups.map((group) => (
                    <div key={group.label} className="space-y-2">
                      <div className="flex justify-center my-2">
                        <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 bg-white/90 dark:bg-slate-900/90 border border-slate-200/70 dark:border-slate-800 px-3 py-0.5 rounded-md">
                          {group.label}
                        </span>
                      </div>
                      {group.items.map((msg) => {
                        const mine = msg.senderId === profile.uid;
                        return (
                          <div
                            key={msg.id}
                            className={`flex ${mine ? 'justify-end' : 'justify-start'}`}
                          >
                            <div
                              className={`max-w-[82%] sm:max-w-[68%] rounded-2xl px-3.5 py-2 shadow-xs ${
                                mine
                                  ? 'bg-emerald-600 text-white rounded-br-sm'
                                  : 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 rounded-bl-sm border border-slate-200/60 dark:border-slate-700/60'
                              }`}
                            >
                              <p
                                className={`text-[14px] leading-relaxed whitespace-pre-wrap break-words ${
                                  !msg.decryptedOk ? 'italic opacity-85 flex items-center gap-1.5' : ''
                                }`}
                              >
                                {!msg.decryptedOk && <Lock className="h-3.5 w-3.5 shrink-0" />}
                                <span>{msg.plaintext}</span>
                              </p>
                              <div
                                className={`mt-1 flex items-center justify-end gap-1 text-[10px] tabular-nums ${
                                  mine
                                    ? 'text-emerald-100/90'
                                    : 'text-slate-400 dark:text-slate-400'
                                }`}
                              >
                                <span>{formatMessageTime(msg.createdAt) || 'Sending'}</span>
                                {mine &&
                                  (msg.status === 'read' ? (
                                    <CheckCheck className="h-3.5 w-3.5 text-sky-200" aria-label="Read" />
                                  ) : msg.status === 'delivered' ? (
                                    <CheckCheck className="h-3.5 w-3.5 opacity-80" aria-label="Delivered" />
                                  ) : (
                                    <Check className="h-3.5 w-3.5 opacity-80" aria-label="Sent" />
                                  ))}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ))
                )}
                <div ref={endRef} />
              </div>

              {/* Error Bar */}
              {sendError && (
                <div className="px-4 py-2 bg-rose-50 dark:bg-rose-950/60 border-t border-rose-200 dark:border-rose-900 text-xs text-rose-700 dark:text-rose-300">
                  {sendError}
                </div>
              )}

              {/* Text-Only Message Composer */}
              <form
                onSubmit={handleSendMessage}
                className="px-3 sm:px-4 py-3 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 flex items-end gap-2 shrink-0"
              >
                <textarea
                  ref={inputRef}
                  rows={1}
                  maxLength={2000}
                  value={draftText}
                  onChange={(e) => {
                    setDraftText(e.target.value);
                    setSendError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      handleSendMessage();
                    }
                  }}
                  placeholder="Type an encrypted message..."
                  className="flex-1 max-h-32 resize-none rounded-2xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-4 py-2.5 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                />
                <button
                  type="submit"
                  disabled={sending || !draftText.trim()}
                  aria-label="Send message"
                  className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
                >
                  <Send className="h-4 w-4" />
                </button>
              </form>
            </>
          )}
        </section>
      </div>

      {/* Modals */}
      <NewChatModal
        isOpen={showNewChat}
        currentUser={profile}
        onClose={() => setShowNewChat(false)}
        onStartChat={handleStartChatWithPeer}
      />

      <ProfileSettingsModal
        isOpen={showSettings}
        profile={profile}
        emailVerified={emailVerified}
        theme={theme}
        viewportMode={viewportMode}
        isAdmin={isAdmin}
        onClose={() => setShowSettings(false)}
        onToggleTheme={onToggleTheme}
        onChangeViewport={onChangeViewport}
        onRefreshAuth={onRefreshAuth}
        onSignOut={onSignOut}
        onOpenAdmin={onOpenAdmin}
      />

      <ChatSecurityModal
        isOpen={showSecurity}
        thread={activeThread}
        onClose={() => setShowSecurity(false)}
        onPassphraseUpdated={() => setCryptoRevision((r) => r + 1)}
      />
    </div>
  );
};
