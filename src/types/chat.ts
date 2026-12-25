import type { Timestamp } from 'firebase/firestore';

export type ThemeMode = 'light' | 'dark';
export type ViewportMode = 'auto' | 'desktop' | 'mobile';
export type MessageStatus = 'sent' | 'delivered' | 'read';

export type ReportReason = 'Spam' | 'Harassment' | 'Suspicious/Illegal' | 'Other';
export type ReportStatus = 'open' | 'resolved';
export type UserAccountStatus = 'active' | 'banned' | 'deleted';

export interface ChatLockEntry {
  hash: string;
  salt: string;
  hintType: 'pin' | 'password';
  updatedAt: string;
}

export interface UserProfile {
  uid: string;
  displayName: string;
  email: string;
  nrNumber: string;
  isBlocked: boolean;
  status?: UserAccountStatus;
  isDeleted?: boolean;
  deletedAt?: Timestamp | null;
  role: 'user' | 'admin';
  blockedUsers?: string[];
  lockedChats?: Record<string, ChatLockEntry>;
  notificationEnabled?: boolean;
  mutedChats?: Record<string, boolean>;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface NumberClaim {
  nrNumber: string;
  ownerUid: string;
  displayName: string;
  isReserved?: boolean;
  claimedAt: Timestamp | null;
}

export interface ChatThread {
  chatId: string;
  participantIds: string[];
  participants?: string[];
  participantNames: Record<string, string>;
  participantNumbers: Record<string, string>;
  lastMessageCiphertext: string;
  lastMessageIv: string;
  lastMessage?: string;
  lastSenderId?: string;
  lastMessageSenderId: string;
  lastMessageStatus?: MessageStatus;
  lastMessageAt: Timestamp | null;
  unreadCounts: Record<string, number>;
  blockedBy?: string[];
  hiddenFor?: string[];
  clearedAt?: Record<string, Timestamp | null>;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface EncryptedMessage {
  id: string;
  chatId: string;
  senderId: string;
  fromUid?: string;
  uid?: string;
  recipientId?: string;
  receiverId?: string;
  ciphertext?: string;
  iv?: string;
  type?: 'text' | 'image';
  imageData?: string;
  imageUrl?: string;
  caption?: string;
  text?: string;
  status: MessageStatus;
  createdAt: Timestamp | null;
  deliveredAt?: Timestamp | null;
  readAt?: Timestamp | null;
  clientMsgId?: string;
  deletedFor?: string[];
  isDeletedForEveryone?: boolean;
  deletedAt?: Timestamp | null;
}

export interface AbuseReport {
  id: string;
  reporterUid: string;
  reporterNrNumber: string;
  reportedUid: string;
  reportedNrNumber: string;
  reportedName: string;
  reason: ReportReason;
  note: string;
  status: ReportStatus;
  createdAt: Timestamp | null;
  resolvedAt?: Timestamp | null;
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
  blockedByMe: boolean;
  blockedByPeer: boolean;
  isLocked: boolean;
}
