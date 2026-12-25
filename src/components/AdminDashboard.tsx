import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { sendEmailVerification } from 'firebase/auth';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  type DocumentData,
  type DocumentReference,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  type QueryDocumentSnapshot,
  runTransaction,
  serverTimestamp,
  setDoc,
  startAfter,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Ban,
  CheckCircle2,
  Database,
  Eye,
  Flag,
  Hash,
  Image as ImageIcon,
  ImageOff,
  KeyRound,
  Lock,
  LogOut,
  MailCheck,
  MessageSquare,
  Phone,
  PhoneOff,
  Power,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  Unlink,
  Users,
  UserX,
  Video,
  VideoOff,
  X,
} from 'lucide-react';
import { useBackHandler } from '../hooks/useBackNavigation';
import { AdminStorageCleaner } from './AdminStorageCleaner';
import { purgeDeletedEntityFromAllCaches } from '../lib/chatCache';
import {
  DEFAULT_APP_CONTROLS,
  subscribeAppControls,
  type AppControls,
  type AppControlToggleKey,
} from '../lib/appControls';
import {
  decryptMessageText,
  isValidImageDataUrl,
  resolveMessageImageSrc,
} from '../lib/crypto';
import { ADMIN_EMAIL, auth, db, isAdminEmail } from '../lib/firebaseConfig';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import {
  formatChatListTime,
  formatJoinDate,
  formatMessageTime,
  formatNrNumber,
  getAvatarTone,
  getInitials,
  isValidTenDigitNumber,
  normalizeNrNumber,
} from '../lib/formatters';
import type {
  AbuseReport,
  ChatThread,
  EncryptedMessage,
  ThemeMode,
  UserAccountStatus,
  UserProfile,
} from '../types/chat';
import { BrandLogo } from './BrandLogo';
import { ThemeToggle } from './ViewportControls';

interface AdminDashboardProps {
  currentUser: UserProfile;
  emailVerified: boolean;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onOpenChats: () => void;
  onRefreshAuth: () => Promise<void>;
  onSignOut: () => void;
}

type StatusFilter = 'all' | 'active' | 'banned_deleted';
type AdminTab = 'users' | 'controls' | 'storage' | 'moderation' | 'chats';

const USERS_PAGE_SIZE = 25;

interface AdminLogEntry {
  id: string;
  action?: string;
  mode?: string;
  deletedBy?: string;
  deletedAt?: { toMillis?: () => number; toDate?: () => Date } | null;
  deletedChatsCount?: number;
  skippedChatsCount?: number;
  deletedMessagesCount?: number;
  deletedFilesCount?: number;
  targetUid?: string;
}

function getUserAccountStatus(u: UserProfile): UserAccountStatus {
  if (u.status === 'deleted' || u.isDeleted === true) return 'deleted';
  if (u.status === 'banned' || u.isBlocked === true) return 'banned';
  return 'active';
}

interface AuditMessageView extends EncryptedMessage {
  plaintext: string;
  decryptedOk: boolean;
}

