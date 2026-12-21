import type { Timestamp } from 'firebase/firestore';

export type ThemeMode = 'light' | 'dark';
export type ViewportMode = 'auto' | 'desktop' | 'mobile';
export type MessageStatus = 'sent' | 'delivered' | 'read';

export interface UserProfile {
  uid: string;
  displayName: string;
  email: string;
  nrNumber: string;
  isBlocked: boolean;
  role: 'user' | 'admin';
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface NumberClaim {
  nrNumber: string;
  ownerUid: string;
  displayName: string;
  claimedAt: Timestamp | null;
}

export interface ChatThread {
  chatId: string;
  participantIds: string[];
  participantNames: Record<string, string>;
  participantNumbers: Record<string, string>;
  lastMessageCiphertext: string;
  lastMessageIv: string;
  lastMessageSenderId: string;
  lastMessageAt: Timestamp | null;
  unreadCounts: Record<string, number>;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface EncryptedMessage {
  id: string;
  chatId: string;
  senderId: string;
  recipientId: string;
  ciphertext: string;
  iv: string;
  status: MessageStatus;
  createdAt: Timestamp | null;
  readAt?: Timestamp | null;
}

export interface DecryptedMessageView extends EncryptedMessage {
  plaintext: string;
  decryptedOk: boolean;
}

export interface DecryptedChatThread extends ChatThread {
  peerUid: string;
  peerName: string;
  peerNumber: string;
  lastMessagePreview: string;
  lastMessageOk: boolean;
  unreadCount: number;
}
