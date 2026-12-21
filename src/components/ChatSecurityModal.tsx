import React, { useEffect, useState } from 'react';
import { ArrowLeft, Check, KeyRound, Lock, ShieldCheck, X } from 'lucide-react';
import { useBackHandler } from '../hooks/useBackNavigation';
import {
  getChatSafetyFingerprint,
  getSavedChatPassphrase,
  saveChatPassphrase,
} from '../lib/crypto';
import { formatNrNumber } from '../lib/formatters';
import type { DecryptedChatThread } from '../types/chat';

interface ChatSecurityModalProps {
  isOpen: boolean;
  thread: DecryptedChatThread | null;
  onClose: () => void;
  onPassphraseUpdated: () => void;
}

export const ChatSecurityModal: React.FC<ChatSecurityModalProps> = ({
  isOpen,
  thread,
  onClose,
  onPassphraseUpdated,
}) => {
  const [fingerprint, setFingerprint] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!isOpen || !thread) return;
    setPassphrase(getSavedChatPassphrase(thread.chatId));
    getChatSafetyFingerprint(thread.chatId, thread.participantIds).then(setFingerprint);
  }, [isOpen, thread]);

  const { requestBack } = useBackHandler('chat-security', Boolean(isOpen && thread), onClose);

  if (!isOpen || !thread) return null;

  const handleSavePassphrase = async (e: React.FormEvent) => {
    e.preventDefault();
    saveChatPassphrase(thread.chatId, passphrase);
    const updatedFp = await getChatSafetyFingerprint(thread.chatId, thread.participantIds);
    setFingerprint(updatedFp);
    setSaved(true);
    onPassphraseUpdated();
    window.setTimeout(() => setSaved(false), 1800);
  };

  const handleClear = async () => {
    setPassphrase('');
    saveChatPassphrase(thread.chatId, '');
    const updatedFp = await getChatSafetyFingerprint(thread.chatId, thread.participantIds);
    setFingerprint(updatedFp);
    onPassphraseUpdated();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="security-modal-title"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={requestBack}
              aria-label="Go back"
              className="inline-flex h-9 w-9 -ml-1.5 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white transition-colors shrink-0"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 shrink-0">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <h2
                id="security-modal-title"
                className="font-display text-base font-bold text-slate-900 dark:text-white"
              >
                Encryption & Privacy
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {thread.peerName} · {formatNrNumber(thread.peerNumber)}
              </p>
            </div>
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

        <p className="mt-4 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
          Every message is encrypted on your device with{' '}
          <strong className="text-slate-900 dark:text-white">AES-GCM 256-bit</strong> and a unique
          random IV before reaching Cloud Firestore. With the default automatic key, the verified
          administrator may audit reported or flagged accounts for safety moderation.
        </p>
        <p className="mt-2 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 px-3 py-2 text-[11px] leading-relaxed text-amber-900 dark:text-amber-200">
          For true zero-knowledge privacy unreadable even to the administrator, agree on a shared
          custom passphrase below with {thread.peerName}.
        </p>

        <div className="mt-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-4 py-3">
          <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
            <Lock className="h-3 w-3" />
            Conversation safety fingerprint
          </p>
          <p className="mt-1 font-mono text-sm font-semibold tracking-widest text-slate-900 dark:text-emerald-400 tabular-nums">
            {fingerprint || '—'}
          </p>
        </div>

        <form onSubmit={handleSavePassphrase} className="mt-5">
          <label
            htmlFor="chat-passphrase"
            className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5 flex items-center gap-1.5"
          >
            <KeyRound className="h-3.5 w-3.5 text-slate-400" />
            Custom shared passphrase (Zero-knowledge)
          </label>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mb-2">
            Leave blank for default cross-device key derivation (subject to flagged-account
            moderation), or enter a secret phrase shared only with {thread.peerName}.
          </p>
          <input
            id="chat-passphrase"
            type="password"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            placeholder="Optional shared secret passphrase"
            className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-white focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
          />
          <div className="mt-3 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={handleClear}
              className="text-xs font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
            >
              Reset to Default
            </button>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors"
            >
              {saved ? <Check className="h-3.5 w-3.5" /> : null}
              <span>{saved ? 'Applied' : 'Apply Key'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
