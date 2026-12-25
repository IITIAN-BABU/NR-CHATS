import React, { useState } from 'react';
import {
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  updateProfile,
} from 'firebase/auth';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  Hash,
  KeyRound,
  Lock,
  Mail,
  MessageSquareLock,
  ShieldCheck,
  User,
} from 'lucide-react';
import { auth } from '../lib/firebaseConfig';
import { getFriendlyAuthError } from '../lib/firestoreErrors';
import type { ThemeMode } from '../types/chat';
import { useBackHandler } from '../hooks/useBackNavigation';
import { BrandLogo } from './BrandLogo';
import { LegalModal, type LegalTab } from './LegalModal';
import { PWAInstallButton } from './PWAInstallButton';
import { ThemeToggle } from './ViewportControls';

type AuthTab = 'login' | 'signup' | 'reset';

interface AuthScreenProps {
  theme: ThemeMode;
  onToggleTheme: () => void;
  blockedNotice?: string | null;
  onClearBlockedNotice?: () => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  theme,
  onToggleTheme,
  blockedNotice,
  onClearBlockedNotice,
}) => {
  const [tab, setTab] = useState<AuthTab>('login');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [legalTab, setLegalTab] = useState<LegalTab | null>(null);

  const switchTab = (next: AuthTab) => {
    setTab(next);
    setError(null);
    setSuccess(null);
    onClearBlockedNotice?.();
  };

  const { requestBack: requestResetBack } = useBackHandler(
    'auth-reset',
    tab === 'reset',
    () => switchTab('login')
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    onClearBlockedNotice?.();

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) {
      setError('Please enter your email address.');
      return;
    }

    setLoading(true);
    try {
      if (tab === 'reset') {
        await sendPasswordResetEmail(auth, cleanEmail);
        setSuccess(
          `Password reset link sent to ${cleanEmail}. Check your inbox (and spam folder) to choose a new password.`
        );
      } else if (tab === 'signup') {
        const cleanName = displayName.trim();
        if (cleanName.length < 2) {
          setError('Please enter your name (at least 2 characters).');
          setLoading(false);
          return;
        }
        if (password.length < 6) {
          setError('Password must be at least 6 characters long.');
          setLoading(false);
          return;
        }
        const credential = await createUserWithEmailAndPassword(auth, cleanEmail, password);
        await updateProfile(credential.user, { displayName: cleanName.slice(0, 60) });
        // Send email verification link quietly so users (and admin) can verify immediately
        try {
          await sendEmailVerification(credential.user);
        } catch {
          // Non-blocking if rate limited
        }
      } else {
        if (!password) {
          setError('Please enter your password.');
          setLoading(false);
          return;
        }
        await signInWithEmailAndPassword(auth, cleanEmail, password);
      }
    } catch (err) {
      setError(getFriendlyAuthError(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen min-h-dvh w-full max-w-full overflow-x-hidden bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      {/* Subtle top utility bar */}
      <header className="w-full max-w-6xl mx-auto px-6 py-5 flex items-center justify-between gap-4">
        <BrandLogo size="md" />
        <div className="flex items-center gap-2">
          <PWAInstallButton />
          <ThemeToggle theme={theme} onToggle={onToggleTheme} />
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-6 pb-12 pt-4">
        <div className="w-full max-w-5xl grid lg:grid-cols-12 items-stretch rounded-3xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm">
          {/* Left editorial brand column */}
          <div className="hidden lg:flex lg:col-span-6 flex-col justify-between bg-slate-900 text-white p-12 relative overflow-hidden">
            <div
              className="absolute inset-0 opacity-30 pointer-events-none"
              style={{
                background:
                  'radial-gradient(circle at 18% 18%, rgba(16, 185, 129, 0.45), transparent 55%), radial-gradient(circle at 85% 90%, rgba(5, 150, 105, 0.35), transparent 50%)',
              }}
            />

            <div className="relative z-10">
              <p className="text-xs font-medium tracking-wide text-emerald-400">
                Email-only onboarding · Zero phone numbers
              </p>
              <h1 className="mt-4 font-display text-3xl xl:text-4xl font-bold leading-tight tracking-tight text-balance">
                Private conversations powered by your 10-Digit NR Virtual ID.
              </h1>
              <p className="mt-4 text-sm leading-relaxed text-slate-300 max-w-md">
                Sign up with any email address, claim a permanent 10-Digit NR Virtual ID (App-only
                ID, not a telecom/SIM mobile number), and send text messages encrypted directly on
                your device.
              </p>
            </div>

            <div className="relative z-10 mt-10 space-y-5 border-t border-slate-800 pt-8">
              <div className="flex items-start gap-3.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
                  <Hash className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-white">App-only 10-Digit NR Virtual ID</h2>
                  <p className="mt-0.5 text-xs text-slate-400">
                    Not a telecom/SIM mobile number — claim a custom app-only ID locked to you.
                  </p>
                </div>
              </div>
              <div className="flex items-start gap-3.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
                  <MessageSquareLock className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-white">AES-GCM 256-bit client encryption</h2>
                  <p className="mt-0.5 text-xs text-slate-400">
                    Messages are encrypted before leaving your device — database entries stay unreadable.
                  </p>
                </div>
              </div>
              <div className="flex items-start gap-3.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
                  <ShieldCheck className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-white">Instant, text-only & installable</h2>
                  <p className="mt-0.5 text-xs text-slate-400">
                    Install NR CHATS to your phone or desktop as a standalone Progressive Web App.
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Right auth form column */}
          <div className="lg:col-span-6 p-7 sm:p-10 lg:p-12 flex flex-col justify-center">
            {tab !== 'reset' ? (
              <div className="inline-flex w-full rounded-xl bg-slate-100 dark:bg-slate-800/80 p-1 mb-7">
                <button
                  type="button"
                  onClick={() => switchTab('login')}
                  className={`flex-1 rounded-lg py-2.5 text-sm font-semibold transition-colors whitespace-nowrap ${
                    tab === 'login'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-emerald-400'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                  }`}
                >
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => switchTab('signup')}
                  className={`flex-1 rounded-lg py-2.5 text-sm font-semibold transition-colors whitespace-nowrap ${
                    tab === 'signup'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-emerald-400'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                  }`}
                >
                  Create Account
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={requestResetBack}
                className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white mb-6 w-fit"
              >
                <ArrowLeft className="h-4 w-4" />
                Back to Sign In
              </button>
            )}

            <div>
              <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                {tab === 'login'
                  ? 'Welcome back'
                  : tab === 'signup'
                  ? 'Join NR CHATS'
                  : 'Reset your password'}
              </h2>
              <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">
                {tab === 'login'
                  ? 'Enter your email address and password to open your chats.'
                  : tab === 'signup'
                  ? 'No phone number required. Claim your 10-Digit NR Virtual ID (app-only ID) next.'
                  : 'We will email you a secure link to reset your account password.'}
              </p>
            </div>

            {blockedNotice && (
              <div
                role="alert"
                className="mt-5 flex items-start gap-2.5 rounded-xl border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-700 dark:text-rose-300"
              >
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{blockedNotice}</span>
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="mt-5 flex items-start gap-2.5 rounded-xl border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-700 dark:text-rose-300"
              >
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            {success && (
              <div
                role="status"
                className="mt-5 flex items-start gap-2.5 rounded-xl border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-300"
              >
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{success}</span>
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-6 space-y-4">
              {tab === 'signup' && (
                <div>
                  <label
                    htmlFor="nr-display-name"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Display name
                  </label>
                  <div className="relative">
                    <User className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                    <input
                      id="nr-display-name"
                      type="text"
                      required
                      maxLength={60}
                      autoComplete="name"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="e.g. Aarav Mehta"
                      className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-10 pr-4 py-2.5 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                    />
                  </div>
                </div>
              )}

              <div>
                <label
                  htmlFor="nr-email"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Email address
                </label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input
                    id="nr-email"
                    type="email"
                    required
                    maxLength={160}
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-10 pr-4 py-2.5 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  />
                </div>
              </div>

              {tab !== 'reset' && (
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label
                      htmlFor="nr-password"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                    >
                      Password
                    </label>
                    {tab === 'login' && (
                      <button
                        type="button"
                        onClick={() => switchTab('reset')}
                        className="text-xs font-medium text-emerald-600 hover:text-emerald-700 dark:text-emerald-400 dark:hover:text-emerald-300"
                      >
                        Forgot Password?
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <Lock className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                    <input
                      id="nr-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={6}
                      autoComplete={tab === 'signup' ? 'new-password' : 'current-password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={tab === 'signup' ? 'Minimum 6 characters' : 'Enter your password'}
                      className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-10 pr-11 py-2.5 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="mt-2 w-full inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-3 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 disabled:cursor-not-allowed transition-colors"
              >
                {loading ? (
                  <>
                    <span className="h-4 w-4 rounded-full border-2 border-white/30 border-t-white animate-spin" />
                    <span>
                      {tab === 'reset'
                        ? 'Sending link...'
                        : tab === 'signup'
                        ? 'Creating account...'
                        : 'Signing in...'}
                    </span>
                  </>
                ) : tab === 'reset' ? (
                  <>
                    <KeyRound className="h-4 w-4" />
                    <span>Send Reset Link</span>
                  </>
                ) : tab === 'signup' ? (
                  <span>Continue to Claim Number</span>
                ) : (
                  <span>Sign In to NR CHATS</span>
                )}
              </button>
            </form>

            <div className="mt-6 pt-5 border-t border-slate-100 dark:border-slate-800/80 text-center space-y-2">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                End-to-end encrypted text messaging · App-only NR Virtual IDs
              </p>
              <div className="flex items-center justify-center gap-3 text-xs font-medium">
                <button
                  type="button"
                  onClick={() => setLegalTab('privacy')}
                  className="text-slate-600 hover:text-emerald-600 dark:text-slate-400 dark:hover:text-emerald-400 transition-colors"
                >
                  Privacy Policy
                </button>
                <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                  ·
                </span>
                <button
                  type="button"
                  onClick={() => setLegalTab('terms')}
                  className="text-slate-600 hover:text-emerald-600 dark:text-slate-400 dark:hover:text-emerald-400 transition-colors"
                >
                  Terms of Service
                </button>
              </div>
            </div>
          </div>
        </div>
      </main>

      <LegalModal
        isOpen={legalTab !== null}
        initialTab={legalTab ?? 'privacy'}
        onClose={() => setLegalTab(null)}
      />
    </div>
  );
};
