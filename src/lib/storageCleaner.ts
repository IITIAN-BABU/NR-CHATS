import {
  addDoc,
  collection,
  doc,
  documentId,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  updateDoc,
  writeBatch,
  type DocumentData,
  type Query,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
} from 'firebase/firestore';
import { deleteObject, ref } from 'firebase/storage';
import { clearUnprotectedChatCaches } from './chatCache';
import { ADMIN_EMAIL, auth, db, storage } from './firebaseConfig';

export type StorageCleanMode = 'all' | 'media';

export interface StoragePolicy {
  excludedChatIds: string[];
  updatedAt?: unknown;
  updatedBy?: string;
}

export interface StorageCleanProgress {
  running: boolean;
  phase: string;
  totalChats: number;
  processedChats: number;
  cleanedChats: number;
  skippedChats: number;
  deletedMessages: number;
  deletedFiles: number;
}

const MAX_BATCH_OPS = 450;

export function subscribeStoragePolicy(
  onData: (policy: StoragePolicy) => void,
  onError?: (errorCode: string, error: unknown) => void
): () => void {
  return onSnapshot(
    doc(db, 'appConfig', 'storagePolicy'),
    (snap) => {
      if (!snap.exists()) {
        onData({ excludedChatIds: [] });
        return;
      }
      const data = snap.data() as Partial<StoragePolicy>;
      const list = Array.isArray(data.excludedChatIds)
        ? data.excludedChatIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
        : [];
      onData({
        excludedChatIds: Array.from(new Set(list)),
        updatedAt: data.updatedAt,
        updatedBy: typeof data.updatedBy === 'string' ? data.updatedBy : undefined,
      });
    },
    (error) => {
      const code = (error as { code?: string })?.code || 'read-failed';
      onError?.(code, error);
    }
  );
}

export async function saveExcludedChatIds(excludedChatIds: string[]): Promise<void> {
  const unique = Array.from(new Set(excludedChatIds.filter((id) => typeof id === 'string' && id.length > 0)));
  await setDoc(
    doc(db, 'appConfig', 'storagePolicy'),
    {
      excludedChatIds: unique,
      updatedAt: serverTimestamp(),
      updatedBy: auth.currentUser?.email || ADMIN_EMAIL,
    },
    { merge: true }
  );
}

function isFirebaseStorageUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return (
    trimmed.startsWith('gs://') ||
    trimmed.includes('firebasestorage.googleapis.com/') ||
    trimmed.includes('firebasestorage.app/')
  );
}

export function isMediaMessageDoc(data: Record<string, unknown>): boolean {
  const msgType = typeof data.type === 'string' ? data.type.toLowerCase() : '';
  if (msgType === 'image' || msgType === 'video' || msgType === 'audio' || msgType === 'file') {
    return true;
  }
  if (typeof data.storagePath === 'string' && data.storagePath.trim().length > 0) {
    return true;
  }
  if (typeof data.imageData === 'string' && data.imageData.trim().length > 0) {
    return true;
  }
  for (const field of ['imageUrl', 'mediaUrl', 'audioUrl', 'videoUrl', 'fileUrl']) {
    const val = data[field];
    if (typeof val === 'string' && val.trim().length > 0) {
      return true;
    }
  }
  return false;
}

function collectStorageTargets(data: Record<string, unknown>): string[] {
  const targets = new Set<string>();
  if (typeof data.storagePath === 'string' && data.storagePath.trim().length > 0) {
    targets.add(data.storagePath.trim());
  }
  for (const field of ['imageUrl', 'mediaUrl', 'audioUrl', 'videoUrl', 'fileUrl', 'imageData']) {
    const val = data[field];
    if (isFirebaseStorageUrl(val)) {
      targets.add(val.trim());
    }
  }
  return Array.from(targets);
}

async function deleteStorageTargetsSafe(targets: string[]): Promise<number> {
  let deleted = 0;
  for (const target of targets) {
    try {
      await deleteObject(ref(storage, target));
      deleted += 1;
    } catch (err) {
      const code = String((err as { code?: string })?.code ?? '').toLowerCase();
      if (code.includes('object-not-found') || code.includes('invalid-url') || code.includes('bucket-not-found')) {
        continue;
      }
      // Do not abort the entire clean if a single file is missing or unavailable
      console.warn('[NR CHATS] Storage delete skipped for target:', { target, code });
    }
  }
  return deleted;
}

