import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { collection, getDocs, limit, query } from 'firebase/firestore';
import {
  AlertTriangle,
  Database,
  RefreshCw,
  Search,
  Shield,
  Trash2,
  X,
} from 'lucide-react';
import { useBackHandler } from '../hooks/useBackNavigation';
import { db } from '../lib/firebaseConfig';
import { formatNrNumber } from '../lib/formatters';
import {
  runStorageClean,
  saveExcludedChatIds,
  subscribeStoragePolicy,
  type StorageCleanMode,
  type StorageCleanProgress,
} from '../lib/storageCleaner';
import type { UserProfile } from '../types/chat';

interface AdminChatRow {
  chatId: string;
  participantIds: string[];
  label: string;
  subtitle: string;
}

interface AdminStorageCleanerProps {
  users: UserProfile[];
  isStrictAdmin: boolean;
  onNotice: (notice: { text: string; tone: 'success' | 'error' }) => void;
  onCleanComplete?: () => void;
}

export const AdminStorageCleaner: React.FC<AdminStorageCleanerProps> = ({
  users,
  isStrictAdmin,
  onNotice,
  onCleanComplete,
}) => {
  const [excludedChatIds, setExcludedChatIds] = useState<string[]>([]);
  const [policyStatus, setPolicyStatus] = useState<string>('SYNCED');
  const [policyBusy, setPolicyBusy] = useState(false);

  const [chats, setChats] = useState<AdminChatRow[]>([]);
  const [chatsLoading, setChatsLoading] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');

  // Two-step confirmation modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [step, setStep] = useState<1 | 2>(1);
  const [wipeMode, setWipeMode] = useState<StorageCleanMode>('all');
  const [confirmText, setConfirmText] = useState('');
  const [confirmChecked, setConfirmChecked] = useState(false);

  // Clean progress state
  const [progress, setProgress] = useState<StorageCleanProgress | null>(null);

  const closeModal = useCallback(() => {
    if (progress?.running) return;
    setModalOpen(false);
    setStep(1);
    setConfirmText('');
    setConfirmChecked(false);
  }, [progress?.running]);

  useBackHandler('admin-storage-clean-modal', modalOpen, closeModal);

  const userByUid = useMemo(() => {
    const map = new Map<string, UserProfile>();
    for (const u of users) {
      if (u.uid) map.set(u.uid, u);
    }
    return map;
  }, [users]);

  const loadChatsList = useCallback(async () => {
    if (!isStrictAdmin) return;
    setChatsLoading(true);
    try {
      const snap = await getDocs(query(collection(db, 'chats'), limit(200)));
      const rows: AdminChatRow[] = snap.docs.map((d) => {
        const data = d.data() as Record<string, unknown>;
        const pIds = Array.isArray(data.participantIds)
          ? data.participantIds.filter((x): x is string => typeof x === 'string')
          : Array.isArray(data.participants)
          ? data.participants.filter((x): x is string => typeof x === 'string')
          : d.id.split('_').filter(Boolean);
        const pNames =
          data.participantNames && typeof data.participantNames === 'object'
            ? (data.participantNames as Record<string, string>)
            : {};
        const pNumbers =
          data.participantNumbers && typeof data.participantNumbers === 'object'
            ? (data.participantNumbers as Record<string, string>)
            : {};

        const displayParts = pIds.map((uid) => {
          const u = userByUid.get(uid);
          const name = pNames[uid] || u?.displayName || uid.slice(0, 8);
          const nr = pNumbers[uid] || u?.nrNumber || '';
          return nr ? `${name} (${formatNrNumber(nr)})` : name;
        });

        const rawLast = typeof data.lastMessage === 'string' ? data.lastMessage.trim() : '';
        const preview = rawLast.startsWith('data:image/')
          ? 'Photo'
          : rawLast || 'No recent preview';

        return {
          chatId: d.id,
          participantIds: pIds,
          label: displayParts.length > 0 ? displayParts.join(' ↔ ') : d.id,
          subtitle: `${preview} · ${d.id}`,
        };
      });

      rows.sort((a, b) => a.label.localeCompare(b.label));
      setChats(rows);
    } catch (err) {
      const code = (err as { code?: string })?.code || 'read-failed';
      onNotice({ text: code, tone: 'error' });
    } finally {
      setChatsLoading(false);
    }
  }, [isStrictAdmin, onNotice, userByUid]);

  useEffect(() => {
    if (!isStrictAdmin) return;
    return subscribeStoragePolicy(
      (policy) => {
        setExcludedChatIds(policy.excludedChatIds);
        setPolicyStatus((prev) => (prev === 'SAVING...' ? prev : 'SYNCED'));
      },
      (code) => {
        setPolicyStatus(code);
      }
    );
  }, [isStrictAdmin]);

  useEffect(() => {
    if (!isStrictAdmin) return;
    void loadChatsList();
  }, [isStrictAdmin, loadChatsList]);

  const handleToggleExcluded = async (chatId: string) => {
    if (!isStrictAdmin || policyBusy || progress?.running) return;
    const exists = excludedChatIds.includes(chatId);
    const nextList = exists
      ? excludedChatIds.filter((id) => id !== chatId)
      : [...excludedChatIds, chatId];

    setPolicyBusy(true);
    setPolicyStatus('SAVING...');
    try {
      await saveExcludedChatIds(nextList);
      setExcludedChatIds(nextList);
      setPolicyStatus('SYNCED');
    } catch (err) {
      const code = (err as { code?: string })?.code || 'write-failed';
      setPolicyStatus(code);
      onNotice({ text: code, tone: 'error' });
    } finally {
      setPolicyBusy(false);
    }
  };

  const filteredChats = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return chats;
    return chats.filter(
      (c) =>
        c.label.toLowerCase().includes(q) ||
        c.subtitle.toLowerCase().includes(q) ||
        c.chatId.toLowerCase().includes(q)
    );
  }, [chats, searchTerm]);

  const chatLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of chats) map.set(c.chatId, c.label);
    return map;
  }, [chats]);

  const protectedInListCount = useMemo(() => {
    const set = new Set(excludedChatIds);
    return chats.filter((c) => set.has(c.chatId)).length;
  }, [chats, excludedChatIds]);

  const handleOpenCleanModal = () => {
    setWipeMode('all');
    setStep(1);
    setConfirmText('');
    setConfirmChecked(false);
    setModalOpen(true);
  };

  const handleRunClean = async () => {
    if (!isStrictAdmin || progress?.running) return;
    if (confirmText.trim() !== 'CLEAN STORAGE' || !confirmChecked) return;

    setModalOpen(false);
    setStep(1);
    setConfirmText('');
    setConfirmChecked(false);

    try {
      const finalProgress = await runStorageClean({
        mode: wipeMode,
        excludedChatIds,
        onProgress: (next) => setProgress(next),
      });
      onNotice({
        text: `Storage clean complete: ${finalProgress.cleanedChats} chats cleaned, ${finalProgress.skippedChats} protected skipped, ${finalProgress.deletedMessages} messages deleted, ${finalProgress.deletedFiles} files removed.`,
        tone: 'success',
      });
      await loadChatsList();
      onCleanComplete?.();
    } catch (err) {
      const code = (err as { code?: string })?.code || 'clean-failed';
      setProgress((prev) => (prev ? { ...prev, running: false, phase: code } : null));
      onNotice({ text: code, tone: 'error' });
    }
  };

  if (!isStrictAdmin) return null;

  const canConfirmClean = confirmText.trim() === 'CLEAN STORAGE' && confirmChecked;
  const percentComplete =
    progress && progress.totalChats > 0
      ? Math.min(100, Math.round((progress.processedChats / progress.totalChats) * 100))
      : 0;

  return (
    <section
      aria-label="Storage and Media Cleaner"
      className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 shadow-xs space-y-4"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100 dark:border-slate-800">
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-400">
            <Database className="h-4 w-4" />
          </div>
          <div>
            <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
              Selective Storage & Media Cleaner
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Protect selected chats in <span className="font-mono">appConfig/storagePolicy</span> and clean all other messages or media in chunks
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          <span
            role="status"
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-bold tracking-wide uppercase border ${
              policyStatus === 'SYNCED'
                ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                : policyStatus === 'SAVING...'
                ? 'border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
                : 'border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                policyStatus === 'SYNCED'
                  ? 'bg-emerald-500'
                  : policyStatus === 'SAVING...'
                  ? 'bg-amber-500 animate-pulse'
                  : 'bg-rose-500'
              }`}
            />
            <span>{policyStatus}</span>
          </span>

          <button
            type="button"
            disabled={chatsLoading || Boolean(progress?.running)}
            onClick={() => void loadChatsList()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${chatsLoading ? 'animate-spin' : ''}`} />
            <span>Refresh Chats</span>
          </button>
        </div>
      </div>

      {/* Protected chips summary */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200">
            <Shield className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>Protected Chats (Skip on Wipe): {excludedChatIds.length}</span>
          </span>
          <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            {chats.length} loaded · {Math.max(0, chats.length - protectedInListCount)} eligible
          </span>
        </div>

        {excludedChatIds.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {excludedChatIds.map((chatId) => (
              <span
                key={chatId}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 px-2.5 py-1 text-[11px] font-medium text-emerald-800 dark:text-emerald-300"
              >
                <span className="truncate max-w-[200px]">
                  {chatLabelById.get(chatId) || chatId}
                </span>
                <button
                  type="button"
                  disabled={policyBusy || Boolean(progress?.running)}
                  onClick={() => void handleToggleExcluded(chatId)}
                  aria-label={`Remove protection from ${chatId}`}
                  className="hover:text-rose-600 dark:hover:text-rose-400 disabled:opacity-40"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Search + checkbox list */}
      <div className="space-y-2.5">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <input
            type="search"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search active chats by name, NR ID, or chat ID"
            className="w-full rounded-xl bg-slate-100 dark:bg-slate-800/80 pl-9 pr-4 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
          />
        </div>

        <div className="max-h-56 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800/80">
          {chatsLoading && chats.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
              Loading active chats...
            </p>
          ) : filteredChats.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
              No matching chats found.
            </p>
          ) : (
            filteredChats.map((chat) => {
              const isProtected = excludedChatIds.includes(chat.chatId);
              return (
                <label
                  key={chat.chatId}
                  className={`flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs cursor-pointer transition-colors ${
                    isProtected
                      ? 'bg-emerald-50/70 dark:bg-emerald-950/30'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <input
                      type="checkbox"
                      checked={isProtected}
                      disabled={policyBusy || Boolean(progress?.running)}
                      onChange={() => void handleToggleExcluded(chat.chatId)}
                      className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 shrink-0"
                    />
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 dark:text-white truncate">
                        {chat.label}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate font-mono">
                        {chat.subtitle}
                      </p>
                    </div>
                  </div>
                  <span
                    className={`shrink-0 text-[10px] font-bold uppercase tracking-wide ${
                      isProtected
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-slate-400 dark:text-slate-500'
                    }`}
                  >
                    {isProtected ? 'Protected' : 'Eligible'}
                  </span>
                </label>
              );
            })
          )}
        </div>
      </div>

      {/* Live progress */}
      {progress && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-slate-900 dark:text-white">{progress.phase}</span>
            <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
              {percentComplete}%
            </span>
          </div>
          <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
            <div
              className={`h-full transition-all duration-200 ${
                progress.running ? 'bg-rose-500' : 'bg-emerald-600'
              }`}
              style={{ width: `${percentComplete}%` }}
            />
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] tabular-nums">
            <div className="rounded-lg bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-700 px-2.5 py-1.5">
              <p className="text-slate-500 dark:text-slate-400">Cleaned Chats</p>
              <p className="font-bold text-slate-900 dark:text-white">{progress.cleanedChats}</p>
            </div>
            <div className="rounded-lg bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-700 px-2.5 py-1.5">
              <p className="text-slate-500 dark:text-slate-400">Protected Skipped</p>
              <p className="font-bold text-emerald-700 dark:text-emerald-400">{progress.skippedChats}</p>
            </div>
            <div className="rounded-lg bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-700 px-2.5 py-1.5">
              <p className="text-slate-500 dark:text-slate-400">Deleted Messages</p>
              <p className="font-bold text-rose-700 dark:text-rose-400">{progress.deletedMessages}</p>
            </div>
            <div className="rounded-lg bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-700 px-2.5 py-1.5">
              <p className="text-slate-500 dark:text-slate-400">Deleted Files</p>
              <p className="font-bold text-slate-900 dark:text-white">{progress.deletedFiles}</p>
            </div>
          </div>
        </div>
      )}

      {/* Action button */}
      <div className="flex justify-end pt-1">
        <button
          type="button"
          disabled={Boolean(progress?.running)}
          onClick={handleOpenCleanModal}
          className="inline-flex items-center gap-2 rounded-xl bg-rose-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50 transition-colors"
        >
          <Trash2 className="h-4 w-4" />
          <span>Clean All Messages & Media (Except Protected)</span>
        </button>
      </div>

      {/* Two-step Double Confirmation Modal */}
      {modalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm Storage Clean"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="h-5 w-5 text-rose-600 dark:text-rose-400" />
                <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white">
                  {step === 1
                    ? 'Step 1 of 2 — Review Storage Clean'
                    : 'Step 2 of 2 — Final Confirmation'}
                </h3>
              </div>
              <button
                type="button"
                onClick={closeModal}
                aria-label="Close modal"
                className="text-slate-400 hover:text-slate-700 dark:hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {step === 1 ? (
              <div className="p-5 space-y-4 text-xs">
                <div className="grid grid-cols-3 gap-2 text-center tabular-nums">
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 p-3">
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">Total Chats</p>
                    <p className="mt-1 text-lg font-bold text-slate-900 dark:text-white">
                      {chats.length}
                    </p>
                  </div>
                  <div className="rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/40 p-3">
                    <p className="text-[11px] text-emerald-700 dark:text-emerald-400">Protected</p>
                    <p className="mt-1 text-lg font-bold text-emerald-700 dark:text-emerald-300">
                      {excludedChatIds.length}
                    </p>
                  </div>
                  <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50/70 dark:bg-rose-950/40 p-3">
                    <p className="text-[11px] text-rose-700 dark:text-rose-400">To Clean</p>
                    <p className="mt-1 text-lg font-bold text-rose-700 dark:text-rose-300">
                      {Math.max(0, chats.length - protectedInListCount)}
                    </p>
                  </div>
                </div>

                <div className="space-y-2">
                  <p className="font-semibold text-slate-800 dark:text-slate-200">
                    Choose wipe mode:
                  </p>
                  <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 dark:border-slate-700 p-3 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <input
                      type="radio"
                      name="storageCleanMode"
                      checked={wipeMode === 'all'}
                      onChange={() => setWipeMode('all')}
                      className="mt-0.5 text-rose-600 focus:ring-rose-500"
                    />
                    <div>
                      <p className="font-semibold text-slate-900 dark:text-white">
                        All Messages + Media
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Deletes every message and attached media file in non-protected chats.
                      </p>
                    </div>
                  </label>
                  <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 dark:border-slate-700 p-3 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <input
                      type="radio"
                      name="storageCleanMode"
                      checked={wipeMode === 'media'}
                      onChange={() => setWipeMode('media')}
                      className="mt-0.5 text-rose-600 focus:ring-rose-500"
                    />
                    <div>
                      <p className="font-semibold text-slate-900 dark:text-white">
                        Media Only
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Deletes only image, audio, video, and file messages in non-protected chats.
                      </p>
                    </div>
                  </label>
                </div>

                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={closeModal}
                    className="rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-2 font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => setStep(2)}
                    className="rounded-xl bg-rose-600 px-4 py-2 font-bold text-white hover:bg-rose-700"
                  >
                    Continue
                  </button>
                </div>
              </div>
            ) : (
              <div className="p-5 space-y-4 text-xs">
                <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 p-3 text-rose-800 dark:text-rose-200">
                  Mode: <strong>{wipeMode === 'all' ? 'All Messages + Media' : 'Media Only'}</strong>.
                  Protected chats ({excludedChatIds.length}) will be skipped completely.
                </div>

                <div className="space-y-1.5">
                  <label className="block font-semibold text-slate-800 dark:text-slate-200">
                    Type <span className="font-mono text-rose-600 dark:text-rose-400">CLEAN STORAGE</span> to confirm
                  </label>
                  <input
                    type="text"
                    value={confirmText}
                    onChange={(e) => setConfirmText(e.target.value)}
                    placeholder="CLEAN STORAGE"
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-xs font-mono text-slate-900 dark:text-white focus:border-rose-500 focus:outline-none focus:ring-2 focus:ring-rose-500/20"
                  />
                </div>

                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={confirmChecked}
                    onChange={(e) => setConfirmChecked(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500"
                  />
                  <span className="text-slate-700 dark:text-slate-300">
                    I understand deleted messages and media cannot be recovered
                  </span>
                </label>

                <div className="flex items-center justify-between gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setStep(1)}
                    className="rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-2 font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    Back
                  </button>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={closeModal}
                      className="rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-2 font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={!canConfirmClean}
                      onClick={() => void handleRunClean()}
                      className="rounded-xl bg-rose-600 px-4 py-2 font-bold text-white hover:bg-rose-700 disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      Run Storage Clean
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
