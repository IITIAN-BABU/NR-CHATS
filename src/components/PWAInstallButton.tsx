import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, WifiOff } from 'lucide-react';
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
  const { isInstalled, install } = usePWAInstall();
  const [inlineToast, setInlineToast] = useState<string | null>(null);

  const notify = (msg: string) => {
    if (onToast) {
      onToast(msg);
      return;
    }
    setInlineToast(msg);
    window.setTimeout(() => {
      setInlineToast((prev) => (prev === msg ? null : prev));
    }, 2000);
  };

  if (isInstalled) return null;

  const handleInstallClick = async () => {
    try {
      const outcome = await install();
      if (outcome === 'installed') {
        notify('Installed');
      } else if (outcome === 'unavailable') {
        notify('Browser install prompt unavailable right now');
      }
    } catch {
      notify('Browser install prompt unavailable right now');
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
            className="pointer-events-none fixed bottom-5 left-1/2 -translate-x-1/2 z-[60] w-fit max-w-[calc(100%-1.5rem)] sm:max-w-md rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 px-4 py-2 text-xs font-medium text-center shadow-lg"
          >
            {inlineToast}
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
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.5rem)] max-w-md flex items-center justify-center gap-2 rounded-lg bg-amber-600 px-4 py-2 text-xs font-medium text-white text-center shadow-lg"
    >
      <WifiOff className="h-3.5 w-3.5 shrink-0" />
      <span>Offline — messages will send once you reconnect.</span>
    </div>
  );
};