async function resetCleanedChatDoc(chatId: string): Promise<void> {
  const chatRef = doc(db, 'chats', chatId);
  try {
    await updateDoc(chatRef, {
      lastMessage: '',
      lastMessageAt: null,
      unreadCounts: {},
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Fallback if published rules reject null lastMessageAt
    try {
      await updateDoc(chatRef, {
        lastMessage: '',
        unreadCounts: {},
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Continue wiping remaining chats even if metadata reset fails
    }
  }
}

export async function runStorageClean(params: {
  mode: StorageCleanMode;
  excludedChatIds: string[];
  onProgress: (progress: StorageCleanProgress) => void;
}): Promise<StorageCleanProgress> {
  const { mode, excludedChatIds, onProgress } = params;
  const excludedSet = new Set(excludedChatIds);

  const progress: StorageCleanProgress = {
    running: true,
    phase: 'Scanning chats...',
    totalChats: 0,
    processedChats: 0,
    cleanedChats: 0,
    skippedChats: 0,
    deletedMessages: 0,
    deletedFiles: 0,
  };
  onProgress({ ...progress });

  const chatsSnap = await getDocs(collection(db, 'chats'));
  progress.totalChats = chatsSnap.size;
  onProgress({ ...progress });

  for (const chatDoc of chatsSnap.docs) {
    const chatId = chatDoc.id;
    progress.processedChats += 1;

    if (excludedSet.has(chatId)) {
      progress.skippedChats += 1;
      progress.phase = `Skipping protected chat (${progress.processedChats}/${progress.totalChats})`;
      onProgress({ ...progress });
      continue;
    }

    progress.phase = `Cleaning chat ${progress.processedChats}/${progress.totalChats}...`;
    onProgress({ ...progress });

    const messagesCol = collection(db, 'chats', chatId, 'messages');
    let deletedInChat = 0;

    if (mode === 'all') {
      // In full-wipe mode, repeatedly fetch & delete up to 450 docs per batch until empty
      while (true) {
        const snap = await getDocs(query(messagesCol, limit(MAX_BATCH_OPS)));
        if (snap.empty) break;

        const batch = writeBatch(db);
        const storageTargets: string[] = [];

        for (const msgDoc of snap.docs) {
          const data = msgDoc.data() as Record<string, unknown>;
          for (const t of collectStorageTargets(data)) {
            storageTargets.push(t);
          }
          batch.delete(msgDoc.ref);
        }

        await batch.commit();
        deletedInChat += snap.size;
        progress.deletedMessages += snap.size;

        if (storageTargets.length > 0) {
          progress.deletedFiles += await deleteStorageTargetsSafe(storageTargets);
        }

        onProgress({ ...progress });
        if (snap.size < MAX_BATCH_OPS) break;
      }
    } else {
      // In media-only mode, paginate with documentId cursor so non-media docs are skipped safely
      let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
      while (true) {
        const pageQuery: Query<DocumentData> = cursor
          ? query(messagesCol, orderBy(documentId()), startAfter(cursor), limit(MAX_BATCH_OPS))
          : query(messagesCol, orderBy(documentId()), limit(MAX_BATCH_OPS));
        const snap: QuerySnapshot<DocumentData> = await getDocs(pageQuery);
        if (snap.empty) break;

        cursor = snap.docs[snap.docs.length - 1];
        const batch = writeBatch(db);
        let batchOps = 0;
        const storageTargets: string[] = [];

        for (const msgDoc of snap.docs) {
          const data = msgDoc.data() as Record<string, unknown>;
          if (!isMediaMessageDoc(data)) continue;
          for (const t of collectStorageTargets(data)) {
            storageTargets.push(t);
          }
          batch.delete(msgDoc.ref);
          batchOps += 1;
        }

        if (batchOps > 0) {
          await batch.commit();
          deletedInChat += batchOps;
          progress.deletedMessages += batchOps;
        }

        if (storageTargets.length > 0) {
          progress.deletedFiles += await deleteStorageTargetsSafe(storageTargets);
        }

        onProgress({ ...progress });
        if (snap.size < MAX_BATCH_OPS) break;
      }
    }

    if (mode === 'all' || deletedInChat > 0) {
      await resetCleanedChatDoc(chatId);
      progress.cleanedChats += 1;
    }
    onProgress({ ...progress });
  }

  progress.phase = 'Clearing local caches...';
  onProgress({ ...progress });
  clearUnprotectedChatCaches(excludedChatIds);

  progress.phase = 'Writing audit log...';
  onProgress({ ...progress });
  try {
    await addDoc(collection(db, 'adminLogs'), {
      action: 'STORAGE_CLEAN',
      mode,
      deletedBy: auth.currentUser?.email || ADMIN_EMAIL,
      deletedAt: serverTimestamp(),
      deletedChatsCount: progress.cleanedChats,
      skippedChatsCount: progress.skippedChats,
      deletedMessagesCount: progress.deletedMessages,
      deletedFilesCount: progress.deletedFiles,
      excludedChatIdsCount: excludedChatIds.length,
    });
  } catch (logErr) {
    console.warn('[NR CHATS] Could not write adminLogs summary:', logErr);
  }

  progress.running = false;
  progress.phase = 'Complete';
  onProgress({ ...progress });
  return progress;
}
