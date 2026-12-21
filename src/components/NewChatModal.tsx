import React, { useEffect, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { AlertCircle, ArrowLeft, ArrowRight, Hash, Loader2, X } from 'lucide-react';
import { useBackHandler } from '../hooks/useBackNavigation';
import { auth, db } from '../lib/firebaseConfig';
import { getFriendlyFirestoreError } from '../lib/firestoreErrors';
import {
  formatNrNumber,
  getAvatarTone,
  getInitials,
  isValidTenDigitNumber,
} from '../lib/formatters';
import type { NumberClaim, UserProfile } from '../types/chat';

interface NewChatModalProps {
  isOpen: boolean;
  currentUser: UserProfile;
  onClose: () => void;
  onStartChat: (peer: NumberClaim) => Promise<void>;
}

export const NewChatModal: React.FC<NewChatModalProps> = ({
  isOpen,
  currentUser,
  onClose,
  onStartChat,
}) => {
  const [input, setInput] = useState('');
  const [searching, setSearching] = useState(false);
  const [starting, setStarting] = useState(false);
  const [result, setResult] = useState<NumberClaim | null>(null);
  const [error, setError] = useState<string | null>(null);

  const cleanNr = input.replace(/\D/g, '');

  const handleClose = () => {
    setInput('');
    setResult(null);
    setError(null);
    setSearching(false);
    setStarting(false);
    onClose();
  };

  const { requestBack } = useBackHandler('new-chat', isOpen, handleClose);

  // Auto-locate matching 10-digit NR ID as soon as 10 digits are entered/pasted (with or without spaces/dashes)
  useEffect(() => {
    if (!isOpen) return;
    if (cleanNr.length !== 10) {
      setResult(null);
      return;
    }

    const myUid = auth.currentUser?.uid || currentUser.uid;
    const ownDigits = (currentUser.nrNumber || '').replace(/\D/g, '');
    if (cleanNr === ownDigits) {
      setResult(null);
      setError('Aap apne khud ke NR ID par message nahi kar sakte.');
      return;
    }

    let cancelled = false;
    setSearching(true);
    setError(null);

    getDoc(doc(db, 'numbers', cleanNr))
      .then((snap) => {
        if (cancelled) return;
        if (!snap.exists()) {
          setResult(null);
          setError('Yeh NR ID abhi registered nahi hai.');
          return;
        }
        const data = snap.data() as NumberClaim;
        if (data.isReserved) {
          setResult(null);
          setError('This 10-Digit NR Virtual ID is reserved by the administrator.');
          return;
        }
        if (data.ownerUid === myUid) {
          setResult(null);
          setError('Aap apne khud ke NR ID par message nahi kar sakte.');
          return;
        }
        setResult({ ...data, nrNumber: data.nrNumber || cleanNr });
      })
      .catch((err) => {
        if (cancelled) return;
        setResult(null);
        setError(
          getFriendlyFirestoreError(err, 'Unable to look up that number right now. Please try again.')
        );
      })
      .finally(() => {
        if (!cancelled) setSearching(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, cleanNr, currentUser.nrNumber, currentUser.uid]);

  if (!isOpen) return null;

  const lookupAndOpen = async (peerToOpen?: NumberClaim) => {
    const myUid = auth.currentUser?.uid || currentUser.uid;
    setError(null);

    if (peerToOpen) {
      if (peerToOpen.ownerUid === myUid) {
        setError('Aap apne khud ke NR ID par message nahi kar sakte.');
        return;
      }
      setStarting(true);
      try {
        await onStartChat(peerToOpen);
        handleClose();
      } catch (err) {
        setError(getFriendlyFirestoreError(err, 'Could not open chat thread.'));
      } finally {
        setStarting(false);
      }
      return;
    }

    if (!isValidTenDigitNumber(cleanNr)) {
      setError('Please enter a complete 10-digit NR Virtual ID.');
      return;
    }
    const ownDigits = (currentUser.nrNumber || '').replace(/\D/g, '');
    if (cleanNr === ownDigits) {
      setError('Aap apne khud ke NR ID par message nahi kar sakte.');
      return;
    }

    setStarting(true);
    try {
      const snap = await getDoc(doc(db, 'numbers', cleanNr));
      if (!snap.exists()) {
        setResult(null);
        setError('Yeh NR ID abhi registered nahi hai.');
        return;
      }
      const data = snap.data() as NumberClaim;
      if (data.isReserved) {
        setResult(null);
        setError('This 10-Digit NR Virtual ID is reserved by the administrator.');
        return;
      }
      if (data.ownerUid === myUid) {
        setResult(null);
        setError('Aap apne khud ke NR ID par message nahi kar sakte.');
        return;
      }
      await onStartChat({ ...data, nrNumber: data.nrNumber || cleanNr });
      handleClose();
    } catch (err) {
      setError(
        getFriendlyFirestoreError(err, 'Could not open chat thread. Please try again.')
      );
    } finally {
      setStarting(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    lookupAndOpen(result && result.nrNumber === cleanNr ? result : undefined);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-chat-title"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2">
            <button
              type="button"
              onClick={requestBack}
              aria-label="Go back"
              className="inline-flex h-9 w-9 -ml-1.5 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white transition-colors shrink-0"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div>
              <h2
                id="new-chat-title"
                className="font-display text-lg font-bold text-slate-900 dark:text-white"
              >
                Start Encrypted Chat
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Enter or paste a 10-Digit NR Virtual ID (spaces or dashes allowed).
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={requestBack}
            aria-label="Close modal"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5">
          <label
            htmlFor="peer-nr-input"
            className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
          >
            10-Digit NR Virtual ID (App-only ID)
          </label>
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Hash className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                id="peer-nr-input"
                type="text"
                inputMode="numeric"
                autoFocus
                maxLength={16}
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  setError(null);
                  if (e.target.value.replace(/\D/g, '').length !== 10) {
                    setResult(null);
                  }
                }}
                placeholder="00000 00001"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-9 pr-3 py-2.5 font-mono text-base tracking-wider tabular-nums text-slate-900 dark:text-white placeholder:font-sans placeholder:text-sm placeholder:tracking-normal placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
              />
            </div>
            <button
              type="submit"
              disabled={starting || cleanNr.length !== 10}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              {starting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <>
                  <span>Start Chat</span>
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>
          </div>
          <div className="mt-1.5 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            <span>{Math.min(cleanNr.length, 10)}/10 digits</span>
            {searching && (
              <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                <Loader2 className="h-3 w-3 animate-spin" />
                Locating NR ID...
              </span>
            )}
          </div>
        </form>

        {error && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2 rounded-xl border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/40 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300"
          >
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {result && (
          <button
            type="button"
            onClick={() => lookupAndOpen(result)}
            disabled={starting}
            className="mt-4 w-full text-left rounded-xl border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/80 dark:bg-emerald-950/40 hover:bg-emerald-100/80 dark:hover:bg-emerald-950/70 p-4 flex items-center justify-between gap-3 transition-colors disabled:opacity-60"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div
                className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm font-bold ${getAvatarTone(
                  result.ownerUid
                )}`}
              >
                {getInitials(result.displayName)}
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                  {result.displayName}
                </p>
                <p className="font-mono text-xs text-emerald-700 dark:text-emerald-400 tabular-nums">
                  {formatNrNumber(result.nrNumber)}
                </p>
              </div>
            </div>
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0">
              {starting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <>
                  <span>Open Chat</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </>
              )}
            </span>
          </button>
        )}
      </div>
    </div>
  );
};
