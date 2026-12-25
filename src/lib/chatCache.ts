import type { Timestamp } from 'firebase/firestore';
import type { DecryptedChatThread } from '../types/chat';

export const CHAT_CACHE_PREFIX = 'nr_chats_cache_';
const ADMIN_DISMISSED_PREFIX = 'nr_chats_admin_dismissed_reports_';
const MAX_CACHED_THREADS = 100;
const MAX_CACHED_ACCOUNTS = 3;
const MAX_DISMISSED_REPORT_IDS = 500;
const CACHE_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 days

interface SerializedCachedThread {
  chatId: string;
  participantIds: string[];
  peerUid: string;
  peerName: string;
  peerNumber: string;
  lastMessage?: string;
  lastSenderId?: string;
  lastMessageSenderId?: string;
  lastMessagePreview: string;
  lastMessageOk: boolean;
  unreadCount: number;
  blockedByMe: boolean;
  blockedByPeer: boolean;
  isLocked: boolean;
  updatedAtMs: number;
  lastMessageAtMs: number;
  type?: 'text' | 'image';
  imageData?: string;
}

interface StoredCachePayload {
  savedAt: number;
  threads: SerializedCachedThread[];
}

function getMillisSafe(ts?: { toMillis?: () => number } | null): number {
  try {
    return typeof ts?.toMillis === 'function' ? ts.toMillis() : 0;
  } catch {
    return 0;
  }
}

function toTimestampStub(ms: number): Timestamp | null {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return {
    toMillis: () => ms,
    toDate: () => new Date(ms),
    seconds: Math.floor(ms / 1000),
    nanoseconds: Math.floor((ms % 1000) * 1e6),
  } as unknown as Timestamp;
}

function safePreviewText(preview?: string, lastMessage?: string): string {
  const raw = preview || lastMessage || '';
  if (!raw) return 'Tap to view chat';
  if (raw.startsWith('data:image/')) return '📷 Photo';
  return raw;
}

