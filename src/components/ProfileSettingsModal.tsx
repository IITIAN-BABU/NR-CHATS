import React, { useState } from 'react';
import { sendEmailVerification } from 'firebase/auth';
import {
  arrayRemove,
  doc,
  getDoc,
  serverTimestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import {
  ArrowLeft,
  Ban,
  Bell,
  BellOff,
  Check,
  ChevronRight,
  Copy,
  FileText,
  Lock,
  LogOut,
  MailCheck,
  Save,
  Shield,
  X,
} from 'lucide-react';
import { useBackHandler } from '../hooks/useBackNavigation';
import { getChatId } from '../lib/crypto';
import { auth, db } from '../lib/firebaseConfig';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import { formatNrNumber, getAvatarTone, getInitials } from '../lib/formatters';
import { getNotificationPermission } from '../lib/notifications';
import type {
  DecryptedChatThread,
  ThemeMode,
  UserProfile,
  ViewportMode,
} from '../types/chat';
import { LegalModal, type LegalTab } from './LegalModal';
import { AudioDebugStrip } from './AudioDebugStrip';
import { PWAInstallButton } from './PWAInstallButton';
import { ThemeToggle, ViewportSwitcher } from './ViewportControls';

interface ProfileSettingsModalProps {
  isOpen: boolean;
  profile: UserProfile;
  threads: DecryptedChatThread[];
  emailVerified: boolean;
  theme: ThemeMode;
  viewportMode: ViewportMode;
  isAdmin: boolean;
  notificationEnabled: boolean;
  notificationNotice?: string | null;
  onToggleNotifications: (nextEnabled: boolean) => Promise<void> | void;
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
  threads,
  emailVerified,
  theme,
  viewportMode,
  isAdmin,
  notificationEnabled,
  notificationNotice,
  onToggleNotifications,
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
  const [feedback, setFeedback] = useState<{ text: string; isError?: boolean } | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [unblockingUid, setUnblockingUid] = useState<string | null>(null);
  const [showBlockedView, setShowBlockedView] = useState(false);
  const [legalTab, setLegalTab] = useState<LegalTab | null>(null);

  const handleCloseAll = () => {
    setShowBlockedView(false);
    setLegalTab(null);
    onClose();
  };

  const { requestBack: requestSettingsBack } = useBackHandler(
    'settings',
    isOpen,
    handleCloseAll
  );
  const { requestBack: requestBlockedBack } = useBackHandler(
    'blocked-users',
    isOpen && showBlockedView,
    () => setShowBlockedView(false)
  );

  if (!isOpen) return null;

  const blockedUids = profile.blockedUsers ?? [];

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
      setFeedback({ text: 'Display name updated.' });
    } catch (err) {
      const friendly = handleFirestoreError(err, OperationType.UPDATE, `users/${profile.uid}`);
      setFeedback({ text: friendly, isError: true });
    } finally {
      setSaving(false);
    }
  };

  const handleUnblockUser = async (targetUid: string) => {
    setUnblockingUid(targetUid);
    setFeedback(null);
    try {
      await updateDoc(doc(db, 'users', profile.uid), {
        blockedUsers: arrayRemove(targetUid),
        updatedAt: serverTimestamp(),
      });
      const chatId = getChatId(profile.uid, targetUid);
      const chatRef = doc(db, 'chats', chatId);
      const chatSnap = await getDoc(chatRef);
      if (chatSnap.exists()) {
        await updateDoc(chatRef, {
          blockedBy: arrayRemove(profile.uid),
          updatedAt: serverTimestamp(),
        });
      }
      setFeedback({ text: 'User unblocked. You can message each other again.' });
    } catch (err) {
      const friendly = handleFirestoreError(err, OperationType.UPDATE, `users/${profile.uid}`);
      setFeedback({ text: friendly, isError: true });
    } finally {
      setUnblockingUid(null);
    }
  };

  const handleSendVerify = async () => {
    if (!auth.currentUser) return;
    setVerifying(true);
    setFeedback(null);
    try {
      await sendEmailVerification(auth.currentUser);
      setFeedback({
        text: 'Verification email sent. Check your inbox and tap Refresh Status.',
      });
    } catch {
      setFeedback({
        text: 'Could not send right now. Please wait a minute and try again.',
        isError: true,
      });
    } finally {
      setVerifying(false);
    }
  };

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
        role="dialog"
        aria-modal="true"
        aria-labelledby="profile-modal-title"
      >
        <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 shadow-xl max-h-[90vh] overflow-y-auto nr-scroll">
          {/* Header with always-visible top-left ArrowLeft Back button */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={showBlockedView ? requestBlockedBack : requestSettingsBack}
                aria-label={showBlockedView ? 'Back to settings' : 'Go back'}
                className="inline-flex h-9 w-9 -ml-1.5 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white transition-colors shrink-0"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
              <h2
                id="profile-modal-title"
                className="font-display text-lg font-bold text-slate-900 dark:text-white truncate"
              >
                {showBlockedView ? 'Blocked Users' : 'Profile & Preferences'}
              </h2>
            </div>
            <button
              type="button"
              onClick={requestSettingsBack}
              aria-label="Close settings"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {showBlockedView ? (
            <div className="mt-5 space-y-4">
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Blocked users cannot send you messages, and you cannot reply until you unblock them.
              </p>

              {blockedUids.length === 0 ? (
                <div className="py-10 text-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800">
                  <Ban className="mx-auto h-6 w-6 text-slate-400" />
                  <p className="mt-2 text-sm font-semibold text-slate-800 dark:text-slate-200">
                    No blocked users
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    You can block someone anytime from their chat header menu.
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {blockedUids.map((blockedUid) => {
                    const matchedThread = threads.find((t) => t.peerUid === blockedUid);
                    const displayName = matchedThread?.peerName || 'NR User';
                    const nrId = matchedThread?.peerNumber
                      ? formatNrNumber(matchedThread.peerNumber)
                      : blockedUid.slice(0, 8);
                    return (
                      <div
                        key={blockedUid}
                        className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 px-3.5 py-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div
                            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-bold ${getAvatarTone(
                              blockedUid
                            )}`}
                          >
                            {getInitials(displayName)}
                          </div>
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                              {displayName}
                            </p>
                            <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              {nrId}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={unblockingUid === blockedUid}
                          onClick={() => handleUnblockUser(blockedUid)}
                          className="rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 px-3 py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950 disabled:opacity-50 transition-colors whitespace-nowrap"
                        >
                          {unblockingUid === blockedUid ? 'Unblocking...' : 'Unblock'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {feedback && (
                <p
                  className={`text-xs font-medium ${
                    feedback.isError
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-emerald-700 dark:text-emerald-400'
                  }`}
                >
                  {feedback.text}
                </p>
              )}
            </div>
          ) : (
            <>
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
                  <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                    {profile.email}
                  </p>
                  <p className="mt-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                    {emailVerified ? 'Email verified' : 'Email not verified yet'}
                  </p>
                </div>
              </div>

              {/* My 10-Digit NR Virtual ID + Copy */}
              {profile.nrNumber && (
                <div className="mt-5">
                  <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    My 10-Digit NR Virtual ID
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mb-1.5">
                    App-only ID, not a telecom/SIM mobile number · Permanently locked to your account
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
                      <span>{copied ? 'Copied' : 'Copy My ID'}</span>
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
                    disabled={
                      saving ||
                      nameInput.trim().length < 2 ||
                      nameInput.trim() === profile.displayName
                    }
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
                    Verify your email address to protect your account
                    {isAdmin ? ' and unlock full Admin controls' : ''}.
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

              {/* Blocked Users Navigation Row (opens dedicated sub-screen with history entry) */}
              <div className="mt-6 pt-5 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => {
                    setFeedback(null);
                    setShowBlockedView(true);
                  }}
                  className="w-full flex items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 px-4 py-3 text-left hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors"
                >
                  <div className="flex items-center gap-2.5">
                    <Ban className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0" />
                    <div>
                      <p className="text-xs font-semibold text-slate-900 dark:text-white">
                        Blocked Users
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {blockedUids.length} blocked contact{blockedUids.length === 1 ? '' : 's'}
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
                </button>
              </div>

              {feedback && (
                <p
                  className={`mt-3 text-xs font-medium ${
                    feedback.isError
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-emerald-700 dark:text-emerald-400'
                  }`}
                >
                  {feedback.text}
                </p>
              )}

              {/* Appearance, Notifications & Viewport */}
              <div className="mt-6 pt-5 border-t border-slate-200 dark:border-slate-800 space-y-4">
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      {notificationEnabled ? (
                        <Bell className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      ) : (
                        <BellOff className="h-4 w-4 text-slate-400 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                          Notifications
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {notificationEnabled
                            ? 'Sound, pop-ups & unread tab counter on'
                            : 'Alerts, sound & tab badge paused'}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={notificationEnabled}
                      aria-label="Toggle notifications"
                      onClick={() => onToggleNotifications(!notificationEnabled)}
                      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-emerald-500/40 ${
                        notificationEnabled
                          ? 'bg-emerald-600'
                          : 'bg-slate-300 dark:bg-slate-700'
                      }`}
                    >
                      <span
                        className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow-xs transition-transform ${
                          notificationEnabled ? 'translate-x-5.5' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>

                  {(notificationNotice ||
                    (notificationEnabled && getNotificationPermission() === 'denied')) && (
                    <p className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 px-3 py-2 text-[11px] leading-relaxed text-amber-900 dark:text-amber-200">
                      {notificationNotice ||
                        'Browser notifications are blocked. Open your browser site settings (lock/info icon in the address bar) and allow Notifications for NR CHATS.'}
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      Theme
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {theme === 'dark' ? 'Dark slate mode' : 'Light canvas mode'}
                    </p>
                  </div>
                  <ThemeToggle theme={theme} onToggle={onToggleTheme} />
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      Viewport mode
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Preview layout sizing
                    </p>
                  </div>
                  <ViewportSwitcher mode={viewportMode} onChange={onChangeViewport} />
                </div>

                <div className="flex items-center justify-between gap-3">
                  <PWAInstallButton label="Download App Now" />
                  {isAdmin && onOpenAdmin && (
                    <button
                      type="button"
                      onClick={() => {
                        handleCloseAll();
                        onOpenAdmin();
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <Shield className="h-3.5 w-3.5" />
                      <span>Admin Panel</span>
                    </button>
                  )}
                </div>

                <AudioDebugStrip />
              </div>

              {/* Legal links */}
              <div className="mt-6 pt-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-center gap-4 text-xs font-medium">
                <button
                  type="button"
                  onClick={() => setLegalTab('privacy')}
                  className="inline-flex items-center gap-1.5 text-slate-600 hover:text-emerald-600 dark:text-slate-400 dark:hover:text-emerald-400 transition-colors"
                >
                  <Lock className="h-3.5 w-3.5" />
                  <span>Privacy Policy</span>
                </button>
                <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                  ·
                </span>
                <button
                  type="button"
                  onClick={() => setLegalTab('terms')}
                  className="inline-flex items-center gap-1.5 text-slate-600 hover:text-emerald-600 dark:text-slate-400 dark:hover:text-emerald-400 transition-colors"
                >
                  <FileText className="h-3.5 w-3.5" />
                  <span>Terms of Service</span>
                </button>
              </div>

              <button
                type="button"
                onClick={onSignOut}
                className="mt-5 w-full inline-flex items-center justify-center gap-2 rounded-xl border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/30 py-2.5 text-sm font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/60 transition-colors"
              >
                <LogOut className="h-4 w-4" />
                <span>Sign Out</span>
              </button>
            </>
          )}
        </div>
      </div>

      <LegalModal
        isOpen={legalTab !== null}
        initialTab={legalTab ?? 'privacy'}
        onClose={() => setLegalTab(null)}
      />
    </>
  );
};
