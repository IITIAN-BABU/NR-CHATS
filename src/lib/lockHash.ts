/**
 * NR CHATS — Client-Side Salted SHA-256 Hash Utility for Per-Chat Locks
 *
 * Uses the native Web Crypto API so raw PINs or passwords are NEVER stored
 * in Firestore, localStorage, or memory beyond the verification moment.
 */

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function hashChatLockSecret(
  secret: string,
  existingSalt?: string
): Promise<{ hash: string; salt: string }> {
  const salt = existingSalt || bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
  const payload = new TextEncoder().encode(`NR_CHAT_LOCK_V1::${salt}::${secret.trim()}`);
  const digest = await crypto.subtle.digest('SHA-256', payload);
  return {
    hash: bytesToHex(new Uint8Array(digest)),
    salt,
  };
}

export async function verifyChatLockSecret(
  candidate: string,
  storedHash: string,
  storedSalt: string
): Promise<boolean> {
  if (!storedHash || !storedSalt || !candidate) return false;
  const { hash } = await hashChatLockSecret(candidate, storedSalt);
  // Constant-time comparison
  if (hash.length !== storedHash.length) return false;
  let diff = 0;
  for (let i = 0; i < hash.length; i++) {
    diff |= hash.charCodeAt(i) ^ storedHash.charCodeAt(i);
  }
  return diff === 0;
}