export function readCachedThreads(uid: string): DecryptedChatThread[] {
  if (!uid) return [];
  try {
    const raw = localStorage.getItem(`${CHAT_CACHE_PREFIX}${uid}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<StoredCachePayload> | null;
    if (!parsed || !Array.isArray(parsed.threads)) return [];

    return parsed.threads
      .slice(0, MAX_CACHED_THREADS)
      .filter((item) => {
        if (!item?.chatId || !item?.peerUid) return false;
        if (Array.isArray(item.participantIds)) {
          return item.participantIds.includes(uid);
        }
        return false;
      })
      .map((item) => ({
        chatId: item.chatId,
        participantIds: Array.isArray(item.participantIds) ? item.participantIds : [uid, item.peerUid].sort(),
      participantNames: { [item.peerUid]: item.peerName },
      participantNumbers: { [item.peerUid]: item.peerNumber },
      peerUid: item.peerUid,
      peerName: item.peerName || 'NR User',
      peerNumber: item.peerNumber || '',
      lastMessage: item.lastMessage,
      lastSenderId: item.lastSenderId,
      lastMessageSenderId: item.lastMessageSenderId || item.lastSenderId || '',
      lastMessageCiphertext: '',
      lastMessageIv: '',
      lastMessagePreview: safePreviewText(item.lastMessagePreview, item.lastMessage),
      lastMessageOk: item.lastMessageOk !== false,
      unreadCounts: { [uid]: Number(item.unreadCount || 0) },
      unreadCount: Number(item.unreadCount || 0),
      blockedBy: [],
      blockedByMe: Boolean(item.blockedByMe),
      blockedByPeer: Boolean(item.blockedByPeer),
      isLocked: Boolean(item.isLocked),
      updatedAt: toTimestampStub(Number(item.updatedAtMs || 0)),
      lastMessageAt: toTimestampStub(Number(item.lastMessageAtMs || 0)),
      createdAt: toTimestampStub(Number(item.updatedAtMs || 0)),
      ...(item.type ? { type: item.type } : {}),
      ...(item.imageData ? { imageData: item.imageData } : {}),
    })) as DecryptedChatThread[];
  } catch {
    return [];
  }
}

export function writeCachedThreads(uid: string, threads: DecryptedChatThread[]): void {
  if (!uid) return;
  const key = `${CHAT_CACHE_PREFIX}${uid}`;
  const buildPayload = (includeImageData: boolean): StoredCachePayload => ({
    savedAt: Date.now(),
    threads: threads
      .filter((t) => Array.isArray(t.participantIds) && t.participantIds.includes(uid))
      .slice(0, MAX_CACHED_THREADS)
      .map((t) => {
      const extra = t as DecryptedChatThread & { type?: 'text' | 'image'; imageData?: string };
      return {
        chatId: t.chatId,
        participantIds: t.participantIds,
        peerUid: t.peerUid,
        peerName: t.peerName,
        peerNumber: t.peerNumber,
        lastMessage:
          typeof t.lastMessage === 'string' && t.lastMessage.startsWith('data:image/')
            ? '📷 Photo'
            : t.lastMessage,
        lastSenderId: t.lastSenderId,
        lastMessageSenderId: t.lastMessageSenderId,
        lastMessagePreview: safePreviewText(t.lastMessagePreview, t.lastMessage),
        lastMessageOk: t.lastMessageOk,
        unreadCount: t.unreadCount,
        blockedByMe: t.blockedByMe,
        blockedByPeer: t.blockedByPeer,
        isLocked: t.isLocked,
        updatedAtMs: getMillisSafe(t.updatedAt),
        lastMessageAtMs: getMillisSafe(t.lastMessageAt),
        ...(extra.type ? { type: extra.type } : {}),
        ...(includeImageData && typeof extra.imageData === 'string' ? { imageData: extra.imageData } : {}),
      };
    }),
  });

  try {
    localStorage.setItem(key, JSON.stringify(buildPayload(true)));
    pruneStaleLocalCaches(uid);
  } catch {
    // Quota fallback: preserve thread metadata and type fields without oversized inline image blobs
    try {
      pruneStaleLocalCaches(uid);
      localStorage.setItem(key, JSON.stringify(buildPayload(false)));
    } catch {
      // Ignore storage quota errors safely
    }
  }
}

/**
 * Keeps localStorage bounded by pruning expired/corrupt chat caches,
 * retaining at most MAX_CACHED_ACCOUNTS per-UID caches, and capping
 * stored admin dismissed report ID lists.
 */
export function pruneStaleLocalCaches(activeUid?: string): void {
  try {
    const now = Date.now();
    const cacheEntries: { key: string; savedAt: number; uid: string }[] = [];
    const keysToRemove: string[] = [];

    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key) continue;

      if (key.startsWith(CHAT_CACHE_PREFIX)) {
        const uid = key.slice(CHAT_CACHE_PREFIX.length);
        try {
          const parsed = JSON.parse(localStorage.getItem(key) || 'null') as Partial<StoredCachePayload> | null;
          const savedAt = typeof parsed?.savedAt === 'number' ? parsed.savedAt : 0;
          if (!parsed || !Array.isArray(parsed.threads) || (savedAt > 0 && now - savedAt > CACHE_TTL_MS)) {
            keysToRemove.push(key);
          } else {
            cacheEntries.push({ key, savedAt, uid });
          }
        } catch {
          keysToRemove.push(key);
        }
      } else if (key.startsWith(ADMIN_DISMISSED_PREFIX)) {
        try {
          const raw = JSON.parse(localStorage.getItem(key) || 'null');
          if (!Array.isArray(raw)) {
            keysToRemove.push(key);
          } else if (raw.length > MAX_DISMISSED_REPORT_IDS) {
            localStorage.setItem(key, JSON.stringify(raw.slice(-MAX_DISMISSED_REPORT_IDS)));
          }
        } catch {
          keysToRemove.push(key);
        }
      }
    }

    // Keep newest accounts up to MAX_CACHED_ACCOUNTS (always preserving activeUid)
    if (cacheEntries.length > MAX_CACHED_ACCOUNTS) {
      cacheEntries.sort((a, b) => {
        if (activeUid && a.uid === activeUid) return -1;
        if (activeUid && b.uid === activeUid) return 1;
        return b.savedAt - a.savedAt;
      });
      for (const stale of cacheEntries.slice(MAX_CACHED_ACCOUNTS)) {
        keysToRemove.push(stale.key);
      }
    }

    keysToRemove.forEach((k) => localStorage.removeItem(k));
  } catch {
    // Ignore storage access errors
  }
}

/**
 * Completely removes a user's cached chat list from localStorage.
 */
export function clearUserChatCache(uid: string | null | undefined): void {
  if (!uid) return;
  try {
    localStorage.removeItem(`${CHAT_CACHE_PREFIX}${uid}`);
  } catch {
    // Ignore storage access errors
  }
}

/**
 * Purges any cached threads referencing a permanently deleted user UID or chatId
 * across every nr_chats_cache_* entry stored in localStorage.
 */
export function purgeDeletedEntityFromAllCaches(
  targetUid: string,
  deletedChatIds: string[] = []
): void {
  try {
    const deletedSet = new Set(deletedChatIds);
    const keysToProcess: string[] = [];

    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(CHAT_CACHE_PREFIX)) {
        keysToProcess.push(key);
      }
    }

    for (const key of keysToProcess) {
      const cachedUid = key.slice(CHAT_CACHE_PREFIX.length);
      if (targetUid && cachedUid === targetUid) {
        localStorage.removeItem(key);
        continue;
      }

      try {
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        const parsed = JSON.parse(raw) as Partial<StoredCachePayload> | null;
        if (!parsed || !Array.isArray(parsed.threads)) continue;

        const filtered = parsed.threads.filter((item) => {
          if (item.chatId && deletedSet.has(item.chatId)) return false;
          if (targetUid && item.peerUid === targetUid) return false;
          if (
            targetUid &&
            Array.isArray(item.participantIds) &&
            item.participantIds.includes(targetUid)
          ) {
            return false;
          }
          return true;
        });

        if (filtered.length !== parsed.threads.length) {
          localStorage.setItem(
            key,
            JSON.stringify({
              savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
              threads: filtered,
            })
          );
        }
      } catch {
        // Skip corrupt entry safely
      }
    }
  } catch {
    // Ignore storage access errors
  }
}

/**
 * Clears unprotected threads across all nr_chats_cache_* localStorage entries
 * while keeping any chat whose chatId is listed in excludedChatIds.
 */
export function clearUnprotectedChatCaches(excludedChatIds: string[] = []): number {
  let clearedKeys = 0;
  try {
    const protectedSet = new Set(excludedChatIds);
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(CHAT_CACHE_PREFIX)) {
        keys.push(k);
      }
    }

    for (const key of keys) {
      if (protectedSet.size === 0) {
        localStorage.removeItem(key);
        clearedKeys += 1;
        continue;
      }
      try {
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        const parsed = JSON.parse(raw) as Partial<StoredCachePayload> | null;
        if (!parsed || !Array.isArray(parsed.threads)) {
          localStorage.removeItem(key);
          clearedKeys += 1;
          continue;
        }
        const kept = parsed.threads.filter((item) => item?.chatId && protectedSet.has(item.chatId));
        if (kept.length === 0) {
          localStorage.removeItem(key);
          clearedKeys += 1;
        } else if (kept.length !== parsed.threads.length) {
          localStorage.setItem(
            key,
            JSON.stringify({
              savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
              threads: kept,
            })
          );
          clearedKeys += 1;
        }
      } catch {
        localStorage.removeItem(key);
        clearedKeys += 1;
      }
    }
  } catch {
    // Ignore storage access errors
  }
  return clearedKeys;
}

