import React, { useEffect, useState } from 'react';
import { ArrowLeft, FileText, Lock, ShieldCheck, X } from 'lucide-react';
import { useBackHandler } from '../hooks/useBackNavigation';

export type LegalTab = 'privacy' | 'terms';

interface LegalModalProps {
  isOpen: boolean;
  initialTab?: LegalTab;
  onClose: () => void;
}

export const LegalModal: React.FC<LegalModalProps> = ({
  isOpen,
  initialTab = 'privacy',
  onClose,
}) => {
  const [tab, setTab] = useState<LegalTab>(initialTab);

  useEffect(() => {
    if (isOpen) setTab(initialTab);
  }, [isOpen, initialTab]);

  const { requestBack } = useBackHandler(`legal-${tab}`, isOpen, onClose);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="legal-modal-title"
    >
      <div className="w-full max-w-xl rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xl flex flex-col max-h-[88vh] overflow-hidden">
        <div className="px-4 sm:px-6 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={requestBack}
              aria-label="Go back"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white transition-colors shrink-0"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            {tab === 'privacy' ? (
              <Lock className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <FileText className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            )}
            <h2
              id="legal-modal-title"
              className="font-display text-base font-bold text-slate-900 dark:text-white"
            >
              {tab === 'privacy' ? 'Privacy Policy' : 'Terms of Service'}
            </h2>
          </div>
          <button
            type="button"
            onClick={requestBack}
            aria-label="Close legal dialog"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="px-6 pt-4 shrink-0">
          <div className="inline-flex w-full rounded-xl bg-slate-100 dark:bg-slate-800/80 p-1">
            <button
              type="button"
              onClick={() => setTab('privacy')}
              className={`flex-1 rounded-lg py-2 text-xs font-semibold transition-colors ${
                tab === 'privacy'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-emerald-400'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
              }`}
            >
              Privacy Policy
            </button>
            <button
              type="button"
              onClick={() => setTab('terms')}
              className={`flex-1 rounded-lg py-2 text-xs font-semibold transition-colors ${
                tab === 'terms'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-emerald-400'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
              }`}
            >
              Terms of Service
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto nr-scroll px-6 py-5 space-y-5 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
          {tab === 'privacy' ? (
            <>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Effective December 2026 · NR CHATS Privacy Notice
              </p>

              <section className="space-y-1.5">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  1. Email Used Strictly for Authentication
                </h3>
                <p>
                  Your email address is collected solely for Firebase Authentication (sign-in,
                  account recovery via password reset, and account verification). It is never shown
                  to other chat users, never sold, and never used for marketing spam or third-party
                  ad tracking.
                </p>
              </section>

              <section className="space-y-1.5">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  2. App-Only 10-Digit NR Virtual ID
                </h3>
                <p>
                  Your 10-digit NR Virtual ID is an internal, app-only username generated solely
                  for messaging inside NR CHATS. It is <strong>not</strong> a real telecom/SIM
                  mobile number, cannot receive cellular calls or SMS OTPs, and is not linked to
                  any Indian or international telecom operator.
                </p>
              </section>

              <section className="space-y-1.5">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  3. Client-Side Encryption & Moderation Audit
                </h3>
                <p>
                  Text messages are encrypted on your device using Web Crypto API (AES-GCM 256-bit)
                  with unique random initialization vectors before reaching Cloud Firestore, so raw
                  database records store ciphertext instead of plain text. By default, chats use an
                  automatic participant-derived key so you can message seamlessly across devices; to
                  enforce anti-abuse safety, the verified NR CHATS administrator may audit
                  default-key threads linked to reported or flagged accounts during moderation. For
                  strict zero-knowledge privacy unreadable even to the administrator, set an
                  optional shared custom passphrase in a chat’s Security settings.
                </p>
              </section>

              <section className="space-y-1.5">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  4. Per-Chat Lock Privacy & Abuse Reports
                </h3>
                <p>
                  If you enable a Chat Lock PIN or password, NR CHATS stores only a salted SHA-256
                  cryptographic hash—never your plain-text PIN. When you submit an abuse report,
                  only the reporter ID, reported Virtual ID, selected reason, optional note, and
                  timestamp are saved in the report record; decrypted message text is never copied
                  into reports.
                </p>
              </section>
            </>
          ) : (
            <>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Effective December 2026 · Applicable in India & Worldwide
              </p>

              <section className="space-y-1.5">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  1. Nature of the NR Virtual ID
                </h3>
                <p>
                  NR CHATS provides a unique <strong>10-Digit NR Virtual ID</strong> strictly as an
                  app-only handle to initiate encrypted text chats inside this application. It is
                  not a SIM-based telephone number and must never be misrepresented as a verified
                  telecom number or government identity. Once claimed, your Virtual ID is
                  permanently locked to your account and cannot be changed or claimed by another
                  user.
                </p>
              </section>

              <section className="space-y-1.5">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  2. Acceptable Use & Zero Tolerance for Abuse
                </h3>
                <p>
                  Users agree not to use NR CHATS for spam, scams, impersonation, harassment,
                  threats, hate speech, fraud, or any activity prohibited under the Information
                  Technology Act, 2000 (India) or other applicable local laws.
                </p>
              </section>

              <section className="space-y-1.5">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  3. Moderation, Suspension & Virtual ID Reclamation
                </h3>
                <p>
                  You may block or report abusive users directly inside any conversation. For
                  reported or flagged accounts, the verified NR CHATS administrator may inspect
                  default-key chat threads strictly for safety moderation and may suspend (ban) the
                  account, revoke access, or reclaim, lock, or reassign its 10-Digit NR Virtual ID.
                </p>
              </section>

              <section className="space-y-1.5">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  4. Account Responsibility
                </h3>
                <p>
                  Keep your login password, per-chat lock PIN, and any optional custom shared chat
                  passphrase safe. Because custom passphrases and SHA-256 chat lock hashes never
                  leave your device in plain text, lost custom passphrases cannot be recovered or
                  decrypted by the administrator.
                </p>
              </section>
            </>
          )}
        </div>

        <div className="px-6 py-3.5 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0 bg-slate-50/70 dark:bg-slate-950/40">
          <span className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            NR CHATS · App-only Virtual IDs
          </span>
          <button
            type="button"
            onClick={requestBack}
            className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
