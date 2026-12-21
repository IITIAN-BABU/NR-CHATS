import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Download, MoreVertical, Share, WifiOff, X } from 'lucide-react';
import { useBackHandler } from '../hooks/useBackNavigation';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
  label?: string;
  variant?: 'primary' | 'outline';
  onToast?: (message: string) => void;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  compact = false,
  label = 'Download App Now',
  variant = 'primary',
  onToast,
}) => {
  const { isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [inlineToast, setInlineToast] = useState<string | null>(null);

  const { requestBack: closeGuide } = useBackHandler(
    'pwa-install-guide',
    showGuide,
    () => setShowGuide(false)
  );

  const notify = (msg: string) => {
    if (onToast) {
      onToast(msg);
      return;
    }
    setInlineToast(msg);
    window.setTimeout(() => {
      setInlineToast((prev) => (prev === msg ? null : prev));
    }, 2200);
  };

  if (isInstalled) return null;

  const appUrl =
    typeof window !== 'undefined' ? window.location.origin : '';

  const handleInstallClick = async () => {
    try {
      const outcome = await install();
      if (outcome === 'installed') {
        notify('NR CHATS already installed.');
      } else if (outcome === 'accepted') {
        notify('Installing NR CHATS...');
      } else if (outcome === 'unavailable') {
        setShowGuide(true);
      }
    } catch {
      setShowGuide(true);
    }
  };

  const handleCopyAppLink = async () => {
    if (!appUrl) return;
    try {
      await navigator.clipboard.writeText(appUrl);
      setCopiedLink(true);
      notify('App link copied.');
      window.setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      notify('Copy the address from your browser bar.');
    }
  };

  const buttonClass = compact
    ? 'inline-flex h-9 w-9 items-center justify-center rounded-lg text-emerald-700 bg-emerald-50/80 hover:bg-emerald-100 dark:text-emerald-400 dark:bg-emerald-950/50 dark:hover:bg-emerald-950 transition-colors shrink-0'
    : variant === 'outline'
    ? 'inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/40 px-4 py-2.5 text-xs font-semibold text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950/70 transition-colors whitespace-nowrap shrink-0'
    : 'inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors whitespace-nowrap shrink-0';

  return (
    <>
      <button
        type="button"
        onClick={handleInstallClick}
        title={label}
        aria-label={label}
        className={buttonClass}
      >
        <Download className="h-4 w-4 shrink-0" />
        {!compact && <span>{label}</span>}
      </button>

      {inlineToast &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-none fixed bottom-5 left-1/2 -translate-x-1/2 z-[60] rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 px-4 py-2 text-xs font-medium shadow-lg"
          >
            {inlineToast}
          </div>,
          document.body
        )}

      {showGuide &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={closeGuide}
          >
            <div
              className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 shadow-xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                    Install NR CHATS App
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    Add NR CHATS to your home screen for quick app access.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={closeGuide}
                  aria-label="Close install instructions"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-4 space-y-3 text-xs text-slate-600 dark:text-slate-300">
                <div
                  className={`rounded-xl border p-3 ${
                    isIOS
                      ? 'border-emerald-300 bg-emerald-50/70 dark:border-emerald-800 dark:bg-emerald-950/40'
                      : 'border-slate-200 bg-slate-50/70 dark:border-slate-800 dark:bg-slate-950/50'
                  }`}
                >
                  <p className="font-semibold text-slate-900 dark:text-white">
                    iPhone / iPad (Safari)
                  </p>
                  <p className="mt-1 flex items-center flex-wrap gap-1">
                    Tap <strong className="inline-flex items-center gap-0.5 text-slate-900 dark:text-white">Share <Share className="h-3.5 w-3.5 inline" /></strong> → <strong>Add to Home Screen</strong>.
                  </p>
                </div>

                <div
                  className={`rounded-xl border p-3 ${
                    !isIOS
                      ? 'border-emerald-300 bg-emerald-50/70 dark:border-emerald-800 dark:bg-emerald-950/40'
                      : 'border-slate-200 bg-slate-50/70 dark:border-slate-800 dark:bg-slate-950/50'
                  }`}
                >
                  <p className="font-semibold text-slate-900 dark:text-white">
                    Android / Desktop (Chrome or Edge)
                  </p>
                  <p className="mt-1 flex items-center flex-wrap gap-1">
                    Open browser <strong className="inline-flex items-center gap-0.5 text-slate-900 dark:text-white">3-dot menu <MoreVertical className="h-3.5 w-3.5 inline" /></strong> → <strong>Install app</strong> (or Add to Home screen).
                  </p>
                </div>

                {appUrl && (
                  <div className="pt-1">
                    <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                      Copyable App Link
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        readOnly
                        value={appUrl}
                        onFocus={(e) => e.currentTarget.select()}
                        className="flex-1 min-w-0 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-2 text-[11px] font-mono text-slate-700 dark:text-slate-200"
                      />
                      <button
                        type="button"
                        onClick={handleCopyAppLink}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 shrink-0"
                      >
                        {copiedLink ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-emerald-600" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={closeGuide}
                className="mt-5 w-full rounded-xl bg-emerald-600 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 transition-colors"
              >
                Got it
              </button>
            </div>
          </div>,
          document.body
        )}
    </>
  );
};

export const OfflineBanner: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 rounded-lg bg-amber-600 px-4 py-2 text-xs font-medium text-white shadow-lg"
    >
      <WifiOff className="h-3.5 w-3.5 shrink-0" />
      <span>Offline — messages will send once you reconnect.</span>
    </div>
  );
};