interface NoticeState {
  text: string;
  note?: string;
  tone: 'success' | 'error';
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  currentUser,
  emailVerified,
  theme,
  onToggleTheme,
  onOpenChats,
  onRefreshAuth,
  onSignOut,
}) => {
  const isStrictAdmin = isAdminEmail(currentUser.email);
  const [activeTab, setActiveTab] = useState<AdminTab>('users');
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [totalUsersCount, setTotalUsersCount] = useState<number>(0);
  const [hasMoreUsers, setHasMoreUsers] = useState<boolean>(false);
  const [loadingMoreUsers, setLoadingMoreUsers] = useState<boolean>(false);
  const [lookupBusy, setLookupBusy] = useState<boolean>(false);
  const lastUserDocRef = useRef<QueryDocumentSnapshot<DocumentData> | null>(null);
  const [reports, setReports] = useState<AbuseReport[]>([]);
  const [adminLogs, setAdminLogs] = useState<AdminLogEntry[]>([]);
  const [adminLogsLoading, setAdminLogsLoading] = useState<boolean>(false);
  const [claimedNumbersCount, setClaimedNumbersCount] = useState(0);
  const [chatThreadsCount, setChatThreadsCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [reportFilter, setReportFilter] = useState<'all' | 'open' | 'resolved'>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<{
    type: 'block' | 'restore' | 'release' | 'delete';
    user: UserProfile;
  } | null>(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [clearRelatedOnDelete, setClearRelatedOnDelete] = useState(true);
  const [dismissedReportIds, setDismissedReportIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(`nr_chats_admin_dismissed_reports_${currentUser.uid}`);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [verifySending, setVerifySending] = useState(false);
  const [controls, setControls] = useState<AppControls>(() => ({ ...DEFAULT_APP_CONTROLS }));
  const [controlsStatus, setControlsStatus] = useState<string>('SYNCED');
  const [controlsBusyKey, setControlsBusyKey] = useState<AppControlToggleKey | null>(null);

  // Manage / Reserve / Reassign Virtual ID modal state
  const [manageIdUser, setManageIdUser] = useState<UserProfile | null>(null);
  const [manageIdInput, setManageIdInput] = useState('');
  const [manageIdMode, setManageIdMode] = useState<'reassign' | 'reserve'>('reassign');
  const [manageIdTargetUid, setManageIdTargetUid] = useState('');
  const [manageIdBusy, setManageIdBusy] = useState(false);
  const [manageIdError, setManageIdError] = useState<string | null>(null);

  // Flagged-account thread audit modal state
  const [auditTarget, setAuditTarget] = useState<{
    uid: string;
    name: string;
    nrNumber: string;
    reason?: string;
  } | null>(null);
  const [auditThreads, setAuditThreads] = useState<ChatThread[]>([]);
  const [auditThreadsLoading, setAuditThreadsLoading] = useState(false);
  const [selectedAuditThread, setSelectedAuditThread] = useState<ChatThread | null>(null);
  const [auditMessages, setAuditMessages] = useState<AuditMessageView[]>([]);
  const [auditMessagesLoading, setAuditMessagesLoading] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);

  // All Chat History tab state (Admin only, limit(50) for read-cost safety)
  const [allChats, setAllChats] = useState<ChatThread[]>([]);
  const [allChatsLoading, setAllChatsLoading] = useState(false);
  const [allChatsError, setAllChatsError] = useState<string | null>(null);
  const [allChatsSearch, setAllChatsSearch] = useState('');
  const [selectedAdminChat, setSelectedAdminChat] = useState<ChatThread | null>(null);
  const [adminChatMessages, setAdminChatMessages] = useState<AuditMessageView[]>([]);
  const [adminChatMessagesLoading, setAdminChatMessagesLoading] = useState(false);
  const [adminChatMessagesError, setAdminChatMessagesError] = useState<string | null>(null);

  const closeManageIdModal = useCallback(() => {
    setManageIdUser(null);
    setManageIdError(null);
    setManageIdInput('');
  }, []);

  const closeAuditModal = useCallback(() => {
    setAuditTarget(null);
    setAuditThreads([]);
    setSelectedAuditThread(null);
    setAuditMessages([]);
    setAuditError(null);
  }, []);

  const { requestBack: requestControlsBack } = useBackHandler(
    'admin-controls',
    activeTab === 'controls',
    () => setActiveTab('users')
  );
  const { requestBack: requestStorageBack } = useBackHandler(
    'admin-storage',
    activeTab === 'storage',
    () => setActiveTab('users')
  );
  const { requestBack: requestModerationBack } = useBackHandler(
    'admin-moderation',
    activeTab === 'moderation',
    () => setActiveTab('users')
  );
  const { requestBack: requestChatsTabBack } = useBackHandler(
    'admin-chats-tab',
    activeTab === 'chats',
    () => {
      setSelectedAdminChat(null);
      setAdminChatMessages([]);
      setAdminChatMessagesError(null);
      setActiveTab('users');
    }
  );
  const { requestBack: requestAdminChatPreviewBack } = useBackHandler(
    'admin-chats-preview',
    activeTab === 'chats' && Boolean(selectedAdminChat),
    () => {
      setSelectedAdminChat(null);
      setAdminChatMessages([]);
      setAdminChatMessagesError(null);
    }
  );
  const { requestBack: requestConfirmBack } = useBackHandler(
    'admin-confirm',
    Boolean(confirmAction),
    () => {
      setConfirmAction(null);
      setDeleteConfirmText('');
    }
  );
  const { requestBack: requestManageIdBack } = useBackHandler(
    'admin-manage-id',
    Boolean(manageIdUser),
    closeManageIdModal
  );
  const { requestBack: requestAuditBack } = useBackHandler(
    'admin-audit',
    Boolean(auditTarget),
    closeAuditModal
  );
  const { requestBack: requestAuditThreadBack } = useBackHandler(
    'admin-audit-thread',
    Boolean(auditTarget && selectedAuditThread),
    () => {
      setSelectedAuditThread(null);
      setAuditMessages([]);
      setAuditError(null);
    }
  );

  const handleHeaderBack = () => {
    if (activeTab === 'chats' && selectedAdminChat) {
      requestAdminChatPreviewBack();
    } else if (activeTab === 'chats') {
      requestChatsTabBack();
    } else if (activeTab === 'moderation') {
      requestModerationBack();
    } else if (activeTab === 'controls') {
      requestControlsBack();
    } else if (activeTab === 'storage') {
      requestStorageBack();
    } else {
      onOpenChats();
    }
  };

  const persistDismissedReportIds = useCallback(
    (nextIds: string[]) => {
      setDismissedReportIds(nextIds);
      try {
        localStorage.setItem(
          `nr_chats_admin_dismissed_reports_${currentUser.uid}`,
          JSON.stringify(nextIds.slice(-500))
        );
      } catch {
        // Ignore storage quota issues
      }
    },
    [currentUser.uid]
  );

  const loadChatsCount = useCallback(async () => {
    try {
      const chatsCountSnap = await getCountFromServer(collection(db, 'chats'));
      setChatThreadsCount(chatsCountSnap.data().count);
    } catch (err) {
      console.warn('[NR CHATS] Admin chats count refresh skipped:', err);
    }
  }, []);

  const loadAdminData = useCallback(async (isManual = false) => {
    if (isManual) setRefreshing(true);
    else setLoading(true);
    setNotice(null);

      try {
        const [usersSnap, usersCountSnap, numbersCountSnap, chatsCountSnap, reportsSnap] =
          await Promise.all([
            getDocs(
              query(collection(db, 'users'), orderBy('createdAt', 'desc'), limit(USERS_PAGE_SIZE))
            ),
            getCountFromServer(collection(db, 'users')),
            getCountFromServer(collection(db, 'numbers')),
            getCountFromServer(collection(db, 'chats')),
            getDocs(query(collection(db, 'reports'), orderBy('createdAt', 'desc'), limit(100))),
          ]);

        lastUserDocRef.current =
          usersSnap.docs.length > 0 ? usersSnap.docs[usersSnap.docs.length - 1] : null;
        setHasMoreUsers(usersSnap.size === USERS_PAGE_SIZE);
        setUsers(
          usersSnap.docs.map((d) => {
            const data = d.data() as UserProfile;
            return { ...data, uid: data.uid || d.id };
          })
        );
        setTotalUsersCount(usersCountSnap.data().count);
        setClaimedNumbersCount(numbersCountSnap.data().count);
        setChatThreadsCount(chatsCountSnap.data().count);
        setReports(
          reportsSnap.docs.map((d) => {
            const data = d.data() as AbuseReport;
            return { ...data, id: data.id || d.id };
          })
        );
      } catch (err) {
        const friendly = handleFirestoreError(err, OperationType.LIST, 'users');
        setNotice({ text: friendly, tone: 'error' });
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    }, []);

  const handleLoadMoreUsers = useCallback(async () => {
    if (loadingMoreUsers || !hasMoreUsers || !lastUserDocRef.current) return;
    setLoadingMoreUsers(true);
    try {
      const nextSnap = await getDocs(
        query(
          collection(db, 'users'),
          orderBy('createdAt', 'desc'),
          startAfter(lastUserDocRef.current),
          limit(USERS_PAGE_SIZE)
        )
      );
      lastUserDocRef.current =
        nextSnap.docs.length > 0 ? nextSnap.docs[nextSnap.docs.length - 1] : lastUserDocRef.current;
      setHasMoreUsers(nextSnap.size === USERS_PAGE_SIZE);

      if (!nextSnap.empty) {
        const incoming = nextSnap.docs.map((d) => {
          const data = d.data() as UserProfile;
          return { ...data, uid: data.uid || d.id };
        });
        setUsers((prev) => {
          const seen = new Set(prev.map((u) => u.uid));
          const merged = [...prev];
          for (const item of incoming) {
            if (!seen.has(item.uid)) {
              seen.add(item.uid);
              merged.push(item);
            }
          }
          return merged;
        });
      }
    } catch (err) {
      const friendly = handleFirestoreError(err, OperationType.LIST, 'users');
      setNotice({ text: friendly, tone: 'error' });
    } finally {
      setLoadingMoreUsers(false);
    }
  }, [hasMoreUsers, loadingMoreUsers]);

  const handleExactNrLookup = useCallback(async () => {
    const digits = searchTerm.replace(/\D/g, '');
    if (digits.length !== 10 || lookupBusy) return;
    setLookupBusy(true);
    try {
      const claimSnap = await getDoc(doc(db, 'numbers', digits));
      if (!claimSnap.exists()) {
        setNotice({ text: `No account owns NR Virtual ID ${formatNrNumber(digits)}.`, tone: 'error' });
        return;
      }
      const ownerUid = String((claimSnap.data() as { ownerUid?: string }).ownerUid || '');
      if (!ownerUid) return;
      const userSnap = await getDoc(doc(db, 'users', ownerUid));
      if (!userSnap.exists()) {
        setNotice({ text: 'Owner profile document not found.', tone: 'error' });
        return;
      }
      const found = { ...(userSnap.data() as UserProfile), uid: userSnap.id };
      setUsers((prev) => (prev.some((u) => u.uid === found.uid) ? prev : [found, ...prev]));
      setActiveTab('users');
    } catch (err) {
      const code = (err as { code?: string })?.code || 'lookup-failed';
      setNotice({ text: code, tone: 'error' });
    } finally {
      setLookupBusy(false);
    }
  }, [lookupBusy, searchTerm]);

  useEffect(() => {
    if (!isStrictAdmin || activeTab !== 'moderation') return;
    let cancelled = false;
    setAdminLogsLoading(true);
    getDocs(query(collection(db, 'adminLogs'), orderBy('deletedAt', 'desc'), limit(25)))
      .then((snap) => {
        if (cancelled) return;
        setAdminLogs(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AdminLogEntry, 'id'>) }))
        );
      })
      .catch(() => {
        if (!cancelled) setAdminLogs([]);
      })
      .finally(() => {
        if (!cancelled) setAdminLogsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeTab, isStrictAdmin]);

  useEffect(() => {
    if (!isStrictAdmin) return;
    return subscribeAppControls(
      (data) => {
        setControls(data);
        setControlsStatus((prev) => (prev === 'SAVING...' ? prev : 'SYNCED'));
      },
      (code) => {
        setControlsStatus(code);
      }
    );
  }, [isStrictAdmin]);

  const handleToggleControl = async (key: AppControlToggleKey, nextValue: boolean) => {
    if (!isStrictAdmin || controlsBusyKey !== null) return;
    setControlsBusyKey(key);
    setControlsStatus('SAVING...');
    setNotice(null);
    try {
      await setDoc(
        doc(db, 'appConfig', 'controls'),
        {
          [key]: nextValue,
          updatedAt: serverTimestamp(),
          updatedBy: auth.currentUser?.email || 'rjmathematician0007@gmail.com',
        },
        { merge: true }
      );
      setControls((prev) => ({ ...prev, [key]: nextValue }));
      setControlsStatus('SYNCED');
    } catch (err) {
      const code = (err as { code?: string })?.code || 'write-failed';
      setControlsStatus(code);
      setNotice({ text: code, tone: 'error' });
    } finally {
      setControlsBusyKey(null);
    }
  };

  // Live listener for Admin "All Chat History" tab (strictly limit(50) for read-cost safety)
  useEffect(() => {
    if (!isStrictAdmin || activeTab !== 'chats') {
      setSelectedAdminChat(null);
      setAdminChatMessages([]);
      setAdminChatMessagesError(null);
      return;
    }

    let cancelled = false;
    let activeUnsub: (() => void) | null = null;
    setAllChatsLoading(true);
    setAllChatsError(null);

    const sortThreads = (list: ChatThread[]) => {
      list.sort((a, b) => {
        const bMs = b.updatedAt?.toMillis?.() ?? b.lastMessageAt?.toMillis?.() ?? 0;
        const aMs = a.updatedAt?.toMillis?.() ?? a.lastMessageAt?.toMillis?.() ?? 0;
        return bMs - aMs;
      });
      return list;
    };

    const attachChatsListener = (useOrderedQuery: boolean) => {
      const q = useOrderedQuery
        ? query(collection(db, 'chats'), orderBy('updatedAt', 'desc'), limit(50))
        : query(collection(db, 'chats'), limit(50));

      activeUnsub = onSnapshot(
        q,
        (snapshot) => {
          if (cancelled) return;
          const rows = snapshot.docs.map((d) => {
            const data = d.data() as Partial<ChatThread>;
            return {
              ...data,
              chatId: data.chatId || d.id,
              participantIds: Array.isArray(data.participantIds)
                ? data.participantIds
                : Array.isArray(data.participants)
                ? data.participants
                : [],
              participantNames: data.participantNames || {},
              participantNumbers: data.participantNumbers || {},
            } as ChatThread;
          });
          setAllChats(sortThreads(rows));
          setAllChatsLoading(false);
        },
        (err) => {
          if (cancelled) return;
          const code = (err as { code?: string })?.code || '';
          if (useOrderedQuery && code === 'failed-precondition') {
            if (activeUnsub) activeUnsub();
            attachChatsListener(false);
            return;
          }
          const friendly = handleFirestoreError(err, OperationType.LIST, 'chats');
          setAllChatsError(friendly);
          setAllChatsLoading(false);
        }
      );
    };

    attachChatsListener(true);

    return () => {
      cancelled = true;
      if (activeUnsub) activeUnsub();
    };
  }, [activeTab]);

  // Live read-only message preview listener for the selected chat in "All Chat History"
  useEffect(() => {
    if (!isStrictAdmin || activeTab !== 'chats' || !selectedAdminChat) {
      setAdminChatMessages([]);
      setAdminChatMessagesLoading(false);
      setAdminChatMessagesError(null);
      return;
    }

    let cancelled = false;
    const thread = selectedAdminChat;
    const targetChatId = thread.chatId;
    setAdminChatMessagesLoading(true);
    setAdminChatMessagesError(null);

    const messagesQuery = query(
      collection(db, 'chats', targetChatId, 'messages'),
      orderBy('createdAt', 'asc'),
      limit(100)
    );

    const unsubMessages = onSnapshot(
      messagesQuery,
      (snapshot) => {
        if (cancelled) return;
        const raw = snapshot.docs.map((d) => {
          const data = d.data() as EncryptedMessage;
          return { ...data, id: data.id || d.id };
        });

        void Promise.all(
          raw.map(async (m) => {
            if (m.isDeletedForEveryone) {
              return {
                ...m,
                plaintext: 'This message was deleted',
                decryptedOk: true,
              } satisfies AuditMessageView;
            }
            const imgSrc = resolveMessageImageSrc(m);
            if (m.type === 'image' || Boolean(imgSrc)) {
              const caption =
                typeof m.caption === 'string' && m.caption.trim()
                  ? m.caption.trim()
                  : typeof m.text === 'string' && !isValidImageDataUrl(m.text.trim())
                  ? m.text.trim()
                  : '';
              return {
                ...m,
                ...(imgSrc ? { imageData: imgSrc } : {}),
                plaintext: caption ? `📷 ${caption}` : '📷 Photo',
                decryptedOk: true,
              } satisfies AuditMessageView;
            }
            if ((!m.ciphertext || !m.iv) && typeof m.text === 'string') {
              return {
                ...m,
                plaintext: m.text,
                decryptedOk: true,
              } satisfies AuditMessageView;
            }
            const res = await decryptMessageText(
              m.ciphertext || '',
              m.iv || '',
              m.chatId || targetChatId,
              thread.participantIds,
              ''
            );
            return {
              ...m,
              plaintext: res.ok
                ? res.text
                : 'Protected by custom passphrase — unreadable even to Admin',
              decryptedOk: res.ok,
            } satisfies AuditMessageView;
          })
        ).then((decoded) => {
          if (cancelled) return;
          setAdminChatMessages(decoded);
          setAdminChatMessagesLoading(false);
        });
      },
      (err) => {
        if (cancelled) return;
        const friendly = handleFirestoreError(
          err,
          OperationType.LIST,
          `chats/${targetChatId}/messages`
        );
        setAdminChatMessagesError(friendly);
        setAdminChatMessagesLoading(false);
      }
    );

    return () => {
      cancelled = true;
      unsubMessages();
    };
  }, [activeTab, selectedAdminChat]);

  const filteredAllChats = useMemo(() => {
    const q = allChatsSearch.trim().toLowerCase();
    const digitsQuery = normalizeNrNumber(allChatsSearch);
    if (!q) return allChats;
    return allChats.filter((thread) => {
      const numbers = Object.values(thread.participantNumbers || {});
      const names = Object.values(thread.participantNames || {});
      if (digitsQuery && numbers.some((n) => normalizeNrNumber(n).includes(digitsQuery))) {
        return true;
      }
      if (names.some((name) => name.toLowerCase().includes(q))) {
        return true;
      }
      return thread.chatId.toLowerCase().includes(q);
    });
  }, [allChats, allChatsSearch]);

  // Live Firestore listeners so deletions, bans, Virtual ID changes, and reports sync immediately
  useEffect(() => {
    setLoading(true);
    setNotice(null);
    loadChatsCount();

    const usersQuery = query(collection(db, 'users'), orderBy('createdAt', 'desc'), limit(200));
    const reportsQuery = query(collection(db, 'reports'), orderBy('createdAt', 'desc'), limit(150));
    const numbersQuery = query(collection(db, 'numbers'), limit(500));

    const unsubUsers = onSnapshot(
      usersQuery,
      (snapshot) => {
        setUsers(
          snapshot.docs.map((d) => {
            const data = d.data() as UserProfile;
            return { ...data, uid: data.uid || d.id };
          })
        );
        setLoading(false);
      },
      (error) => {
        setLoading(false);
        const friendly = handleFirestoreError(error, OperationType.LIST, 'users');
        setNotice({ text: friendly, tone: 'error' });
      }
    );

    const unsubReports = onSnapshot(
      reportsQuery,
      (snapshot) => {
        setReports(
          snapshot.docs.map((d) => {
            const data = d.data() as AbuseReport;
            return { ...data, id: data.id || d.id };
          })
        );
      },
      (error) => {
        console.warn('[NR CHATS] Admin reports live listener error:', error);
      }
    );

    const unsubNumbers = onSnapshot(
      numbersQuery,
      (snapshot) => {
        setClaimedNumbersCount(snapshot.size);
      },
      (error) => {
        console.warn('[NR CHATS] Admin numbers live listener error:', error);
      }
    );

    return () => {
      unsubUsers();
      unsubReports();
      unsubNumbers();
    };
  }, [loadChatsCount]);

  const handleSetUserLifecycle = async (
    target: UserProfile,
    nextStatus: UserAccountStatus
  ) => {
    if (target.uid === currentUser.uid || isAdminEmail(target.email)) {
      setNotice({ text: 'The primary Admin account cannot be restricted or deleted.', tone: 'error' });
      setConfirmAction(null);
      return;
    }

    setBusyId(target.uid);
    setConfirmAction(null);
    setNotice(null);

    const nextBlocked = nextStatus !== 'active';
    const nextDeleted = nextStatus === 'deleted';
    const basePayload = {
      isBlocked: nextBlocked,
      isDeleted: nextDeleted,
      deletedAt: nextDeleted ? serverTimestamp() : null,
      updatedAt: serverTimestamp(),
    };

    try {
      let wroteStatusField = true;
      try {
        await updateDoc(doc(db, 'users', target.uid), {
          ...basePayload,
          status: nextStatus,
        });
      } catch (primaryErr) {
        const code = String((primaryErr as { code?: string })?.code ?? '');
        if (code === 'permission-denied') {
          console.warn(
            '[NR CHATS] Update with status field rejected; retrying with isBlocked/isDeleted fields:',
            primaryErr
          );
          await updateDoc(doc(db, 'users', target.uid), basePayload);
          wroteStatusField = false;
        } else {
          throw primaryErr;
        }
      }

      setUsers((prev) =>
        prev.map((u) =>
          u.uid === target.uid
            ? {
                ...u,
                status: nextStatus,
                isBlocked: nextBlocked,
                isDeleted: nextDeleted,
              }
            : u
        )
      );

      const label =
        nextStatus === 'banned'
          ? `${target.displayName} has been banned and signed out immediately.`
          : nextStatus === 'deleted'
          ? `${target.displayName} has been soft deleted. You can restore them anytime or delete permanently.`
          : `${target.displayName} has been restored and can chat again immediately.`;

      setNotice({
        text: label,
        note: wroteStatusField
          ? undefined
          : 'Re-publish firestore.rules in Firebase Console to also persist the status field.',
        tone: 'success',
      });
    } catch (err) {
      const friendly = handleFirestoreError(err, OperationType.UPDATE, `users/${target.uid}`);
      setNotice({ text: friendly, tone: 'error' });
    } finally {
      setBusyId(null);
    }
  };

  const handleReclaimNumber = async (target: UserProfile) => {
    if (!target.nrNumber) return;
    setBusyId(target.uid);
    setConfirmAction(null);
    setNotice(null);
    try {
      const releasedNum = target.nrNumber;
      const batch = writeBatch(db);
      batch.delete(doc(db, 'numbers', releasedNum));
      batch.update(doc(db, 'users', target.uid), {
        nrNumber: '',
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      setUsers((prev) =>
        prev.map((u) => (u.uid === target.uid ? { ...u, nrNumber: '' } : u))
      );
      setClaimedNumbersCount((c) => Math.max(0, c - 1));
      setNotice({
        text: `Reclaimed Virtual ID ${formatNrNumber(releasedNum)} from ${target.displayName}.`,
        tone: 'success',
      });
    } catch (err) {
      const friendly = handleFirestoreError(
        err,
        OperationType.WRITE,
        `numbers/${target.nrNumber}`
      );
      setNotice({ text: friendly, tone: 'error' });
    } finally {
      setBusyId(null);
    }
  };

  const clearReportsForIds = async (targetReports: AbuseReport[]) => {
    if (targetReports.length === 0) return { deletedCount: 0, dismissedCount: 0 };
    let deletedCount = 0;
    const toDismissLocally: string[] = [];

    try {
      const batch = writeBatch(db);
      targetReports.forEach((r) => {
        batch.delete(doc(db, 'reports', r.id));
      });
      await batch.commit();
      deletedCount = targetReports.length;
    } catch (err) {
      console.warn('[NR CHATS] Could not delete report docs; dismissing from Admin view:', err);
      toDismissLocally.push(...targetReports.map((r) => r.id));
    }

    const removedIds = new Set(targetReports.map((r) => r.id));
    setReports((prev) => prev.filter((r) => !removedIds.has(r.id)));
    if (toDismissLocally.length > 0) {
      const nextDismissed = Array.from(new Set([...dismissedReportIds, ...toDismissLocally]));
      persistDismissedReportIds(nextDismissed);
    }

    return { deletedCount, dismissedCount: toDismissLocally.length };
  };

  const commitDeletesInChunks = async (
    refs: DocumentReference[],
    maxBatchSize = 450
  ): Promise<void> => {
    for (let i = 0; i < refs.length; i += maxBatchSize) {
      const chunk = refs.slice(i, i + maxBatchSize);
      const batch = writeBatch(db);
      chunk.forEach((ref) => batch.delete(ref));
      await batch.commit();
    }
  };

  const handleDeleteUser = async (target: UserProfile, clearRelated: boolean) => {
    if (target.uid === currentUser.uid || isAdminEmail(target.email)) {
      setNotice({ text: 'The primary Admin account cannot be deleted.', tone: 'error' });
      setConfirmAction(null);
      setDeleteConfirmText('');
      return;
    }

    setBusyId(target.uid);
    setConfirmAction(null);
    setDeleteConfirmText('');
    setNotice(null);
    try {
      const previousNumber = target.nrNumber;
      const deletedChatIdSet = new Set<string>();
      const chatRefMap = new Map<string, DocumentReference>();

      // 1. Find ALL chats where participantIds (or legacy participants) contains target.uid
      const primaryChatsSnap = await getDocs(
        query(collection(db, 'chats'), where('participantIds', 'array-contains', target.uid))
      );
      primaryChatsSnap.docs.forEach((d) => {
        deletedChatIdSet.add(d.id);
        chatRefMap.set(d.id, d.ref);
      });

      try {
        const legacyChatsSnap = await getDocs(
          query(collection(db, 'chats'), where('participants', 'array-contains', target.uid))
        );
        legacyChatsSnap.docs.forEach((d) => {
          deletedChatIdSet.add(d.id);
          chatRefMap.set(d.id, d.ref);
        });
      } catch {
        // Ignore legacy fallback query errors
      }

      const deletedChatIds = Array.from(deletedChatIdSet);
      const chatRefs = Array.from(chatRefMap.values());

      // 2. Cascade hard-delete EVERY message in chats/{chatId}/messages (batches of max 450 ops)
      const messageRefs: DocumentReference[] = [];
      for (const chatId of deletedChatIds) {
        const messagesSnap = await getDocs(collection(db, 'chats', chatId, 'messages'));
        messagesSnap.docs.forEach((m) => messageRefs.push(m.ref));
      }

      if (messageRefs.length > 0) {
        await commitDeletesInChunks(messageRefs, 450);
      }

      // 3. Permanently delete every parent chats/{chatId} document (batches of max 450 ops)
      if (chatRefs.length > 0) {
        await commitDeletesInChunks(chatRefs, 450);
      }

      // 4. Delete numbers/{nrNumber} lock (if it exists and belongs to target.uid) and users/{uid}
      const profileAndNumberRefs: DocumentReference[] = [doc(db, 'users', target.uid)];
      let deletedNumberDoc = false;

      if (previousNumber) {
        const numRef = doc(db, 'numbers', previousNumber);
        const numSnap = await getDoc(numRef);
        if (numSnap.exists() && numSnap.data()?.ownerUid === target.uid) {
          profileAndNumberRefs.unshift(numRef);
          deletedNumberDoc = true;
        }
      }

      await commitDeletesInChunks(profileAndNumberRefs, 450);

      // 5. Purge any cached entries referencing target.uid or deleted chatIds from localStorage
      purgeDeletedEntityFromAllCaches(target.uid, deletedChatIds);

      // 6. Write minimal non-recoverable admin log entry (NO message content)
      try {
        await addDoc(collection(db, 'adminLogs'), {
          action: 'PERMANENT_DELETE',
          targetUid: target.uid,
          deletedBy: currentUser.email,
          deletedAt: serverTimestamp(),
          deletedChatsCount: chatRefs.length,
          deletedMessagesCount: messageRefs.length,
        });
      } catch (logErr) {
        console.warn('[NR CHATS] Could not write adminLogs entry:', logErr);
      }

      // 7. Immediately reflect purge in Admin UI state
      setUsers((prev) => prev.filter((u) => u.uid !== target.uid));
      setAllChats((prev) => prev.filter((c) => !deletedChatIdSet.has(c.chatId)));
      if (selectedAdminChat && deletedChatIdSet.has(selectedAdminChat.chatId)) {
        setSelectedAdminChat(null);
        setAdminChatMessages([]);
      }
      if (deletedNumberDoc) {
        setClaimedNumbersCount((c) => Math.max(0, c - 1));
      }
      if (chatRefs.length > 0) {
        setChatThreadsCount((c) => Math.max(0, c - chatRefs.length));
      }
      if (manageIdUser?.uid === target.uid) {
        closeManageIdModal();
      }
      if (auditTarget?.uid === target.uid) {
        closeAuditModal();
      }

      let clearedText = '';
      if (chatRefs.length > 0 || messageRefs.length > 0) {
        clearedText += `, ${chatRefs.length} chat${chatRefs.length === 1 ? '' : 's'}, and ${messageRefs.length} message${messageRefs.length === 1 ? '' : 's'}`;
      }
      if (clearRelated) {
        const relatedReports = reports.filter(
          (r) => r.reportedUid === target.uid || r.reporterUid === target.uid
        );
        if (relatedReports.length > 0) {
          await clearReportsForIds(relatedReports);
          clearedText += ` and cleared ${relatedReports.length} related report${
            relatedReports.length === 1 ? '' : 's'
          }`;
        }
      }

      setNotice({
        text: `Permanently purged ${target.displayName}'s profile${
          deletedNumberDoc
            ? `, Virtual ID ${formatNrNumber(previousNumber)}`
            : ''
        }${clearedText}. No recovery backup was kept.`,
        note: 'If the Firebase Auth login credential itself should also be removed, delete it in Firebase Console → Authentication → Users.',
        tone: 'success',
      });
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      const friendly = handleFirestoreError(err, OperationType.DELETE, `users/${target.uid}`);
      setNotice({
        text:
          code === 'permission-denied'
            ? `${friendly} Make sure the updated firestore.rules (allowing Admin delete on chats/{chatId}/messages and adminLogs) are published in Firebase Console.`
            : friendly,
        tone: 'error',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDismissReport = async (report: AbuseReport) => {
    setBusyId(report.id);
    setNotice(null);
    try {
      let deletedRemote = true;
      try {
        await deleteDoc(doc(db, 'reports', report.id));
      } catch (err) {
        deletedRemote = false;
        console.warn('[NR CHATS] Report delete skipped; dismissing from Admin view:', err);
      }

      setReports((prev) => prev.filter((r) => r.id !== report.id));
      if (!deletedRemote) {
        const nextDismissed = Array.from(new Set([...dismissedReportIds, report.id]));
        persistDismissedReportIds(nextDismissed);
      }

      setNotice({
        text: deletedRemote
          ? 'Report cleared from Moderation view. Chat messages were not modified.'
          : 'Report dismissed from this Admin view. Chat messages were not modified.',
        tone: 'success',
      });
    } catch (err) {
      const friendly = handleFirestoreError(err, OperationType.DELETE, `reports/${report.id}`);
      setNotice({ text: friendly, tone: 'error' });
    } finally {
      setBusyId(null);
    }
  };

  const handleClearOrphanedReports = async (targetReports: AbuseReport[]) => {
    if (targetReports.length === 0) return;
    setRefreshing(true);
    setNotice(null);
    try {
      const { deletedCount, dismissedCount } = await clearReportsForIds(targetReports);
      setNotice({
        text:
          dismissedCount > 0 && deletedCount === 0
            ? `Dismissed ${dismissedCount} report${dismissedCount === 1 ? '' : 's'} from this Admin view. Chat messages remain untouched.`
            : `Cleared ${deletedCount} related report${deletedCount === 1 ? '' : 's'}. Chat messages remain untouched.`,
        tone: 'success',
      });
    } finally {
      setRefreshing(false);
    }
  };

  const openManageIdModal = (user: UserProfile) => {
    const isDel = getUserAccountStatus(user) === 'deleted';
    setManageIdUser(user);
    setManageIdInput(user.nrNumber || '');
    setManageIdMode(isDel ? 'reserve' : 'reassign');
    setManageIdTargetUid(isDel ? '' : user.uid);
    setManageIdError(null);
  };

  const handleSubmitManageId = async (e: React.FormEvent) => {
    e.preventDefault();
    const digits = normalizeNrNumber(manageIdInput);
    if (!isValidTenDigitNumber(digits)) {
      setManageIdError('Enter a valid 10-digit NR Virtual ID.');
      return;
    }

    if (manageIdMode === 'reassign') {
      const targetUser = users.find((u) => u.uid === manageIdTargetUid);
      if (!targetUser || getUserAccountStatus(targetUser) === 'deleted') {
        setManageIdError('Please select an active, non-deleted account to receive this ID.');
        return;
      }
    }

    setManageIdBusy(true);
    setManageIdError(null);
    try {
      await runTransaction(db, async (tx) => {
        const newNumRef = doc(db, 'numbers', digits);
        const newNumSnap = await tx.get(newNumRef);
        const existingOwnerUid = newNumSnap.exists()
          ? (newNumSnap.data()?.ownerUid as string | undefined)
          : undefined;

        if (manageIdMode === 'reserve') {
          if (existingOwnerUid && existingOwnerUid !== currentUser.uid) {
            const prevOwnerRef = doc(db, 'users', existingOwnerUid);
            const prevOwnerSnap = await tx.get(prevOwnerRef);
            if (prevOwnerSnap.exists() && prevOwnerSnap.data()?.nrNumber === digits) {
              tx.update(prevOwnerRef, {
                nrNumber: '',
                updatedAt: serverTimestamp(),
              });
            }
          }

          tx.set(newNumRef, {
            nrNumber: digits,
            ownerUid: currentUser.uid,
            displayName: 'Reserved (Admin)',
            isReserved: true,
            claimedAt: serverTimestamp(),
          });
          return;
        }

        const targetUserRef = doc(db, 'users', manageIdTargetUid);
        const targetUserSnap = await tx.get(targetUserRef);
        if (!targetUserSnap.exists()) {
          throw new Error('Target user profile no longer exists.');
        }
        const targetData = targetUserSnap.data() as UserProfile;
        if (getUserAccountStatus(targetData) === 'deleted') {
          throw new Error('Cannot assign a Virtual ID to a deleted account.');
        }

        // If the target user previously owned a different number, delete it cleanly
        if (targetData.nrNumber && targetData.nrNumber !== digits) {
          tx.delete(doc(db, 'numbers', targetData.nrNumber));
        }

        // If another user currently holds `digits`, clear their nrNumber field
        if (existingOwnerUid && existingOwnerUid !== manageIdTargetUid) {
          const prevOwnerRef = doc(db, 'users', existingOwnerUid);
          const prevOwnerSnap = await tx.get(prevOwnerRef);
          if (prevOwnerSnap.exists() && prevOwnerSnap.data()?.nrNumber === digits) {
            tx.update(prevOwnerRef, {
              nrNumber: '',
              updatedAt: serverTimestamp(),
            });
          }
        }

        tx.set(newNumRef, {
          nrNumber: digits,
          ownerUid: targetData.uid,
          displayName: targetData.displayName.slice(0, 60),
          isReserved: false,
          claimedAt: serverTimestamp(),
        });

        tx.update(targetUserRef, {
          nrNumber: digits,
          updatedAt: serverTimestamp(),
        });
      });

      await loadAdminData(true);
      setNotice({
        text:
          manageIdMode === 'reserve'
            ? `Locked & reserved Virtual ID ${formatNrNumber(digits)} (admin-only).`
            : `Assigned Virtual ID ${formatNrNumber(digits)} successfully.`,
        tone: 'success',
      });
      closeManageIdModal();
    } catch (err) {
      const friendly = handleFirestoreError(err, OperationType.WRITE, `numbers/${digits}`);
      setManageIdError(friendly);
    } finally {
      setManageIdBusy(false);
    }
  };

  const handleOpenAudit = async (target: {
    uid: string;
    name: string;
    nrNumber: string;
    reason?: string;
  }) => {
    setAuditTarget(target);
    setSelectedAuditThread(null);
    setAuditMessages([]);
    setAuditError(null);
    setAuditThreadsLoading(true);
    try {
      const snap = await getDocs(
        query(
          collection(db, 'chats'),
          where('participantIds', 'array-contains', target.uid),
          limit(50)
        )
      );
      const list = snap.docs.map((d) => d.data() as ChatThread);
      list.sort((a, b) => (b.lastMessageAt?.toMillis() ?? 0) - (a.lastMessageAt?.toMillis() ?? 0));
      setAuditThreads(list);
    } catch (err) {
      const friendly = handleFirestoreError(err, OperationType.LIST, 'chats');
      setAuditError(friendly);
    } finally {
      setAuditThreadsLoading(false);
    }
  };

  const handleSelectAuditThread = async (thread: ChatThread) => {
    setSelectedAuditThread(thread);
    setAuditMessages([]);
    setAuditError(null);
    setAuditMessagesLoading(true);
    try {
      const snap = await getDocs(
        query(
          collection(db, 'chats', thread.chatId, 'messages'),
          orderBy('createdAt', 'asc'),
          limit(100)
        )
      );
      const raw = snap.docs.map((d) => d.data() as EncryptedMessage);
      const decoded = await Promise.all(
        raw.map(async (m) => {
          if (m.isDeletedForEveryone) {
            return {
              ...m,
              plaintext: 'This message was deleted',
              decryptedOk: true,
            } satisfies AuditMessageView;
          }
          const imgSrc = resolveMessageImageSrc(m);
          if (m.type === 'image' || Boolean(imgSrc)) {
            const caption =
              typeof m.caption === 'string' && m.caption.trim()
                ? m.caption.trim()
                : typeof m.text === 'string' && !isValidImageDataUrl(m.text.trim())
                ? m.text.trim()
                : '';
            return {
              ...m,
              ...(imgSrc ? { imageData: imgSrc } : {}),
              plaintext: caption ? `📷 ${caption}` : '📷 Photo',
              decryptedOk: true,
            } satisfies AuditMessageView;
          }
          if ((!m.ciphertext || !m.iv) && typeof m.text === 'string') {
            return {
              ...m,
              plaintext: m.text,
              decryptedOk: true,
            } satisfies AuditMessageView;
          }
          // Always pass empty string for customPassphrase so Admin checks strictly with default key
          const res = await decryptMessageText(
            m.ciphertext || '',
            m.iv || '',
            m.chatId || thread.chatId,
            thread.participantIds,
            ''
          );
          return {
            ...m,
            plaintext: res.ok
              ? res.text
              : 'Protected by user custom passphrase — unreadable even to Admin',
            decryptedOk: res.ok,
          } satisfies AuditMessageView;
        })
      );
      setAuditMessages(decoded);
    } catch (err) {
      const friendly = handleFirestoreError(
        err,
        OperationType.LIST,
        `chats/${thread.chatId}/messages`
      );
      setAuditError(friendly);
    } finally {
      setAuditMessagesLoading(false);
    }
  };

  const handleResolveReport = async (report: AbuseReport, nextStatus: 'open' | 'resolved') => {
    setBusyId(report.id);
    setNotice(null);
    try {
      await updateDoc(doc(db, 'reports', report.id), {
        status: nextStatus,
        resolvedAt: nextStatus === 'resolved' ? serverTimestamp() : null,
      });
      setReports((prev) =>
        prev.map((r) => (r.id === report.id ? { ...r, status: nextStatus } : r))
      );
      setNotice({
        text:
          nextStatus === 'resolved'
            ? 'Report marked as resolved.'
            : 'Report reopened for review.',
        tone: 'success',
      });
    } catch (err) {
      const friendly = handleFirestoreError(err, OperationType.UPDATE, `reports/${report.id}`);
      setNotice({ text: friendly, tone: 'error' });
    } finally {
      setBusyId(null);
    }
  };

  const handleSendAdminVerification = async () => {
    if (!auth.currentUser) return;
    setVerifySending(true);
    setNotice(null);
    try {
      await sendEmailVerification(auth.currentUser);
      setNotice({
        text: `Verification link sent to ${auth.currentUser.email}. Click it in your inbox, then click "I’ve Verified — Refresh".`,
        tone: 'success',
      });
    } catch {
      setNotice({
        text: 'Please wait a minute before requesting another verification email.',
        tone: 'error',
      });
    } finally {
      setVerifySending(false);
    }
  };

  const filteredUsers = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return users.filter((u) => {
      const st = getUserAccountStatus(u);
      if (statusFilter === 'active' && st !== 'active') return false;
      if (statusFilter === 'banned_deleted' && st === 'active') return false;
      if (!q) return true;
      return (
        u.displayName.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.nrNumber.includes(q.replace(/\s+/g, ''))
      );
    });
  }, [users, searchTerm, statusFilter]);

  const assignableUsers = useMemo(
    () => users.filter((u) => getUserAccountStatus(u) === 'active'),
    [users]
  );

  const userIdSet = useMemo(() => new Set(users.map((u) => u.uid)), [users]);
  const dismissedReportSet = useMemo(() => new Set(dismissedReportIds), [dismissedReportIds]);

  const visibleReports = useMemo(
    () => reports.filter((r) => !dismissedReportSet.has(r.id)),
    [reports, dismissedReportSet]
  );

  const orphanedReports = useMemo(
    () =>
      loading
        ? []
        : visibleReports.filter(
            (r) => !userIdSet.has(r.reportedUid) || (Boolean(r.reporterUid) && !userIdSet.has(r.reporterUid))
          ),
    [loading, visibleReports, userIdSet]
  );

  const filteredReports = useMemo(() => {
    return visibleReports.filter((r) => {
      if (reportFilter !== 'all' && r.status !== reportFilter) return false;
      return true;
    });
  }, [visibleReports, reportFilter]);

  const openReportsCount = visibleReports.filter((r) => r.status === 'open').length;
  const activeCount = users.filter((u) => getUserAccountStatus(u) === 'active').length;
  const bannedCount = users.filter((u) => getUserAccountStatus(u) === 'banned').length;
  const deletedCount = users.filter((u) => getUserAccountStatus(u) === 'deleted').length;
  const bannedOrDeletedCount = bannedCount + deletedCount;

  return (
    <div className="min-h-screen min-h-dvh w-full max-w-full overflow-x-hidden bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      <header className="sticky top-0 z-20 w-full bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-5xl mx-auto px-3.5 sm:px-6 h-16 flex items-center justify-between gap-2 sm:gap-4">
          <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
            <button
              type="button"
              onClick={handleHeaderBack}
              aria-label={
                activeTab === 'chats' && selectedAdminChat
                  ? 'Back to All Chat History'
                  : activeTab === 'moderation' ||
                    activeTab === 'chats' ||
                    activeTab === 'controls' ||
                    activeTab === 'storage'
                  ? 'Back to Users'
                  : 'Back to Chats'
              }
              title={
                activeTab === 'chats' && selectedAdminChat
                  ? 'Back to All Chat History'
                  : activeTab === 'moderation' ||
                    activeTab === 'chats' ||
                    activeTab === 'controls' ||
                    activeTab === 'storage'
                  ? 'Back to Users'
                  : 'Back to Chats'
              }
              className="inline-flex h-9 w-9 -ml-1 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white transition-colors shrink-0"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <BrandLogo size="sm" />
            <span className="hidden sm:inline text-slate-300 dark:text-slate-700" aria-hidden="true">
              /
            </span>
            <span className="hidden sm:inline text-sm font-medium text-slate-600 dark:text-slate-300 truncate">
              {activeTab === 'controls'
                ? 'Admin Console · Controls'
                : activeTab === 'storage'
                ? 'Admin Console · Storage Cleaner'
                : activeTab === 'moderation'
                ? 'Admin Console · Reports & Logs'
                : activeTab === 'chats'
                ? 'Admin Console · All Chat History'
                : 'Admin Console'}
            </span>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={onOpenChats}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-2.5 sm:px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors whitespace-nowrap shrink-0"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Open Chats</span>
              <span className="sm:hidden">Chats</span>
            </button>
            <ThemeToggle theme={theme} onToggle={onToggleTheme} />
            <button
              type="button"
              onClick={onSignOut}
              aria-label="Sign out"
              title="Sign out"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white transition-colors"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 w-full max-w-5xl mx-auto px-3.5 sm:px-6 py-4 sm:py-6 space-y-4 overflow-x-hidden">
        {!emailVerified && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 px-4 py-3 text-xs text-amber-900 dark:text-amber-200">
            <div className="flex items-start gap-2.5">
              <MailCheck className="h-4 w-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
              <span>
                Admin email <strong>{ADMIN_EMAIL}</strong> is not verified yet. Admin access is
                unlocked, though verifying your email is still recommended.
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleSendAdminVerification}
                disabled={verifySending}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-700 disabled:opacity-60 transition-colors"
              >
                <span>{verifySending ? 'Sending...' : 'Send Verification'}</span>
              </button>
              <button
                type="button"
                onClick={async () => {
                  await onRefreshAuth();
                  loadAdminData(true);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-amber-300 dark:border-amber-800 px-2.5 py-1.5 font-semibold text-amber-900 dark:text-amber-200 hover:bg-amber-100/70 dark:hover:bg-amber-900/40 transition-colors"
              >
                <RefreshCw className="h-3 w-3" />
                <span>Refresh</span>
              </button>
            </div>
          </div>
        )}

            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div>
                <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
                  System Overview
                </h1>
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                  Manage accounts, permanent 10-Digit NR Virtual IDs, and flagged-account
                  moderation audits for {ADMIN_EMAIL}.
                </p>
              </div>
              <button
                type="button"
                onClick={() => loadAdminData(true)}
                disabled={refreshing}
                className="inline-flex items-center gap-2 self-start sm:self-auto rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                <span>Refresh Data</span>
              </button>
            </div>

            {notice && (
              <div
                role={notice.tone === 'error' ? 'alert' : 'status'}
                className={`flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${
                  notice.tone === 'error'
                    ? 'border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
                    : 'border-emerald-200 dark:border-emerald-900/70 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
                }`}
              >
                <div className="flex items-start gap-2 min-w-0">
                  {notice.tone === 'error' ? (
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  ) : (
                    <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0 space-y-1">
                    <p>{notice.text}</p>
                    {notice.note && (
                      <p className="text-xs opacity-90">{notice.note}</p>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setNotice(null)}
                  aria-label="Dismiss notice"
                  className="text-current/70 hover:text-current shrink-0 mt-0.5"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}

            {/* Sticky Top Vertical Navigation + Wrapped Tab Pills */}
            <nav
              aria-label="Admin sections"
              className="sticky top-16 z-10 -mx-3.5 sm:-mx-6 px-3.5 sm:px-6 py-2.5 bg-slate-50/95 dark:bg-slate-950/95 backdrop-blur-md border-b border-slate-200/80 dark:border-slate-800/80 flex flex-wrap items-center gap-1.5"
            >
              {(
                [
                  { id: 'users', label: `Users`, badge: `${users.length}/${Math.max(totalUsersCount, users.length)}`, icon: Users },
                  ...(isStrictAdmin
                    ? [{ id: 'controls', label: 'Controls', badge: null, icon: Power }]
                    : []),
                  ...(isStrictAdmin
                    ? [{ id: 'storage', label: 'Storage Cleaner', badge: null, icon: Database }]
                    : []),
                  { id: 'moderation', label: 'Reports / Logs', badge: String(openReportsCount), icon: Flag },
                  ...(isStrictAdmin
                    ? [{ id: 'chats', label: 'All Chats', badge: null, icon: MessageSquare }]
                    : []),
                ] as { id: AdminTab; label: string; badge: string | null; icon: React.FC<{ className?: string }> }[]
              ).map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors ${
                      active
                        ? 'bg-emerald-600 text-white shadow-xs'
                        : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span>{tab.label}</span>
                    {tab.badge && (
                      <span
                        className={`tabular-nums text-[10px] font-bold px-1.5 py-0.5 rounded-md ${
                          active
                            ? 'bg-white/20 text-white'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {tab.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>

            {/* Always-accessible Feature Kill Switches & Quick Stats on Controls or Users */}
            {isStrictAdmin && (activeTab === 'controls' || activeTab === 'users') && (
              <section
                aria-label="Feature Kill Switches"
                className="w-full rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-xs space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400">
                      <Power className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white truncate">
                        Feature Kill Switches
                      </h2>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        Synced via <span className="font-mono">appConfig/controls</span>
                      </p>
                    </div>
                  </div>
                  <div
                    role="status"
                    className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-bold tracking-wide uppercase border shrink-0 ${
                      controlsStatus === 'SYNCED'
                        ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                        : controlsStatus === 'SAVING...'
                        ? 'border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
                        : 'border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        controlsStatus === 'SYNCED'
                          ? 'bg-emerald-500'
                          : controlsStatus === 'SAVING...'
                          ? 'bg-amber-500 animate-pulse'
                          : 'bg-rose-500'
                      }`}
                    />
                    <span>{controlsStatus}</span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-3.5 py-2.5">
                    <div className="flex items-center gap-2 min-w-0">
                      {controls.callsEnabled ? (
                        <Phone className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      ) : (
                        <PhoneOff className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                      )}
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                          All Calls (Voice + Video)
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {controls.callsEnabled ? 'Enabled' : 'Disabled'}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={controlsBusyKey !== null}
                      onClick={() => void handleToggleControl('callsEnabled', !controls.callsEnabled)}
                      aria-pressed={controls.callsEnabled}
                      className={`inline-flex shrink-0 items-center justify-center w-14 rounded-lg px-2.5 py-1.5 text-xs font-bold transition-colors disabled:opacity-55 ${
                        controls.callsEnabled
                          ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                          : 'bg-rose-600 text-white hover:bg-rose-700'
                      }`}
                    >
                      {controlsBusyKey === 'callsEnabled'
                        ? '...'
                        : controls.callsEnabled
                        ? 'ON'
                        : 'OFF'}
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-3.5 py-2.5">
                    <div className="flex items-center gap-2 min-w-0">
                      {controls.videoCallsEnabled ? (
                        <Video className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      ) : (
                        <VideoOff className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                      )}
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                          Video Calls Only
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {!controls.callsEnabled
                            ? 'All calls OFF'
                            : controls.videoCallsEnabled
                            ? 'Enabled'
                            : 'Disabled'}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={controlsBusyKey !== null}
                      onClick={() =>
                        void handleToggleControl('videoCallsEnabled', !controls.videoCallsEnabled)
                      }
                      aria-pressed={controls.videoCallsEnabled}
                      className={`inline-flex shrink-0 items-center justify-center w-14 rounded-lg px-2.5 py-1.5 text-xs font-bold transition-colors disabled:opacity-55 ${
                        controls.videoCallsEnabled
                          ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                          : 'bg-rose-600 text-white hover:bg-rose-700'
                      }`}
                    >
                      {controlsBusyKey === 'videoCallsEnabled'
                        ? '...'
                        : controls.videoCallsEnabled
                        ? 'ON'
                        : 'OFF'}
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-3.5 py-2.5">
                    <div className="flex items-center gap-2 min-w-0">
                      {controls.imagesEnabled ? (
                        <ImageIcon className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      ) : (
                        <ImageOff className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                      )}
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                          Image Sending
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {controls.imagesEnabled ? 'Enabled' : 'Disabled'}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={controlsBusyKey !== null}
                      onClick={() => void handleToggleControl('imagesEnabled', !controls.imagesEnabled)}
                      aria-pressed={controls.imagesEnabled}
                      className={`inline-flex shrink-0 items-center justify-center w-14 rounded-lg px-2.5 py-1.5 text-xs font-bold transition-colors disabled:opacity-55 ${
                        controls.imagesEnabled
                          ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                          : 'bg-rose-600 text-white hover:bg-rose-700'
                      }`}
                    >
                      {controlsBusyKey === 'imagesEnabled'
                        ? '...'
                        : controls.imagesEnabled
                        ? 'ON'
                        : 'OFF'}
                    </button>
                  </div>
                </div>
              </section>
            )}

            {/* Compact KPI Summary Cards on Controls or Users */}
            {(activeTab === 'controls' || activeTab === 'users') && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="flex items-center justify-between gap-2 text-slate-500 dark:text-slate-400">
                    <span className="text-xs font-medium">Total Registered Users</span>
                    <Users className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  </div>
                  <p className="mt-2 font-display text-2xl font-bold tracking-tight tabular-nums text-slate-900 dark:text-white">
                    {loading ? '—' : Math.max(totalUsersCount, users.length).toLocaleString()}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                    Loaded: {users.length} · {activeCount} active · {bannedCount} banned · {deletedCount} deleted
                  </p>
                </div>

                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="flex items-center justify-between gap-2 text-slate-500 dark:text-slate-400">
                    <span className="text-xs font-medium">Claimed / Locked Virtual IDs</span>
                    <Hash className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  </div>
                  <p className="mt-2 font-display text-2xl font-bold tracking-tight tabular-nums text-slate-900 dark:text-white">
                    {loading ? '—' : claimedNumbersCount.toLocaleString()}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    Permanent app-only 10-digit IDs
                  </p>
                </div>

                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="flex items-center justify-between gap-2 text-slate-500 dark:text-slate-400">
                    <span className="text-xs font-medium">Active Chat Threads</span>
                    <Lock className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  </div>
                  <p className="mt-2 font-display text-2xl font-bold tracking-tight tabular-nums text-slate-900 dark:text-white">
                    {loading ? '—' : chatThreadsCount.toLocaleString()}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                    {openReportsCount} open report{openReportsCount === 1 ? '' : 's'} pending
                  </p>
                </div>
              </div>
            )}

            {/* Storage Cleaner Section (Dedicated Tab) */}
            {isStrictAdmin && activeTab === 'storage' && (
              <AdminStorageCleaner
                users={users}
                isStrictAdmin={isStrictAdmin}
                onNotice={setNotice}
                onCleanComplete={() => void loadAdminData(true)}
              />
            )}

            {/* Users Section — Full-width vertical cards + cursor pagination */}
            {activeTab === 'users' && (
              <section className="w-full rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col gap-3">
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                    <div className="relative flex-1 min-w-0">
                      <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                      <input
                        type="search"
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && searchTerm.replace(/\D/g, '').length === 10) {
                            void handleExactNrLookup();
                          }
                        }}
                        placeholder="Search name, email, or 10-Digit NR Virtual ID"
                        className="w-full rounded-xl bg-slate-100 dark:bg-slate-800/80 pl-10 pr-4 py-2 text-sm text-slate-900 dark:text-white placeholder:text-slate-500 dark:placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                      />
                    </div>
                    {searchTerm.replace(/\D/g, '').length === 10 && (
                      <button
                        type="button"
                        disabled={lookupBusy}
                        onClick={() => void handleExactNrLookup()}
                        className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                      >
                        <Hash className="h-3.5 w-3.5" />
                        <span>{lookupBusy ? 'Finding...' : 'Find Exact ID'}</span>
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(
                        [
                          { id: 'all', label: `All (${users.length})` },
                          { id: 'active', label: `Active (${activeCount})` },
                          { id: 'banned_deleted', label: `Banned / Deleted (${bannedOrDeletedCount})` },
                        ] as { id: StatusFilter; label: string }[]
                      ).map((chip) => (
                        <button
                          key={chip.id}
                          type="button"
                          onClick={() => setStatusFilter(chip.id)}
                          className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                            statusFilter === chip.id
                              ? 'bg-emerald-600 text-white'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                          }`}
                        >
                          {chip.label}
                        </button>
                      ))}
                    </div>

                    <span className="text-[11px] font-semibold tabular-nums text-slate-500 dark:text-slate-400">
                      Showing {filteredUsers.length} of {Math.max(totalUsersCount, users.length).toLocaleString()} users
                    </span>
                  </div>
                </div>

                <div className="p-3 sm:p-4 flex flex-col gap-2.5">
                  {loading ? (
                    Array.from({ length: 4 }).map((_, i) => (
                      <div
                        key={i}
                        className="h-24 w-full rounded-xl bg-slate-100 dark:bg-slate-800/60 animate-pulse"
                      />
                    ))
                  ) : filteredUsers.length === 0 ? (
                    <p className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">
                      No loaded users match your current search or filter.
                    </p>
                  ) : (
                    filteredUsers.map((user) => {
                      const isSelf =
                        user.uid === currentUser.uid || isAdminEmail(user.email);
                      const isBusy = busyId === user.uid;
                      const accountStatus = getUserAccountStatus(user);
                      return (
                        <article
                          key={user.uid}
                          className="w-full rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 p-3.5 sm:p-4 flex flex-col gap-3"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="flex items-center gap-3 min-w-0">
                              <div
                                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-xs font-bold ${getAvatarTone(
                                  user.uid
                                )}`}
                              >
                                {getInitials(user.displayName)}
                              </div>
                              <div className="min-w-0">
                                <p className="font-semibold text-sm text-slate-900 dark:text-white truncate">
                                  {user.displayName}
                                </p>
                                <p className="text-xs text-slate-600 dark:text-slate-400 break-all">
                                  {user.email}
                                </p>
                              </div>
                            </div>

                            {accountStatus === 'deleted' ? (
                              <span className="inline-flex items-center gap-1 rounded-lg bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 px-2 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300 shrink-0">
                                <UserX className="h-3 w-3" />
                                Soft Deleted
                              </span>
                            ) : accountStatus === 'banned' ? (
                              <span className="inline-flex items-center gap-1 rounded-lg bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 px-2 py-0.5 text-[11px] font-semibold text-rose-700 dark:text-rose-300 shrink-0">
                                <Ban className="h-3 w-3" />
                                Banned
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 shrink-0">
                                <CheckCircle2 className="h-3 w-3" />
                                Active
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-400">
                            <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                              ID: {user.nrNumber ? formatNrNumber(user.nrNumber) : 'Unclaimed'}
                            </span>
                            <span className="tabular-nums">
                              Joined: {formatJoinDate(user.createdAt)}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-200/60 dark:border-slate-800/60">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => openManageIdModal(user)}
                              title="Reassign or lock a 10-Digit NR Virtual ID"
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors"
                            >
                              <KeyRound className="h-3 w-3" />
                              <span>Manage ID</span>
                            </button>

                            {user.nrNumber && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConfirmAction({ type: 'release', user })}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors"
                              >
                                <Unlink className="h-3 w-3" />
                                <span>Reclaim</span>
                              </button>
                            )}

                            {!isSelf ? (
                              <>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    handleOpenAudit({
                                      uid: user.uid,
                                      name: user.displayName,
                                      nrNumber: user.nrNumber,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors"
                                >
                                  <Eye className="h-3 w-3" />
                                  <span>Audit</span>
                                </button>

                                {accountStatus === 'active' ? (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => setConfirmAction({ type: 'block', user })}
                                    className="inline-flex items-center gap-1 rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 dark:bg-rose-950/60 dark:text-rose-300 dark:hover:bg-rose-950 disabled:opacity-50 transition-colors"
                                  >
                                    <ShieldCheck className="h-3 w-3" />
                                    <span>Ban</span>
                                  </button>
                                ) : (
                                  accountStatus === 'banned' && (
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => setConfirmAction({ type: 'restore', user })}
                                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors"
                                    >
                                      <RotateCcw className="h-3 w-3" />
                                      <span>Unban</span>
                                    </button>
                                  )
                                )}

                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => {
                                    setDeleteConfirmText('');
                                    setClearRelatedOnDelete(true);
                                    setConfirmAction({ type: 'delete', user });
                                  }}
                                  title="Permanently delete profile, Virtual ID, chats, and all messages forever"
                                  className="inline-flex items-center gap-1 rounded-lg border border-rose-300 dark:border-rose-800 px-2.5 py-1.5 text-xs font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/50 disabled:opacity-50 transition-colors"
                                >
                                  <Trash2 className="h-3 w-3" />
                                  <span>Delete Permanently</span>
                                </button>
                              </>
                            ) : (
                              <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 px-1.5">
                                Admin
                              </span>
                            )}
                          </div>
                        </article>
                      );
                    })
                  )}

                  {!loading && hasMoreUsers && (
                    <div className="pt-2 flex justify-center">
                      <button
                        type="button"
                        disabled={loadingMoreUsers}
                        onClick={() => void handleLoadMoreUsers()}
                        className="inline-flex items-center gap-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-5 py-2.5 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${loadingMoreUsers ? 'animate-spin' : ''}`} />
                        <span>{loadingMoreUsers ? 'Loading...' : 'Load More Users'}</span>
                      </button>
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* Reports & Admin Logs Section — Full-width vertical cards */}
            {activeTab === 'moderation' && (
              <div className="space-y-4">
                <div className="rounded-2xl border border-amber-200 dark:border-amber-900/70 bg-amber-50/80 dark:bg-amber-950/30 p-4 flex items-start gap-3">
                  <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div className="space-y-1 text-xs leading-relaxed text-amber-950 dark:text-amber-100">
                    <p className="font-semibold">
                      Security &amp; Moderation Disclosure (No False E2EE Claim)
                    </p>
                    <p className="text-amber-900/90 dark:text-amber-200/90">
                      Messages are stored as AES-GCM 256-bit ciphertext in Firestore. Chats using
                      the <strong>default automatic participant key</strong> can be inspected by
                      the verified administrator strictly for flagged-account moderation inside this
                      panel. Chats protected with a user’s{' '}
                      <strong>optional custom shared passphrase</strong> remain zero-knowledge and
                      unreadable even to the administrator.
                    </p>
                  </div>
                </div>

                <section className="w-full rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                  <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col gap-3">
                    <div>
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                        Admin Moderation / Reports
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Reports contain metadata only; use Inspect Threads to audit flagged accounts on demand.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {orphanedReports.length > 0 && (
                        <button
                          type="button"
                          disabled={refreshing}
                          onClick={() => handleClearOrphanedReports(orphanedReports)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 dark:border-rose-900/70 px-3 py-1.5 text-xs font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-50 transition-colors"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Clear Deleted-User Reports ({orphanedReports.length})</span>
                        </button>
                      )}
                      <div className="flex flex-wrap items-center gap-1">
                        {(['all', 'open', 'resolved'] as const).map((f) => (
                          <button
                            key={f}
                            type="button"
                            onClick={() => setReportFilter(f)}
                            className={`rounded-lg px-3 py-1.5 text-xs font-semibold capitalize transition-colors ${
                              reportFilter === f
                                ? 'bg-emerald-600 text-white'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                            }`}
                          >
                            {f}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="p-3 sm:p-4 flex flex-col gap-2.5">
                    {filteredReports.length === 0 ? (
                      <p className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">
                        No reports in this view.
                      </p>
                    ) : (
                      filteredReports.map((report) => {
                        const targetUser = users.find((u) => u.uid === report.reportedUid);
                        const targetStatus = targetUser ? getUserAccountStatus(targetUser) : null;
                        const isBusy = busyId === report.id || busyId === report.reportedUid;
                        return (
                          <article
                            key={report.id}
                            className="w-full rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 p-3.5 sm:p-4 flex flex-col gap-2.5"
                          >
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="font-semibold text-sm text-slate-900 dark:text-white flex flex-wrap items-center gap-1.5">
                                  <span>{report.reportedName || targetUser?.displayName || 'NR User'}</span>
                                  {!targetUser && !loading && (
                                    <span className="text-[10px] font-medium text-rose-600 dark:text-rose-400">
                                      (Not in loaded page)
                                    </span>
                                  )}
                                </p>
                                <p className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                                  Reported ID:{' '}
                                  {report.reportedNrNumber
                                    ? formatNrNumber(report.reportedNrNumber)
                                    : 'Reclaimed'}
                                </p>
                              </div>
                              {report.status === 'resolved' ? (
                                <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 shrink-0">
                                  <CheckCircle2 className="h-3 w-3" />
                                  Resolved
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 rounded-lg bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 px-2 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300 shrink-0">
                                  <Flag className="h-3 w-3" />
                                  Open
                                </span>
                              )}
                            </div>

                            <div className="text-xs text-slate-700 dark:text-slate-300 space-y-1">
                              <p className="font-semibold">{report.reason}</p>
                              {report.note && (
                                <p className="text-slate-500 dark:text-slate-400 break-words">
                                  {report.note}
                                </p>
                              )}
                              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                                <span className="font-mono">
                                  Reporter: {formatNrNumber(report.reporterNrNumber)}
                                </span>
                                <span>{formatJoinDate(report.createdAt)}</span>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 pt-1.5 border-t border-slate-200/60 dark:border-slate-800/60">
                              <button
                                type="button"
                                onClick={() =>
                                  handleOpenAudit({
                                    uid: report.reportedUid,
                                    name:
                                      report.reportedName ||
                                      targetUser?.displayName ||
                                      'NR User',
                                    nrNumber: report.reportedNrNumber,
                                    reason: report.reason,
                                  })
                                }
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                              >
                                <Eye className="h-3 w-3" />
                                <span>Inspect Threads</span>
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() =>
                                  handleResolveReport(
                                    report,
                                    report.status === 'resolved' ? 'open' : 'resolved'
                                  )
                                }
                                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                              >
                                {report.status === 'resolved' ? 'Reopen' : 'Resolve'}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleDismissReport(report)}
                                className="inline-flex items-center gap-1 rounded-lg border border-rose-200 dark:border-rose-900/70 px-2.5 py-1.5 text-xs font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-50"
                              >
                                <Trash2 className="h-3 w-3" />
                                <span>Dismiss</span>
                              </button>
                              {targetUser && !isAdminEmail(targetUser.email) && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    setConfirmAction({
                                      type: targetStatus === 'active' ? 'block' : 'restore',
                                      user: targetUser,
                                    })
                                  }
                                  className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold disabled:opacity-50 ${
                                    targetStatus === 'active'
                                      ? 'bg-rose-600 text-white hover:bg-rose-700'
                                      : 'bg-emerald-600 text-white hover:bg-emerald-700'
                                  }`}
                                >
                                  {targetStatus === 'active' ? 'Ban User' : 'Restore'}
                                </button>
                              )}
                            </div>
                          </article>
                        );
                      })
                    )}
                  </div>
                </section>

                {/* Recent Admin Audit Logs (Vertical Cards) */}
                {isStrictAdmin && (
                  <section className="w-full rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                    <div className="p-4 border-b border-slate-200 dark:border-slate-800">
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                        Recent Admin Logs (Latest 25)
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Minimal metadata summary for storage cleanups and permanent deletions.
                      </p>
                    </div>
                    <div className="p-3 sm:p-4 flex flex-col gap-2">
                      {adminLogsLoading ? (
                        <p className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                          Loading logs...
                        </p>
                      ) : adminLogs.length === 0 ? (
                        <p className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                          No admin logs recorded yet.
                        </p>
                      ) : (
                        adminLogs.map((log) => (
                          <article
                            key={log.id}
                            className="w-full rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 p-3 flex flex-col gap-1 text-xs"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-mono font-bold text-slate-900 dark:text-white">
                                {log.action || 'ACTION'}
                                {log.mode ? ` · ${log.mode.toUpperCase()}` : ''}
                              </span>
                              <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                                {log.deletedAt ? formatJoinDate(log.deletedAt as never) : '—'}
                              </span>
                            </div>
                            <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
                              {typeof log.deletedChatsCount === 'number' && (
                                <span>Chats: {log.deletedChatsCount}</span>
                              )}
                              {typeof log.skippedChatsCount === 'number' && (
                                <span>Skipped: {log.skippedChatsCount}</span>
                              )}
                              {typeof log.deletedMessagesCount === 'number' && (
                                <span>Messages: {log.deletedMessagesCount}</span>
                              )}
                              {typeof log.deletedFilesCount === 'number' && (
                                <span>Files: {log.deletedFilesCount}</span>
                              )}
                              {log.deletedBy && <span className="break-all">By: {log.deletedBy}</span>}
                            </div>
                          </article>
                        ))
                      )}
                    </div>
                  </section>
                )}
              </div>
            )}

            {isStrictAdmin && activeTab === 'chats' && (
              <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden grid grid-cols-1 lg:grid-cols-[360px_1fr] min-h-[520px] max-h-[calc(100dvh-16rem)]">
                {/* Left pane: Recent chats across users (limit 50) */}
                <div
                  className={`${
                    selectedAdminChat ? 'hidden lg:flex' : 'flex'
                  } flex-col min-h-0 border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-slate-800`}
                >
                  <div className="p-3.5 border-b border-slate-200 dark:border-slate-800 space-y-2.5 shrink-0">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                        Recent Chats (Latest 50)
                      </h2>
                      <span className="text-[11px] font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                        {filteredAllChats.length} shown
                      </span>
                    </div>
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                      <input
                        type="search"
                        value={allChatsSearch}
                        onChange={(e) => setAllChatsSearch(e.target.value)}
                        placeholder="Search by 10-digit NR Virtual ID or name"
                        className="w-full rounded-xl bg-slate-100 dark:bg-slate-800/80 pl-9 pr-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-500 dark:placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                      />
                    </div>
                  </div>

                  <div className="flex-1 min-h-0 overflow-y-auto nr-scroll divide-y divide-slate-100 dark:divide-slate-800/70">
                    {allChatsError && (
                      <div className="m-3 rounded-xl border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/40 px-3 py-2.5 text-xs text-rose-700 dark:text-rose-300">
                        {allChatsError}
                      </div>
                    )}
                    {allChatsLoading ? (
                      <div className="p-4 space-y-3">
                        {Array.from({ length: 5 }).map((_, i) => (
                          <div key={i} className="flex items-center gap-3">
                            <div className="h-10 w-10 rounded-full bg-slate-200 dark:bg-slate-800 animate-pulse shrink-0" />
                            <div className="flex-1 space-y-1.5">
                              <div className="h-3.5 w-3/5 rounded bg-slate-200 dark:bg-slate-800 animate-pulse" />
                              <div className="h-3 w-4/5 rounded bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : filteredAllChats.length === 0 ? (
                      <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                        {allChatsSearch.trim()
                          ? 'No chats match that NR Virtual ID or name.'
                          : 'No chat threads found.'}
                      </div>
                    ) : (
                      filteredAllChats.map((thread) => {
                        const ids = thread.participantIds || [];
                        const firstUid = ids[0] || '';
                        const secondUid = ids[1] || '';
                        const firstName = thread.participantNames?.[firstUid] || 'User A';
                        const secondName = thread.participantNames?.[secondUid] || 'User B';
                        const firstNum = thread.participantNumbers?.[firstUid] || '';
                        const secondNum = thread.participantNumbers?.[secondUid] || '';
                        const isSelected = selectedAdminChat?.chatId === thread.chatId;

                        return (
                          <button
                            key={thread.chatId}
                            type="button"
                            onClick={() => setSelectedAdminChat(thread)}
                            className={`w-full px-3.5 py-3 text-left transition-colors flex items-start gap-3 ${
                              isSelected
                                ? 'bg-emerald-50/90 dark:bg-emerald-950/40'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                            }`}
                          >
                            <div
                              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-xs font-bold ${getAvatarTone(
                                firstUid || thread.chatId
                              )}`}
                            >
                              {getInitials(`${firstName}`)}
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="flex items-baseline justify-between gap-2">
                                <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                                  {firstName} &amp; {secondName}
                                </span>
                                <span className="text-[10px] text-slate-400 dark:text-slate-500 tabular-nums shrink-0">
                                  {formatChatListTime(thread.updatedAt ?? thread.lastMessageAt)}
                                </span>
                              </div>
                              <p className="mt-0.5 font-mono text-[10.5px] text-slate-500 dark:text-slate-400 truncate tabular-nums">
                                {firstNum ? formatNrNumber(firstNum) : 'No ID'} ·{' '}
                                {secondNum ? formatNrNumber(secondNum) : 'No ID'}
                              </p>
                            </div>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>

                {/* Right pane: Read-only thread preview */}
                <div
                  className={`${
                    selectedAdminChat ? 'flex' : 'hidden lg:flex'
                  } flex-col min-h-0 nr-chat-canvas`}
                >
                  {!selectedAdminChat ? (
                    <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
                      <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white/90 dark:bg-slate-900/90 border border-slate-200/70 dark:border-slate-700 text-slate-400">
                        <Eye className="h-5 w-5" />
                      </div>
                      <p className="mt-3 text-sm font-semibold text-slate-800 dark:text-slate-200">
                        Read-only thread preview
                      </p>
                      <p className="mt-1 text-xs text-slate-600 dark:text-slate-400 max-w-xs">
                        Select any chat from the left list to inspect its recent messages (up to
                        100). Custom-passphrase messages remain unreadable.
                      </p>
                    </div>
                  ) : (
                    <>
                      <div className="sticky top-0 z-10 px-4 py-3 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <button
                            type="button"
                            onClick={requestAdminChatPreviewBack}
                            aria-label="Back to chat list"
                            className="lg:hidden inline-flex h-8 w-8 items-center justify-center rounded-full text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 shrink-0"
                          >
                            <ArrowLeft className="h-4 w-4" />
                          </button>
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                              {(selectedAdminChat.participantIds || [])
                                .map(
                                  (pid) =>
                                    selectedAdminChat.participantNames?.[pid] || 'Unknown User'
                                )
                                .join(' · ')}
                            </p>
                            <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate tabular-nums">
                              {(selectedAdminChat.participantIds || [])
                                .map((pid) => {
                                  const num = selectedAdminChat.participantNumbers?.[pid];
                                  return num ? formatNrNumber(num) : 'No ID';
                                })
                                .join(' ↔ ')}
                            </p>
                          </div>
                        </div>
                        <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2 py-1 text-[10px] font-semibold text-slate-600 dark:text-slate-300 shrink-0">
                          <Eye className="h-3 w-3" />
                          <span>Read-only</span>
                        </span>
                      </div>

                      <div className="flex-1 min-h-0 overflow-y-auto nr-scroll px-4 py-4 space-y-2">
                        {adminChatMessagesError && (
                          <div className="rounded-xl border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/40 px-3 py-2.5 text-xs text-rose-700 dark:text-rose-300">
                            {adminChatMessagesError}
                          </div>
                        )}
                        {adminChatMessagesLoading ? (
                          <div className="py-12 flex justify-center">
                            <span className="h-6 w-6 rounded-full border-2 border-emerald-600/30 border-t-emerald-600 animate-spin" />
                          </div>
                        ) : adminChatMessages.length === 0 ? (
                          <div className="py-12 text-center text-xs text-slate-600 dark:text-slate-400">
                            No messages in this thread yet.
                          </div>
                        ) : (
                          adminChatMessages.map((msg) => {
                            const isFirstParticipant =
                              msg.senderId === selectedAdminChat.participantIds?.[0];
                            const senderName =
                              selectedAdminChat.participantNames?.[msg.senderId] || 'User';
                            const senderNum =
                              selectedAdminChat.participantNumbers?.[msg.senderId] || '';
                            return (
                              <div
                                key={msg.id}
                                className={`flex ${
                                  isFirstParticipant ? 'justify-start' : 'justify-end'
                                }`}
                              >
                                <div
                                  className={`max-w-[82%] sm:max-w-[70%] rounded-xl px-3 py-2 shadow-[0_1px_1px_rgba(15,23,42,0.08)] ${
                                    isFirstParticipant
                                      ? 'bg-white dark:bg-[#202c33] text-slate-900 dark:text-slate-100 border border-slate-200/40 dark:border-slate-700/30 rounded-tl-none'
                                      : 'bg-[#d9fdd3] dark:bg-[#005c4b] text-slate-900 dark:text-slate-100 rounded-tr-none'
                                  }`}
                                >
                                  <p className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-300 mb-0.5 truncate">
                                    {senderName}
                                    {senderNum ? ` · ${formatNrNumber(senderNum)}` : ''}
                                  </p>
                                  {!msg.isDeletedForEveryone && resolveMessageImageSrc(msg) && (
                                    <img
                                      src={resolveMessageImageSrc(msg) || undefined}
                                      alt={msg.plaintext || 'Shared photo'}
                                      loading="lazy"
                                      decoding="async"
                                      className="mb-1.5 block max-h-60 w-full max-w-[240px] rounded-lg object-cover"
                                    />
                                  )}
                                  <p
                                    className={`text-[13.5px] leading-snug whitespace-pre-wrap break-words ${
                                      !msg.decryptedOk
                                        ? 'italic opacity-80 flex items-center gap-1.5'
                                        : ''
                                    }`}
                                  >
                                    {!msg.decryptedOk && <Lock className="h-3.5 w-3.5 shrink-0" />}
                                    <span>{msg.plaintext}</span>
                                  </p>
                                  <p className="mt-1 text-right text-[10px] text-slate-500/85 dark:text-slate-300/75 tabular-nums">
                                    {formatMessageTime(msg.createdAt)}
                                  </p>
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </>
                  )}
                </div>
              </section>
            )}
      </main>

      {/* Confirm Ban / Unban / Reclaim / Permanent Delete Modal */}
      {confirmAction && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div
            className={`w-full max-w-sm rounded-2xl border p-6 shadow-xl ${
              confirmAction.type === 'delete'
                ? 'border-rose-300 dark:border-rose-800 bg-white dark:bg-slate-900'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
            }`}
          >
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={requestConfirmBack}
                aria-label="Go back"
                className="inline-flex h-8 w-8 -ml-1.5 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 shrink-0"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
              <h2
                className={`font-display text-lg font-bold ${
                  confirmAction.type === 'delete'
                    ? 'text-rose-700 dark:text-rose-400'
                    : 'text-slate-900 dark:text-white'
                }`}
              >
                {confirmAction.type === 'release'
                  ? 'Reclaim NR Virtual ID?'
                  : confirmAction.type === 'delete'
                  ? 'Permanent Delete Warning'
                  : confirmAction.type === 'block'
                  ? 'Ban this user?'
                  : 'Unban / Re-activate user?'}
              </h2>
            </div>

            {confirmAction.type === 'delete' ? (
              <div className="mt-3 space-y-3">
                <div className="rounded-xl border border-rose-300 dark:border-rose-800/80 bg-rose-50 dark:bg-rose-950/50 p-3.5 text-xs leading-relaxed text-rose-900 dark:text-rose-100 flex items-start gap-2.5">
                  <AlertTriangle className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold">
                      This will permanently delete the user&apos;s profile, 10-digit NR Virtual ID,
                      all chats, and all messages forever. This cannot be undone.
                    </p>
                    <p className="mt-1 opacity-90">
                      Target: <strong>{confirmAction.user.displayName}</strong>
                      {confirmAction.user.nrNumber
                        ? ` (${formatNrNumber(confirmAction.user.nrNumber)})`
                        : ''}
                    </p>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="confirm-delete-input"
                    className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Type <span className="font-mono text-rose-600 dark:text-rose-400">DELETE</span>{' '}
                    to confirm permanent wipe
                  </label>
                  <input
                    id="confirm-delete-input"
                    type="text"
                    autoComplete="off"
                    value={deleteConfirmText}
                    onChange={(e) => setDeleteConfirmText(e.target.value)}
                    placeholder="DELETE"
                    className="w-full rounded-xl border border-rose-300 dark:border-rose-800 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono tracking-wider text-slate-900 dark:text-white placeholder:text-slate-400 focus:border-rose-500 focus:outline-none focus:ring-2 focus:ring-rose-500/20"
                  />
                </div>

                <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/60 p-3 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={clearRelatedOnDelete}
                    onChange={(e) => setClearRelatedOnDelete(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500"
                  />
                  <span>Also clear related report entries in the Admin view.</span>
                </label>

                <p className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 px-3 py-2 text-[11px] leading-relaxed text-amber-900 dark:text-amber-200">
                  No backup or restore option is kept in Firestore. To also remove the email login,
                  delete it in <strong>Firebase Console → Authentication → Users</strong>.
                </p>
              </div>
            ) : (
              <p className="mt-3 text-sm text-slate-600 dark:text-slate-400">
                {confirmAction.type === 'release'
                  ? `This releases Virtual ID ${formatNrNumber(
                      confirmAction.user.nrNumber
                    )} from ${confirmAction.user.displayName} and clears their assigned ID so you can reassign or lock it.`
                  : confirmAction.type === 'block'
                  ? `${confirmAction.user.displayName} (${confirmAction.user.email}) will be banned (status: 'banned', isBlocked: true), signed out immediately, and blocked from reading or sending messages.`
                  : `${confirmAction.user.displayName} (${confirmAction.user.email}) will be restored to active status (status: 'active', isBlocked: false) and allowed to chat again immediately.`}
              </p>
            )}

            <div className="mt-6 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={requestConfirmBack}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  confirmAction.type === 'delete' && deleteConfirmText.trim() !== 'DELETE'
                }
                onClick={() => {
                  if (confirmAction.type === 'release') {
                    handleReclaimNumber(confirmAction.user);
                  } else if (confirmAction.type === 'delete') {
                    handleDeleteUser(confirmAction.user, clearRelatedOnDelete);
                  } else if (confirmAction.type === 'block') {
                    handleSetUserLifecycle(confirmAction.user, 'banned');
                  } else {
                    handleSetUserLifecycle(confirmAction.user, 'active');
                  }
                }}
                className={`rounded-lg px-4 py-2 text-xs font-semibold text-white transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
                  confirmAction.type === 'restore'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-rose-600 hover:bg-rose-700'
                }`}
              >
                {confirmAction.type === 'release'
                  ? 'Reclaim ID'
                  : confirmAction.type === 'delete'
                  ? 'Confirm Permanent Delete'
                  : confirmAction.type === 'block'
                  ? 'Ban User'
                  : 'Unban / Re-activate'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Manage / Reserve / Reassign Virtual ID Modal */}
      {manageIdUser && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={requestManageIdBack}
                  aria-label="Go back"
                  className="inline-flex h-9 w-9 -ml-1.5 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 shrink-0"
                >
                  <ArrowLeft className="h-4 w-4" />
                </button>
                <div>
                  <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
                    Manage NR Virtual ID
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {manageIdUser.displayName} ·{' '}
                    {manageIdUser.nrNumber ? formatNrNumber(manageIdUser.nrNumber) : 'Unclaimed'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={requestManageIdBack}
                aria-label="Close"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitManageId} className="mt-5 space-y-4">
              <div className="inline-flex w-full rounded-xl bg-slate-100 dark:bg-slate-800/80 p-1">
                <button
                  type="button"
                  onClick={() => setManageIdMode('reassign')}
                  className={`flex-1 rounded-lg py-2 text-xs font-semibold transition-colors ${
                    manageIdMode === 'reassign'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-emerald-400'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400'
                  }`}
                >
                  Reassign to User
                </button>
                <button
                  type="button"
                  onClick={() => setManageIdMode('reserve')}
                  className={`flex-1 rounded-lg py-2 text-xs font-semibold transition-colors ${
                    manageIdMode === 'reserve'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-amber-400'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400'
                  }`}
                >
                  Reserve / Lock ID
                </button>
              </div>

              <div>
                <label
                  htmlFor="admin-virtual-id"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  10-Digit NR Virtual ID
                </label>
                <input
                  id="admin-virtual-id"
                  type="text"
                  inputMode="numeric"
                  maxLength={12}
                  value={manageIdInput}
                  onChange={(e) => {
                    setManageIdInput(normalizeNrNumber(e.target.value));
                    setManageIdError(null);
                  }}
                  placeholder="9876543210"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 font-mono text-sm tracking-wider tabular-nums text-slate-900 dark:text-white focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                />
              </div>

              {manageIdMode === 'reassign' ? (
                <div>
                  <label
                    htmlFor="admin-reassign-target"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Assign to active account
                  </label>
                  <select
                    id="admin-reassign-target"
                    value={manageIdTargetUid}
                    onChange={(e) => setManageIdTargetUid(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-white focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  >
                    <option value="">Select a user...</option>
                    {assignableUsers.map((u) => (
                      <option key={u.uid} value={u.uid}>
                        {u.displayName} ({u.email})
                        {u.nrNumber ? ` · ${formatNrNumber(u.nrNumber)}` : ''}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                    Atomically frees any previous holder of this ID and any old ID on the target
                    account.
                  </p>
                </div>
              ) : (
                <p className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200">
                  Locking this ID marks it <span className="font-mono font-semibold">isReserved: true</span> so normal users cannot claim or message it.
                </p>
              )}

              {manageIdError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/40 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300"
                >
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>{manageIdError}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={requestManageIdBack}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={manageIdBusy}
                  className={`rounded-lg px-4 py-2 text-xs font-semibold text-white disabled:opacity-50 transition-colors ${
                    manageIdMode === 'reserve'
                      ? 'bg-amber-600 hover:bg-amber-700'
                      : 'bg-emerald-600 hover:bg-emerald-700'
                  }`}
                >
                  {manageIdBusy
                    ? 'Saving...'
                    : manageIdMode === 'reserve'
                    ? 'Lock / Reserve ID'
                    : 'Reassign ID'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Flagged-Account Moderation Audit Drawer / Modal */}
      {auditTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-3 sm:p-5 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-3xl h-[86vh] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl flex flex-col overflow-hidden">
            <div className="px-4 sm:px-6 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  onClick={selectedAuditThread ? requestAuditThreadBack : requestAuditBack}
                  aria-label={selectedAuditThread ? 'Back to thread list' : 'Close audit view'}
                  className="inline-flex h-9 w-9 -ml-1.5 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 shrink-0"
                >
                  <ArrowLeft className="h-4 w-4" />
                </button>
                <div className="min-w-0">
                  <h2 className="font-display text-base font-bold text-slate-900 dark:text-white truncate">
                    {selectedAuditThread
                      ? 'Thread Moderation Audit (Read-Only)'
                      : `Flagged Account Audit · ${auditTarget.name}`}
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate font-mono tabular-nums">
                    {auditTarget.nrNumber ? formatNrNumber(auditTarget.nrNumber) : auditTarget.uid}
                    {auditTarget.reason ? ` · Reason: ${auditTarget.reason}` : ''}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeAuditModal}
                aria-label="Close audit modal"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="px-4 sm:px-6 py-2.5 bg-amber-50/80 dark:bg-amber-950/30 border-b border-amber-200/80 dark:border-amber-900/60 text-[11px] text-amber-900 dark:text-amber-200 shrink-0 flex flex-wrap items-center justify-between gap-2">
              <span>
                Read-only moderation view. Default-key AES-GCM messages are decoded strictly for
                safety review; custom-passphrase messages cannot be read by Admin.
              </span>
              {visibleReports.some(
                (r) => r.reportedUid === auditTarget.uid || r.reporterUid === auditTarget.uid
              ) && (
                <button
                  type="button"
                  onClick={async () => {
                    const related = visibleReports.filter(
                      (r) => r.reportedUid === auditTarget.uid || r.reporterUid === auditTarget.uid
                    );
                    await handleClearOrphanedReports(related);
                    closeAuditModal();
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-rose-300 dark:border-rose-800 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition-colors shrink-0"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>Clear Related Reports</span>
                </button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto nr-scroll p-4 sm:p-6">
              {auditError && (
                <div
                  role="alert"
                  className="mb-4 flex items-start gap-2 rounded-xl border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs text-rose-700 dark:text-rose-300"
                >
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>{auditError}</span>
                </div>
              )}

              {!selectedAuditThread ? (
                auditThreadsLoading ? (
                  <div className="py-12 flex justify-center">
                    <span className="h-6 w-6 rounded-full border-2 border-emerald-600/30 border-t-emerald-600 animate-spin" />
                  </div>
                ) : auditThreads.length === 0 ? (
                  <div className="py-14 text-center text-sm text-slate-500 dark:text-slate-400">
                    No chat threads found for this account.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {auditThreads.map((thread) => {
                      const peerUid =
                        thread.participantIds.find((id) => id !== auditTarget.uid) ??
                        auditTarget.uid;
                      const peerName = thread.participantNames?.[peerUid] || 'NR User';
                      const peerNum = thread.participantNumbers?.[peerUid] || '';
                      const hasBlock = (thread.blockedBy?.length ?? 0) > 0;
                      return (
                        <button
                          key={thread.chatId}
                          type="button"
                          onClick={() => handleSelectAuditThread(thread)}
                          className="w-full text-left flex items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 px-4 py-3.5 hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors"
                        >
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                              {auditTarget.name} ↔ {peerName}
                            </p>
                            <p className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              Peer ID: {peerNum ? formatNrNumber(peerNum) : peerUid.slice(0, 8)}
                              {hasBlock ? ' · Block active' : ''}
                            </p>
                          </div>
                          <div className="text-right shrink-0">
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              {formatChatListTime(thread.lastMessageAt)}
                            </p>
                            <p className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                              Inspect →
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )
              ) : auditMessagesLoading ? (
                <div className="py-12 flex justify-center">
                  <span className="h-6 w-6 rounded-full border-2 border-emerald-600/30 border-t-emerald-600 animate-spin" />
                </div>
              ) : auditMessages.length === 0 ? (
                <div className="py-14 text-center text-sm text-slate-500 dark:text-slate-400">
                  This conversation has no messages yet.
                </div>
              ) : (
                <div className="space-y-3">
                  {auditMessages.map((msg) => {
                    const fromFlagged = msg.senderId === auditTarget.uid;
                    const senderName =
                      selectedAuditThread.participantNames?.[msg.senderId] ||
                      (fromFlagged ? auditTarget.name : 'Peer');
                    return (
                      <div
                        key={msg.id}
                        className={`rounded-xl border px-4 py-3 ${
                          fromFlagged
                            ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50/40 dark:bg-amber-950/20'
                            : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                          <span className="font-semibold text-slate-800 dark:text-slate-200">
                            {senderName}
                            {fromFlagged ? ' · Flagged Account' : ''}
                          </span>
                          <span className="tabular-nums">
                            {formatMessageTime(msg.createdAt)} · {formatJoinDate(msg.createdAt)}
                          </span>
                        </div>
                        {!msg.isDeletedForEveryone && resolveMessageImageSrc(msg) && (
                          <img
                            src={resolveMessageImageSrc(msg) || undefined}
                            alt={msg.plaintext || 'Shared photo'}
                            loading="lazy"
                            decoding="async"
                            className="mt-2 block max-h-60 w-full max-w-[260px] rounded-lg object-cover"
                          />
                        )}
                        <p
                          className={`mt-1.5 text-sm whitespace-pre-wrap break-words ${
                            msg.decryptedOk
                              ? 'text-slate-900 dark:text-slate-100'
                              : 'italic text-slate-500 dark:text-slate-400 flex items-center gap-1.5'
                          }`}
                        >
                          {!msg.decryptedOk && <Lock className="h-3.5 w-3.5 shrink-0" />}
                          <span>{msg.plaintext}</span>
                        </p>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
