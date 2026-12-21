import React, { useEffect, useState } from 'react';
import { AlertCircle, ArrowLeft, KeyRound, Lock, LockOpen, ShieldCheck, X } from 'lucide-react';
import { useBackHandler } from '../hooks/useBackNavigation';
import { hashChatLockSecret, verifyChatLockSecret } from '../lib/lockHash';
import type { ChatLockEntry } from '../types/chat';

export type ChatLockModalMode = 'set' | 'unlock' | 'change' | 'remove';

interface ChatLockModalProps {
  isOpen: boolean;
  mode: ChatLockModalMode;
  peerName: string;
  existingLock?: ChatLockEntry | null;
  onClose: () => void;
  onUnlocked: () => void;
  onSaveLock: (entry: ChatLockEntry) => Promise<void>;
  onRemoveLock: () => Promise<void>;
}

export const ChatLockModal: React.FC<ChatLockModalProps> = ({
  isOpen,
  mode,
  peerName,
  existingLock,
  onClose,
  onUnlocked,
  onSaveLock,
  onRemoveLock,
}) => {
  const [hintType, setHintType] = useState<'pin' | 'password'>('pin');
  const [currentSecret, setCurrentSecret] = useState('');
  const [newSecret, setNewSecret] = useState('');
  const [confirmSecret, setConfirmSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setCurrentSecret('');
    setNewSecret('');
    setConfirmSecret('');
    setError(null);
    setHintType(existingLock?.hintType ?? 'pin');
  }, [isOpen, mode, existingLock]);

  const { requestBack } = useBackHandler(`chat-lock-${mode}`, isOpen, onClose);

  if (!isOpen) return null;

  const validateNewSecret = (val: string, kind: 'pin' | 'password'): string | null => {
    const trimmed = val.trim();
    if (kind === 'pin') {
      if (!/^\d{4}$/.test(trimmed)) {
        return 'Please enter exactly 4 digits for the PIN.';
      }
    } else if (trimmed.length < 4) {
      return 'Password must be at least 4 characters long.';
    }
    return null;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);

    try {
      if (mode === 'unlock') {
        if (!existingLock) {
          onUnlocked();
          return;
        }
        const ok = await verifyChatLockSecret(currentSecret, existingLock.hash, existingLock.salt);
        if (!ok) {
          setError(
            existingLock.hintType === 'pin'
              ? 'Incorrect 4-digit PIN. Please try again.'
              : 'Incorrect chat password. Please try again.'
          );
          setBusy(false);
          return;
        }
        onUnlocked();
        onClose();
        return;
      }

      if (mode === 'change' || mode === 'remove') {
        if (!existingLock) {
          onClose();
          return;
        }
        const verified = await verifyChatLockSecret(
          currentSecret,
          existingLock.hash,
          existingLock.salt
        );
        if (!verified) {
          setError('Current PIN/password is incorrect.');
          setBusy(false);
          return;
        }
      }

      if (mode === 'remove') {
        await onRemoveLock();
        onClose();
        return;
      }

      // mode === 'set' || mode === 'change'
      const validationError = validateNewSecret(newSecret, hintType);
      if (validationError) {
        setError(validationError);
        setBusy(false);
        return;
      }
      if (newSecret.trim() !== confirmSecret.trim()) {
        setError('Confirmation does not match. Please re-enter carefully.');
        setBusy(false);
        return;
      }

      const { hash, salt } = await hashChatLockSecret(newSecret.trim());
      await onSaveLock({
        hash,
        salt,
        hintType,
        updatedAt: new Date().toISOString(),
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update chat lock.');
    } finally {
      setBusy(false);
    }
  };

  const titleMap: Record<ChatLockModalMode, string> = {
    set: `Lock chat with ${peerName}`,
    unlock: `Unlock ${peerName}`,
    change: `Change lock for ${peerName}`,
    remove: `Remove lock for ${peerName}`,
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="chat-lock-title"
    >
      <div className="w-full max-w-sm rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={requestBack}
              aria-label="Go back"
              className="inline-flex h-9 w-9 -ml-1.5 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white transition-colors shrink-0"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 shrink-0">
              {mode === 'remove' ? (
                <LockOpen className="h-4 w-4" />
              ) : mode === 'change' ? (
                <KeyRound className="h-4 w-4" />
              ) : (
                <Lock className="h-4 w-4" />
              )}
            </div>
            <h2
              id="chat-lock-title"
              className="font-display text-base font-bold text-slate-900 dark:text-white leading-tight truncate"
            >
              {titleMap[mode]}
            </h2>
          </div>
          <button
            type="button"
            onClick={requestBack}
            aria-label="Close"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-2.5 text-xs text-slate-600 dark:text-slate-400">
          {mode === 'unlock'
            ? `Enter your ${
                existingLock?.hintType === 'pin' ? '4-digit PIN' : 'chat password'
              } to view this locked conversation.`
            : mode === 'remove'
            ? 'Verify your current PIN/password to remove the privacy lock from this chat.'
            : 'Stored securely as a salted SHA-256 hash — your plain-text PIN/password is never saved.'}
        </p>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          {(mode === 'unlock' || mode === 'change' || mode === 'remove') && (
            <div>
              <label
                htmlFor="lock-current-secret"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
              >
                {mode === 'unlock'
                  ? existingLock?.hintType === 'pin'
                    ? '4-digit PIN'
                    : 'Chat password'
                  : 'Current PIN or password'}
              </label>
              <input
                id="lock-current-secret"
                type="password"
                autoFocus
                inputMode={existingLock?.hintType === 'pin' ? 'numeric' : 'text'}
                maxLength={existingLock?.hintType === 'pin' ? 4 : 64}
                value={currentSecret}
                onChange={(e) => {
                  const val =
                    existingLock?.hintType === 'pin'
                      ? e.target.value.replace(/\D/g, '').slice(0, 4)
                      : e.target.value;
                  setCurrentSecret(val);
                  setError(null);
                }}
                placeholder={existingLock?.hintType === 'pin' ? '••••' : 'Enter password'}
                className={`w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-slate-900 dark:text-white focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 ${
                  existingLock?.hintType === 'pin'
                    ? 'font-mono text-center text-lg tracking-[0.6em]'
                    : 'text-sm'
                }`}
              />
            </div>
          )}

          {(mode === 'set' || mode === 'change') && (
            <>
              <div className="inline-flex w-full rounded-xl bg-slate-100 dark:bg-slate-800/80 p-1">
                <button
                  type="button"
                  onClick={() => {
                    setHintType('pin');
                    setNewSecret('');
                    setConfirmSecret('');
                    setError(null);
                  }}
                  className={`flex-1 rounded-lg py-1.5 text-xs font-semibold transition-colors ${
                    hintType === 'pin'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-emerald-400'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400'
                  }`}
                >
                  4-Digit PIN
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setHintType('password');
                    setNewSecret('');
                    setConfirmSecret('');
                    setError(null);
                  }}
                  className={`flex-1 rounded-lg py-1.5 text-xs font-semibold transition-colors ${
                    hintType === 'password'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-emerald-400'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400'
                  }`}
                >
                  Custom Password
                </button>
              </div>

              <div>
                <label
                  htmlFor="lock-new-secret"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  {hintType === 'pin' ? 'New 4-digit PIN' : 'New password'}
                </label>
                <input
                  id="lock-new-secret"
                  type="password"
                  autoFocus={mode === 'set'}
                  inputMode={hintType === 'pin' ? 'numeric' : 'text'}
                  maxLength={hintType === 'pin' ? 4 : 64}
                  value={newSecret}
                  onChange={(e) => {
                    setNewSecret(
                      hintType === 'pin'
                        ? e.target.value.replace(/\D/g, '').slice(0, 4)
                        : e.target.value
                    );
                    setError(null);
                  }}
                  placeholder={hintType === 'pin' ? '••••' : 'At least 4 characters'}
                  className={`w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-slate-900 dark:text-white focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 ${
                    hintType === 'pin'
                      ? 'font-mono text-center text-lg tracking-[0.6em]'
                      : 'text-sm'
                  }`}
                />
              </div>

              <div>
                <label
                  htmlFor="lock-confirm-secret"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Confirm {hintType === 'pin' ? 'PIN' : 'password'}
                </label>
                <input
                  id="lock-confirm-secret"
                  type="password"
                  inputMode={hintType === 'pin' ? 'numeric' : 'text'}
                  maxLength={hintType === 'pin' ? 4 : 64}
                  value={confirmSecret}
                  onChange={(e) => {
                    setConfirmSecret(
                      hintType === 'pin'
                        ? e.target.value.replace(/\D/g, '').slice(0, 4)
                        : e.target.value
                    );
                    setError(null);
                  }}
                  placeholder={hintType === 'pin' ? '••••' : 'Re-enter password'}
                  className={`w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-slate-900 dark:text-white focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 ${
                    hintType === 'pin'
                      ? 'font-mono text-center text-lg tracking-[0.6em]'
                      : 'text-sm'
                  }`}
                />
              </div>
            </>
          )}

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/40 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300"
            >
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-1">
            <button
              type="button"
              onClick={requestBack}
              className="rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-semibold text-white transition-colors disabled:opacity-60 ${
                mode === 'remove'
                  ? 'bg-rose-600 hover:bg-rose-700'
                  : 'bg-emerald-600 hover:bg-emerald-700'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>
                {busy
                  ? 'Verifying...'
                  : mode === 'unlock'
                  ? 'Unlock Chat'
                  : mode === 'remove'
                  ? 'Remove Lock'
                  : mode === 'change'
                  ? 'Update Lock'
                  : 'Lock Chat'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
