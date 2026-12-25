import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addDoc,
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  deleteField,
  doc,
  type DocumentData,
  type DocumentReference,
  documentId,
  getDoc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  orderBy,
  query,
  type Query,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
  serverTimestamp,
  setDoc,
  startAfter,
  type UpdateData,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  ArrowLeft,
  Ban,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  CheckSquare,
  ChevronDown,
  Copy,
  Download,
  Eraser,
  Flag,
  Image as ImageIcon,
  KeyRound,
  Lock,
  LockOpen,
  MessageSquarePlus,
  MoreVertical,
  Phone,
  Search,
  Send,
  Settings,
  Shield,
  Square,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import { useBackHandler, useRootExitToast } from '../hooks/useBackNavigation';
import { useIncomingMessageNotifier } from '../hooks/useIncomingMessageNotifier';
import { useWebRTCCall } from '../hooks/useWebRTCCall';
import {
  CALLS_DISABLED_MESSAGE,
  DEFAULT_APP_CONTROLS,
  IMAGE_DISABLED_MESSAGE,
  VIDEO_CALLS_DISABLED_MESSAGE,
  subscribeAppControls,
  type AppControls,
} from '../lib/appControls';
import {
  decryptMessageText,
  getChatId,
  isValidAuthUid,
  isValidImageDataUrl,
  isValidImageSource,
  resolveMessageImageSrc,
  resolvePeerUid,
} from '../lib/crypto';
import {
  compressImage,
  type CompressedImageResult,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_DIMENSION,
  formatBytes,
} from '../lib/imageCompression';
import { auth, db } from '../lib/firebaseConfig';
import { readCachedThreads, writeCachedThreads } from '../lib/chatCache';
import { getFriendlyFirestoreError, handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import {
  formatChatListTime,
  formatDayDivider,
  formatMessageTime,
  formatNrNumber,
  getAvatarTone,
  getInitials,
  isValidTenDigitNumber,
  normalizeNrNumber,
} from '../lib/formatters';
import {
  BASE_DOCUMENT_TITLE,
  getNotificationPermission,
  isNotificationSoundEnabled,
  playIncomingMessageSound,
  readLocalMutedChats,
  readLocalNotificationEnabled,
  requestBrowserNotificationPermission,
  setNotificationSoundEnabled,
  showBrowserNotification,
  unlockAudioContext,
  writeLocalMutedChats,
  writeLocalNotificationEnabled,
} from '../lib/notifications';
import type {
  ChatLockEntry,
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
import type { ChatLockModalMode } from './ChatLockModal';
import { PWAInstallButton } from './PWAInstallButton';
import { TopNotificationBanner } from './TopNotificationBanner';
import { ThemeToggle, ViewportSwitcher } from './ViewportControls';

const ChatLockModal = lazy(() =>
  import('./ChatLockModal').then((m) => ({ default: m.ChatLockModal }))
);
const ChatSecurityModal = lazy(() =>
  import('./ChatSecurityModal').then((m) => ({ default: m.ChatSecurityModal }))
);
const NewChatModal = lazy(() =>
  import('./NewChatModal').then((m) => ({ default: m.NewChatModal }))
);
const ProfileSettingsModal = lazy(() =>
  import('./ProfileSettingsModal').then((m) => ({ default: m.ProfileSettingsModal }))
);
const ReportUserModal = lazy(() =>
  import('./ReportUserModal').then((m) => ({ default: m.ReportUserModal }))
);
const CallOverlay = lazy(() =>
  import('./CallOverlay').then((m) => ({ default: m.CallOverlay }))
);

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

function dedupeMessagesList(items: DecryptedMessageView[]): DecryptedMessageView[] {
  const seenIds = new Set<string>();
  const seenClientIds = new Set<string>();
  const result: DecryptedMessageView[] = [];
  for (const item of items) {
    if (seenIds.has(item.id)) continue;
    if (item.clientMsgId && seenClientIds.has(item.clientMsgId)) continue;
    seenIds.add(item.id);
    if (item.clientMsgId) seenClientIds.add(item.clientMsgId);
    result.push(item);
  }
  return result;
}

function getMessageSenderUid(
  msg: Pick<EncryptedMessage, 'senderId' | 'fromUid' | 'uid'>
): string {
  return msg.senderId || msg.fromUid || msg.uid || '';
}

function canManageMessageDelete(
  msg: Pick<EncryptedMessage, 'senderId' | 'fromUid' | 'uid'>,
  currentUid: string,
  isAdmin: boolean
): boolean {
  return isAdmin || getMessageSenderUid(msg) === currentUid;
}

function buildDeleteForEveryonePayload(
  msg: Pick<EncryptedMessage, 'ciphertext' | 'iv' | 'imageData' | 'imageUrl'>
): UpdateData<DocumentData> {
  const payload: UpdateData<DocumentData> = {
    text: 'This message was deleted',
    isDeletedForEveryone: true,
    deletedAt: serverTimestamp(),
  };
  if (msg.ciphertext !== undefined || msg.iv !== undefined) {
    payload.ciphertext = deleteField();
    payload.iv = deleteField();
  }
  if (msg.imageData !== undefined) {
    payload.imageData = deleteField();
  }
  if (msg.imageUrl !== undefined) {
    payload.imageUrl = deleteField();
  }
  return payload;
}

function getPreviewForMessage(msg: DecryptedMessageView): string {
  if (msg.isDeletedForEveryone) return 'This message was deleted';
  const imgSrc = resolveMessageImageSrc(msg);
  if (msg.type === 'image' || Boolean(imgSrc)) {
    const captionCandidates = [
      msg.decryptedOk && typeof msg.plaintext === 'string' && !isValidImageDataUrl(msg.plaintext)
        ? msg.plaintext.trim()
        : '',
      typeof msg.caption === 'string' ? msg.caption.trim() : '',
      typeof msg.text === 'string' && !isValidImageDataUrl(msg.text) ? msg.text.trim() : '',
    ];
    const caption = captionCandidates.find(Boolean) || '';
    return caption ? `📷 ${caption}` : '📷 Photo';
  }
  if (msg.decryptedOk && msg.plaintext) return msg.plaintext;
  if (typeof msg.text === 'string' && msg.text.length > 0) return msg.text;
  return 'Encrypted message';
}

interface MessageBubbleProps {
  msg: DecryptedMessageView;
  mine: boolean;
  canDelete: boolean;
  showTail?: boolean;
  multiSelectMode: boolean;
  selected: boolean;
  menuOpen: boolean;
  onToggleSelect: (msgId: string) => void;
  onToggleMenu: (msgId: string | null) => void;
  onLongPressStart: (msgId: string) => void;
  onLongPressCancel: () => void;
  onDeleteForMe: (msg: DecryptedMessageView) => void;
  onDeleteForEveryone: (msg: DecryptedMessageView) => void;
  onRequestPermanentDelete: (msg: DecryptedMessageView) => void;
  onStartMultiSelect: (msgId: string) => void;
  onOpenImage: (src: string, caption?: string) => void;
}

const MessageBubble = React.memo<MessageBubbleProps>(
  ({
    msg,
    mine,
    canDelete,
    showTail = true,
    multiSelectMode,
    selected,
    menuOpen,
    onToggleSelect,
    onToggleMenu,
    onLongPressStart,
    onLongPressCancel,
    onDeleteForMe,
    onDeleteForEveryone,
    onRequestPermanentDelete,
    onStartMultiSelect,
    onOpenImage,
  }) => {
    const isDeletedEverywhere = Boolean(msg.isDeletedForEveryone);
    const isPending = msg.id.startsWith('pending_');
    const resolvedImageSrc = !isDeletedEverywhere ? resolveMessageImageSrc(msg) : null;
    const isImageMessage = Boolean(resolvedImageSrc);
    const isUnresolvedImage = !isDeletedEverywhere && !isImageMessage && msg.type === 'image';
    const hasEncryptionMetadata = Boolean(msg.ciphertext && msg.iv);
    const imageCaption = isImageMessage
      ? (msg.decryptedOk &&
        typeof msg.plaintext === 'string' &&
        !isValidImageDataUrl(msg.plaintext) &&
        msg.plaintext.trim().length > 0
          ? msg.plaintext.trim()
          : typeof msg.caption === 'string' && msg.caption.trim().length > 0
          ? msg.caption.trim()
          : typeof msg.text === 'string' &&
            !isValidImageDataUrl(msg.text) &&
            msg.text.trim().length > 0
          ? msg.text.trim()
          : '')
      : '';
    return (
      <div
        onClick={multiSelectMode ? () => onToggleSelect(msg.id) : undefined}
        onTouchStart={!multiSelectMode ? () => onLongPressStart(msg.id) : undefined}
        onTouchEnd={!multiSelectMode ? onLongPressCancel : undefined}
        onTouchMove={!multiSelectMode ? onLongPressCancel : undefined}
        className={`group relative flex items-center gap-2 ${
          mine ? 'justify-end' : 'justify-start'
        } ${showTail ? 'mt-2' : 'mt-0.5'} ${
          multiSelectMode ? 'cursor-pointer select-none rounded-lg px-1 py-0.5 hover:bg-black/5 dark:hover:bg-white/5' : ''
        } ${selected ? 'bg-emerald-500/12 dark:bg-emerald-400/15' : ''}`}
      >
        {multiSelectMode && !mine && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleSelect(msg.id);
            }}
            aria-label={selected ? 'Deselect message' : 'Select message'}
            className="shrink-0 text-emerald-600 dark:text-emerald-400"
          >
            {selected ? <CheckSquare className="h-4 w-4" /> : <Square className="h-4 w-4 text-slate-400" />}
          </button>
        )}

        <div
          className={`relative min-w-0 max-w-[84%] sm:max-w-[68%] px-3 py-1.5 shadow-[0_1px_1px_rgba(15,23,42,0.08)] ${
            mine
              ? `bg-[#d9fdd3] dark:bg-[#005c4b] text-slate-900 dark:text-slate-100 rounded-xl ${
                  showTail ? 'rounded-tr-none' : ''
                }`
              : `bg-white dark:bg-[#202c33] text-slate-900 dark:text-slate-100 rounded-xl border border-slate-200/40 dark:border-slate-700/30 ${
                  showTail ? 'rounded-tl-none' : ''
                }`
          }`}
        >
          {showTail &&
            (mine ? (
              <svg
                aria-hidden="true"
                viewBox="0 0 8 13"
                className="pointer-events-none absolute -right-[7px] top-0 h-[13px] w-[8px] text-[#d9fdd3] dark:text-[#005c4b]"
                fill="currentColor"
              >
                <path d="M5.188 1H0v11.193l6.467-8.625C7.526 2.156 6.958 1 5.188 1z" />
              </svg>
            ) : (
              <svg
                aria-hidden="true"
                viewBox="0 0 8 13"
                className="pointer-events-none absolute -left-[7px] top-0 h-[13px] w-[8px] text-white dark:text-[#202c33]"
                fill="currentColor"
              >
                <path d="M1.533 3.568L8 12.193V1H2.812C1.042 1 .474 2.156 1.533 3.568z" />
              </svg>
            ))}

          {!multiSelectMode && !isPending && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleMenu(menuOpen ? null : msg.id);
              }}
              aria-label="Message options"
              className={`absolute top-1 ${
                mine ? 'left-1' : 'right-1'
              } z-10 inline-flex h-5 w-5 items-center justify-center rounded-full bg-black/5 dark:bg-white/10 text-slate-600 dark:text-slate-200 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity ${
                menuOpen ? 'opacity-100' : ''
              }`}
            >
              <ChevronDown className="h-3.5 w-3.5" />
            </button>
          )}

          {menuOpen && !multiSelectMode && (
            <div
              onClick={(e) => e.stopPropagation()}
              className={`absolute top-7 z-30 w-48 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg py-1 text-xs font-medium ${
                mine ? 'right-0' : 'left-0'
              }`}
            >
              <button
                type="button"
                onClick={() => onStartMultiSelect(msg.id)}
                className="w-full px-3.5 py-2 flex items-center gap-2 text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <CheckSquare className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Select Messages</span>
              </button>
              <button
                type="button"
                onClick={() => onDeleteForMe(msg)}
                className="w-full px-3.5 py-2 flex items-center gap-2 text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Eraser className="h-3.5 w-3.5 text-slate-500" />
                <span>Delete for Me</span>
              </button>
              {canDelete && !isDeletedEverywhere && (
                <button
                  type="button"
                  onClick={() => onDeleteForEveryone(msg)}
                  className="w-full px-3.5 py-2 flex items-center gap-2 text-left text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40"
                >
                  <Ban className="h-3.5 w-3.5" />
                  <span>Delete for Everyone</span>
                </button>
              )}
              {canDelete && (
                <button
                  type="button"
                  onClick={() => onRequestPermanentDelete(msg)}
                  className="w-full px-3.5 py-2 flex items-center gap-2 text-left text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Permanent Delete</span>
                </button>
              )}
            </div>
          )}

          <div className="text-[14.5px] leading-[1.4] whitespace-pre-wrap break-words pr-1">
            {isDeletedEverywhere ? (
              <span className="italic text-slate-500 dark:text-slate-300/80 inline-flex items-center gap-1.5 text-[13.5px]">
                <Ban className="h-3.5 w-3.5 shrink-0" />
                <span>This message was deleted</span>
              </span>
            ) : isImageMessage && resolvedImageSrc ? (
              <div className="space-y-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={(e) => {
                    if (multiSelectMode) return;
                    e.stopPropagation();
                    onOpenImage(resolvedImageSrc, imageCaption || undefined);
                  }}
                  aria-label={imageCaption ? `View image: ${imageCaption}` : 'View image fullscreen'}
                  className="block overflow-hidden rounded-lg bg-black/5 dark:bg-white/5 focus:outline-none focus:ring-2 focus:ring-emerald-500/60"
                >
                  <img
                    src={resolvedImageSrc}
                    alt={imageCaption || 'Shared photo'}
                    loading="lazy"
                    decoding="async"
                    className="block max-h-72 w-full max-w-[260px] object-cover rounded-lg cursor-zoom-in transition-transform hover:scale-[1.01]"
                  />
                </button>
                {imageCaption && <span className="block break-words">{imageCaption}</span>}
              </div>
            ) : isUnresolvedImage && !(hasEncryptionMetadata && !msg.decryptedOk) ? (
              <span className="italic text-slate-500 dark:text-slate-300/80 inline-flex items-center gap-1.5 text-[13.5px]">
                <ImageIcon className="h-3.5 w-3.5 shrink-0" />
                <span>{msg.caption || 'Photo unavailable'}</span>
              </span>
            ) : !msg.decryptedOk && hasEncryptionMetadata ? (
              <span className="italic opacity-85 inline-flex items-center gap-1.5">
                <Lock className="h-3.5 w-3.5 shrink-0" />
                <span>{msg.plaintext || 'Unable to decrypt message'}</span>
              </span>
            ) : (
              <span>{msg.plaintext}</span>
            )}
            <span
              className={`inline-flex items-center justify-end gap-1 ${
                isImageMessage && !imageCaption ? 'w-full mt-1' : 'float-right ml-2.5 mt-1.5 -mb-0.5'
              } text-[10.5px] leading-none tabular-nums select-none ${
                mine ? 'text-slate-600/85 dark:text-slate-300/80' : 'text-slate-500/85 dark:text-slate-400'
              }`}
            >
              <span>{formatMessageTime(msg.createdAt) || 'Sending'}</span>
              {mine && !isDeletedEverywhere &&
                (msg.status === 'read' ? (
                  <span title="Read" className="inline-flex">
                    <CheckCheck className="h-3.5 w-3.5 text-[#53bdeb]" aria-label="Read" />
                  </span>
                ) : msg.status === 'delivered' ? (
                  <span title="Delivered" className="inline-flex">
                    <CheckCheck
                      className="h-3.5 w-3.5 text-slate-500/90 dark:text-slate-300/75"
                      aria-label="Delivered"
                    />
                  </span>
                ) : (
                  <span title="Sent" className="inline-flex">
                    <Check
                      className="h-3.5 w-3.5 text-slate-500/80 dark:text-slate-300/70"
                      aria-label="Sent"
                    />
                  </span>
                ))}
            </span>
          </div>
        </div>

        {multiSelectMode && mine && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleSelect(msg.id);
            }}
            aria-label={selected ? 'Deselect message' : 'Select message'}
            className="shrink-0 text-emerald-600 dark:text-emerald-400"
          >
            {selected ? <CheckSquare className="h-4 w-4" /> : <Square className="h-4 w-4 text-slate-400" />}
          </button>
        )}
      </div>
    );
  }
);
MessageBubble.displayName = 'MessageBubble';

interface ChatListRowProps {
  thread: DecryptedChatThread;
  currentUid: string;
  active: boolean;
  muted: boolean;
  rowMenuOpen: boolean;
  onOpen: (thread: DecryptedChatThread) => void;
  onToggleMenu: (chatId: string | null) => void;
  onToggleMute: (thread: DecryptedChatThread) => void;
  onOpenLockModal: (mode: ChatLockModalMode, thread: DecryptedChatThread) => void;
  onLongPressStart: (chatId: string) => void;
  onLongPressCancel: () => void;
}

