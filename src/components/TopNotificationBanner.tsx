import React from 'react';
import { Lock, X } from 'lucide-react';
import { formatNrNumber, getAvatarTone, getInitials } from '../lib/formatters';
import type { IncomingBannerAlert } from '../hooks/useIncomingMessageNotifier';

interface TopNotificationBannerProps {
  alert: IncomingBannerAlert | null;
  onOpen: (chatId: string) => void;
  onDismiss: () => void;
}

export const TopNotificationBanner: React.FC<TopNotificationBannerProps> = ({
  alert,
  onOpen,
  onDismiss,
}) => {
  if (!alert) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed top-[max(0.75rem,env(safe-area-inset-top))] left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.5rem)] max-w-md transition-all duration-200 ease-out"
    >
      <div className="flex items-center gap-3 rounded-2xl border border-slate-200/90 dark:border-slate-700/90 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md px-3.5 py-2.5 shadow-xl shadow-slate-900/15 dark:shadow-black/40">
        <button
          type="button"
          onClick={() => {
            onDismiss();
            onOpen(alert.chatId);
          }}
          className="flex flex-1 min-w-0 items-center gap-3 text-left"
        >
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-xs font-bold ${getAvatarTone(
              alert.peerUid
            )}`}
          >
            {getInitials(alert.peerName)}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-baseline justify-between gap-2">
              <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                {alert.peerName}
              </p>
              {alert.peerNumber && (
                <span className="text-[10px] font-mono text-emerald-700 dark:text-emerald-400 shrink-0">
                  {formatNrNumber(alert.peerNumber)}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300 truncate flex items-center gap-1">
              {alert.isLocked && <Lock className="h-3 w-3 shrink-0 text-emerald-600" />}
              <span className="truncate">{alert.preview}</span>
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onDismiss();
          }}
          aria-label="Dismiss notification"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition-colors"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
};
