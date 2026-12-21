import React, { useState } from 'react';
import { collection, doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { AlertCircle, ArrowLeft, CheckCircle2, Flag, ShieldAlert, X } from 'lucide-react';
import { useBackHandler } from '../hooks/useBackNavigation';
import { db } from '../lib/firebaseConfig';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import { formatNrNumber } from '../lib/formatters';
import type { DecryptedChatThread, ReportReason, UserProfile } from '../types/chat';

const REASONS: ReportReason[] = ['Spam', 'Harassment', 'Suspicious/Illegal', 'Other'];

interface ReportUserModalProps {
  isOpen: boolean;
  reporter: UserProfile;
  thread: DecryptedChatThread | null;
  onClose: () => void;
  onSubmitted: () => void;
}

export const ReportUserModal: React.FC<ReportUserModalProps> = ({
  isOpen,
  reporter,
  thread,
  onClose,
  onSubmitted,
}) => {
  const [reason, setReason] = useState<ReportReason>('Spam');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleClose = () => {
    setReason('Spam');
    setNote('');
    setSubmitted(false);
    setError(null);
    onClose();
  };

  const { requestBack } = useBackHandler('report-user', Boolean(isOpen && thread), handleClose);

  if (!isOpen || !thread) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const reportRef = doc(collection(db, 'reports'));
      await setDoc(reportRef, {
        id: reportRef.id,
        reporterUid: reporter.uid,
        reporterNrNumber: reporter.nrNumber || '',
        reportedUid: thread.peerUid,
        reportedNrNumber: thread.peerNumber || '',
        reportedName: (thread.peerName || 'NR User').slice(0, 60),
        reason,
        note: note.trim().slice(0, 500),
        status: 'open',
        createdAt: serverTimestamp(),
      });
      setSubmitted(true);
      onSubmitted();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('permission') || msg.includes('Missing or insufficient')) {
        handleFirestoreError(err, OperationType.CREATE, 'reports');
      }
      setError('Could not submit report right now. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="report-modal-title"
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
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 shrink-0">
              <Flag className="h-4 w-4" />
            </div>
            <div>
              <h2
                id="report-modal-title"
                className="font-display text-base font-bold text-slate-900 dark:text-white"
              >
                Report {thread.peerName}
              </h2>
              <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                NR Virtual ID: {formatNrNumber(thread.peerNumber)}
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

        {submitted ? (
          <div className="mt-6 text-center py-4">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="h-6 w-6" />
            </div>
            <h3 className="mt-3 text-sm font-semibold text-slate-900 dark:text-white">
              Report submitted to Admin
            </h3>
            <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-400">
              No private chat messages were included. The administrator will review the Virtual ID
              and take action if needed.
            </p>
            <button
              type="button"
              onClick={requestBack}
              className="mt-5 rounded-xl bg-emerald-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors"
            >
              Done
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 px-3.5 py-2.5 text-[11px] text-slate-600 dark:text-slate-400 flex items-start gap-2">
              <ShieldAlert className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <span>
                Your privacy stays protected: only Virtual IDs, your selected reason, and optional
                note are sent to the Admin Panel. Private messages are never attached.
              </span>
            </div>

            <div>
              <p className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
                Reason for reporting
              </p>
              <div className="grid grid-cols-2 gap-2">
                {REASONS.map((r) => {
                  const active = reason === r;
                  return (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setReason(r)}
                      aria-pressed={active}
                      className={`rounded-xl border px-3 py-2.5 text-xs font-semibold transition-colors text-left ${
                        active
                          ? 'border-rose-600 bg-rose-50 text-rose-800 dark:border-rose-500 dark:bg-rose-950/50 dark:text-rose-200'
                          : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700'
                      }`}
                    >
                      {r}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label
                htmlFor="report-note"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
              >
                Optional note (do not paste sensitive secrets)
              </label>
              <textarea
                id="report-note"
                rows={3}
                maxLength={500}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Briefly describe the issue..."
                className="w-full resize-none rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:border-rose-500 focus:outline-none focus:ring-2 focus:ring-rose-500/20"
              />
              <p className="mt-1 text-[11px] text-slate-400 tabular-nums text-right">
                {note.length}/500
              </p>
            </div>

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
                disabled={submitting}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-60 transition-colors"
              >
                <Flag className="h-3.5 w-3.5" />
                <span>{submitting ? 'Submitting...' : 'Submit Report'}</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