const ChatListRow = React.memo<ChatListRowProps>(
  ({
    thread,
    currentUid,
    active,
    muted,
    rowMenuOpen,
    onOpen,
    onToggleMenu,
    onToggleMute,
    onOpenLockModal,
    onLongPressStart,
    onLongPressCancel,
  }) => {
    const lastSentByMe = Boolean(
      thread.lastMessageSenderId && thread.lastMessageSenderId === currentUid
    );
    const hasPreview = Boolean(thread.lastMessagePreview && thread.lastMessagePreview !== 'No messages yet');
    const unread = Number(thread.unreadCounts?.[currentUid] || 0);
    const unreadLabel = unread > 99 ? '99+' : String(unread);
    return (
      <div
        className={`relative group ${
          active
            ? 'bg-emerald-50/90 dark:bg-emerald-950/40'
            : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
        } transition-colors`}
        onTouchStart={() => onLongPressStart(thread.chatId)}
        onTouchEnd={onLongPressCancel}
        onTouchMove={onLongPressCancel}
      >
        <button
          type="button"
          onClick={() => onOpen(thread)}
          className="w-full pl-3.5 pr-10 py-3 flex items-center gap-3 text-left"
        >
          <div
            className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-sm font-bold shadow-2xs ${getAvatarTone(
              thread.peerUid
            )}`}
          >
            {getInitials(thread.peerName)}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-baseline justify-between gap-2">
              <span
                className={`text-[14.5px] ${
                  unread > 0 ? 'font-bold' : 'font-semibold'
                } text-slate-900 dark:text-white truncate flex items-center gap-1.5`}
              >
                <span className="truncate">{thread.peerName}</span>
                {muted && (
                  <BellOff
                    className="h-3.5 w-3.5 text-slate-400 dark:text-slate-500 shrink-0"
                    aria-label="Muted chat"
                  />
                )}
                {thread.isLocked && (
                  <Lock
                    className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0"
                    aria-label="Locked chat"
                  />
                )}
              </span>
              <span
                className={`text-[11px] shrink-0 tabular-nums ${
                  unread > 0
                    ? 'font-semibold text-emerald-600 dark:text-emerald-400'
                    : 'text-slate-400 dark:text-slate-500'
                }`}
              >
                {formatChatListTime(thread.updatedAt ?? thread.lastMessageAt)}
              </span>
            </div>
            {thread.peerNumber && (
              <p
                className={`text-[11px] font-mono tracking-tight truncate ${
                  unread > 0
                    ? 'font-semibold text-slate-700 dark:text-slate-200'
                    : 'text-slate-400 dark:text-slate-500'
                }`}
              >
                {formatNrNumber(thread.peerNumber)}
              </p>
            )}
            <div className="mt-0.5 flex items-center justify-between gap-2">
              <p
                className={`text-[13px] truncate flex items-center gap-1 ${
                  unread > 0 && !thread.isLocked
                    ? 'font-semibold text-slate-800 dark:text-slate-100'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {thread.isLocked ? (
                  <span className="italic">Locked chat</span>
                ) : thread.blockedByMe ? (
                  <span className="text-rose-600 dark:text-rose-400">Blocked</span>
                ) : (
                  <>
                    {lastSentByMe && hasPreview &&
                      (thread.lastMessageStatus === 'read' ? (
                        <CheckCheck
                          className="h-3.5 w-3.5 text-[#53bdeb] shrink-0"
                          aria-label="Read"
                        />
                      ) : thread.lastMessageStatus === 'delivered' ? (
                        <CheckCheck
                          className="h-3.5 w-3.5 text-slate-400 dark:text-slate-500 shrink-0"
                          aria-label="Delivered"
                        />
                      ) : (
                        <Check
                          className="h-3.5 w-3.5 text-slate-400 dark:text-slate-500 shrink-0"
                          aria-label="Sent"
                        />
                      ))}
                    {!thread.lastMessageOk && <Lock className="h-3 w-3 shrink-0" />}
                    <span className="truncate">{thread.lastMessagePreview}</span>
                  </>
                )}
              </p>
              {unread > 0 && (
                <span
                  aria-label={`${unread} unread message${unread === 1 ? '' : 's'}`}
                  className="inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-emerald-600 px-1.5 text-[11px] font-bold text-white tabular-nums shrink-0"
                >
                  {unreadLabel}
                </span>
              )}
            </div>
          </div>
        </button>

      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onToggleMenu(rowMenuOpen ? null : thread.chatId);
        }}
        aria-label={`Options for ${thread.peerName}`}
        className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-200/80 hover:text-slate-700 dark:hover:bg-slate-700 dark:hover:text-slate-200 transition-colors"
      >
        <MoreVertical className="h-4 w-4" />
      </button>

      {rowMenuOpen && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute right-3 top-12 z-30 w-48 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg py-1 text-xs font-medium"
        >
          <button
            type="button"
            onClick={() => onToggleMute(thread)}
            className="w-full px-3.5 py-2 flex items-center gap-2 text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            {muted ? (
              <Bell className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <BellOff className="h-3.5 w-3.5 text-slate-500" />
            )}
            <span>{muted ? 'Unmute Chat' : 'Mute Chat'}</span>
          </button>
          {!thread.isLocked ? (
            <button
              type="button"
              onClick={() => onOpenLockModal('set', thread)}
              className="w-full px-3.5 py-2 flex items-center gap-2 text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Lock className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>Lock Chat</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => onOpenLockModal('change', thread)}
                className="w-full px-3.5 py-2 flex items-center gap-2 text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <KeyRound className="h-3.5 w-3.5" />
                <span>Change PIN / Password</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenLockModal('remove', thread)}
                className="w-full px-3.5 py-2 flex items-center gap-2 text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <LockOpen className="h-3.5 w-3.5" />
                <span>Unlock / Remove Lock</span>
              </button>
            </>
          )}
        </div>
      )}
      </div>
    );
  }
);
ChatListRow.displayName = 'ChatListRow';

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
  const [threadsError, setThreadsError] = useState<{ code: string; message: string } | null>(null);
  const [usingCachedThreads, setUsingCachedThreads] = useState(false);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [pendingThread, setPendingThread] = useState<DecryptedChatThread | null>(null);
  const [messages, setMessages] = useState<DecryptedMessageView[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [emptyNrInput, setEmptyNrInput] = useState('');
  const [searchLookupBusy, setSearchLookupBusy] = useState(false);
  const [searchLookupError, setSearchLookupError] = useState<string | null>(null);
  const [draftText, setDraftText] = useState('');
  const [sendingCount, setSendingCount] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [copiedOwn, setCopiedOwn] = useState(false);
  const [peerStatusByChatId, setPeerStatusByChatId] = useState<
    Record<
      string,
      | { status: 'active' }
      | { status: 'deleted'; reason: string }
      | { status: 'replaced'; newPeer: NumberClaim }
    >
  >({});

  // Modals & Menus
  const [showNewChat, setShowNewChat] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showSecurity, setShowSecurity] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const [showHeaderMenu, setShowHeaderMenu] = useState(false);
  const [rowMenuChatId, setRowMenuChatId] = useState<string | null>(null);
  const [msgMenuId, setMsgMenuId] = useState<string | null>(null);
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [selectedMsgIds, setSelectedMsgIds] = useState<Set<string>>(() => new Set());
  const [msgActionBusy, setMsgActionBusy] = useState(false);
  const [bulkDeleteProgress, setBulkDeleteProgress] = useState<string | null>(null);
  const [deleteAllStep, setDeleteAllStep] = useState<'choose' | 'confirm'>('choose');
  const [deleteAllScope, setDeleteAllScope] = useState<'me' | 'everyone' | null>(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleteConfirmChecked, setDeleteConfirmChecked] = useState(false);
  const [messagesSyncNonce, setMessagesSyncNonce] = useState(0);
  const [pendingImage, setPendingImage] = useState<CompressedImageResult | null>(null);
  const [imageCompressing, setImageCompressing] = useState(false);
  const [appControls, setAppControls] = useState<AppControls>(() => ({ ...DEFAULT_APP_CONTROLS }));
  const imagesEnabled = appControls.imagesEnabled;
  const [lightboxImage, setLightboxImage] = useState<{ src: string; caption?: string } | null>(null);
  const [permDeleteTarget, setPermDeleteTarget] = useState<
    | { mode: 'single'; msg: DecryptedMessageView }
    | { mode: 'batch' }
    | { mode: 'delete-all-flow' }
    | null
  >(null);
  const [cryptoRevision, setCryptoRevision] = useState(0);

  // Per-chat lock session state
  const [unlockedChatIds, setUnlockedChatIds] = useState<Set<string>>(() => new Set());
  const [lockModalState, setLockModalState] = useState<{
    mode: ChatLockModalMode;
    thread: DecryptedChatThread;
    openAfterUnlock?: boolean;
  } | null>(null);

  const shellRef = useRef<HTMLDivElement | null>(null);
  const feedRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const headerMenuRef = useRef<HTMLDivElement | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const msgLongPressTimerRef = useRef<number | null>(null);
  const sendChainRef = useRef<Promise<void>>(Promise.resolve());
  const prevChatIdForScrollRef = useRef<string | null>(null);
  const prevMsgCountRef = useRef<number>(0);
  const isNearBottomRef = useRef<boolean>(true);
  const forceNextScrollRef = useRef<boolean>(false);
  const receiptAttemptedRef = useRef<Map<string, { delivered?: boolean; read?: boolean }>>(
    new Map()
  );
  const pendingMessagesRef = useRef<
    Map<string, { chatId: string; view: DecryptedMessageView; localOrderMs: number }>
  >(new Map());
  const tempToRealIdRef = useRef<Map<string, string>>(new Map());
  const notifiedMsgIdsRef = useRef<Set<string>>(new Set());
  const activeThreadRef = useRef<DecryptedChatThread | null>(null);
  const peerProfileCacheRef = useRef<
    Map<string, { displayName: string; nrNumber: string; checkedAt: number }>
  >(new Map());
  const usersReadDeniedRef = useRef<boolean>(false);
  const clearedAtByChatRef = useRef<Map<string, number>>(new Map());

  // Track whether this browser tab / PWA window is currently visible
  const [isTabActive, setIsTabActive] = useState<boolean>(() =>
    typeof document === 'undefined' ? true : document.visibilityState === 'visible'
  );

  useEffect(() => {
    const handleVisibilityChange = () => {
      setIsTabActive(document.visibilityState === 'visible');
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, []);

  const lockedChatsMap = profile.lockedChats ?? {};
  const blockedUsersList = profile.blockedUsers ?? [];

  // Notification preferences (persisted immediately in localStorage + safely synced to Firestore)
  const [notificationEnabled, setNotificationEnabled] = useState<boolean>(() => {
    if (typeof profile.notificationEnabled === 'boolean') return profile.notificationEnabled;
    return readLocalNotificationEnabled(profile.uid);
  });
  const [notificationNotice, setNotificationNotice] = useState<string | null>(null);
  const [notifPermission, setNotifPermission] = useState<NotificationPermission | 'unsupported'>(
    () => getNotificationPermission()
  );
  const [notifPromptDismissed, setNotifPromptDismissed] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => isNotificationSoundEnabled());
  const [mutedChats, setMutedChats] = useState<Record<string, boolean>>(() => {
    const local = readLocalMutedChats(profile.uid);
    return profile.mutedChats ? { ...local, ...profile.mutedChats } : local;
  });
  const mutedChatsRefForMsg = useRef<Record<string, boolean>>(mutedChats);
  const notificationEnabledRefForMsg = useRef<boolean>(notificationEnabled);
  mutedChatsRefForMsg.current = mutedChats;
  notificationEnabledRefForMsg.current = notificationEnabled;

  // Sync from remote profile snapshot when fields are explicitly present
  useEffect(() => {
    if (typeof profile.notificationEnabled === 'boolean') {
      setNotificationEnabled(profile.notificationEnabled);
      writeLocalNotificationEnabled(profile.uid, profile.notificationEnabled);
    }
  }, [profile.uid, profile.notificationEnabled]);

  useEffect(() => {
    if (profile.mutedChats && typeof profile.mutedChats === 'object') {
      setMutedChats(profile.mutedChats);
      writeLocalMutedChats(profile.uid, profile.mutedChats);
    }
  }, [profile.uid, profile.mutedChats]);

  // Refs so active-chat and mute state stay fresh inside callbacks/listeners
  const mutedChatsRef = useRef(mutedChats);
  const activeChatIdRef = useRef(activeChatId);
  mutedChatsRef.current = mutedChats;
  activeChatIdRef.current = activeChatId;

  const handleToggleNotifications = useCallback(
    async (nextEnabled: boolean) => {
      setNotificationEnabled(nextEnabled);
      writeLocalNotificationEnabled(profile.uid, nextEnabled);
      setNotificationNotice(null);

      if (nextEnabled) {
        const perm = getNotificationPermission();
        if (perm === 'unsupported') {
          setNotificationNotice(
            'This browser does not support desktop pop-up notifications. In-app sound and tab badges remain enabled.'
          );
        } else if (perm !== 'granted') {
          const result = await requestBrowserNotificationPermission();
          setNotifPermission(result);
          if (result === 'denied') {
            setNotificationNotice(
              'Notifications are blocked by your browser. Click the site info/lock icon in your address bar, set Notifications to Allow, and refresh the page.'
            );
          }
        }
      }

      // Sync to users/{uid}.notificationEnabled without breaking older published rules
      try {
        await updateDoc(doc(db, 'users', profile.uid), {
          notificationEnabled: nextEnabled,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        console.warn('Notification preference saved locally (Firestore sync skipped):', err);
      }
    },
    [profile.uid]
  );

  const handleToggleMuteChat = useCallback(
    async (thread: DecryptedChatThread) => {
      setShowHeaderMenu(false);
      setRowMenuChatId(null);
      const nextMuted = !mutedChatsRef.current[thread.chatId];
      const nextMap: Record<string, boolean> = { ...mutedChatsRef.current };
      if (nextMuted) {
        nextMap[thread.chatId] = true;
      } else {
        delete nextMap[thread.chatId];
      }

      setMutedChats(nextMap);
      writeLocalMutedChats(profile.uid, nextMap);

      try {
        await updateDoc(doc(db, 'users', profile.uid), {
          mutedChats: nextMap,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        console.warn('Mute preference saved locally (Firestore sync skipped):', err);
      }
    },
    [profile.uid]
  );

  // Sync document.title unread counter when global notifications are ON
  useEffect(() => {
    if (!notificationEnabled) {
      document.title = BASE_DOCUMENT_TITLE;
      return;
    }
    const totalUnread = threads.reduce((sum, t) => sum + (t.unreadCount || 0), 0);
    document.title = totalUnread > 0 ? `(${totalUnread}) ${BASE_DOCUMENT_TITLE}` : BASE_DOCUMENT_TITLE;
  }, [notificationEnabled, threads]);

  useEffect(() => {
    return () => {
      document.title = BASE_DOCUMENT_TITLE;
    };
  }, []);

  const showToast = useCallback((text: string) => {
    setToast(text);
    window.setTimeout(() => {
      setToast((prev) => (prev === text ? null : prev));
    }, 2200);
  }, []);

  const exitMultiSelect = useCallback(() => {
    setMultiSelectMode(false);
    setSelectedMsgIds(new Set());
  }, []);

  // Register root exit guard ("Press back again to exit") & active chat back handlers
  useRootExitToast(showToast, true);
  useBackHandler('chat-lightbox', Boolean(lightboxImage), () => setLightboxImage(null));
  useBackHandler('chat-perm-delete', Boolean(permDeleteTarget), () => {
    if (!msgActionBusy) setPermDeleteTarget(null);
  });
  useBackHandler('chat-multiselect', multiSelectMode, exitMultiSelect);
  const { requestBack: requestChatBack } = useBackHandler(
    'active-chat',
    Boolean(activeChatId),
    () => setActiveChatId(null),
    activeChatId
  );

  // Reset per-thread message menus and selection whenever switching conversations
  useEffect(() => {
    setMsgMenuId(null);
    setMultiSelectMode(false);
    setSelectedMsgIds(new Set());
    setPermDeleteTarget(null);
  }, [activeChatId]);

  // Isolated WebRTC voice/video calling scoped to 10-digit NR Virtual IDs
  const webrtcCall = useWebRTCCall({
    currentUid: profile.uid,
    currentName: profile.displayName,
    currentNrId: profile.nrNumber,
    callsEnabled: appControls.callsEnabled,
    videoCallsEnabled: appControls.videoCallsEnabled,
    onNotice: showToast,
  });

  // Close open dropdown menus when clicking outside
  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (headerMenuRef.current && !headerMenuRef.current.contains(e.target as Node)) {
        setShowHeaderMenu(false);
      }
      setRowMenuChatId(null);
      setMsgMenuId(null);
    };
    document.addEventListener('click', onDocClick);
    return () => document.removeEventListener('click', onDocClick);
  }, []);

  // Real-time chat list listeners: query BOTH participantIds AND participants in parallel,
  // merge & deduplicate by chatId, and sort client-side with zero composite index required.
  useEffect(() => {
    const uid = auth.currentUser?.uid;
    if (!uid) {
      setThreadsLoading(false);
      return;
    }

    let cancelled = false;
    let emitSeq = 0;
    const cachedFallback = readCachedThreads(uid);
    if (cachedFallback.length > 0) {
      setThreads(cachedFallback);
      setUsingCachedThreads(true);
      setThreadsLoading(false);
    }
    const MAX_MEMORY_CACHE = 200;

    type ChatField = 'participantIds' | 'participants';
    const docsByQuery: Record<ChatField, Map<string, Partial<ChatThread>>> = {
      participantIds: new Map(),
      participants: new Map(),
    };
    const querySettled: Record<ChatField, boolean> = {
      participantIds: false,
      participants: false,
    };
    const queryErrors: Record<ChatField, { code: string; message: string } | null> = {
      participantIds: null,
      participants: null,
    };
    const refreshedToken: Record<ChatField, boolean> = {
      participantIds: false,
      participants: false,
    };
    const unsubs: Record<ChatField, (() => void) | null> = {
      participantIds: null,
      participants: null,
    };
    const decryptedPreviewCache = new Map<string, { text: string; ok: boolean; cipher: string }>();

    const boundMapSize = <K, V>(map: Map<K, V>, max: number) => {
      while (map.size > max) {
        const oldestKey = map.keys().next().value;
        if (oldestKey === undefined) break;
        map.delete(oldestKey);
      }
    };

    const getMillisSafe = (ts?: { toMillis?: () => number } | null): number =>
      typeof ts?.toMillis === 'function' ? ts.toMillis() : 0;

    const PEER_CACHE_TTL_MS = 60_000;

    const getFallbackName = (fallbackName: string, cleanNr: string): string =>
      (
        fallbackName ||
        (isValidTenDigitNumber(cleanNr) ? formatNrNumber(cleanNr) : 'NR User')
      ).trim();

    const resolveLivePeerProfile = async (
      peerUid: string,
      fallbackName: string,
      fallbackNumber: string
    ): Promise<{ displayName: string; nrNumber: string }> => {
      const now = Date.now();
      const cleanFallbackNr = normalizeNrNumber(fallbackNumber);
      const cached = peerProfileCacheRef.current.get(peerUid);
      if (cached && now - cached.checkedAt < PEER_CACHE_TTL_MS) {
        return {
          displayName: cached.displayName || fallbackName,
          nrNumber: cached.nrNumber || cleanFallbackNr,
        };
      }

      // Enrich display name & 10-digit NR ID from users/{peerUid} (never hides the row on miss/delay)
      if (!usersReadDeniedRef.current || isAdmin) {
        try {
          const userSnap = await getDoc(doc(db, 'users', peerUid));
          if (userSnap.exists()) {
            const userData = userSnap.data() as {
              displayName?: string;
              name?: string;
              nrNumber?: string;
            };
            const resolvedNr = normalizeNrNumber(userData.nrNumber || cleanFallbackNr);
            const resolvedName = (
              userData.displayName ||
              userData.name ||
              getFallbackName(fallbackName, resolvedNr)
            ).trim();
            peerProfileCacheRef.current.set(peerUid, {
              displayName: resolvedName,
              nrNumber: resolvedNr,
              checkedAt: now,
            });
            boundMapSize(peerProfileCacheRef.current, MAX_MEMORY_CACHE);
            return { displayName: resolvedName, nrNumber: resolvedNr };
          }
          // Briefly missing during sync delay: keep row visible using fallback NR ID / name
          return {
            displayName: getFallbackName(fallbackName, cleanFallbackNr),
            nrNumber: cleanFallbackNr,
          };
        } catch (err) {
          const code = String((err as { code?: string })?.code ?? '').toLowerCase();
          if (code.includes('permission-denied')) {
            usersReadDeniedRef.current = true;
          } else {
            return {
              displayName: getFallbackName(fallbackName, cleanFallbackNr),
              nrNumber: cleanFallbackNr,
            };
          }
        }
      }

      // Fallback enrichment for normal users when users/{peerUid} is private: read numbers/{nrNumber}
      if (isValidTenDigitNumber(cleanFallbackNr)) {
        try {
          const numSnap = await getDoc(doc(db, 'numbers', cleanFallbackNr));
          if (numSnap.exists()) {
            const numData = numSnap.data() as NumberClaim;
            if (!numData.isReserved && numData.ownerUid === peerUid) {
              const resolvedName = (
                numData.displayName ||
                fallbackName ||
                formatNrNumber(cleanFallbackNr)
              ).trim();
              peerProfileCacheRef.current.set(peerUid, {
                displayName: resolvedName,
                nrNumber: cleanFallbackNr,
                checkedAt: now,
              });
              boundMapSize(peerProfileCacheRef.current, MAX_MEMORY_CACHE);
              return { displayName: resolvedName, nrNumber: cleanFallbackNr };
            }
          }
        } catch {
          // Never hide or fail chat rows on lookup delays
        }
      }

      return {
        displayName: getFallbackName(fallbackName, cleanFallbackNr),
        nrNumber: cleanFallbackNr,
      };
    };

    const computeNextError = (mergedCount: number): { code: string; message: string } | null => {
      if (queryErrors.participantIds) {
        return queryErrors.participantIds;
      }
      if (
        mergedCount === 0 &&
        querySettled.participantIds &&
        querySettled.participants &&
        queryErrors.participants &&
        !queryErrors.participants.code.toLowerCase().includes('permission-denied')
      ) {
        return queryErrors.participants;
      }
      return null;
    };

    const buildMergedThreads = (): {
      list: DecryptedChatThread[];
      rawByChatId: Map<string, Partial<ChatThread>>;
    } => {
      // Step 1: Merge raw docs from both queries by Firestore document ID
      const combinedDocs = new Map<string, Partial<ChatThread>>();
      for (const [docId, data] of docsByQuery.participants.entries()) {
        combinedDocs.set(docId, data);
      }
      for (const [docId, data] of docsByQuery.participantIds.entries()) {
        const existing = combinedDocs.get(docId);
        if (!existing) {
          combinedDocs.set(docId, data);
        } else {
          const existingTime =
            getMillisSafe(existing.updatedAt) || getMillisSafe(existing.lastMessageAt);
          const nextTime =
            getMillisSafe(data.updatedAt) || getMillisSafe(data.lastMessageAt);
          combinedDocs.set(
            docId,
            nextTime >= existingTime ? { ...existing, ...data } : { ...data, ...existing }
          );
        }
      }

      // Step 2: Map synchronously without blocking on profile lookups or hiding on hiddenFor/lastMessage
      const dedupedMap = new Map<
        string,
        { isCanonicalDoc: boolean; thread: DecryptedChatThread; raw: Partial<ChatThread> }
      >();

      for (const [docId, raw] of combinedDocs.entries()) {
        try {
          const hasUidInParticipantIds =
            Array.isArray(raw.participantIds) && raw.participantIds.includes(uid);
          const hasUidInLegacyParticipants =
            Array.isArray((raw as { participants?: unknown }).participants) &&
            ((raw as { participants: unknown[] }).participants).includes(uid);
          if (!hasUidInParticipantIds && !hasUidInLegacyParticipants) {
            continue;
          }

          const rawPeerUid = Array.isArray(raw.participantIds)
            ? raw.participantIds.find((id) => id !== uid)
            : Array.isArray((raw as { participants?: unknown }).participants)
            ? ((raw as { participants: string[] }).participants).find((id) => id !== uid)
            : undefined;
          const peerUid =
            (rawPeerUid && isValidAuthUid(rawPeerUid) ? rawPeerUid : null) ||
            resolvePeerUid(uid, raw as ChatThread, docId);
          if (!peerUid) {
            console.warn('[NR CHATS] Skipping thread without a valid peer Auth UID:', docId, raw);
            continue;
          }

          const sortedIds = [uid, peerUid].sort();
          const resolvedChatId = getChatId(uid, peerUid);
          const cachedPeer = peerProfileCacheRef.current.get(peerUid);
          const fallbackName = raw.participantNames?.[peerUid] || '';
          const fallbackNumber = raw.participantNumbers?.[peerUid] || '';
          const peerNumber = cachedPeer?.nrNumber || fallbackNumber;
          const cleanPeerNr = normalizeNrNumber(peerNumber);
          const peerName =
            cachedPeer?.displayName || getFallbackName(fallbackName, cleanPeerNr);
          const isLocked = Boolean(lockedChatsMap[resolvedChatId]);
          const blockedBy = Array.isArray(raw.blockedBy) ? raw.blockedBy : [];
          const blockedByMe = blockedBy.includes(uid) || blockedUsersList.includes(peerUid);
          const blockedByPeer = blockedBy.includes(peerUid);

          const cachedDecrypt = raw.lastMessageCiphertext
            ? decryptedPreviewCache.get(resolvedChatId)
            : undefined;
          const previewText = isLocked
            ? 'Locked chat'
            : raw.lastMessage
            ? raw.lastMessage
            : cachedDecrypt && cachedDecrypt.cipher === raw.lastMessageCiphertext
            ? cachedDecrypt.text
            : raw.lastMessageCiphertext
            ? 'Encrypted message'
            : 'Tap to view chat';
          const previewOk = isLocked
            ? true
            : raw.lastMessage
            ? true
            : cachedDecrypt && cachedDecrypt.cipher === raw.lastMessageCiphertext
            ? cachedDecrypt.ok
            : true;

          const clearedMs = getMillisSafe(raw.clearedAt?.[uid]);
          if (clearedMs > 0) {
            clearedAtByChatRef.current.set(resolvedChatId, clearedMs);
          } else {
            clearedAtByChatRef.current.delete(resolvedChatId);
          }

          const mappedThread: DecryptedChatThread = {
            ...(raw as ChatThread),
            chatId: resolvedChatId,
            participantIds: sortedIds,
            peerUid,
            peerName,
            peerNumber,
            lastMessageSenderId: raw.lastSenderId || raw.lastMessageSenderId || '',
            lastMessagePreview: previewText,
            lastMessageOk: previewOk,
            unreadCount: Number(raw.unreadCounts?.[uid] ?? 0),
            blockedByMe,
            blockedByPeer,
            isLocked,
          };

          const isCanonicalDoc = docId === resolvedChatId;
          const existing = dedupedMap.get(resolvedChatId);
          if (!existing) {
            dedupedMap.set(resolvedChatId, { isCanonicalDoc, thread: mappedThread, raw });
          } else {
            const existingTime =
              getMillisSafe(existing.thread.updatedAt) ||
              getMillisSafe(existing.thread.lastMessageAt);
            const nextTime =
              getMillisSafe(mappedThread.updatedAt) ||
              getMillisSafe(mappedThread.lastMessageAt);
            if (
              (isCanonicalDoc && !existing.isCanonicalDoc) ||
              (isCanonicalDoc === existing.isCanonicalDoc && nextTime > existingTime)
            ) {
              dedupedMap.set(resolvedChatId, {
                isCanonicalDoc,
                thread: {
                  ...existing.thread,
                  ...mappedThread,
                  lastMessagePreview: raw.lastMessage
                    ? mappedThread.lastMessagePreview
                    : existing.thread.lastMessage
                    ? existing.thread.lastMessagePreview
                    : mappedThread.lastMessagePreview,
                  peerName:
                    mappedThread.peerName !== 'NR User'
                      ? mappedThread.peerName
                      : existing.thread.peerName,
                  peerNumber: mappedThread.peerNumber || existing.thread.peerNumber,
                },
                raw: { ...existing.raw, ...raw },
              });
            }
          }
        } catch (rowErr) {
          console.warn('[NR CHATS] Fallback render for chat row:', docId, rowErr);
          const hasUidInParticipantIds =
            Array.isArray(raw.participantIds) && raw.participantIds.includes(uid);
          const hasUidInLegacyParticipants =
            Array.isArray((raw as { participants?: unknown }).participants) &&
            ((raw as { participants: unknown[] }).participants).includes(uid);
          if (!hasUidInParticipantIds && !hasUidInLegacyParticipants) {
            continue;
          }
          const rawPeerUid = Array.isArray(raw.participantIds)
            ? raw.participantIds.find((id) => id !== uid)
            : Array.isArray((raw as { participants?: unknown }).participants)
            ? ((raw as { participants: string[] }).participants).find((id) => id !== uid)
            : undefined;
          const peerUid =
            (rawPeerUid && isValidAuthUid(rawPeerUid) ? rawPeerUid : null) ||
            resolvePeerUid(uid, raw as ChatThread, docId);
          if (!peerUid) continue;
          const resolvedChatId = getChatId(uid, peerUid);
          if (dedupedMap.has(resolvedChatId)) continue;
          const fallbackNumber = raw.participantNumbers?.[peerUid] || '';
          const cleanPeerNr = normalizeNrNumber(fallbackNumber);
          dedupedMap.set(resolvedChatId, {
            isCanonicalDoc: docId === resolvedChatId,
            raw,
            thread: {
              ...(raw as ChatThread),
              chatId: resolvedChatId,
              participantIds: [uid, peerUid].sort(),
              peerUid,
              peerName: getFallbackName(raw.participantNames?.[peerUid] || '', cleanPeerNr),
              peerNumber: fallbackNumber,
              lastMessageSenderId: raw.lastSenderId || raw.lastMessageSenderId || '',
              lastMessagePreview: raw.lastMessage || 'Tap to view chat',
              lastMessageOk: true,
              unreadCount: Number(raw.unreadCounts?.[uid] ?? 0),
              blockedByMe: false,
              blockedByPeer: false,
              isLocked: Boolean(lockedChatsMap[resolvedChatId]),
            } satisfies DecryptedChatThread,
          });
        }
      }

      // Step 3: Sort client-side by updatedAt descending (safely handling null/pending timestamps)
      const entries = Array.from(dedupedMap.values());
      entries.sort((a, b) => {
        const timeA =
          getMillisSafe(a.thread.updatedAt) || getMillisSafe(a.thread.lastMessageAt);
        const timeB =
          getMillisSafe(b.thread.updatedAt) || getMillisSafe(b.thread.lastMessageAt);
        return timeB - timeA;
      });

      const rawByChatId = new Map<string, Partial<ChatThread>>();
      for (const entry of entries) {
        rawByChatId.set(entry.thread.chatId, entry.raw);
      }
      return {
        list: entries.map((e) => e.thread),
        rawByChatId,
      };
    };

    const emitMergedThreads = (enrichAsync: boolean) => {
      if (cancelled) return;
      const currentSeq = ++emitSeq;
      const { list, rawByChatId } = buildMergedThreads();
      const bothSettled = querySettled.participantIds && querySettled.participants;
      const nextError = computeNextError(list.length);

      // Persist last successful live list per UID so future permission-denied errors degrade gracefully
      if (!queryErrors.participantIds && (list.length > 0 || (bothSettled && !nextError))) {
        writeCachedThreads(uid, list);
      }

      if (list.length === 0 && nextError && cachedFallback.length > 0) {
        setThreads(cachedFallback);
        setUsingCachedThreads(true);
      } else {
        setThreads(list);
        setUsingCachedThreads(false);
      }

      if (list.length > 0 || bothSettled) {
        setThreadsLoading(false);
      }
      setThreadsError(nextError);

      if (!enrichAsync || list.length === 0) return;

      // Enrich peer profiles & encrypted last-message previews in the background
      // so slow/missing users/{peerUid} reads NEVER delay or hide existing chats.
      void (async () => {
        const now = Date.now();
        const updates = new Map<
          string,
          { peerName?: string; peerNumber?: string; lastMessagePreview?: string; lastMessageOk?: boolean }
        >();

        await Promise.all(
          list.map(async (thread) => {
            try {
              const raw = rawByChatId.get(thread.chatId) ?? {};
              const patch: {
                peerName?: string;
                peerNumber?: string;
                lastMessagePreview?: string;
                lastMessageOk?: boolean;
              } = {};

              const cached = peerProfileCacheRef.current.get(thread.peerUid);
              if (!cached || now - cached.checkedAt >= PEER_CACHE_TTL_MS) {
                const livePeer = await resolveLivePeerProfile(
                  thread.peerUid,
                  raw.participantNames?.[thread.peerUid] || '',
                  raw.participantNumbers?.[thread.peerUid] || thread.peerNumber || ''
                );
                if (livePeer.displayName && livePeer.displayName !== thread.peerName) {
                  patch.peerName = livePeer.displayName;
                }
                if (livePeer.nrNumber && livePeer.nrNumber !== thread.peerNumber) {
                  patch.peerNumber = livePeer.nrNumber;
                }
              }

              if (!thread.isLocked && !raw.lastMessage && raw.lastMessageCiphertext && raw.lastMessageIv) {
                const cachedDec = decryptedPreviewCache.get(thread.chatId);
                if (!cachedDec || cachedDec.cipher !== raw.lastMessageCiphertext) {
                  const res = await decryptMessageText(
                    raw.lastMessageCiphertext,
                    raw.lastMessageIv,
                    thread.chatId,
                    thread.participantIds
                  );
                  decryptedPreviewCache.set(thread.chatId, {
                    text: res.text,
                    ok: res.ok,
                    cipher: raw.lastMessageCiphertext,
                  });
                  boundMapSize(decryptedPreviewCache, MAX_MEMORY_CACHE);
                  patch.lastMessagePreview = res.text;
                  patch.lastMessageOk = res.ok;
                }
              }

              if (Object.keys(patch).length > 0) {
                updates.set(thread.chatId, patch);
              }
            } catch {
              // Never fail or remove chat rows on background enrichment errors
            }
          })
        );

        if (cancelled || currentSeq !== emitSeq || updates.size === 0) return;
        setThreads((prev) =>
          prev.map((row) => {
            const patch = updates.get(row.chatId);
            return patch ? { ...row, ...patch } : row;
          })
        );
      })();
    };

    const subscribeField = (field: ChatField) => {
      if (cancelled) return;
      const chatsQuery = query(
        collection(db, 'chats'),
        where(field, 'array-contains', uid),
        limit(100)
      );
      unsubs[field] = onSnapshot(
        chatsQuery,
        (snapshot) => {
          if (cancelled) return;
          const nextMap = new Map<string, Partial<ChatThread>>();
          snapshot.docs.forEach((docSnap) => {
            nextMap.set(docSnap.id, docSnap.data() as Partial<ChatThread>);
          });
          docsByQuery[field] = nextMap;
          querySettled[field] = true;
          queryErrors[field] = null;
          emitMergedThreads(true);
        },
        async (error) => {
          if (cancelled) return;
          const rawCode = String((error as { code?: string })?.code || 'unknown');
          const rawMessage = String(
            (error as { message?: string })?.message || 'Unable to load chat list.'
          );
          if (rawCode.toLowerCase().includes('permission-denied') && !refreshedToken[field] && auth.currentUser) {
            refreshedToken[field] = true;
            try {
              await auth.currentUser.getIdToken(true);
              if (!cancelled) {
                unsubs[field]?.();
                subscribeField(field);
                return;
              }
            } catch {
              // Fall through to recording real error code
            }
          }
          querySettled[field] = true;
          // Silently ignore permission-denied on secondary participants fallback query
          if (field === 'participants' && rawCode.toLowerCase().includes('permission-denied')) {
            queryErrors.participants = null;
            emitMergedThreads(false);
            return;
          }
          queryErrors[field] = { code: rawCode, message: rawMessage };
          emitMergedThreads(false);
          if (field === 'participantIds') {
            handleFirestoreError(error, OperationType.LIST, 'chats', {
              chatId: null,
              myUid: uid,
              peerUid: null,
            });
          }
        }
      );
    };

    subscribeField('participantIds');
    subscribeField('participants');

    return () => {
      cancelled = true;
      unsubs.participantIds?.();
      unsubs.participants?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile.uid, cryptoRevision, JSON.stringify(Object.keys(lockedChatsMap)), JSON.stringify(blockedUsersList)]);

  const activeThread = useMemo(
    () =>
      threads.find((t) => t.chatId === activeChatId) ??
      (pendingThread && pendingThread.chatId === activeChatId ? pendingThread : null),
    [threads, activeChatId, pendingThread]
  );
  activeThreadRef.current = activeThread;

  // Clear pendingThread once Firestore's live thread list emits it or user navigates back
  useEffect(() => {
    if (!activeChatId) {
      if (pendingThread) setPendingThread(null);
      return;
    }
    if (pendingThread && threads.some((t) => t.chatId === pendingThread.chatId)) {
      setPendingThread(null);
    }
  }, [activeChatId, threads, pendingThread]);

  // Compute lock state directly from activeChatId so message subscription never stalls waiting on activeThread
  const activeIsUnlocked = activeChatId
    ? !lockedChatsMap[activeChatId] || unlockedChatIds.has(activeChatId)
    : false;

  // Real-time messages listener for the active unlocked conversation.
  // Merges optimistic/pending writes (hasPendingWrites) by id so newly sent messages never vanish before serverTimestamp resolves.
  useEffect(() => {
    if (!activeChatId || !activeIsUnlocked) {
      setMessages([]);
      setMessagesLoading(false);
      return;
    }

    let cancelled = false;
    let isInitialSnapshot = true;
    setMessagesLoading(true);
    // Subscribe to the full thread ordered by createdAt asc with zero sender/status filters
    const q = query(collection(db, 'chats', activeChatId, 'messages'), orderBy('createdAt', 'asc'));

    // Show any already-pending optimistic messages immediately for this thread
    const initialPending = dedupeMessagesList(
      Array.from(pendingMessagesRef.current.values())
        .filter((entry) => entry.chatId === activeChatId)
        .sort((a, b) => a.localOrderMs - b.localOrderMs)
        .map((entry) => entry.view)
    );
    if (initialPending.length > 0) {
      setMessages(initialPending);
    }

    const unsubscribe = onSnapshot(
      q,
      { includeMetadataChanges: true },
      async (snapshot) => {
        if (cancelled) return;

        const currentThread = activeThreadRef.current;
        const threadParticipantIds =
          currentThread && currentThread.chatId === activeChatId && currentThread.participantIds.length >= 2
            ? [...currentThread.participantIds].sort()
            : activeChatId.includes('_')
            ? activeChatId.split('_').sort()
            : [profile.uid];

        const mergedById = new Map<
          string,
          { view: DecryptedMessageView; orderMs: number }
        >();

        const addedDocIds = new Set<string>();
        if (!isInitialSnapshot) {
          snapshot.docChanges().forEach((change) => {
            if (change.type === 'added') {
              addedDocIds.add(change.doc.id);
            }
          });
        }

        const decryptedEntries = await Promise.all(
          snapshot.docs.map(async (docSnap, idx) => {
            const m = docSnap.data() as EncryptedMessage;
            const msgId = docSnap.id;
            const pendingEntry = pendingMessagesRef.current.get(msgId);
            const effectiveChatId = m.chatId || activeChatId;
            const msgRecipient = m.recipientId || m.receiverId || '';
            const msgParticipantIds =
              isValidAuthUid(m.senderId) && isValidAuthUid(msgRecipient) && m.senderId !== msgRecipient
                ? [m.senderId, msgRecipient].sort()
                : threadParticipantIds;

            let plaintext = '';
            let decryptedOk = false;
            let resolvedImageData =
              typeof m.imageData === 'string' && isValidImageSource(m.imageData)
                ? m.imageData.trim()
                : undefined;
            const resolvedImageUrl =
              typeof m.imageUrl === 'string' && isValidImageSource(m.imageUrl)
                ? m.imageUrl.trim()
                : undefined;
            const rawTextIsImage = typeof m.text === 'string' && isValidImageDataUrl(m.text.trim());
            const plainCaption =
              typeof m.caption === 'string' && m.caption.trim().length > 0
                ? m.caption.trim()
                : typeof m.text === 'string' && !rawTextIsImage
                ? m.text
                : '';
            if (!resolvedImageData && !resolvedImageUrl && rawTextIsImage && typeof m.text === 'string') {
              resolvedImageData = m.text.trim();
            }

            const hasValidImage = Boolean(resolvedImageData || resolvedImageUrl);
            const isImageDoc = m.type === 'image' || hasValidImage;

            if (m.isDeletedForEveryone) {
              plaintext = 'This message was deleted';
              decryptedOk = true;
            } else if (isImageDoc) {
              if (m.ciphertext && m.iv) {
                if (isValidImageSource(m.ciphertext)) {
                  if (!resolvedImageData && !resolvedImageUrl) {
                    resolvedImageData = m.ciphertext.trim();
                  }
                  plaintext = plainCaption;
                  decryptedOk = true;
                } else {
                  let res = await decryptMessageText(
                    m.ciphertext,
                    m.iv,
                    effectiveChatId,
                    msgParticipantIds
                  );
                  if (!res.ok && effectiveChatId !== activeChatId) {
                    const retry = await decryptMessageText(
                      m.ciphertext,
                      m.iv,
                      activeChatId,
                      threadParticipantIds
                    );
                    if (retry.ok) res = retry;
                  }
                  if (res.ok) {
                    if (isValidImageSource(res.text)) {
                      if (!resolvedImageData && !resolvedImageUrl) {
                        resolvedImageData = res.text.trim();
                      }
                      plaintext = plainCaption;
                    } else {
                      plaintext = res.text || plainCaption;
                    }
                    decryptedOk = true;
                  } else {
                    console.warn('[NR CHATS] Image message decrypt failed:', {
                      msgId,
                      chatId: effectiveChatId,
                      errorName: res.errorName || 'DecryptError',
                      field: hasValidImage ? 'caption' : 'imageData/ciphertext',
                    });
                    if (hasValidImage) {
                      // Never hide a valid photo behind a false decrypt error
                      plaintext = plainCaption;
                      decryptedOk = true;
                    } else {
                      plaintext = 'Unable to decrypt message';
                      decryptedOk = false;
                    }
                  }
                }
              } else {
                plaintext = plainCaption;
                decryptedOk = true;
              }
            } else if (m.ciphertext && m.iv) {
              const res = await decryptMessageText(
                m.ciphertext,
                m.iv,
                effectiveChatId,
                msgParticipantIds
              );
              plaintext = res.text;
              decryptedOk = res.ok;

              // Fallback: if message had a mismatched chatId field, also try activeChatId
              if (!decryptedOk && effectiveChatId !== activeChatId) {
                const retry = await decryptMessageText(
                  m.ciphertext,
                  m.iv,
                  activeChatId,
                  threadParticipantIds
                );
                if (retry.ok) {
                  plaintext = retry.text;
                  decryptedOk = true;
                }
              }

              if (!decryptedOk) {
                console.warn('[NR CHATS] Text message decrypt failed:', {
                  msgId,
                  chatId: effectiveChatId,
                  errorName: res.errorName || 'DecryptError',
                  field: 'ciphertext',
                });
              } else if (isValidImageDataUrl(plaintext.trim())) {
                resolvedImageData = plaintext.trim();
                plaintext = plainCaption;
              }
            } else if (typeof m.text === 'string' && m.text.length > 0) {
              plaintext = m.text;
              decryptedOk = true;
            } else {
              // Missing encryption metadata and empty text should not raise a false decrypt error
              plaintext = '';
              decryptedOk = true;
            }

            // Preserve optimistic plaintext while a write is still pending or if key lookup is racing
            if (!m.isDeletedForEveryone && (!decryptedOk || !plaintext) && pendingEntry?.view.plaintext) {
              plaintext = pendingEntry.view.plaintext;
              decryptedOk = true;
            }

            const resolvedMs =
              typeof m.createdAt?.toMillis === 'function' ? m.createdAt.toMillis() : null;
            const safeOrderMs =
              resolvedMs ?? pendingEntry?.localOrderMs ?? Date.now() + idx;

            // Remove from pending cache once server has confirmed the write with a real timestamp
            if (!docSnap.metadata.hasPendingWrites && resolvedMs !== null) {
              pendingMessagesRef.current.delete(msgId);
            }

            return {
              msgId,
              orderMs: safeOrderMs,
              hasPendingWrites: docSnap.metadata.hasPendingWrites,
              view: {
                ...m,
                id: msgId,
                chatId: effectiveChatId,
                ...(resolvedImageData ? { imageData: resolvedImageData } : {}),
                ...(resolvedImageUrl ? { imageUrl: resolvedImageUrl } : {}),
                recipientId: msgRecipient || m.recipientId,
                receiverId: m.receiverId || msgRecipient || undefined,
                status: m.status || 'sent',
                plaintext: m.isDeletedForEveryone
                  ? 'This message was deleted'
                  : decryptedOk
                  ? plaintext
                  : plaintext || 'Unable to decrypt message',
                decryptedOk,
              } satisfies DecryptedMessageView,
            };
          })
        );

        if (cancelled) return;

        // Track seed messages on initial load so history never triggers notifications/sounds
        if (isInitialSnapshot) {
          for (const item of decryptedEntries) {
            notifiedMsgIdsRef.current.add(item.msgId);
          }
          while (notifiedMsgIdsRef.current.size > 250) {
            const oldest = notifiedMsgIdsRef.current.values().next().value;
            if (!oldest) break;
            notifiedMsgIdsRef.current.delete(oldest);
          }
          isInitialSnapshot = false;
        } else {
          // Deduplicated recipient-only notification + sound for genuinely new peer messages in this active chat
          const isMuted = Boolean(mutedChatsRefForMsg.current[activeChatId]);
          const isAppHidden =
            typeof document !== 'undefined' &&
            (document.hidden || document.visibilityState !== 'visible');
          const isCurrentUserParticipant = currentThread
            ? Array.isArray(currentThread.participantIds) &&
              currentThread.participantIds.includes(profile.uid)
            : activeChatId.split('_').includes(profile.uid);
          for (const item of decryptedEntries) {
            if (!isCurrentUserParticipant) break;
            if (!addedDocIds.has(item.msgId)) continue;
            if (notifiedMsgIdsRef.current.has(item.msgId)) continue;
            if (item.view.senderId === profile.uid) continue;
            const recipientUid = item.view.recipientId || item.view.receiverId || '';
            if (recipientUid && recipientUid !== profile.uid) continue;
            if (item.view.deletedFor?.includes(profile.uid)) continue;
            if (item.view.isDeletedForEveryone) continue;

            notifiedMsgIdsRef.current.add(item.msgId);
            while (notifiedMsgIdsRef.current.size > 250) {
              const oldest = notifiedMsgIdsRef.current.values().next().value;
              if (!oldest) break;
              notifiedMsgIdsRef.current.delete(oldest);
            }

            if (!isMuted && isNotificationSoundEnabled()) {
              void playIncomingMessageSound();
            }

            if (
              !isMuted &&
              isAppHidden &&
              getNotificationPermission() === 'granted' &&
              notificationEnabledRefForMsg.current
            ) {
              const peerNr = (currentThread?.peerNumber || '').replace(/\D/g, '');
              const title = isValidTenDigitNumber(peerNr)
                ? formatNrNumber(peerNr)
                : currentThread?.peerName || 'NR CHATS';
              showBrowserNotification(
                title,
                item.view.type === 'image' || item.view.imageData
                  ? item.view.plaintext.trim()
                    ? `📷 ${item.view.plaintext.trim()}`
                    : '📷 Photo'
                  : item.view.decryptedOk
                  ? item.view.plaintext
                  : 'New message',
                activeChatId,
                undefined,
                item.msgId
              );
            }
          }
        }

        for (const item of decryptedEntries) {
          mergedById.set(item.msgId, {
            view: item.view,
            orderMs: item.orderMs,
          });
        }

        // Build fast lookup of own pending-write texts so an in-flight addDoc snapshot
        // never renders side-by-side with its optimistic tempId duplicate!
        const myDocFingerprints = new Set<string>();
        for (const item of decryptedEntries) {
          if (item.view.senderId === profile.uid && (item.hasPendingWrites || Date.now() - item.orderMs < 15000)) {
            const kind = item.view.type === 'image' || item.view.imageData ? 'img' : 'txt';
            myDocFingerprints.add(`${item.view.senderId}::${kind}::${item.view.plaintext.trim()}`);
          }
        }

        // Keep only truly in-flight optimistic messages not yet present in snapshot
        for (const [pendingId, pendingEntry] of pendingMessagesRef.current.entries()) {
          if (pendingEntry.chatId !== activeChatId) continue;
          const mappedRealId = tempToRealIdRef.current.get(pendingId);
          if (mappedRealId && mergedById.has(mappedRealId)) {
            pendingMessagesRef.current.delete(pendingId);
            continue;
          }
          if (mergedById.has(pendingId)) continue;
          const kind = pendingEntry.view.type === 'image' || pendingEntry.view.imageData ? 'img' : 'txt';
          const fp = `${pendingEntry.view.senderId}::${kind}::${pendingEntry.view.plaintext.trim()}`;
          if (pendingId.startsWith('pending_') && myDocFingerprints.has(fp)) {
            continue;
          }
          mergedById.set(pendingId, {
            view: pendingEntry.view,
            orderMs: pendingEntry.localOrderMs,
          });
        }

        const merged = Array.from(mergedById.values());
        // Respect clearedAt[currentUser.uid] and deletedFor[uid] when filtering saved history
        const clearedAtMs = clearedAtByChatRef.current.get(activeChatId) ?? 0;
        const visibleMerged = merged.filter((entry) => {
          if (entry.view.deletedFor?.includes(profile.uid)) return false;
          if (clearedAtMs > 0) {
            const serverMs =
              typeof entry.view.createdAt?.toMillis === 'function'
                ? entry.view.createdAt.toMillis()
                : null;
            return serverMs === null || serverMs >= clearedAtMs;
          }
          return true;
        });
        // Sort safely on the client using createdAt?.toMillis?.() ?? Date.now()
        visibleMerged.sort((a, b) => a.orderMs - b.orderMs);

        setMessages(dedupeMessagesList(visibleMerged.map((entry) => entry.view)));
        setMessagesLoading(false);
      },
      (error) => {
        if (cancelled) return;
        setMessagesLoading(false);
        console.error('Messages listener error:', error);
      }
    );

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [activeChatId, activeIsUnlocked, profile.uid, cryptoRevision, messagesSyncNonce]);

  // Delivery & Read Receipts — runs only when chat is open, unlocked, and tab is visible.
  // All updates are wrapped in try/catch so permission errors never crash the app.
  useEffect(() => {
    if (!activeChatId || !activeThread || !activeIsUnlocked || !isTabActive) {
      return;
    }

    let cancelled = false;
    const messagesPath = `chats/${activeChatId}/messages`;

    const toDeliver = messages.filter((m) => {
      const recipient = m.recipientId || m.receiverId;
      if (recipient !== profile.uid || m.status !== 'sent') return false;
      return !receiptAttemptedRef.current.get(m.id)?.delivered;
    });

    const toRead = messages.filter((m) => {
      const recipient = m.recipientId || m.receiverId;
      if (recipient !== profile.uid || m.status === 'read') return false;
      return !receiptAttemptedRef.current.get(m.id)?.read;
    });

    const clearUnreadIfNeeded = async () => {
      const currentUnread = Number(
        activeThread.unreadCounts?.[profile.uid] ?? activeThread.unreadCount ?? 0
      );
      if (currentUnread <= 0) return;

      // Immediately clear local state and nr_chats_cache_${uid} so the badge disappears with zero lag
      setThreads((prev) => {
        const updated = prev.map((t) =>
          t.chatId === activeChatId
            ? {
                ...t,
                unreadCount: 0,
                unreadCounts: {
                  ...(t.unreadCounts || {}),
                  [profile.uid]: 0,
                },
              }
            : t
        );
        writeCachedThreads(profile.uid, updated);
        return updated;
      });

      try {
        await updateDoc(doc(db, 'chats', activeChatId), {
          [`unreadCounts.${profile.uid}`]: 0,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        console.warn('Unread count reset skipped:', err);
      }
    };

    const syncReceipts = async () => {
      // Step 1: mark incoming 'sent' messages as 'delivered' with deliveredAt
      if (toDeliver.length > 0) {
        const chunk = toDeliver.slice(0, 25);
        chunk.forEach((m) => {
          const prev = receiptAttemptedRef.current.get(m.id) ?? {};
          receiptAttemptedRef.current.set(m.id, { ...prev, delivered: true });
        });

        try {
          const batch = writeBatch(db);
          chunk.forEach((m) => {
            batch.update(doc(db, messagesPath, m.id), {
              status: 'delivered',
              deliveredAt: serverTimestamp(),
            });
          });
          await batch.commit();
        } catch (err) {
          // Graceful fallback if published rules only allow ['status', 'readAt']
          try {
            const fallbackBatch = writeBatch(db);
            chunk.forEach((m) => {
              fallbackBatch.update(doc(db, messagesPath, m.id), {
                status: 'delivered',
              });
            });
            await fallbackBatch.commit();
          } catch (fallbackErr) {
            console.warn('Delivery receipt update skipped:', err, fallbackErr);
          }
        }
      }

      if (cancelled) return;

      // Step 2: once visible in active unlocked thread, mark incoming messages 'read'
      if (toRead.length > 0) {
        if (toDeliver.length > 0) {
          await new Promise((resolve) => window.setTimeout(resolve, 250));
          if (cancelled || document.visibilityState !== 'visible') return;
        }

        const chunk = toRead.slice(0, 25);
        chunk.forEach((m) => {
          const prev = receiptAttemptedRef.current.get(m.id) ?? {};
          receiptAttemptedRef.current.set(m.id, { ...prev, delivered: true, read: true });
        });

        try {
          const batch = writeBatch(db);
          chunk.forEach((m) => {
            batch.update(doc(db, messagesPath, m.id), {
              status: 'read',
              readAt: serverTimestamp(),
            });
          });
          await batch.commit();
        } catch (err) {
          console.warn('Read receipt update skipped:', err);
        }
      }

      if (!cancelled) {
        await clearUnreadIfNeeded();
      }
    };

    syncReceipts();

    return () => {
      cancelled = true;
    };
  }, [activeChatId, activeThread, activeIsUnlocked, isTabActive, messages, profile.uid]);

  // Scroll ONLY the message feed container (never the outer viewport)
  const scrollToLatestMessage = useCallback((behavior: ScrollBehavior = 'smooth') => {
    const container = feedRef.current;
    if (!container) return;
    container.scrollTo({
      top: container.scrollHeight,
      behavior,
    });
    isNearBottomRef.current = true;
  }, []);

  const handleFeedScroll = useCallback(() => {
    const el = feedRef.current;
    if (!el) return;
    isNearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 140;
  }, []);

  // Lock root chat shell directly to window.visualViewport via DOM ref (zero React re-renders, zero keyboard blink)
  useEffect(() => {
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    const prevBodyOverscroll = document.body.style.overscrollBehavior;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overscrollBehavior = 'none';

    const vv = window.visualViewport;
    let rafId = 0;

    const syncVisualViewport = () => {
      const shell = shellRef.current;
      if (!shell) return;
      if (vv) {
        shell.style.height = `${vv.height}px`;
        shell.style.top = `${vv.offsetTop}px`;
        shell.style.bottom = 'auto';
      } else {
        shell.style.height = '100dvh';
        shell.style.top = '0px';
        shell.style.bottom = '0px';
      }

      if (
        isNearBottomRef.current ||
        document.activeElement === inputRef.current
      ) {
        scrollToLatestMessage('auto');
      }
    };

    const scheduleSync = () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(syncVisualViewport);
    };

    syncVisualViewport();
    if (vv) {
      vv.addEventListener('resize', scheduleSync);
      vv.addEventListener('scroll', scheduleSync);
    }
    window.addEventListener('resize', scheduleSync);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      if (vv) {
        vv.removeEventListener('resize', scheduleSync);
        vv.removeEventListener('scroll', scheduleSync);
      }
      window.removeEventListener('resize', scheduleSync);
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
      document.body.style.overscrollBehavior = prevBodyOverscroll;
    };
  }, [scrollToLatestMessage]);

  // Smart auto-scroll when opening a chat, sending a message, or receiving a message while near bottom
  useEffect(() => {
    if (!activeChatId || !activeIsUnlocked) {
      prevChatIdForScrollRef.current = null;
      prevMsgCountRef.current = 0;
      return;
    }

    const switchedChat = prevChatIdForScrollRef.current !== activeChatId;
    const msgCountIncreased = messages.length > prevMsgCountRef.current;
    prevChatIdForScrollRef.current = activeChatId;
    prevMsgCountRef.current = messages.length;

    const shouldScroll =
      switchedChat ||
      forceNextScrollRef.current ||
      (msgCountIncreased && isNearBottomRef.current);

    if (!shouldScroll) return;

    const behavior: ScrollBehavior = switchedChat ? 'auto' : 'smooth';
    forceNextScrollRef.current = false;

    const raf = window.requestAnimationFrame(() => {
      scrollToLatestMessage(behavior);
    });
    const settleTimer = window.setTimeout(() => {
      scrollToLatestMessage('auto');
    }, 80);

    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(settleTimer);
    };
  }, [messages.length, activeChatId, activeIsUnlocked, scrollToLatestMessage]);

  // Verify whether the peer's account / 10-Digit NR Virtual ID still points to the same live UID
  const verifyLivePeerStatus = useCallback(
    async (thread: DecryptedChatThread, expectedPeerUid: string) => {
      const resolvedChatId = getChatId(profile.uid, expectedPeerUid);
      const digits = normalizeNrNumber(thread.peerNumber);

      try {
        if (isValidTenDigitNumber(digits)) {
          const numSnap = await getDoc(doc(db, 'numbers', digits));
          if (!numSnap.exists()) {
            setPeerStatusByChatId((prev) => ({
              ...prev,
              [resolvedChatId]: {
                status: 'deleted',
                reason: 'This account no longer exists.',
              },
            }));
            return { status: 'deleted' as const };
          }
          const numData = numSnap.data() as NumberClaim;
          if (numData.isReserved) {
            setPeerStatusByChatId((prev) => ({
              ...prev,
              [resolvedChatId]: {
                status: 'deleted',
                reason: 'This account no longer exists (ID is reserved by Admin).',
              },
            }));
            return { status: 'deleted' as const };
          }
          if (
            isValidAuthUid(numData.ownerUid) &&
            numData.ownerUid !== expectedPeerUid &&
            numData.ownerUid !== profile.uid
          ) {
            setPeerStatusByChatId((prev) => ({
              ...prev,
              [resolvedChatId]: {
                status: 'replaced',
                newPeer: numData,
              },
            }));
            return { status: 'replaced' as const, newPeer: numData };
          }
        }

        // Verified Admin can also inspect /users/{peerUid} directly (private for normal users per rules)
        if (isAdmin && isValidAuthUid(expectedPeerUid)) {
          const userSnap = await getDoc(doc(db, 'users', expectedPeerUid));
          if (
            !userSnap.exists() ||
            userSnap.data()?.isDeleted === true ||
            userSnap.data()?.status === 'deleted'
          ) {
            setPeerStatusByChatId((prev) => ({
              ...prev,
              [resolvedChatId]: {
                status: 'deleted',
                reason: 'This account no longer exists.',
              },
            }));
            return { status: 'deleted' as const };
          }
        }

        setPeerStatusByChatId((prev) => ({
          ...prev,
          [resolvedChatId]: { status: 'active' },
        }));
        return { status: 'active' as const };
      } catch (err) {
        console.warn('[NR CHATS] Live peer UID check skipped:', err);
        return null;
      }
    },
    [profile.uid, isAdmin]
  );

  // Re-verify active thread whenever opened (including from a notification click)
  useEffect(() => {
    if (!activeThread || !activeChatId) return;
    const peerUid = resolvePeerUid(profile.uid, activeThread, activeChatId);
    if (!peerUid) return;
    verifyLivePeerStatus(activeThread, peerUid);
  }, [activeChatId, activeThread?.peerUid, activeThread?.peerNumber, profile.uid, verifyLivePeerStatus]);

  const handleOpenThread = useCallback(
    (thread: DecryptedChatThread) => {
      setRowMenuChatId(null);
      setShowHeaderMenu(false);
      const peerUid = resolvePeerUid(profile.uid, thread, thread.chatId);
      if (!peerUid) {
        console.error('[NR CHATS] Cannot open thread without valid peer Auth UID:', thread);
        showToast('Could not open this conversation. Missing recipient account ID.');
        return;
      }
      const resolvedChatId = getChatId(profile.uid, peerUid);
      const normalizedThread: DecryptedChatThread = {
        ...thread,
        chatId: resolvedChatId,
        peerUid,
        participantIds: [profile.uid, peerUid].sort(),
      };
      if (thread.isLocked && !unlockedChatIds.has(resolvedChatId)) {
        setLockModalState({ mode: 'unlock', thread: normalizedThread, openAfterUnlock: true });
        return;
      }
      setActiveChatId(resolvedChatId);
      verifyLivePeerStatus(normalizedThread, peerUid);
    },
    [profile.uid, unlockedChatIds, showToast, verifyLivePeerStatus]
  );

  const handleOpenLockModalFromRow = useCallback(
    (mode: ChatLockModalMode, thread: DecryptedChatThread) => {
      setRowMenuChatId(null);
      setLockModalState({ mode, thread });
    },
    []
  );

  const handleLongPressStart = useCallback((chatId: string) => {
    longPressTimerRef.current = window.setTimeout(() => {
      setRowMenuChatId(chatId);
    }, 550);
  }, []);

  const handleLongPressCancel = useCallback(() => {
    if (longPressTimerRef.current) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  const handleOpenChatById = useCallback(
    (targetChatId: string) => {
      try {
        const matched = threads.find((t) => t.chatId === targetChatId);
        if (matched) {
          if (matched.isLocked && !unlockedChatIds.has(matched.chatId)) {
            setLockModalState({
              mode: 'unlock',
              thread: matched,
              openAfterUnlock: true,
            });
            return;
          }
          setActiveChatId(matched.chatId);
          return;
        }
        setActiveChatId(targetChatId);
      } catch {
        // Never throw when opening chat from notification click
      }
    },
    [threads, unlockedChatIds]
  );

  // Isolated read-only incoming message watcher (top banner + background PWA notifications)
  const { banner: incomingBanner, dismissBanner: dismissIncomingBanner } =
    useIncomingMessageNotifier({
      currentUid: profile.uid,
      threads,
      threadsLoading,
      activeChatId,
      notificationEnabled,
      mutedChats,
      onOpenChat: handleOpenChatById,
    });

  const handleAllowNotificationsClick = useCallback(async () => {
    try {
      let result: NotificationPermission | 'unsupported' = 'unsupported';
      if (typeof window !== 'undefined' && 'Notification' in window) {
        result = await Notification.requestPermission();
      } else {
        result = await requestBrowserNotificationPermission();
      }
      setNotifPermission(result);
      if (result === 'granted') {
        setNotificationEnabled(true);
        writeLocalNotificationEnabled(profile.uid, true);
        showToast('Notifications ON');
      } else if (result === 'denied') {
        setNotifPromptDismissed(false);
        showToast('Notifications blocked in browser/phone settings');
      } else if (result === 'unsupported') {
        showToast('Notifications unsupported on this browser');
      }
    } catch {
      const current = getNotificationPermission();
      setNotifPermission(current);
      if (current === 'granted') {
        showToast('Notifications ON');
      } else if (current === 'denied') {
        showToast('Notifications blocked in browser/phone settings');
      }
    }
  }, [profile.uid, showToast]);

  const handleToggleSound = useCallback(() => {
    setSoundEnabled((prev) => {
      const next = !prev;
      setNotificationSoundEnabled(next);
      if (next) {
        unlockAudioContext();
        void playIncomingMessageSound({ force: true });
        showToast('Sound ON');
      } else {
        showToast('Sound OFF');
      }
      return next;
    });
  }, [showToast]);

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
      const myUid = auth.currentUser?.uid || '';
      if (!isValidAuthUid(myUid)) {
        throw new Error('Sign-in required. Please sign in again to start a chat.');
      }

      // Always fetch the live ownerUid from numbers/{cleanNr} so we never target a deleted UID
      let livePeer: NumberClaim = peer;
      const cleanNr = (peer.nrNumber || '').replace(/\D/g, '');
      const ownDigits = (profile.nrNumber || '').replace(/\D/g, '');
      if (cleanNr && cleanNr === ownDigits) {
        throw new Error('Aap apne khud ke NR ID par message nahi kar sakte.');
      }
      if (isValidTenDigitNumber(cleanNr)) {
        const liveSnap = await getDoc(doc(db, 'numbers', cleanNr));
        if (!liveSnap.exists()) {
          throw new Error('Yeh NR ID abhi registered nahi hai.');
        }
        const liveData = liveSnap.data() as NumberClaim;
        if (liveData.isReserved) {
          throw new Error('This 10-Digit NR Virtual ID is reserved by the administrator.');
        }
        livePeer = { ...liveData, nrNumber: liveData.nrNumber || cleanNr };
      }

      const peerUid = livePeer.ownerUid;
      if (peerUid === myUid) {
        throw new Error('Aap apne khud ke NR ID par message nahi kar sakte.');
      }
      if (!isValidAuthUid(peerUid)) {
        throw new Error('Invalid recipient account ID. Please try searching again.');
      }

      const sortedIds = [myUid, peerUid].sort();
      const chatId = getChatId(myUid, peerUid);
      const chatRef = doc(db, 'chats', chatId);

      // Immediately prepare the optimistic thread so UI switches away from the empty screen even before onSnapshot emits
      const optimisticThread: DecryptedChatThread = {
        chatId,
        participantIds: sortedIds,
        participants: sortedIds,
        participantNames: {
          [myUid]: profile.displayName,
          [peerUid]: livePeer.displayName || `NR ${formatNrNumber(livePeer.nrNumber)}`,
        },
        participantNumbers: {
          [myUid]: profile.nrNumber,
          [peerUid]: livePeer.nrNumber || cleanNr,
        },
        lastMessageCiphertext: '',
        lastMessageIv: '',
        lastMessageSenderId: '',
        lastMessageAt: null,
        unreadCounts: {
          [myUid]: 0,
          [peerUid]: 0,
        },
        blockedBy: blockedUsersList.includes(peerUid) ? [myUid] : [],
        createdAt: null,
        updatedAt: null,
        peerUid,
        peerName: livePeer.displayName || `NR ${formatNrNumber(livePeer.nrNumber)}`,
        peerNumber: livePeer.nrNumber || cleanNr,
        lastMessagePreview: 'No messages yet',
        lastMessageOk: true,
        unreadCount: 0,
        blockedByMe: blockedUsersList.includes(peerUid),
        blockedByPeer: false,
        isLocked: Boolean(lockedChatsMap[chatId]),
      };

      // Step 1: Ensure chats/{chatId} exists & unhide for both participants BEFORE opening composer
      let exists = false;
      try {
        const existing = await getDoc(chatRef);
        exists = existing.exists();
      } catch (getErr) {
        console.warn('[NR CHATS] Could not read chat doc before opening; will ensure via setDoc:', {
          code: String((getErr as { code?: string })?.code ?? ''),
          message: getErr instanceof Error ? getErr.message : String(getErr),
          path: `chats/${chatId}`,
          chatId,
          myUid,
          peerUid,
        });
        exists = false;
      }

      if (!exists) {
        const basePayload = {
          chatId,
          participantIds: sortedIds,
          participantNames: optimisticThread.participantNames,
          participantNumbers: optimisticThread.participantNumbers,
          lastMessageCiphertext: '',
          lastMessageIv: '',
          lastMessageSenderId: '',
          lastMessageAt: serverTimestamp(),
          unreadCounts: {
            [myUid]: 0,
            [peerUid]: 0,
          },
          blockedBy: blockedUsersList.includes(peerUid) ? [myUid] : [],
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        try {
          await setDoc(
            chatRef,
            { ...basePayload, participants: sortedIds, hiddenFor: arrayRemove(myUid, peerUid) },
            { merge: true }
          );
        } catch {
          try {
            await setDoc(chatRef, { ...basePayload, participants: sortedIds }, { merge: true });
          } catch {
            try {
              await setDoc(chatRef, basePayload, { merge: true });
            } catch {
              await setDoc(
                chatRef,
                {
                  participantIds: sortedIds,
                  participants: sortedIds,
                  updatedAt: serverTimestamp(),
                },
                { merge: true }
              );
            }
          }
        }
      } else {
        try {
          await setDoc(
            chatRef,
            {
              participantIds: sortedIds,
              participants: sortedIds,
              hiddenFor: arrayRemove(myUid, peerUid),
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          );
        } catch {
          try {
            await setDoc(
              chatRef,
              {
                participantIds: sortedIds,
                participants: sortedIds,
                updatedAt: serverTimestamp(),
              },
              { merge: true }
            );
          } catch (err) {
            console.warn('[NR CHATS] Refreshing existing chat participants skipped:', {
              code: String((err as { code?: string })?.code ?? ''),
              message: err instanceof Error ? err.message : String(err),
              path: `chats/${chatId}`,
              chatId,
              myUid,
              peerUid,
            });
          }
        }
      }

      setPeerStatusByChatId((prev) => ({
        ...prev,
        [chatId]: { status: 'active' },
      }));
      setSearchTerm('');
      setSearchLookupError(null);
      setPendingThread(optimisticThread);
      setActiveChatId(chatId);
      window.setTimeout(() => inputRef.current?.focus(), 60);
    },
    [profile.displayName, profile.nrNumber, blockedUsersList, lockedChatsMap]
  );

  const handleDirectNrStart = useCallback(
    async (rawInput: string) => {
      const cleanNr = rawInput.replace(/\D/g, '');
      setSearchLookupError(null);
      if (!isValidTenDigitNumber(cleanNr)) {
        setSearchLookupError('Please enter a complete 10-digit NR Virtual ID.');
        return;
      }
      const ownDigits = (profile.nrNumber || '').replace(/\D/g, '');
      if (cleanNr === ownDigits) {
        setSearchLookupError('Aap apne khud ke NR ID par message nahi kar sakte.');
        return;
      }
      setSearchLookupBusy(true);
      try {
        await handleStartChatWithPeer({
          nrNumber: cleanNr,
          ownerUid: '',
          displayName: '',
          claimedAt: null,
        });
      } catch (err) {
        setSearchLookupError(
          err instanceof Error ? err.message : getFriendlyFirestoreError(err, 'Could not open chat.')
        );
      } finally {
        setSearchLookupBusy(false);
      }
    },
    [profile.nrNumber, handleStartChatWithPeer]
  );

  // User-to-User Block / Unblock (syncs both users/{uid}.blockedUsers & chats/{chatId}.blockedBy)
  const handleToggleBlockPeer = async (thread: DecryptedChatThread) => {
    setShowHeaderMenu(false);
    const peerUid = resolvePeerUid(profile.uid, thread, thread.chatId);
    if (!peerUid) {
      showToast('Could not identify the other user.');
      return;
    }
    const resolvedChatId = getChatId(profile.uid, peerUid);
    const shouldBlock = !thread.blockedByMe;
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, 'users', profile.uid), {
        blockedUsers: shouldBlock ? arrayUnion(peerUid) : arrayRemove(peerUid),
        updatedAt: serverTimestamp(),
      });
      batch.update(doc(db, 'chats', resolvedChatId), {
        blockedBy: shouldBlock ? arrayUnion(profile.uid) : arrayRemove(profile.uid),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      showToast(
        shouldBlock
          ? `Blocked ${thread.peerName}. Neither of you can send new messages.`
          : `Unblocked ${thread.peerName}. You can chat again.`
      );
    } catch (err) {
      const friendly = handleFirestoreError(err, OperationType.UPDATE, `chats/${resolvedChatId}`);
      showToast(friendly);
    }
  };

  // Per-chat Lock Save / Remove
  const handleSaveChatLock = async (chatId: string, entry: ChatLockEntry) => {
    await updateDoc(doc(db, 'users', profile.uid), {
      [`lockedChats.${chatId}`]: entry,
      updatedAt: serverTimestamp(),
    });
    // Mark unlocked for the rest of current session only after setting, or re-lock? Keep locked on list immediately so user sees lock icon.
    setUnlockedChatIds((prev) => {
      const next = new Set(prev);
      next.delete(chatId);
      return next;
    });
    if (activeChatId === chatId) {
      setActiveChatId(null);
    }
    showToast('Chat locked with your PIN/password.');
  };

  const handleRemoveChatLock = async (chatId: string) => {
    await updateDoc(doc(db, 'users', profile.uid), {
      [`lockedChats.${chatId}`]: deleteField(),
      updatedAt: serverTimestamp(),
    });
    setUnlockedChatIds((prev) => {
      const next = new Set(prev);
      next.delete(chatId);
      return next;
    });
    showToast('Chat lock removed.');
  };

  // Subscribe to shared appConfig/controls (defaults all features enabled if doc is missing)
  useEffect(() => {
    return subscribeAppControls((controls) => {
      setAppControls(controls);
    });
  }, []);

  // Immediately clear any selected/compressing photo if Admin disables image sending
  useEffect(() => {
    if (!imagesEnabled) {
      setPendingImage(null);
      setImageCompressing(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  }, [imagesEnabled]);

  const handlePickImage = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!imagesEnabled) {
        showToast(IMAGE_DISABLED_MESSAGE);
        return;
      }
      if (!file) return;
      if (!file.type || !file.type.startsWith('image/')) {
        showToast('Please select a valid image file.');
        return;
      }

      setImageCompressing(true);
      setPendingImage(null);
      try {
        const compressed = await compressImage(file, DEFAULT_MAX_DIMENSION, DEFAULT_MAX_BYTES);
        setPendingImage(compressed);
        if (compressed.exceedsCap) {
          showToast(
            `Image is still too large (${formatBytes(compressed.compressedBytes)}). Max allowed is 250 KB.`
          );
        }
      } catch (err) {
        console.error('[NR CHATS] Image compression failed:', err);
        showToast('Could not process this image. Please try another photo.');
      } finally {
        setImageCompressing(false);
      }
    },
    [imagesEnabled, showToast]
  );

  const handleOpenImageLightbox = useCallback((src: string, caption?: string) => {
    setLightboxImage({ src, caption });
  }, []);

  const handleSendMessage = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!activeThread) return;
    const activeStatus = activeChatId ? peerStatusByChatId[activeChatId] : undefined;
    if (activeStatus?.status === 'deleted' || activeStatus?.status === 'replaced') {
      showToast(
        activeStatus.status === 'replaced'
          ? 'This account was replaced by a new account. Tap "Message New Account" below to start a fresh chat.'
          : 'This account no longer exists. Start a fresh chat using their new 10-Digit NR Virtual ID.'
      );
      return;
    }
    if (
      profile.isBlocked === true ||
      profile.status === 'banned' ||
      profile.status === 'deleted' ||
      profile.isDeleted === true
    ) {
      showToast('Your account cannot send messages right now.');
      return;
    }
    if (activeThread.blockedByMe || activeThread.blockedByPeer) {
      showToast('Messaging is disabled for this blocked conversation.');
      return;
    }

    if (imageCompressing) {
      showToast('Please wait for image compression to finish.');
      return;
    }
    const imageToSend = pendingImage;
    if (imageToSend && !imagesEnabled) {
      setPendingImage(null);
      showToast(IMAGE_DISABLED_MESSAGE);
      return;
    }
    if (imageToSend?.exceedsCap) {
      showToast('Image exceeds the 250 KB safe limit. Please pick a smaller photo.');
      return;
    }

    const text = draftText.trim();
    if (!text && !imageToSend) {
      inputRef.current?.focus({ preventScroll: true });
      return;
    }
    if (text.length > 2000) {
      showToast('Message is too long (maximum 2,000 characters).');
      inputRef.current?.focus({ preventScroll: true });
      return;
    }

    // Verify auth.currentUser?.uid and peerUid exist and are not equal
    const myUid = auth.currentUser?.uid || '';
    const targetThread = activeThread;
    const peerUid = resolvePeerUid(myUid || profile.uid, targetThread, activeChatId ?? undefined) || '';

    if (!myUid || !peerUid || myUid === peerUid) {
      console.error('Cannot send message: invalid participant UIDs.', {
        chatId: activeChatId,
        hasMyUid: Boolean(myUid),
        hasPeerUid: Boolean(peerUid),
      });
      showToast('Could not send message. Please sign in and reopen the chat.');
      return;
    }

    // Step B: Compute chatId = [myUid, peerUid].sort().join('_')
    const sortedIds = [myUid, peerUid].sort();
    const chatId = getChatId(myUid, peerUid);
    if (activeChatId !== chatId) {
      setActiveChatId(chatId);
    }

    // Optimistic pending entry so the bubble shows immediately without blinking/blurring
    const tempId = `pending_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const localOrderMs = Date.now();
    const optimisticMsg: DecryptedMessageView = imageToSend
      ? {
          id: tempId,
          chatId,
          senderId: myUid,
          recipientId: peerUid,
          receiverId: peerUid,
          type: 'image',
          imageData: imageToSend.dataUrl,
          ...(text ? { text } : {}),
          status: 'sent',
          createdAt: null,
          plaintext: text,
          decryptedOk: true,
        }
      : {
          id: tempId,
          chatId,
          senderId: myUid,
          recipientId: peerUid,
          receiverId: peerUid,
          text,
          status: 'sent',
          createdAt: null,
          plaintext: text,
          decryptedOk: true,
        };

    pendingMessagesRef.current.set(tempId, {
      chatId,
      view: optimisticMsg,
      localOrderMs,
    });
    setMessages((prev) => (prev.some((m) => m.id === tempId) ? prev : [...prev, optimisticMsg]));

    forceNextScrollRef.current = true;
    isNearBottomRef.current = true;
    setDraftText('');
    if (imageToSend) {
      setPendingImage(null);
    }
    if (inputRef.current) {
      inputRef.current.style.height = 'auto';
      inputRef.current.focus({ preventScroll: true });
    }
    window.requestAnimationFrame(() => {
      scrollToLatestMessage('smooth');
      inputRef.current?.focus({ preventScroll: true });
    });

    setSendingCount((c) => c + 1);

    // Ensure parent chat doc exists BEFORE writing the message document
    sendChainRef.current = sendChainRef.current
      .then(async () => {
        try {
          if (!auth.currentUser?.uid || !peerUid || auth.currentUser.uid === peerUid) {
            throw Object.assign(new Error('Sign-in required to send messages.'), {
              code: 'unauthenticated',
            });
          }

          const resolvedChatId = [myUid, peerUid].sort().join('_');
          const chatRef = doc(db, 'chats', resolvedChatId);

          await setDoc(
            chatRef,
            {
              participantIds: sortedIds,
              participants: sortedIds,
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          );

          const messagePayload = imageToSend
            ? {
                senderId: myUid,
                receiverId: peerUid,
                type: 'image' as const,
                imageData: imageToSend.dataUrl,
                ...(text ? { text } : {}),
                status: 'sent' as const,
                createdAt: serverTimestamp(),
              }
            : {
                senderId: myUid,
                receiverId: peerUid,
                text,
                status: 'sent' as const,
                createdAt: serverTimestamp(),
              };

          const createdRef = await addDoc(
            collection(db, 'chats', resolvedChatId, 'messages'),
            messagePayload
          );

          // Reconcile optimistic ID atomically with Firestore's generated doc ID (never duplicate!)
          tempToRealIdRef.current.set(tempId, createdRef.id);
          const oldPending = pendingMessagesRef.current.get(tempId);
          if (oldPending) {
            pendingMessagesRef.current.delete(tempId);
            const swapped: DecryptedMessageView = { ...oldPending.view, id: createdRef.id };
            setMessages((prev) => {
              if (prev.some((m) => m.id === createdRef.id)) {
                return prev.filter((m) => m.id !== tempId);
              }
              return prev.map((m) => (m.id === tempId ? swapped : m));
            });
          }

          // Secondary metadata/preview/unhide update — isolated so failures never roll back the sent message
          const trimmedText = imageToSend
            ? text
              ? `📷 ${text}`
              : '📷 Photo'
            : text.trim();
          const peerNameForDoc =
            targetThread.participantNames?.[peerUid] || targetThread.peerName || 'NR User';
          const peerNumberForDoc =
            targetThread.participantNumbers?.[peerUid] || targetThread.peerNumber || '';
          const previewBase = {
            participantIds: sortedIds,
            participants: sortedIds,
            participantNames: {
              [myUid]: profile.displayName,
              [peerUid]: peerNameForDoc,
            },
            participantNumbers: {
              [myUid]: profile.nrNumber,
              [peerUid]: peerNumberForDoc,
            },
            lastMessage: trimmedText,
            lastMessageSenderId: myUid,
            lastMessageAt: serverTimestamp(),
            hiddenFor: arrayRemove(myUid, peerUid),
            updatedAt: serverTimestamp(),
          };
          try {
            await updateDoc(chatRef, {
              ...previewBase,
              lastSenderId: myUid,
              [`unreadCounts.${peerUid}`]: increment(1),
            });
          } catch {
            try {
              await setDoc(
                chatRef,
                {
                  ...previewBase,
                  lastSenderId: myUid,
                  unreadCounts: { [peerUid]: increment(1) },
                },
                { merge: true }
              );
            } catch {
              try {
                await setDoc(
                  chatRef,
                  {
                    ...previewBase,
                    lastSenderId: myUid,
                  },
                  { merge: true }
                );
              } catch {
                try {
                  await setDoc(chatRef, previewBase, { merge: true });
                } catch {
                  try {
                    await setDoc(
                      chatRef,
                      {
                        participantIds: sortedIds,
                        participants: sortedIds,
                        lastMessage: trimmedText,
                        lastMessageSenderId: myUid,
                        lastMessageAt: serverTimestamp(),
                        hiddenFor: arrayRemove(myUid, peerUid),
                        updatedAt: serverTimestamp(),
                      },
                      { merge: true }
                    );
                  } catch {
                    try {
                      await setDoc(
                        chatRef,
                        {
                          participantIds: sortedIds,
                          participants: sortedIds,
                          lastMessage: trimmedText,
                          updatedAt: serverTimestamp(),
                        },
                        { merge: true }
                      );
                    } catch {
                      // Ignore secondary preview/unhide failures
                    }
                  }
                }
              }
            }
          }
        } catch (err) {
          console.error('Failed to send message:', err);
          pendingMessagesRef.current.delete(tempId);
          setMessages((prev) => prev.filter((m) => m.id !== tempId));
          setDraftText((curr) => (curr ? curr : text));
          showToast(getFriendlyFirestoreError(err, 'Could not send message. Please try again.'));
        }
      })
      .finally(() => {
        setSendingCount((c) => Math.max(0, c - 1));
      });
  };

  const searchCleanNr = useMemo(() => searchTerm.replace(/\D/g, ''), [searchTerm]);

  const filteredThreads = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return threads;
    return threads.filter(
      (t) =>
        t.peerName.toLowerCase().includes(q) ||
        (searchCleanNr.length > 0 &&
          t.peerNumber.replace(/\D/g, '').includes(searchCleanNr))
    );
  }, [threads, searchTerm, searchCleanNr]);

  const activeClearedAtMs =
    typeof activeThread?.clearedAt?.[profile.uid]?.toMillis === 'function'
      ? activeThread.clearedAt[profile.uid]!.toMillis()
      : 0;

  const messageGroups = useMemo(() => {
    const groups: { label: string; items: DecryptedMessageView[] }[] = [];
    const uniqueVisible = dedupeMessagesList(
      messages.filter((msg) => {
        if (msg.deletedFor?.includes(profile.uid)) return false;
        if (activeClearedAtMs > 0) {
          const msgMs = typeof msg.createdAt?.toMillis === 'function' ? msg.createdAt.toMillis() : null;
          if (msgMs !== null && msgMs < activeClearedAtMs) return false;
        }
        return true;
      })
    );
    for (const msg of uniqueVisible) {
      const label = formatDayDivider(msg.createdAt);
      const last = groups[groups.length - 1];
      if (!last || last.label !== label) {
        groups.push({ label, items: [msg] });
      } else {
        last.items.push(msg);
      }
    }
    return groups;
  }, [messages, activeClearedAtMs, profile.uid]);

  const allVisibleMessageIds = useMemo(
    () =>
      messageGroups
        .flatMap((g) => g.items)
        .filter((m) => !m.id.startsWith('pending_'))
        .map((m) => m.id),
    [messageGroups]
  );

  const handleToggleSelectMsg = useCallback((msgId: string) => {
    setSelectedMsgIds((prev) => {
      const next = new Set(prev);
      if (next.has(msgId)) next.delete(msgId);
      else next.add(msgId);
      return next;
    });
  }, []);

  const handleStartMultiSelect = useCallback((msgId: string) => {
    setMsgMenuId(null);
    setMultiSelectMode(true);
    setSelectedMsgIds(new Set([msgId]));
  }, []);

  const handleMsgLongPressStart = useCallback((msgId: string) => {
    if (msgLongPressTimerRef.current !== null) {
      window.clearTimeout(msgLongPressTimerRef.current);
    }
    msgLongPressTimerRef.current = window.setTimeout(() => {
      msgLongPressTimerRef.current = null;
      setMultiSelectMode(true);
      setSelectedMsgIds(new Set([msgId]));
    }, 500);
  }, []);

  const handleMsgLongPressCancel = useCallback(() => {
    if (msgLongPressTimerRef.current !== null) {
      window.clearTimeout(msgLongPressTimerRef.current);
      msgLongPressTimerRef.current = null;
    }
  }, []);

  const handleSelectAllMessages = useCallback(() => {
    if (selectedMsgIds.size === allVisibleMessageIds.length && allVisibleMessageIds.length > 0) {
      setSelectedMsgIds(new Set());
    } else {
      setSelectedMsgIds(new Set(allVisibleMessageIds));
    }
  }, [selectedMsgIds.size, allVisibleMessageIds]);

  const reportDeleteError = useCallback(
    (err: unknown, actionLabel: string) => {
      const code =
        typeof (err as { code?: unknown })?.code === 'string' &&
        (err as { code: string }).code.trim()
          ? (err as { code: string }).code.trim()
          : 'unknown';
      console.error(`[NR CHATS] ${actionLabel} failed (${code}):`, err);
      showToast(`Delete failed: ${code}`);
    },
    [showToast]
  );

  const syncThreadCacheAfterDelete = useCallback(
    (
      chatId: string,
      nextMessages: DecryptedMessageView[],
      options?: { deletedWasLatest?: boolean; everyoneText?: string }
    ) => {
      if (!options?.deletedWasLatest) return;
      setThreads((prev) => {
        const latest = nextMessages.length > 0 ? nextMessages[nextMessages.length - 1] : null;
        const updated = prev.map((t) => {
          if (t.chatId !== chatId) return t;
          if (options.everyoneText) {
            return {
              ...t,
              lastMessage: options.everyoneText,
              lastMessagePreview: options.everyoneText,
              lastMessageOk: true,
            };
          }
          if (!latest) {
            return {
              ...t,
              lastMessage: '',
              lastMessagePreview: 'No messages yet',
              lastMessageOk: true,
            };
          }
          const preview = getPreviewForMessage(latest);
          return {
            ...t,
            lastMessage: latest.isDeletedForEveryone
              ? 'This message was deleted'
              : latest.text || preview,
            lastMessagePreview: preview,
            lastMessageOk: latest.decryptedOk || Boolean(latest.isDeletedForEveryone),
          };
        });
        writeCachedThreads(profile.uid, updated);
        return updated;
      });
    },
    [profile.uid]
  );

  const handleDeleteForMe = useCallback(
    async (msg: DecryptedMessageView) => {
      if (!activeChatId) return;
      setMsgMenuId(null);
      try {
        await updateDoc(doc(db, 'chats', activeChatId, 'messages', msg.id), {
          deletedFor: arrayUnion(profile.uid),
        });
        pendingMessagesRef.current.delete(msg.id);
        const deletedWasLatest = messages.length > 0 && messages[messages.length - 1].id === msg.id;
        const nextMessages = messages.filter((m) => m.id !== msg.id);
        setMessages((prev) => prev.filter((m) => m.id !== msg.id));
        syncThreadCacheAfterDelete(activeChatId, nextMessages, { deletedWasLatest });
        showToast('Deleted for you.');
      } catch (err) {
        reportDeleteError(err, 'Delete for Me');
      }
    },
    [activeChatId, messages, profile.uid, reportDeleteError, showToast, syncThreadCacheAfterDelete]
  );

  const handleDeleteForEveryone = useCallback(
    async (msg: DecryptedMessageView) => {
      if (!activeChatId || !canManageMessageDelete(msg, profile.uid, isAdmin)) return;
      setMsgMenuId(null);
      try {
        const deletedWasLatest = messages.length > 0 && messages[messages.length - 1].id === msg.id;
        await updateDoc(
          doc(db, 'chats', activeChatId, 'messages', msg.id),
          buildDeleteForEveryonePayload(msg)
        );
        if (deletedWasLatest) {
          try {
            await updateDoc(doc(db, 'chats', activeChatId), {
              lastMessage: 'This message was deleted',
              updatedAt: serverTimestamp(),
            });
          } catch (metaErr) {
            console.warn('[NR CHATS] Could not update chat lastMessage after delete:', metaErr);
          }
        }
        pendingMessagesRef.current.delete(msg.id);
        const nextMessages = messages.map((m) =>
          m.id === msg.id
            ? {
                ...m,
                isDeletedForEveryone: true,
                text: 'This message was deleted',
                plaintext: 'This message was deleted',
                ciphertext: undefined,
                iv: undefined,
                imageData: undefined,
                decryptedOk: true,
              }
            : m
        );
        setMessages((prev) =>
          prev.map((m) =>
            m.id === msg.id
              ? {
                  ...m,
                  isDeletedForEveryone: true,
                  text: 'This message was deleted',
                  plaintext: 'This message was deleted',
                  ciphertext: undefined,
                  iv: undefined,
                  imageData: undefined,
                  decryptedOk: true,
                }
              : m
          )
        );
        syncThreadCacheAfterDelete(activeChatId, nextMessages, {
          deletedWasLatest,
          everyoneText: 'This message was deleted',
        });
        showToast('Deleted for everyone.');
      } catch (err) {
        reportDeleteError(err, 'Delete for Everyone');
      }
    },
    [
      activeChatId,
      isAdmin,
      messages,
      profile.uid,
      reportDeleteError,
      showToast,
      syncThreadCacheAfterDelete,
    ]
  );

  const handleRequestPermanentDelete = useCallback((msg: DecryptedMessageView) => {
    setMsgMenuId(null);
    setPermDeleteTarget({ mode: 'single', msg });
  }, []);

  const commitChunkedOps = useCallback(
    async (
      ops: {
        ref: DocumentReference;
        type: 'delete' | 'deletedFor' | 'everyone';
        msg?: Pick<EncryptedMessage, 'ciphertext' | 'iv'>;
      }[],
      maxBatchSize = 450
    ) => {
      for (let i = 0; i < ops.length; i += maxBatchSize) {
        const chunk = ops.slice(i, i + maxBatchSize);
        const batch = writeBatch(db);
        for (const op of chunk) {
          if (op.type === 'delete') {
            batch.delete(op.ref);
          } else if (op.type === 'deletedFor') {
            batch.update(op.ref, { deletedFor: arrayUnion(profile.uid) });
          } else {
            batch.update(op.ref, buildDeleteForEveryonePayload(op.msg ?? {}));
          }
        }
        await batch.commit();
      }
    },
    [profile.uid]
  );

  const handleBatchAction = useCallback(
    async (mode: 'me' | 'everyone' | 'permanent') => {
      if (!activeChatId || selectedMsgIds.size === 0) return;
      if (mode === 'permanent') {
        setPermDeleteTarget({ mode: 'batch' });
        return;
      }

      const targets = messages.filter((m) => selectedMsgIds.has(m.id) && !m.id.startsWith('pending_'));
      const eligible =
        mode === 'everyone'
          ? targets.filter(
              (m) => canManageMessageDelete(m, profile.uid, isAdmin) && !m.isDeletedForEveryone
            )
          : targets;
      if (eligible.length === 0) {
        showToast(mode === 'everyone' ? 'Select your own messages to delete for everyone.' : 'No messages selected.');
        return;
      }

      setMsgActionBusy(true);
      try {
        await commitChunkedOps(
          eligible.map((m) => ({
            ref: doc(db, 'chats', activeChatId, 'messages', m.id),
            type: mode === 'me' ? 'deletedFor' : 'everyone',
            msg: m,
          })),
          450
        );
        const latestMsgId = messages.length > 0 ? messages[messages.length - 1].id : null;
        if (mode === 'me') {
          const removedSet = new Set(eligible.map((m) => m.id));
          for (const id of removedSet) pendingMessagesRef.current.delete(id);
          const nextMessages = messages.filter((m) => !removedSet.has(m.id));
          setMessages((prev) => prev.filter((m) => !removedSet.has(m.id)));
          syncThreadCacheAfterDelete(activeChatId, nextMessages, {
            deletedWasLatest: Boolean(latestMsgId && removedSet.has(latestMsgId)),
          });
          showToast(`Deleted ${eligible.length} message${eligible.length === 1 ? '' : 's'} for you.`);
        } else {
          const changedSet = new Set(eligible.map((m) => m.id));
          const deletedWasLatest = Boolean(latestMsgId && changedSet.has(latestMsgId));
          if (deletedWasLatest) {
            try {
              await updateDoc(doc(db, 'chats', activeChatId), {
                lastMessage: 'This message was deleted',
                updatedAt: serverTimestamp(),
              });
            } catch (metaErr) {
              console.warn('[NR CHATS] Could not update chat lastMessage after batch delete:', metaErr);
            }
          }
          for (const id of changedSet) pendingMessagesRef.current.delete(id);
          const nextMessages = messages.map((m) =>
            changedSet.has(m.id)
              ? {
                  ...m,
                  isDeletedForEveryone: true,
                  text: 'This message was deleted',
                  plaintext: 'This message was deleted',
                  ciphertext: undefined,
                  iv: undefined,
                  imageData: undefined,
                  decryptedOk: true,
                }
              : m
          );
          setMessages((prev) =>
            prev.map((m) =>
              changedSet.has(m.id)
                ? {
                    ...m,
                    isDeletedForEveryone: true,
                    text: 'This message was deleted',
                    plaintext: 'This message was deleted',
                    ciphertext: undefined,
                    iv: undefined,
                    imageData: undefined,
                    decryptedOk: true,
                  }
                : m
            )
          );
          syncThreadCacheAfterDelete(activeChatId, nextMessages, {
            deletedWasLatest,
            everyoneText: 'This message was deleted',
          });
          showToast(`Deleted ${eligible.length} message${eligible.length === 1 ? '' : 's'} for everyone.`);
        }
        exitMultiSelect();
      } catch (err) {
        reportDeleteError(err, mode === 'me' ? 'Batch Delete for Me' : 'Batch Delete for Everyone');
      } finally {
        setMsgActionBusy(false);
      }
    },
    [
      activeChatId,
      selectedMsgIds,
      messages,
      profile.uid,
      isAdmin,
      commitChunkedOps,
      exitMultiSelect,
      reportDeleteError,
      showToast,
      syncThreadCacheAfterDelete,
    ]
  );

  const resetDeleteAllModal = useCallback(() => {
    setPermDeleteTarget(null);
    setDeleteAllStep('choose');
    setDeleteAllScope(null);
    setDeleteConfirmText('');
    setDeleteConfirmChecked(false);
  }, []);

  const handleConfirmPermOrClear = useCallback(async () => {
    if (!activeChatId || !permDeleteTarget || msgActionBusy) return;
    const action = permDeleteTarget;
    const isBulkThreadAction = action.mode === 'delete-all-flow';
    if (isBulkThreadAction) {
      if (deleteAllStep !== 'confirm' || !deleteAllScope) return;
      if (
        deleteAllScope === 'everyone' &&
        deleteConfirmText.trim().toUpperCase() !== 'DELETE' &&
        !deleteConfirmChecked
      ) {
        return;
      }
    } else {
      setPermDeleteTarget(null);
    }
    setMsgActionBusy(true);
    setBulkDeleteProgress(null);

    try {
      if (action.mode === 'single') {
        if (!canManageMessageDelete(action.msg, profile.uid, isAdmin)) {
          showToast('Delete failed: permission-denied');
          return;
        }
        await deleteDoc(doc(db, 'chats', activeChatId, 'messages', action.msg.id));
        pendingMessagesRef.current.delete(action.msg.id);
        const deletedWasLatest =
          messages.length > 0 && messages[messages.length - 1].id === action.msg.id;
        const nextMessages = messages.filter((m) => m.id !== action.msg.id);
        setMessages((prev) => prev.filter((m) => m.id !== action.msg.id));
        syncThreadCacheAfterDelete(activeChatId, nextMessages, { deletedWasLatest });
        showToast('Message permanently deleted.');
      } else if (action.mode === 'batch') {
        const eligible = messages.filter(
          (m) =>
            selectedMsgIds.has(m.id) &&
            !m.id.startsWith('pending_') &&
            canManageMessageDelete(m, profile.uid, isAdmin)
        );
        if (eligible.length === 0) {
          showToast('No deletable messages selected.');
          return;
        }
        await commitChunkedOps(
          eligible.map((m) => ({
            ref: doc(db, 'chats', activeChatId, 'messages', m.id),
            type: 'delete',
          })),
          450
        );
        const removedSet = new Set(eligible.map((m) => m.id));
        for (const id of removedSet) pendingMessagesRef.current.delete(id);
        const latestMsgId = messages.length > 0 ? messages[messages.length - 1].id : null;
        const nextMessages = messages.filter((m) => !removedSet.has(m.id));
        setMessages((prev) => prev.filter((m) => !removedSet.has(m.id)));
        syncThreadCacheAfterDelete(activeChatId, nextMessages, {
          deletedWasLatest: Boolean(latestMsgId && removedSet.has(latestMsgId)),
        });
        exitMultiSelect();
        showToast(`Permanently deleted ${eligible.length} message${eligible.length === 1 ? '' : 's'}.`);
      } else if (deleteAllScope === 'me') {
        // Delete for Me: chunked writeBatch (max 450 ops per batch) adding current uid to deletedFor
        const MAX_BATCH = 450;
        const msgsCol = collection(db, 'chats', activeChatId, 'messages');
        let cursor: QueryDocumentSnapshot | null = null;
        let updatedCount = 0;

        setBulkDeleteProgress('Deleting messages...');
        while (true) {
          const chunkQuery: Query<DocumentData> = cursor
            ? query(msgsCol, orderBy(documentId()), startAfter(cursor), limit(MAX_BATCH))
            : query(msgsCol, orderBy(documentId()), limit(MAX_BATCH));
          const snap: QuerySnapshot<DocumentData> = await getDocs(chunkQuery);
          if (snap.empty) break;

          const docsToHide = snap.docs.filter((d) => {
            const data = d.data() as Partial<EncryptedMessage>;
            return !Array.isArray(data.deletedFor) || !data.deletedFor.includes(profile.uid);
          });

          if (docsToHide.length > 0) {
            const batch = writeBatch(db);
            for (const docSnap of docsToHide) {
              batch.update(docSnap.ref, { deletedFor: arrayUnion(profile.uid) });
            }
            await batch.commit();
            updatedCount += docsToHide.length;
            setBulkDeleteProgress(`Deleting messages... (${updatedCount} updated)`);
          }

          cursor = snap.docs[snap.docs.length - 1];
          if (snap.docs.length < MAX_BATCH) break;
        }

        for (const [pendingId, entry] of pendingMessagesRef.current.entries()) {
          if (entry.chatId === activeChatId) pendingMessagesRef.current.delete(pendingId);
        }
        clearedAtByChatRef.current.set(activeChatId, Date.now());
        setMessages([]);
        setThreads((prev) => {
          const updated = prev.map((t) =>
            t.chatId === activeChatId
              ? {
                  ...t,
                  lastMessage: '',
                  lastMessagePreview: 'Chat cleared',
                  lastMessageOk: true,
                  unreadCount: 0,
                  unreadCounts: {
                    ...(t.unreadCounts || {}),
                    [profile.uid]: 0,
                  },
                }
              : t
          );
          writeCachedThreads(profile.uid, updated);
          return updated;
        });
        exitMultiSelect();
        resetDeleteAllModal();
        setMessagesSyncNonce((n) => n + 1);
        showToast(
          updatedCount > 0
            ? `Deleted ${updatedCount} message${updatedCount === 1 ? '' : 's'} for you.`
            : 'All messages deleted for you.'
        );
      } else {
        // Delete for Everyone: chunked hard delete (max 450 ops per batch) + parent chat metadata update
        const MAX_BATCH = 450;
        const msgsCol = collection(db, 'chats', activeChatId, 'messages');
        let processedCount = 0;

        setBulkDeleteProgress('Deleting messages...');
        let guardLoops = 0;
        while (guardLoops < 200) {
          guardLoops += 1;
          const snap: QuerySnapshot<DocumentData> = await getDocs(
            query(msgsCol, orderBy(documentId()), limit(MAX_BATCH))
          );
          if (snap.empty) break;

          const batch = writeBatch(db);
          for (const docSnap of snap.docs) {
            batch.delete(docSnap.ref);
          }
          await batch.commit();
          processedCount += snap.docs.length;
          setBulkDeleteProgress(`Deleting messages... (${processedCount} deleted)`);

          if (snap.docs.length < MAX_BATCH) break;
        }

        // Update parent chat metadata (lastMessage: "Chat cleared", unreadCounts.${currentUid}: 0)
        try {
          const parentPatch: UpdateData<DocumentData> = {
            lastMessage: 'Chat cleared',
            [`unreadCounts.${profile.uid}`]: 0,
            updatedAt: serverTimestamp(),
          };
          if (activeThread?.unreadCounts) {
            for (const pid of Object.keys(activeThread.unreadCounts)) {
              parentPatch[`unreadCounts.${pid}`] = 0;
            }
          }
          await updateDoc(doc(db, 'chats', activeChatId), parentPatch);
        } catch (metaErr) {
          console.warn('[NR CHATS] Could not update chat metadata after bulk delete:', metaErr);
        }

        for (const [pendingId, entry] of pendingMessagesRef.current.entries()) {
          if (entry.chatId === activeChatId) pendingMessagesRef.current.delete(pendingId);
        }

        setMessages([]);
        setThreads((prev) => {
          const updated = prev.map((t) =>
            t.chatId === activeChatId
              ? {
                  ...t,
                  lastMessage: 'Chat cleared',
                  lastMessagePreview: 'Chat cleared',
                  lastMessageOk: true,
                  unreadCount: 0,
                  unreadCounts: {
                    ...(t.unreadCounts || {}),
                    [profile.uid]: 0,
                  },
                }
              : t
          );
          writeCachedThreads(profile.uid, updated);
          return updated;
        });

        exitMultiSelect();
        resetDeleteAllModal();
        setMessagesSyncNonce((n) => n + 1);
        showToast(
          `Permanently deleted ${processedCount} message${processedCount === 1 ? '' : 's'} for everyone.`
        );
      }
    } catch (err) {
      if (isBulkThreadAction) {
        resetDeleteAllModal();
        setMessagesSyncNonce((n) => n + 1);
      }
      reportDeleteError(
        err,
        isBulkThreadAction
          ? deleteAllScope === 'everyone'
            ? 'Delete All for Everyone'
            : 'Delete All for Me'
          : 'Permanent Delete'
      );
    } finally {
      setBulkDeleteProgress(null);
      setMsgActionBusy(false);
    }
  }, [
    activeChatId,
    activeThread,
    permDeleteTarget,
    msgActionBusy,
    deleteAllStep,
    deleteAllScope,
    deleteConfirmText,
    deleteConfirmChecked,
    messages,
    selectedMsgIds,
    profile.uid,
    isAdmin,
    commitChunkedOps,
    exitMultiSelect,
    reportDeleteError,
    resetDeleteAllModal,
    showToast,
    syncThreadCacheAfterDelete,
  ]);

  const isForcedMobile = viewportMode === 'mobile';
  const isForcedDesktop = viewportMode === 'desktop';

  const sidebarVisibilityClass = isForcedMobile
    ? activeChatId
      ? 'hidden'
      : 'flex w-full max-w-full min-w-0'
    : isForcedDesktop
    ? 'flex w-[340px] lg:w-[380px] shrink-0 min-w-0'
    : activeChatId
    ? 'hidden md:flex md:w-[340px] lg:w-[380px] shrink-0 min-w-0'
    : 'flex w-full max-w-full md:w-[340px] lg:w-[380px] shrink-0 min-w-0';

  const chatPaneVisibilityClass = isForcedMobile
    ? activeChatId
      ? 'flex w-full max-w-full flex-1 min-w-0 min-h-0'
      : 'hidden'
    : isForcedDesktop
    ? 'flex flex-1 min-w-0 min-h-0 max-w-full'
    : activeChatId
    ? 'flex flex-1 min-w-0 min-h-0 max-w-full'
    : 'hidden md:flex flex-1 min-w-0 min-h-0 max-w-full';

  const conversationBlocked = Boolean(
    activeThread && (activeThread.blockedByMe || activeThread.blockedByPeer)
  );

  return (
    <div
      ref={shellRef}
      className="fixed inset-x-0 top-0 h-screen h-dvh min-h-dvh w-full max-w-full bg-slate-200/70 dark:bg-slate-950 flex flex-col overflow-hidden overflow-x-hidden"
    >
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
        className={`flex-1 min-h-0 flex overflow-hidden overflow-x-hidden mx-auto w-full ${
          isForcedMobile
            ? 'max-w-[430px] sm:my-4 sm:rounded-[32px] sm:border sm:border-slate-300 dark:sm:border-slate-800 sm:shadow-2xl bg-white dark:bg-slate-900'
            : 'max-w-full bg-white dark:bg-slate-900'
        }`}
      >
        {/* LEFT SIDEBAR */}
        <aside
          className={`${sidebarVisibilityClass} flex-col border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 h-full min-h-0 overflow-hidden`}
        >
          <div className="px-3 sm:px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-1.5 sm:gap-2 shrink-0 overflow-hidden">
            <BrandLogo size="sm" />
            <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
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
              <PWAInstallButton compact onToast={showToast} />
              <button
                type="button"
                onClick={handleToggleSound}
                title={soundEnabled ? 'Sound ON' : 'Sound OFF'}
                aria-label={soundEnabled ? 'Sound ON — tap to mute notification chime' : 'Sound OFF — tap to enable notification chime'}
                aria-pressed={soundEnabled}
                className={`relative inline-flex h-9 w-9 items-center justify-center rounded-lg transition-colors shrink-0 ${
                  soundEnabled
                    ? 'text-emerald-700 bg-emerald-50/80 hover:bg-emerald-100 dark:text-emerald-400 dark:bg-emerald-950/50 dark:hover:bg-emerald-950'
                    : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:text-slate-500 dark:hover:bg-slate-800 dark:hover:text-slate-200'
                }`}
              >
                {soundEnabled ? (
                  <Bell className="h-4 w-4" />
                ) : (
                  <BellOff className="h-4 w-4" />
                )}
              </button>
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

          {/* Own Virtual ID Strip + New Chat */}
          <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-2 shrink-0 bg-slate-50/70 dark:bg-slate-900/60">
            <button
              type="button"
              onClick={handleCopyOwnNumber}
              title="Copy your 10-Digit NR Virtual ID (App-only ID, not a telecom/SIM mobile number)"
              className="group flex items-center gap-2 min-w-0 text-left rounded-lg px-1.5 py-1 hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors"
            >
              <div className="min-w-0">
                <p className="text-[10px] font-medium text-slate-500 dark:text-slate-400 truncate">
                  NR Virtual ID · App-only
                </p>
                <p className="font-mono text-xs font-semibold tracking-wider tabular-nums text-slate-900 dark:text-white flex items-center gap-1.5">
                  <span>{profile.nrNumber ? formatNrNumber(profile.nrNumber) : 'Not assigned'}</span>
                  {profile.nrNumber &&
                    (copiedOwn ? (
                      <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <Copy className="h-3 w-3 text-slate-400 group-hover:text-emerald-600 dark:group-hover:text-emerald-400" />
                    ))}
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

          {/* Non-intrusive opt-in Allow Notifications prompt / explicit 1-line status */}
          {notifPermission === 'default' && !notifPromptDismissed && (
            <div className="mx-3.5 mt-2.5 px-3 py-2 rounded-xl border border-emerald-200/80 dark:border-emerald-900/70 bg-emerald-50/70 dark:bg-emerald-950/30 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <Bell className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="text-[11px] font-medium text-emerald-900 dark:text-emerald-200 truncate">
                  Get new message alerts
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={handleAllowNotificationsClick}
                  className="rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 transition-colors"
                >
                  Allow Notifications
                </button>
                <button
                  type="button"
                  onClick={() => setNotifPromptDismissed(true)}
                  aria-label="Dismiss notification prompt"
                  className="rounded-lg px-1.5 py-1 text-[11px] font-medium text-emerald-700/80 hover:bg-emerald-100 dark:text-emerald-300/80 dark:hover:bg-emerald-900/40"
                >
                  Not now
                </button>
              </div>
            </div>
          )}
          {notifPermission === 'denied' && !notifPromptDismissed && (
            <div className="mx-3.5 mt-2.5 px-3 py-1.5 rounded-xl border border-amber-200/80 dark:border-amber-900/70 bg-amber-50/70 dark:bg-amber-950/30 flex items-center justify-between gap-2 shrink-0">
              <span className="text-[11px] font-medium text-amber-900 dark:text-amber-200 truncate">
                Notifications blocked in browser/phone settings
              </span>
              <button
                type="button"
                onClick={() => setNotifPromptDismissed(true)}
                aria-label="Dismiss notification status"
                className="text-[11px] font-medium text-amber-700 dark:text-amber-300 hover:underline shrink-0"
              >
                Hide
              </button>
            </div>
          )}

          {/* Search & Viewport Switcher */}
          <div className="px-3.5 pt-3 pb-2 space-y-2 shrink-0">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (searchCleanNr.length === 10) {
                  handleDirectNrStart(searchTerm);
                }
              }}
              className="relative flex items-center gap-1.5"
            >
              <div className="relative flex-1 min-w-0">
                <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                <input
                  type="search"
                  value={searchTerm}
                  onChange={(e) => {
                    setSearchTerm(e.target.value);
                    setSearchLookupError(null);
                  }}
                  placeholder="Search or enter 10-digit NR ID"
                  aria-label="Search chats or enter 10-digit NR Virtual ID"
                  className="w-full rounded-xl bg-slate-100 dark:bg-slate-800/80 pl-9 pr-3 py-2 text-sm text-slate-900 dark:text-white placeholder:text-slate-500 dark:placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                />
              </div>
              {searchCleanNr.length === 10 && (
                <button
                  type="submit"
                  disabled={searchLookupBusy}
                  className="shrink-0 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 transition-colors whitespace-nowrap"
                >
                  {searchLookupBusy ? '...' : 'Start Chat'}
                </button>
              )}
            </form>
            {searchCleanNr.length === 10 && (
              <button
                type="button"
                disabled={searchLookupBusy}
                onClick={() => handleDirectNrStart(searchTerm)}
                className="w-full flex items-center justify-between gap-2 rounded-xl border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100/80 dark:hover:bg-emerald-950/70 px-3.5 py-2.5 text-left transition-colors disabled:opacity-60"
              >
                <div className="min-w-0">
                  <p className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                    {searchLookupBusy ? 'Opening NR ID...' : 'Tap to start chat'}
                  </p>
                  <p className="font-mono text-xs font-semibold tabular-nums text-slate-900 dark:text-white truncate">
                    {formatNrNumber(searchCleanNr)}
                  </p>
                </div>
                <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shrink-0">
                  Start Chat
                </span>
              </button>
            )}
            {searchLookupError && (
              <p
                role="alert"
                className="rounded-lg border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-[11px] font-medium text-rose-700 dark:text-rose-300"
              >
                {searchLookupError}
              </p>
            )}
            <div className="flex items-center justify-between px-0.5">
              <span className="text-xs font-bold tracking-tight text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                <span>Chats</span>
                <span className="inline-flex items-center justify-center rounded-full bg-emerald-100 dark:bg-emerald-950/70 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300 tabular-nums">
                  {threads.length}
                </span>
              </span>
              {!isForcedMobile && (
                <div className="hidden sm:block">
                  <ViewportSwitcher mode={viewportMode} onChange={onChangeViewport} compact />
                </div>
              )}
            </div>
          </div>

          {/* Chat Thread List */}
          <div className="flex-1 overflow-y-auto nr-scroll divide-y divide-slate-100 dark:divide-slate-800/60">
            {threadsError && filteredThreads.length > 0 && (
              <div
                role="status"
                className="mx-3.5 my-2 rounded-lg border border-amber-200 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-[11px] font-medium text-amber-800 dark:text-amber-200"
              >
                {usingCachedThreads
                  ? `Showing saved chats · live sync blocked (${threadsError.code}).`
                  : `Some chats could not load (${threadsError.code}).`}
              </div>
            )}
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
            ) : threadsError && filteredThreads.length === 0 && !searchTerm ? (
              <div
                role="status"
                className="mx-3.5 my-3 rounded-xl border border-amber-200 dark:border-amber-900/70 bg-amber-50/70 dark:bg-amber-950/30 p-4 text-center"
              >
                <p className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                  Live chat list unavailable (<span className="font-mono">{threadsError.code}</span>)
                </p>
                <p className="mt-1 text-[11px] text-amber-800/90 dark:text-amber-300/90">
                  {threadsError.code.toLowerCase().includes('permission-denied')
                    ? 'You can still open or message any contact by their 10-Digit NR Virtual ID.'
                    : threadsError.message}
                </p>
                <button
                  type="button"
                  onClick={() => setShowNewChat(true)}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors"
                >
                  <MessageSquarePlus className="h-3.5 w-3.5" />
                  <span>Open Chat by NR ID</span>
                </button>
              </div>
            ) : filteredThreads.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center p-6 sm:p-8 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 border border-emerald-200/70 dark:border-emerald-900/60">
                  <MessageSquarePlus className="h-5 w-5" />
                </div>
                <p className="mt-3 text-sm font-semibold text-slate-900 dark:text-white">
                  {searchTerm ? 'No matching chats' : 'New Chat'}
                </p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-[260px]">
                  {searchTerm
                    ? 'Enter a full 10-Digit NR Virtual ID above to open or start a chat right away.'
                    : 'Enter a contact’s 10-Digit NR Virtual ID below to start your first private chat.'}
                </p>
                {!searchTerm && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleDirectNrStart(emptyNrInput);
                    }}
                    className="mt-4 w-full max-w-[270px] space-y-2"
                  >
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={14}
                      value={emptyNrInput}
                      onChange={(e) => {
                        setEmptyNrInput(e.target.value);
                        setSearchLookupError(null);
                      }}
                      placeholder="10-Digit NR Virtual ID"
                      aria-label="Enter 10-Digit NR Virtual ID to start a new chat"
                      className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-center font-mono text-sm tracking-wider text-slate-900 dark:text-white placeholder:font-sans placeholder:tracking-normal placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                    />
                    <button
                      type="submit"
                      disabled={searchLookupBusy}
                      className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 transition-colors"
                    >
                      <MessageSquarePlus className="h-3.5 w-3.5" />
                      <span>{searchLookupBusy ? 'Opening...' : 'Start Chat'}</span>
                    </button>
                  </form>
                )}
              </div>
            ) : (
              filteredThreads.map((thread) => (
                <ChatListRow
                  key={thread.chatId}
                  thread={thread}
                  currentUid={profile.uid}
                  active={thread.chatId === activeChatId}
                  muted={Boolean(mutedChats[thread.chatId])}
                  rowMenuOpen={rowMenuChatId === thread.chatId}
                  onOpen={handleOpenThread}
                  onToggleMenu={setRowMenuChatId}
                  onToggleMute={handleToggleMuteChat}
                  onOpenLockModal={handleOpenLockModalFromRow}
                  onLongPressStart={handleLongPressStart}
                  onLongPressCancel={handleLongPressCancel}
                />
              ))
            )}
          </div>
        </aside>

        {/* RIGHT PANEL */}
        <section
          className={`${chatPaneVisibilityClass} flex-col h-full min-h-0 overflow-hidden nr-chat-canvas relative`}
        >
          {!activeThread ? (
            <div className="flex-1 flex flex-col items-center justify-center p-5 sm:p-10 text-center overflow-y-auto">
              <div className="rounded-3xl border border-slate-200/80 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 backdrop-blur-sm p-6 sm:p-10 w-full max-w-md shadow-xs">
                <div className="flex justify-center">
                  <BrandLogo size="lg" showWordmark={false} />
                </div>
                <h2 className="mt-5 font-display text-xl font-bold text-slate-900 dark:text-white">
                  Private Encrypted Messaging
                </h2>
                <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                  Select a chat or start a new private thread using a 10-Digit NR Virtual ID
                  (App-only ID, not a telecom/SIM mobile number).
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
                <div className="mt-4 flex justify-center">
                  <PWAInstallButton
                    label="Download App Now"
                    variant="outline"
                    onToast={showToast}
                  />
                </div>
                <p className="mt-5 text-[11px] text-slate-500 dark:text-slate-400 flex items-center justify-center gap-1.5">
                  <Lock className="h-3 w-3" />
                  <span>Text-only · Encrypted on your device</span>
                </p>
              </div>
            </div>
          ) : !activeIsUnlocked ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
              <div className="rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 max-w-sm shadow-sm">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400">
                  <Lock className="h-5 w-5" />
                </div>
                <h2 className="mt-4 font-display text-lg font-bold text-slate-900 dark:text-white">
                  Locked chat
                </h2>
                <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
                  Enter your PIN or password to open messages with {activeThread.peerName}.
                </p>
                <button
                  type="button"
                  onClick={() =>
                    setLockModalState({
                      mode: 'unlock',
                      thread: activeThread,
                      openAfterUnlock: true,
                    })
                  }
                  className="mt-5 rounded-xl bg-emerald-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors"
                >
                  Unlock Chat
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Active Chat Header (sticky) */}
              <header className="sticky top-0 z-10 px-3 sm:px-4 py-2.5 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2.5 shrink-0">
                <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={requestChatBack}
                    aria-label="Back to chats"
                    title="Back to chat list"
                    className="inline-flex h-9 w-9 items-center justify-center rounded-full text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white transition-colors shrink-0"
                  >
                    <ArrowLeft className="h-4 w-4" />
                  </button>
                  <div
                    className={`relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-bold shadow-2xs ${getAvatarTone(
                      activeThread.peerUid
                    )}`}
                  >
                    {getInitials(activeThread.peerName)}
                    {!(
                      activeChatId &&
                      (peerStatusByChatId[activeChatId]?.status === 'deleted' ||
                        peerStatusByChatId[activeChatId]?.status === 'replaced')
                    ) && (
                      <span
                        aria-hidden="true"
                        className="absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full bg-emerald-500 ring-2 ring-white dark:ring-slate-900"
                      />
                    )}
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white truncate flex items-center gap-1.5">
                      <span className="truncate">{activeThread.peerName}</span>
                      {mutedChats[activeThread.chatId] && (
                        <BellOff
                          className="h-3.5 w-3.5 text-slate-400 dark:text-slate-500 shrink-0"
                          aria-label="Muted chat"
                        />
                      )}
                      {activeThread.isLocked && (
                        <Lock className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      )}
                    </h2>
                    <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
                      {activeChatId &&
                      (peerStatusByChatId[activeChatId]?.status === 'deleted' ||
                        peerStatusByChatId[activeChatId]?.status === 'replaced')
                        ? 'This account no longer exists'
                        : `${formatNrNumber(activeThread.peerNumber)} · App-only`}
                    </p>
                  </div>
                </div>

                {/* Call actions + Header Three-Dots Menu */}
                <div className="flex items-center gap-1 shrink-0">
                  {(() => {
                    const peerUnavailable = Boolean(
                      conversationBlocked ||
                        (activeChatId &&
                          (peerStatusByChatId[activeChatId]?.status === 'deleted' ||
                            peerStatusByChatId[activeChatId]?.status === 'replaced'))
                    );
                    const callDisabled = peerUnavailable || webrtcCall.phase !== 'idle';
                    const voiceDisabled = callDisabled || !appControls.callsEnabled;
                    const videoDisabled =
                      callDisabled || !appControls.callsEnabled || !appControls.videoCallsEnabled;
                    const voiceTitle = !appControls.callsEnabled
                      ? CALLS_DISABLED_MESSAGE
                      : 'Voice Call';
                    const videoTitle = !appControls.callsEnabled
                      ? CALLS_DISABLED_MESSAGE
                      : !appControls.videoCallsEnabled
                      ? VIDEO_CALLS_DISABLED_MESSAGE
                      : 'Video Call';
                    const startPeerCall = (type: 'audio' | 'video') => {
                      if (!appControls.callsEnabled) {
                        showToast(CALLS_DISABLED_MESSAGE);
                        return;
                      }
                      if (type === 'video' && !appControls.videoCallsEnabled) {
                        showToast(VIDEO_CALLS_DISABLED_MESSAGE);
                        return;
                      }
                      const peerUid = resolvePeerUid(profile.uid, activeThread, activeThread.chatId);
                      if (!peerUid) {
                        showToast('Cannot call this contact right now.');
                        return;
                      }
                      void webrtcCall.startCall(
                        {
                          peerUid,
                          peerName: activeThread.peerName,
                          peerNrId: activeThread.peerNumber,
                        },
                        type
                      );
                    };
                    return (
                      <>
                        <button
                          type="button"
                          disabled={voiceDisabled}
                          onClick={() => startPeerCall('audio')}
                          aria-label="Voice Call"
                          title={voiceTitle}
                          className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/60 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                        >
                          <Phone className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          disabled={videoDisabled}
                          onClick={() => startPeerCall('video')}
                          aria-label="Video Call"
                          title={videoTitle}
                          className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/60 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                        >
                          <Video className="h-4 w-4" />
                        </button>
                      </>
                    );
                  })()}
                  <div ref={headerMenuRef} className="relative shrink-0">
                    <button
                      type="button"
                      onClick={() => setShowHeaderMenu((prev) => !prev)}
                      aria-label="Chat options"
                      className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white transition-colors"
                    >
                      <MoreVertical className="h-4 w-4" />
                    </button>

                  {showHeaderMenu && (
                    <div className="absolute right-0 top-11 z-40 w-56 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg py-1.5 text-xs font-medium">
                      <button
                        type="button"
                        onClick={() => handleToggleMuteChat(activeThread)}
                        className="w-full px-4 py-2.5 flex items-center gap-2.5 text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        {mutedChats[activeThread.chatId] ? (
                          <Bell className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <BellOff className="h-4 w-4 text-slate-500" />
                        )}
                        <span>
                          {mutedChats[activeThread.chatId] ? 'Unmute Chat' : 'Mute Chat'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setShowHeaderMenu(false);
                          setShowSecurity(true);
                        }}
                        className="w-full px-4 py-2.5 flex items-center gap-2.5 text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <Shield className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                        <span>Encryption & Security</span>
                      </button>

                      {!activeThread.isLocked ? (
                        <button
                          type="button"
                          onClick={() => {
                            setShowHeaderMenu(false);
                            setLockModalState({ mode: 'set', thread: activeThread });
                          }}
                          className="w-full px-4 py-2.5 flex items-center gap-2.5 text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <Lock className="h-4 w-4 text-slate-500" />
                          <span>Lock Chat</span>
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setShowHeaderMenu(false);
                              setUnlockedChatIds((prev) => {
                                const next = new Set(prev);
                                next.delete(activeThread.chatId);
                                return next;
                              });
                              setActiveChatId(null);
                            }}
                            className="w-full px-4 py-2.5 flex items-center gap-2.5 text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <Lock className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                            <span>Lock Now</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setShowHeaderMenu(false);
                              setLockModalState({ mode: 'change', thread: activeThread });
                            }}
                            className="w-full px-4 py-2.5 flex items-center gap-2.5 text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <KeyRound className="h-4 w-4 text-slate-500" />
                            <span>Change Lock PIN / Password</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setShowHeaderMenu(false);
                              setLockModalState({ mode: 'remove', thread: activeThread });
                            }}
                            className="w-full px-4 py-2.5 flex items-center gap-2.5 text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <LockOpen className="h-4 w-4 text-slate-500" />
                            <span>Unlock / Remove Lock</span>
                          </button>
                        </>
                      )}

                      <div className="my-1 border-t border-slate-100 dark:border-slate-800" />

                      <button
                        type="button"
                        onClick={() => handleToggleBlockPeer(activeThread)}
                        className="w-full px-4 py-2.5 flex items-center gap-2.5 text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <Ban
                          className={`h-4 w-4 ${
                            activeThread.blockedByMe
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        />
                        <span>{activeThread.blockedByMe ? 'Unblock User' : 'Block User'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setShowHeaderMenu(false);
                          setMultiSelectMode(true);
                          setSelectedMsgIds(new Set());
                        }}
                        className="w-full px-4 py-2.5 flex items-center gap-2.5 text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <CheckSquare className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                        <span>Select Messages</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setShowHeaderMenu(false);
                          setDeleteAllStep('choose');
                          setDeleteAllScope(null);
                          setDeleteConfirmText('');
                          setDeleteConfirmChecked(false);
                          setPermDeleteTarget({ mode: 'delete-all-flow' });
                        }}
                        className="w-full px-4 py-2.5 flex items-center gap-2.5 text-left text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                      >
                        <Trash2 className="h-4 w-4" />
                        <span>Delete All Messages</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setShowHeaderMenu(false);
                          setShowReport(true);
                        }}
                        className="w-full px-4 py-2.5 flex items-center gap-2.5 text-left text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                      >
                        <Flag className="h-4 w-4" />
                        <span>Report User</span>
                      </button>
                    </div>
                  )}
                  </div>
                </div>
              </header>

              {/* Sticky Multi-Select Action Bar */}
              {multiSelectMode && (
                <div className="sticky top-[61px] z-10 shrink-0 px-3 sm:px-4 py-2 bg-emerald-50 dark:bg-emerald-950/90 border-b border-emerald-200 dark:border-emerald-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={exitMultiSelect}
                      aria-label="Exit selection mode"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-full text-slate-600 hover:bg-black/5 dark:text-slate-300 dark:hover:bg-white/10"
                    >
                      <X className="h-4 w-4" />
                    </button>
                    <span className="font-semibold text-slate-900 dark:text-white tabular-nums">
                      {selectedMsgIds.size} selected
                    </span>
                    <button
                      type="button"
                      onClick={handleSelectAllMessages}
                      className="rounded-md px-2 py-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60"
                    >
                      {selectedMsgIds.size === allVisibleMessageIds.length &&
                      allVisibleMessageIds.length > 0
                        ? 'Deselect All'
                        : 'Select All'}
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={selectedMsgIds.size === 0 || msgActionBusy}
                      onClick={() => handleBatchAction('me')}
                      className="inline-flex items-center gap-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-[11px] font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-45"
                    >
                      <Eraser className="h-3 w-3" />
                      <span>For Me</span>
                    </button>
                    <button
                      type="button"
                      disabled={selectedMsgIds.size === 0 || msgActionBusy}
                      onClick={() => handleBatchAction('everyone')}
                      className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-amber-700 disabled:opacity-45"
                    >
                      <Ban className="h-3 w-3" />
                      <span>For Everyone</span>
                    </button>
                    <button
                      type="button"
                      disabled={selectedMsgIds.size === 0 || msgActionBusy}
                      onClick={() => handleBatchAction('permanent')}
                      className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-rose-700 disabled:opacity-45"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>Permanent</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Messages Feed — ONLY this area scrolls */}
              <div
                ref={feedRef}
                onScroll={handleFeedScroll}
                className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden overscroll-contain scroll-mb-2 nr-scroll px-3.5 sm:px-6 pt-4 pb-5 space-y-4"
              >
                <div className="mx-auto w-full max-w-md text-center rounded-xl bg-white/85 dark:bg-slate-900/80 border border-slate-200/70 dark:border-slate-800 px-4 py-2 text-[11px] text-slate-600 dark:text-slate-400">
                  Messages are encrypted with AES-GCM 256-bit in storage. Flagged accounts may be
                  reviewed by Admin moderation — set a custom passphrase in Security for
                  zero-knowledge privacy.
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
                    <div key={group.label} className="space-y-0.5">
                      <div className="flex justify-center my-3">
                        <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300 bg-white/95 dark:bg-slate-900/90 border border-slate-200/70 dark:border-slate-700/60 px-3 py-1 rounded-full shadow-[0_1px_2px_rgba(15,23,42,0.06)]">
                          {group.label}
                        </span>
                      </div>
                      {group.items.map((msg, idx) => {
                        const senderUid = getMessageSenderUid(msg);
                        const prevSender = idx > 0 ? getMessageSenderUid(group.items[idx - 1]) : null;
                        return (
                          <MessageBubble
                            key={msg.id}
                            msg={msg}
                            mine={senderUid === profile.uid}
                            canDelete={canManageMessageDelete(msg, profile.uid, isAdmin)}
                            showTail={prevSender !== senderUid}
                            multiSelectMode={multiSelectMode}
                            selected={selectedMsgIds.has(msg.id)}
                            menuOpen={msgMenuId === msg.id}
                            onToggleSelect={handleToggleSelectMsg}
                            onToggleMenu={setMsgMenuId}
                            onLongPressStart={handleMsgLongPressStart}
                            onLongPressCancel={handleMsgLongPressCancel}
                            onDeleteForMe={handleDeleteForMe}
                            onDeleteForEveryone={handleDeleteForEveryone}
                            onRequestPermanentDelete={handleRequestPermanentDelete}
                            onStartMultiSelect={handleStartMultiSelect}
                            onOpenImage={handleOpenImageLightbox}
                          />
                        );
                      })}
                    </div>
                  ))
                )}
                <div ref={endRef} className="h-1 scroll-mb-2" />
              </div>

              {/* Bottom Composer OR Deleted/Replaced Account State OR Block Banner — sticky/fixed at bottom with safe-area padding */}
              {activeChatId && peerStatusByChatId[activeChatId]?.status === 'replaced' ? (
                <div className="px-4 pt-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 shrink-0 text-center space-y-2.5">
                  <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
                    This account no longer exists. This 10-Digit NR Virtual ID now belongs to a new
                    account.
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const statusEntry = peerStatusByChatId[activeChatId];
                        if (statusEntry?.status === 'replaced') {
                          handleStartChatWithPeer(statusEntry.newPeer).catch((err) => {
                            console.error('Could not start fresh chat:', err);
                            showToast(
                              getFriendlyFirestoreError(err, 'Could not start fresh chat.')
                            );
                          });
                        }
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors"
                    >
                      <MessageSquarePlus className="h-3.5 w-3.5" />
                      <span>Message New Account</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowNewChat(true)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
                    >
                      <span>Search Virtual ID</span>
                    </button>
                  </div>
                </div>
              ) : activeChatId && peerStatusByChatId[activeChatId]?.status === 'deleted' ? (
                <div className="px-4 pt-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 shrink-0 text-center space-y-2.5">
                  <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
                    {peerStatusByChatId[activeChatId]?.status === 'deleted'
                      ? (peerStatusByChatId[activeChatId] as { status: 'deleted'; reason: string })
                          .reason
                      : 'This account no longer exists.'}
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowNewChat(true)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors"
                  >
                    <MessageSquarePlus className="h-3.5 w-3.5" />
                    <span>Start Fresh Chat</span>
                  </button>
                </div>
              ) : conversationBlocked ? (
                <div className="px-4 pt-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 shrink-0 text-center">
                  {activeThread.blockedByMe ? (
                    <button
                      type="button"
                      onClick={() => handleToggleBlockPeer(activeThread)}
                      className="inline-flex items-center gap-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
                    >
                      <Ban className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400" />
                      <span>You blocked this user. Tap to unblock.</span>
                    </button>
                  ) : (
                    <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      You cannot reply to this conversation.
                    </p>
                  )}
                </div>
              ) : (
                <form
                  onSubmit={handleSendMessage}
                  className="sticky bottom-0 z-10 shrink-0 w-full px-2.5 sm:px-4 pt-2 pb-[max(0.625rem,env(safe-area-inset-bottom))] bg-[#f0f2f5] dark:bg-slate-900 border-t border-slate-200/80 dark:border-slate-800 space-y-2"
                >
                  {(imageCompressing || pendingImage) && (
                    <div className="flex items-center gap-3 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 shadow-2xs">
                      {imageCompressing ? (
                        <div className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300 py-1">
                          <span className="h-4 w-4 rounded-full border-2 border-emerald-600/30 border-t-emerald-600 animate-spin" />
                          <span>Compressing...</span>
                        </div>
                      ) : pendingImage ? (
                        <>
                          <img
                            src={pendingImage.dataUrl}
                            alt="Selected image preview"
                            className="h-14 w-14 shrink-0 rounded-lg object-cover border border-slate-200 dark:border-slate-700"
                          />
                          <div className="flex-1 min-w-0">
                            <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                              Photo ready to send
                            </p>
                            <p className="text-[11px] font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                              {formatBytes(pendingImage.originalBytes)} →{' '}
                              {formatBytes(pendingImage.compressedBytes)}
                            </p>
                            {pendingImage.exceedsCap && (
                              <p className="text-[11px] font-medium text-rose-600 dark:text-rose-400">
                                Exceeds 250 KB safe limit — choose a smaller image.
                              </p>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => setPendingImage(null)}
                            aria-label="Remove selected image"
                            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-200 hover:bg-rose-100 hover:text-rose-600 dark:hover:bg-rose-950/60 dark:hover:text-rose-300 transition-colors"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </>
                      ) : null}
                    </div>
                  )}

                  <div className="flex items-end gap-2">
                    {imagesEnabled && (
                      <>
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept="image/*"
                          onChange={handlePickImage}
                          className="hidden"
                          aria-hidden="true"
                        />
                        <button
                          type="button"
                          disabled={imageCompressing}
                          onClick={() => fileInputRef.current?.click()}
                          aria-label="Attach photo"
                          title="Send photo"
                          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-slate-200/90 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-emerald-50 hover:text-emerald-700 dark:hover:bg-emerald-950/50 dark:hover:text-emerald-400 disabled:opacity-45 transition-colors shadow-2xs"
                        >
                          <ImageIcon className="h-4 w-4" />
                        </button>
                      </>
                    )}
                    <textarea
                      ref={inputRef}
                      rows={1}
                      maxLength={2000}
                      enterKeyHint="send"
                      value={draftText}
                      onChange={(e) => {
                        setDraftText(e.target.value);
                        const el = e.currentTarget;
                        el.style.height = 'auto';
                        el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          handleSendMessage();
                        }
                      }}
                      onFocus={() => {
                        window.setTimeout(() => {
                          scrollToLatestMessage('auto');
                        }, 120);
                      }}
                      placeholder={pendingImage ? 'Add a caption...' : 'Type a message'}
                      className="flex-1 min-w-0 max-h-[120px] resize-none overflow-y-auto rounded-3xl border border-slate-200/90 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-2.5 text-base leading-snug text-slate-900 dark:text-white placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 shadow-2xs"
                    />
                    <button
                      type="submit"
                      onMouseDown={(e) => e.preventDefault()}
                      disabled={
                        imageCompressing ||
                        (!draftText.trim() && (!pendingImage || pendingImage.exceedsCap))
                      }
                      aria-label="Send message"
                      data-sending={sendingCount > 0 ? 'true' : undefined}
                      className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white hover:bg-emerald-700 active:scale-95 disabled:opacity-45 disabled:cursor-not-allowed transition-all shadow-xs"
                    >
                      <Send className="h-4 w-4" />
                    </button>
                  </div>
                </form>
              )}
            </>
          )}
        </section>
      </div>

      {/* Fullscreen Image Lightbox */}
      {lightboxImage && (
        <div
          className="fixed inset-0 z-[60] flex flex-col bg-black/92 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Image viewer"
          onClick={() => setLightboxImage(null)}
        >
          <div
            className="flex items-center justify-end gap-2 px-4 py-3 shrink-0"
            onClick={(e) => e.stopPropagation()}
          >
            <a
              href={lightboxImage.src}
              download={`nr-chat-${Date.now()}.${
                lightboxImage.src.startsWith('data:image/webp') ? 'webp' : 'jpg'
              }`}
              aria-label="Download image"
              className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20 transition-colors"
            >
              <Download className="h-5 w-5" />
            </a>
            <button
              type="button"
              onClick={() => setLightboxImage(null)}
              aria-label="Close image viewer"
              className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20 transition-colors"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
          <div className="flex-1 min-h-0 flex flex-col items-center justify-center px-4 pb-6 gap-3">
            <img
              src={lightboxImage.src}
              alt={lightboxImage.caption || 'Shared photo'}
              onClick={(e) => e.stopPropagation()}
              className="max-h-[82dvh] max-w-[94vw] object-contain rounded-lg shadow-2xl"
            />
            {lightboxImage.caption && (
              <p
                onClick={(e) => e.stopPropagation()}
                className="max-w-lg text-center text-sm text-white/90 bg-black/50 rounded-xl px-4 py-2 break-words"
              >
                {lightboxImage.caption}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Top slide-in incoming message notification banner */}
      <TopNotificationBanner
        alert={incomingBanner}
        onOpen={handleOpenChatById}
        onDismiss={dismissIncomingBanner}
      />

      {/* Permanent Delete / 2-Step Delete All Messages Confirmation Modal */}
      {permDeleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xl">
            {permDeleteTarget.mode === 'delete-all-flow' ? (
              deleteAllStep === 'choose' ? (
                <>
                  <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                    Delete All Messages
                  </h3>
                  <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                    How do you want to delete all messages in this chat?
                  </p>
                  <div className="mt-4 space-y-2">
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteAllScope('me');
                        setDeleteConfirmText('');
                        setDeleteConfirmChecked(false);
                        setDeleteAllStep('confirm');
                      }}
                      className="w-full rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/80 dark:bg-amber-950/30 px-3.5 py-2.5 text-left hover:bg-amber-100/80 dark:hover:bg-amber-950/50 transition-colors"
                    >
                      <div className="text-xs font-semibold text-amber-800 dark:text-amber-200 flex items-center gap-2">
                        <Eraser className="h-3.5 w-3.5" />
                        <span>Delete for Me</span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-amber-700/85 dark:text-amber-300/80">
                        Hides all messages for your account only.
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteAllScope('everyone');
                        setDeleteConfirmText('');
                        setDeleteConfirmChecked(false);
                        setDeleteAllStep('confirm');
                      }}
                      className="w-full rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50/80 dark:bg-rose-950/30 px-3.5 py-2.5 text-left hover:bg-rose-100/80 dark:hover:bg-rose-950/50 transition-colors"
                    >
                      <div className="text-xs font-semibold text-rose-700 dark:text-rose-300 flex items-center gap-2">
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Delete for Everyone</span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-rose-700/85 dark:text-rose-300/80">
                        Permanently deletes all messages for all participants.
                      </p>
                    </button>
                  </div>
                  <div className="mt-5 flex items-center justify-end">
                    <button
                      type="button"
                      onClick={resetDeleteAllModal}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      Cancel
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <h3
                    className={`font-display text-base font-bold ${
                      deleteAllScope === 'everyone'
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-amber-700 dark:text-amber-300'
                    }`}
                  >
                    {deleteAllScope === 'everyone'
                      ? 'Final Warning'
                      : 'Confirm Delete for Me'}
                  </h3>
                  <p
                    className={`mt-2 text-xs leading-relaxed ${
                      deleteAllScope === 'everyone'
                        ? 'text-rose-700 dark:text-rose-300 font-medium'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {deleteAllScope === 'everyone'
                      ? 'Final Warning: This will permanently delete EVERY message in this chat for everyone. It cannot be undone.'
                      : 'All messages in this chat will be hidden for your account and cleared from local cache. The other participant keeps their copy.'}
                  </p>

                  {deleteAllScope === 'everyone' && !msgActionBusy && (
                    <div className="mt-3.5 space-y-2.5 rounded-xl border border-rose-200 dark:border-rose-900/70 bg-rose-50/70 dark:bg-rose-950/30 p-3">
                      <label className="block text-[11px] font-medium text-rose-800 dark:text-rose-200">
                        Type <span className="font-mono font-bold">DELETE</span> to unlock:
                        <input
                          type="text"
                          autoComplete="off"
                          value={deleteConfirmText}
                          onChange={(e) => setDeleteConfirmText(e.target.value)}
                          placeholder="DELETE"
                          className="mt-1.5 w-full rounded-lg border border-rose-300 dark:border-rose-800 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-white focus:border-rose-500 focus:outline-none focus:ring-2 focus:ring-rose-500/20"
                        />
                      </label>
                      <label className="flex items-start gap-2 text-[11px] text-rose-800 dark:text-rose-200 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={deleteConfirmChecked}
                          onChange={(e) => setDeleteConfirmChecked(e.target.checked)}
                          className="mt-0.5 h-3.5 w-3.5 rounded border-rose-400 text-rose-600 focus:ring-rose-500"
                        />
                        <span>I understand this cannot be undone</span>
                      </label>
                    </div>
                  )}

                  {msgActionBusy && (
                    <div className="mt-3.5 flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200">
                      <span className="h-3.5 w-3.5 shrink-0 rounded-full border-2 border-rose-600/30 border-t-rose-600 animate-spin" />
                      <span>{bulkDeleteProgress || 'Deleting messages...'}</span>
                    </div>
                  )}

                  <div className="mt-5 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      disabled={msgActionBusy}
                      onClick={() => {
                        setDeleteAllStep('choose');
                        setDeleteConfirmText('');
                        setDeleteConfirmChecked(false);
                      }}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                    >
                      Back
                    </button>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={msgActionBusy}
                        onClick={resetDeleteAllModal}
                        className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={
                          msgActionBusy ||
                          (deleteAllScope === 'everyone' &&
                            deleteConfirmText.trim().toUpperCase() !== 'DELETE' &&
                            !deleteConfirmChecked)
                        }
                        onClick={handleConfirmPermOrClear}
                        className={`rounded-lg px-3.5 py-2 text-xs font-semibold text-white disabled:opacity-45 disabled:cursor-not-allowed ${
                          deleteAllScope === 'me'
                            ? 'bg-amber-600 hover:bg-amber-700'
                            : 'bg-rose-600 hover:bg-rose-700'
                        }`}
                      >
                        {msgActionBusy
                          ? 'Deleting...'
                          : deleteAllScope === 'everyone'
                          ? 'Confirm Permanent Delete'
                          : 'Confirm Delete for Me'}
                      </button>
                    </div>
                  </div>
                </>
              )
            ) : (
              <>
                <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                  {permDeleteTarget.mode === 'batch'
                    ? 'Permanently delete selected?'
                    : 'Permanently delete message?'}
                </h3>
                <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                  Selected message(s) you own (or all selected as Admin) will be permanently removed from Firestore. This cannot be undone.
                </p>
                <div className="mt-5 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={msgActionBusy}
                    onClick={resetDeleteAllModal}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={msgActionBusy}
                    onClick={handleConfirmPermOrClear}
                    className="rounded-lg bg-rose-600 hover:bg-rose-700 px-3.5 py-2 text-xs font-semibold text-white disabled:opacity-50"
                  >
                    {msgActionBusy ? 'Deleting...' : 'Delete Permanently'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Transient toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none absolute bottom-[max(4.75rem,calc(env(safe-area-inset-bottom)+4.25rem))] left-1/2 -translate-x-1/2 sm:left-auto sm:translate-x-0 sm:right-5 sm:bottom-5 w-[calc(100%-2rem)] max-w-md sm:w-auto sm:max-w-sm z-50 rounded-xl bg-slate-900/95 dark:bg-slate-100/95 text-white dark:text-slate-900 px-4 py-2.5 text-xs font-medium shadow-lg text-center sm:text-left break-words"
        >
          {toast}
        </div>
      )}

      {/* Lazy-loaded Modals (mounted only when open) */}
      <Suspense fallback={null}>
        {showNewChat && (
          <NewChatModal
            isOpen={true}
            currentUser={profile}
            onClose={() => setShowNewChat(false)}
            onStartChat={handleStartChatWithPeer}
          />
        )}

        {showSettings && (
          <ProfileSettingsModal
            isOpen={true}
            profile={profile}
            threads={threads}
            emailVerified={emailVerified}
            theme={theme}
            viewportMode={viewportMode}
            isAdmin={isAdmin}
            notificationEnabled={notificationEnabled}
            notificationNotice={notificationNotice}
            onToggleNotifications={handleToggleNotifications}
            onClose={() => setShowSettings(false)}
            onToggleTheme={onToggleTheme}
            onChangeViewport={onChangeViewport}
            onRefreshAuth={onRefreshAuth}
            onSignOut={onSignOut}
            onOpenAdmin={onOpenAdmin}
          />
        )}

        {showSecurity && (
          <ChatSecurityModal
            isOpen={true}
            thread={activeThread}
            onClose={() => setShowSecurity(false)}
            onPassphraseUpdated={() => setCryptoRevision((r) => r + 1)}
          />
        )}

        {showReport && (
          <ReportUserModal
            isOpen={true}
            reporter={profile}
            thread={activeThread}
            onClose={() => setShowReport(false)}
            onSubmitted={() => showToast('Report submitted to Admin Panel.')}
          />
        )}

        {lockModalState && (
          <ChatLockModal
            isOpen={true}
            mode={lockModalState.mode}
            peerName={lockModalState.thread.peerName}
            existingLock={lockedChatsMap[lockModalState.thread.chatId] ?? null}
            onClose={() => setLockModalState(null)}
            onUnlocked={() => {
              const safePeerUid = resolvePeerUid(
                profile.uid,
                lockModalState.thread,
                lockModalState.thread.chatId
              );
              const targetId = safePeerUid
                ? getChatId(profile.uid, safePeerUid)
                : lockModalState.thread.chatId;
              setUnlockedChatIds((prev) => {
                const next = new Set(prev);
                next.add(targetId);
                return next;
              });
              if (lockModalState.openAfterUnlock) {
                setActiveChatId(targetId);
              }
            }}
            onSaveLock={(entry) => handleSaveChatLock(lockModalState.thread.chatId, entry)}
            onRemoveLock={() => handleRemoveChatLock(lockModalState.thread.chatId)}
          />
        )}

        {webrtcCall.phase !== 'idle' && (
          <CallOverlay
            phase={webrtcCall.phase}
            activeCall={webrtcCall.activeCall}
            incomingCall={webrtcCall.incomingCall}
            localStream={webrtcCall.localStream}
            remoteStream={webrtcCall.remoteStream}
            isMuted={webrtcCall.isMuted}
            isCameraOff={webrtcCall.isCameraOff}
            isSpeakerOn={webrtcCall.isSpeakerOn}
            ringBlocked={webrtcCall.ringBlocked}
            callDurationSec={webrtcCall.callDurationSec}
            connectionState={webrtcCall.connectionState}
            onAccept={() => void webrtcCall.acceptIncomingCall()}
            onDecline={() => void webrtcCall.declineIncomingCall()}
            onEnd={() => void webrtcCall.endCall()}
            onToggleMute={webrtcCall.toggleMute}
            onToggleCamera={webrtcCall.toggleCamera}
            onToggleSpeaker={webrtcCall.toggleSpeaker}
            onUnmuteRing={webrtcCall.retryRingtone}
            onNotice={showToast}
          />
        )}
      </Suspense>
    </div>
  );
};
