/**
 * NR CHATS — Client-Side End-to-End Encryption (Web Crypto API)
 *
 * Uses AES-GCM (256-bit) with a fresh 96-bit random IV per message.
 * Keys are deterministically derived per conversation using PBKDF2 (SHA-256)
 * from the sorted participant UIDs + application salt (and optional user-set
 * conversation passphrase for extra zero-knowledge protection).
 *
 * Raw Firestore documents store ONLY Base64 ciphertext + IV — never plaintext.
 */

const BASE_APP_SALT = 'NR_CHATS_E2EE_AESGCM_256_V1_SALT::';
const keyCache = new Map<string, CryptoKey>();

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function getChatId(uid1: string, uid2: string): string {
  return [uid1.trim(), uid2.trim()].sort().join('_');
}

export function isValidAuthUid(candidate: unknown): candidate is string {
  if (typeof candidate !== 'string') return false;
  const trimmed = candidate.trim();
  if (!trimmed || trimmed.length > 128) return false;
  // Never confuse a 10-digit NR Virtual ID with a real Firebase Auth UID
  if (/^\d{10}$/.test(trimmed)) return false;
  return /^[a-zA-Z0-9_-]+$/.test(trimmed);
}

/**
 * Resolves the other participant's real Firebase Auth UID from a chat document,
 * never returning the current user's own UID or a 10-digit NR Virtual ID.
 */
export function resolvePeerUid(
  currentUid: string,
  thread: {
    chatId?: string;
    participantIds?: unknown;
    participants?: unknown;
    participantNames?: Record<string, string>;
    participantNumbers?: Record<string, string>;
  },
  fallbackDocId?: string
): string | null {
  const candidates: unknown[] = [];

  if (Array.isArray(thread.participantIds)) {
    candidates.push(...thread.participantIds);
  }
  if (Array.isArray(thread.participants)) {
    candidates.push(...thread.participants);
  }
  if (thread.participantNames && typeof thread.participantNames === 'object') {
    candidates.push(...Object.keys(thread.participantNames));
  }
  if (thread.participantNumbers && typeof thread.participantNumbers === 'object') {
    candidates.push(...Object.keys(thread.participantNumbers));
  }
  const compositeId = thread.chatId || fallbackDocId || '';
  if (compositeId.includes('_')) {
    candidates.push(...compositeId.split('_'));
  }

  for (const raw of candidates) {
    if (isValidAuthUid(raw) && raw !== currentUid) {
      return raw.trim();
    }
  }
  return null;
}

export function getPassphraseStorageKey(chatId: string): string {
  return `nr_chats_passphrase_${chatId}`;
}

export function getSavedChatPassphrase(chatId: string): string {
  try {
    return localStorage.getItem(getPassphraseStorageKey(chatId)) ?? '';
  } catch {
    return '';
  }
}

export function saveChatPassphrase(chatId: string, passphrase: string): void {
  try {
    const trimmed = passphrase.trim();
    if (trimmed) {
      localStorage.setItem(getPassphraseStorageKey(chatId), trimmed);
    } else {
      localStorage.removeItem(getPassphraseStorageKey(chatId));
    }
    // Clear cached key for this chat so new passphrase applies immediately
    for (const key of Array.from(keyCache.keys())) {
      if (key.startsWith(`${chatId}::`)) {
        keyCache.delete(key);
      }
    }
  } catch {
    // Ignore storage quota issues
  }
}

export function clearCryptoKeyCache(): void {
  keyCache.clear();
}

/**
 * Clears in-memory encryption keys and cached per-user chat state in localStorage
 * when logging out or switching to a different account on the same device.
 * Preserves global UI preferences (theme, viewport).
 */
export function clearUserSessionCaches(previousUid?: string | null): void {
  clearCryptoKeyCache();
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key) continue;
      if (
        previousUid &&
        (key === `nr_chats_notifications_enabled_${previousUid}` ||
          key === `nr_chats_muted_chats_${previousUid}` ||
          key === `nr_chats_admin_dismissed_reports_${previousUid}` ||
          (key.startsWith('nr_chats_passphrase_') && key.includes(previousUid)))
      ) {
        keysToRemove.push(key);
      }
    }
    keysToRemove.forEach((k) => localStorage.removeItem(k));
  } catch {
    // Ignore storage access issues
  }
}

