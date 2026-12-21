import React, { useState } from 'react';
import { sendEmailVerification } from 'firebase/auth';
import { doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import {
  Check,
  Copy,
  LogOut,
  MailCheck,
  Save,
  Shield,
  X,
} from 'lucide-react';
import { auth, db } from '../lib/firebaseConfig';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import { formatNrNumber, getAvatarTone, getInitials } from '../lib/formatters';
import type { ThemeMode, UserProfile, ViewportMode } from '../types/chat';
import { PWAInstallButton } from './PWAInstallButton';
import { ThemeToggle, ViewportSwitcher } from './ViewportControls';

interface ProfileSettingsModalProps {
  isOpen: boolean;
  profile: UserProfile;
  emailVerified: boolean;
  theme: ThemeMode;
  viewportMode: ViewportMode;
  isAdmin: boolean;
  onClose: () => void;
  onToggleTheme: () => void;
  onChangeViewport: (mode: ViewportMode) => void;
  onRefreshAuth: () => Promise<void>;
  onSignOut: () => void;
  onOpenAdmin?: () => void;
}

export const ProfileSettingsModal: React.FC<ProfileSettingsModalProps> = ({
  isOpen,
  profile,
  emailVerified,
  theme,
  viewportMode,
  isAdmin,
  onClose,
  onToggleTheme,
  onChangeViewport,
  onRefreshAuth,
  onSignOut,
  onOpenAdmin,
}) => {
  const [nameInput, setNameInput] = useState(profile.displayName);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);

  if (!isOpen) return null;

  const handleCopy = async () => {
    if (!profile.nrNumber) return;
    try {
      await navigator.clipboard.writeText(profile.nrNumber);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback ignored
    }
  };

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = nameInput.trim().slice(0, 60);
    if (cleaned.length < 2 || cleaned === profile.displayName) return;

    setSaving(true);
    setFeedback(null);
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, 'users', profile.uid), {
        displayName: cleaned,
        updatedAt: serverTimestamp(),
      });
      if (profile.nrNumber) {
        batch.update(doc(db, 'numbers', profile.nrNumber), {
          displayName: cleaned,
        });
      }
      await batch.commit();
      setFeedback('Display name updated.');
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${profile.uid}`);
    } finally {
      setSaving(false);
    }
  };

  const handleSendVerify = async () => {
    if (!auth.currentUser) return;
    setVerifying(true);
    setFeedback(null);
    try {
      await sendEmailVerification(auth.currentUser);
      setFeedback('Verification email sent. Check your inbox and tap Refresh Status.');
    } catch {
      setFeedback('Could not send right now. Please wait a minute and try again.');
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="profile-modal-title"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-xl max-h-[90vh] overflow-y-auto nr-scroll">
        <div className="flex items-center justify-between gap-3">
          <h2
            id="profile-modal-title"
            className="font-display text-lg font-bold text-slate-900 dark:text-white"
          >
            Profile & Preferences
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Identity card */}
        <div className="mt-5 flex items-center gap-3.5 pb-5 border-b border-slate-200 dark:border-slate-800">
          <div
            className={`flex h-14 w-14 shrink-0 items-center justify-center rounded-full text-base font-bold ${getAvatarTone(
              profile.uid
            )}`}
          >
            {getInitials(profile.displayName)}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-base font-semibold text-slate-900 dark:text-white truncate">
              {profile.displayName}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">{profile.email}</p>
            <p className="mt-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
              {emailVerified ? 'Email verified' : 'Email not verified yet'}
            </p>
          </div>
        </div>

        {/* My 10-digit NR Number + Copy */}
        {profile.nrNumber && (
          <div className="mt-5">
            <p className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              My 10-digit NR Number
            </p>
            <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-4 py-3">
              <span className="font-mono text-base font-bold tracking-wider tabular-nums text-slate-900 dark:text-white">
                {formatNrNumber(profile.nrNumber)}
              </span>
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors whitespace-nowrap"
              >
                {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copied ? 'Copied' : 'Copy My Number'}</span>
              </button>
            </div>
          </div>
        )}

        {/* Rename display name */}
        <form onSubmit={handleSaveName} className="mt-5">
          <label
            htmlFor="settings-display-name"
            className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
          >
            Display name
          </label>
          <div className="flex gap-2">
            <input
              id="settings-display-name"
              type="text"
              maxLength={60}
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2 text-sm text-slate-900 dark:text-white focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
            />
            <button
              type="submit"
              disabled={saving || nameInput.trim().length < 2 || nameInput.trim() === profile.displayName}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 dark:bg-slate-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40 transition-colors"
            >
              <Save className="h-3.5 w-3.5" />
              <span>Save</span>
            </button>
          </div>
        </form>

        {!emailVerified && (
          <div className="mt-5 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 p-3.5">
            <p className="text-xs font-medium text-amber-800 dark:text-amber-200">
              Verify your email address to protect your account{isAdmin ? ' and unlock full Admin controls' : ''}.
            </p>
            <div className="mt-2.5 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleSendVerify}
                disabled={verifying}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-60"
              >
                <MailCheck className="h-3.5 w-3.5" />
                <span>{verifying ? 'Sending...' : 'Send Verification Link'}</span>
              </button>
              <button
                type="button"
                onClick={onRefreshAuth}
                className="inline-flex items-center rounded-lg border border-amber-300 dark:border-amber-800 px-3 py-1.5 text-xs font-semibold text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/40"
              >
                Refresh Status
              </button>
            </div>
          </div>
        )}

        {feedback && (
          <p className="mt-3 text-xs font-medium text-emerald-700 dark:text-emerald-400">{feedback}</p>
        )}

        {/* Appearance & Viewport */}
        <div className="mt-6 pt-5 border-t border-slate-200 dark:border-slate-800 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">Theme</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {theme === 'dark' ? 'Dark slate mode' : 'Light canvas mode'}
              </p>
            </div>
            <ThemeToggle theme={theme} onToggle={onToggleTheme} />
          </div>

          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">Viewport mode</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">Preview layout sizing</p>
            </div>
            <ViewportSwitcher mode={viewportMode} onChange={onChangeViewport} />
          </div>

          <div className="flex items-center justify-between gap-3">
            <PWAInstallButton />
            {isAdmin && onOpenAdmin && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenAdmin();
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Shield className="h-3.5 w-3.5" />
                <span>Admin Panel</span>
              </button>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={onSignOut}
          className="mt-6 w-full inline-flex items-center justify-center gap-2 rounded-xl border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/30 py-2.5 text-sm font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/60 transition-colors"
        >
          <LogOut className="h-4 w-4" />
          <span>Sign Out</span>
        </button>
      </div>
    </div>
  );
};
