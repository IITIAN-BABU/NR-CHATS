import React, { useCallback, useEffect, useState } from 'react';
import { doc, getDoc, runTransaction, serverTimestamp } from 'firebase/firestore';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  LogOut,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { db } from '../lib/firebaseConfig';
import { getFriendlyFirestoreError, handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import {
  formatNrNumber,
  generateCandidateNumbers,
  isValidTenDigitNumber,
  normalizeNrNumber,
} from '../lib/formatters';
import type { ThemeMode, UserProfile } from '../types/chat';
import { BrandLogo } from './BrandLogo';
import { ThemeToggle } from './ViewportControls';

interface ClaimNumberScreenProps {
  profile: UserProfile;
  theme: ThemeMode;
  isAdmin?: boolean;
  onBackToAdmin?: () => void;
  onToggleTheme: () => void;
  onSignOut: () => void;
  onClaimed: (nrNumber: string) => void;
}

type AvailabilityState = 'idle' | 'checking' | 'available' | 'taken' | 'reserved';

export const ClaimNumberScreen: React.FC<ClaimNumberScreenProps> = ({
  profile,
  theme,
  isAdmin = false,
  onBackToAdmin,
  onToggleTheme,
  onSignOut,
  onClaimed,
}) => {
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [loadingSuggestions, setLoadingSuggestions] = useState(true);
  const [selectedNumber, setSelectedNumber] = useState<string>('');
  const [customInput, setCustomInput] = useState('');
  const [customStatus, setCustomStatus] = useState<AvailabilityState>('idle');
  const [claiming, setClaiming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadAvailableSuggestions = useCallback(async () => {
    setLoadingSuggestions(true);
    setError(null);
    try {
      const available: string[] = [];
      let attempts = 0;
      while (available.length < 5 && attempts < 4) {
        attempts++;
        const batch = generateCandidateNumbers(6);
        const checks = await Promise.all(
          batch.map(async (candidate) => {
            if (available.includes(candidate)) return null;
            try {
              const snap = await getDoc(doc(db, 'numbers', candidate));
              return snap.exists() ? null : candidate;
            } catch (err) {
              handleFirestoreError(err, OperationType.GET, `numbers/${candidate}`);
              return null;
            }
          })
        );
        for (const num of checks) {
          if (num && !available.includes(num) && available.length < 5) {
            available.push(num);
          }
        }
      }
      setSuggestions(available);
      if (available.length > 0 && !selectedNumber) {
        setSelectedNumber(available[0]);
      }
    } catch (err) {
      setError('Could not load available numbers right now. Please try refreshing.');
      console.error(err);
    } finally {
      setLoadingSuggestions(false);
    }
  }, [selectedNumber]);

  useEffect(() => {
    loadAvailableSuggestions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Real-time availability check for custom 10-digit input (debounced)
  useEffect(() => {
    const digits = normalizeNrNumber(customInput);
    if (!isValidTenDigitNumber(digits)) {
      setCustomStatus('idle');
      return;
    }

    let cancelled = false;
    setCustomStatus('checking');
    const timer = window.setTimeout(async () => {
      try {
        const snap = await getDoc(doc(db, 'numbers', digits));
        if (cancelled) return;
        if (snap.exists()) {
          setCustomStatus(snap.data()?.isReserved ? 'reserved' : 'taken');
        } else {
          setCustomStatus('available');
          setSelectedNumber(digits);
        }
      } catch (err) {
        if (!cancelled) {
          setCustomStatus('idle');
          setError(getFriendlyFirestoreError(err, 'Could not verify availability right now.'));
        }
      }
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [customInput]);

  const handleRefresh = () => {
    setSelectedNumber('');
    loadAvailableSuggestions();
  };

  const handleClaim = async () => {
    const target = normalizeNrNumber(selectedNumber);
    if (!isValidTenDigitNumber(target)) {
      setError('Please select or enter a valid 10-digit NR Number.');
      return;
    }

    setError(null);
    setClaiming(true);
    try {
      await runTransaction(db, async (tx) => {
        const numberRef = doc(db, 'numbers', target);
        const userRef = doc(db, 'users', profile.uid);

        const [numberSnap, userSnap] = await Promise.all([tx.get(numberRef), tx.get(userRef)]);

        if (!userSnap.exists()) {
          throw new Error('Your account profile is still initializing. Please try again.');
        }
        const userData = userSnap.data();
        if (userData.isDeleted === true || userData.status === 'deleted') {
          throw new Error('account-deleted');
        }
        if (userData.isBlocked === true || userData.status === 'banned') {
          throw new Error('Your account has been banned by the administrator.');
        }
        if (userData.nrNumber) {
          throw new Error(
            `Your Virtual ID ${formatNrNumber(userData.nrNumber)} is permanently locked to your account and cannot be changed.`
          );
        }
        if (numberSnap.exists()) {
          if (numberSnap.data()?.isReserved) {
            throw new Error(
              `The number ${formatNrNumber(target)} is reserved by the administrator and cannot be claimed.`
            );
          }
          throw new Error(
            `number-already-claimed: ${formatNrNumber(target)} was just claimed by someone else.`
          );
        }

        tx.set(numberRef, {
          nrNumber: target,
          ownerUid: profile.uid,
          displayName: profile.displayName.slice(0, 60),
          isReserved: false,
          claimedAt: serverTimestamp(),
        });

        tx.update(userRef, {
          nrNumber: target,
          updatedAt: serverTimestamp(),
        });
      });

      onClaimed(target);
    } catch (err) {
      const friendly = handleFirestoreError(err, OperationType.WRITE, `numbers/${target}`);
      setError(friendly);
      const rawMsg = (err instanceof Error ? err.message : String(err)).toLowerCase();
      if (rawMsg.includes('reserved')) {
        setCustomStatus('reserved');
        loadAvailableSuggestions();
      } else if (rawMsg.includes('already-claimed') || rawMsg.includes('already claimed')) {
        setCustomStatus('taken');
        loadAvailableSuggestions();
      }
    } finally {
      setClaiming(false);
    }
  };

  const canClaim =
    isValidTenDigitNumber(selectedNumber) &&
    !claiming &&
    !(
      customInput.length > 0 &&
      normalizeNrNumber(customInput) === selectedNumber &&
      (customStatus === 'taken' || customStatus === 'reserved')
    );

  return (
    <div className="min-h-screen min-h-dvh w-full max-w-full overflow-x-hidden bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      <header className="w-full max-w-4xl mx-auto px-6 py-5 flex items-center justify-between gap-4">
        <BrandLogo size="md" />
        <div className="flex items-center gap-2">
          {isAdmin && onBackToAdmin && (
            <button
              type="button"
              onClick={onBackToAdmin}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              <span>Admin Console</span>
            </button>
          )}
          <ThemeToggle theme={theme} onToggle={onToggleTheme} />
          <button
            type="button"
            onClick={onSignOut}
            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white transition-colors"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-6 pb-12 pt-2">
        <div className="w-full max-w-2xl rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-7 sm:p-10 shadow-sm">
          <div>
            <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
              One-time setup · Welcome, {profile.displayName}
            </p>
            <h1 className="mt-2 font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white text-balance">
              Claim Your 10-Digit NR Virtual ID
            </h1>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              App-only ID, not a telecom/SIM mobile number. Share this virtual ID inside NR CHATS
              instead of your real phone number or email. Once claimed, it is locked to your account.
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="mt-5 flex items-start gap-2.5 rounded-xl border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-700 dark:text-rose-300"
            >
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* Custom number search */}
          <div className="mt-7">
            <label
              htmlFor="custom-nr-number"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2"
            >
              Search a custom 10-Digit NR Virtual ID (App-only ID, not a telecom/SIM mobile number)
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                id="custom-nr-number"
                type="text"
                inputMode="numeric"
                maxLength={12}
                value={customInput}
                onChange={(e) => {
                  const digits = normalizeNrNumber(e.target.value);
                  setCustomInput(digits);
                  setError(null);
                }}
                placeholder="Type any 10 digits, e.g. 9876543210"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-10 pr-28 py-3 font-mono text-sm tracking-wider tabular-nums text-slate-900 dark:text-white placeholder:font-sans placeholder:tracking-normal placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
              />
              <div className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-medium">
                {customStatus === 'checking' && (
                  <span className="text-slate-500 dark:text-slate-400">Checking...</span>
                )}
                {customStatus === 'available' && (
                  <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Available
                  </span>
                )}
                {customStatus === 'taken' && (
                  <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400">
                    <AlertCircle className="h-3.5 w-3.5" />
                    Taken
                  </span>
                )}
                {customStatus === 'reserved' && (
                  <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                    <AlertCircle className="h-3.5 w-3.5" />
                    Reserved
                  </span>
                )}
              </div>
            </div>
            <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              {customInput.length}/10 digits entered
            </p>
          </div>

          {/* 5 Suggested Available Numbers */}
          <div className="mt-7">
            <div className="flex items-center justify-between gap-3 mb-3">
              <h2 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Available suggestions
              </h2>
              <button
                type="button"
                onClick={handleRefresh}
                disabled={loadingSuggestions}
                className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-emerald-600 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/50 disabled:opacity-50 transition-colors"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingSuggestions ? 'animate-spin' : ''}`} />
                <span>Refresh Suggestions</span>
              </button>
            </div>

            {loadingSuggestions ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div
                    key={i}
                    className="h-12 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-800/50 animate-pulse"
                  />
                ))}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {suggestions.map((num) => {
                  const active = selectedNumber === num;
                  return (
                    <button
                      key={num}
                      type="button"
                      onClick={() => {
                        setSelectedNumber(num);
                        setError(null);
                      }}
                      aria-pressed={active}
                      className={`flex items-center justify-between rounded-xl border px-4 py-3 text-left transition-colors ${
                        active
                          ? 'border-emerald-600 bg-emerald-50 text-emerald-900 dark:border-emerald-500 dark:bg-emerald-950/50 dark:text-emerald-200'
                          : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/60 text-slate-800 dark:text-slate-200 hover:border-slate-300 dark:hover:border-slate-700'
                      }`}
                    >
                      <span className="font-mono text-sm font-semibold tracking-wider tabular-nums">
                        {formatNrNumber(num)}
                      </span>
                      {active ? (
                        <Check className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      ) : (
                        <span className="text-xs text-slate-400">Select</span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Selection summary & Claim button */}
          <div className="mt-8 pt-6 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Selected 10-Digit NR Virtual ID (App-only ID)
              </p>
              <p className="mt-0.5 font-mono text-lg font-bold tracking-wider tabular-nums text-slate-900 dark:text-white">
                {isValidTenDigitNumber(selectedNumber)
                  ? formatNrNumber(selectedNumber)
                  : 'Choose a number'}
              </p>
            </div>
            <button
              type="button"
              onClick={handleClaim}
              disabled={!canClaim}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-6 py-3 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
            >
              {claiming ? (
                <>
                  <span className="h-4 w-4 rounded-full border-2 border-white/30 border-t-white animate-spin" />
                  <span>Locking number...</span>
                </>
              ) : (
                <>
                  <ShieldCheck className="h-4 w-4" />
                  <span>Claim & Lock Number</span>
                </>
              )}
            </button>
          </div>
        </div>
      </main>
    </div>
  );
};