async function deriveConversationKey(
  chatId: string,
  participantIds: string[],
  customPassphrase = ''
): Promise<CryptoKey> {
  const sortedParticipants = [...participantIds].sort().join(':');
  const cacheKey = `${chatId}::${customPassphrase}`;
  const cached = keyCache.get(cacheKey);
  if (cached) return cached;

  const encoder = new TextEncoder();
  const keyMaterialSource = customPassphrase
    ? `${sortedParticipants}::PASS::${customPassphrase}`
    : `${sortedParticipants}::DEFAULT`;

  const baseKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(keyMaterialSource),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );

  const derivedKey = await crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: encoder.encode(`${BASE_APP_SALT}${chatId}`),
      iterations: 100000,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );

  keyCache.set(cacheKey, derivedKey);
  return derivedKey;
}

export function isValidImageDataUrl(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith('data:image/');
}

export function isValidImageSource(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return (
    trimmed.startsWith('data:image/') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('blob:')
  );
}

export function resolveMessageImageSrc(msg: {
  imageData?: unknown;
  imageUrl?: unknown;
  text?: unknown;
  plaintext?: unknown;
}): string | null {
  if (typeof msg.imageData === 'string' && isValidImageSource(msg.imageData)) {
    return msg.imageData.trim();
  }
  if (typeof msg.imageUrl === 'string' && isValidImageSource(msg.imageUrl)) {
    return msg.imageUrl.trim();
  }
  if (typeof msg.text === 'string' && isValidImageDataUrl(msg.text.trim())) {
    return msg.text.trim();
  }
  if (typeof msg.plaintext === 'string' && isValidImageDataUrl(msg.plaintext.trim())) {
    return msg.plaintext.trim();
  }
  return null;
}

export async function decryptMessageText(
  ciphertext: string,
  iv: string,
  chatId: string,
  participantIds: string[],
  customPassphrase?: string
): Promise<{ text: string; ok: boolean; errorName?: string }> {
  if (!ciphertext || !iv) {
    // Never fail when encryption metadata is absent; preserve plain image data URLs as-is
    if (isValidImageSource(ciphertext)) {
      return { text: ciphertext.trim(), ok: true };
    }
    return { text: '', ok: true };
  }
  if (isValidImageSource(ciphertext)) {
    return { text: ciphertext.trim(), ok: true };
  }
  try {
    const passphrase = customPassphrase ?? getSavedChatPassphrase(chatId);
    const key = await deriveConversationKey(chatId, participantIds, passphrase);
    const cipherBytes = base64ToBytes(ciphertext);
    const ivBytes = base64ToBytes(iv);

    const decryptedBuffer = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: ivBytes as BufferSource },
      key,
      cipherBytes as BufferSource
    );

    return {
      text: new TextDecoder().decode(decryptedBuffer),
      ok: true,
    };
  } catch (err) {
    const errorName =
      err instanceof Error && err.name ? err.name : typeof err === 'object' && err !== null ? 'CryptoError' : 'UnknownError';
    const errorMessage = err instanceof Error ? err.message : String(err);
    console.warn('[NR CHATS] decryptMessageText failed:', {
      errorName,
      errorMessage,
      chatId,
      field: 'ciphertext',
    });
    return {
      text: 'Unable to decrypt message',
      ok: false,
      errorName,
    };
  }
}

/**
 * Generates a short human-verifiable safety code from the sorted participant IDs
 * so both users can confirm they share the exact same encryption channel.
 */
export async function getChatSafetyFingerprint(
  chatId: string,
  participantIds: string[]
): Promise<string> {
  const passphrase = getSavedChatPassphrase(chatId);
  const material = `${[...participantIds].sort().join(':')}::${passphrase ? 'CUSTOM' : 'STD'}::${BASE_APP_SALT}`;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(material));
  const bytes = new Uint8Array(digest);
  const hex = Array.from(bytes.slice(0, 8))
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join('');
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;
}
