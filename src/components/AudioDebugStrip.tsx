import React, { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import {
  getAudioDebugState,
  subscribeAudioDebug,
  type AudioDebugState,
} from '../lib/notifications';

interface AudioDebugStripProps {
  darkSurface?: boolean;
}

/**
 * Compact collapsible debug strip displaying live Web Audio & Call Ring Engine state.
 * Collapsed by default so regular users see a clean, uncluttered interface.
 */
export const AudioDebugStrip: React.FC<AudioDebugStripProps> = ({ darkSurface = false }) => {
  const [expanded, setExpanded] = useState(false);
  const [state, setState] = useState<AudioDebugState>(() => getAudioDebugState());

  useEffect(() => {
    if (!expanded) return undefined;
    return subscribeAudioDebug(setState);
  }, [expanded]);

  const shellClass = darkSurface
    ? 'border-white/15 bg-slate-950/60 text-slate-300'
    : 'border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 text-slate-600 dark:text-slate-300';

  const labelClass = darkSurface ? 'text-slate-400' : 'text-slate-500 dark:text-slate-400';
  const valClass = darkSurface ? 'text-emerald-300' : 'text-slate-900 dark:text-emerald-300';

  return (
    <div className={`rounded-xl border px-3 py-2 text-[11px] ${shellClass}`}>
      <button
        type="button"
        onClick={() => {
          setState(getAudioDebugState());
          setExpanded((prev) => !prev);
        }}
        className="w-full flex items-center justify-between gap-2 font-medium text-left"
        aria-expanded={expanded}
      >
        <span className="tracking-tight">Audio &amp; Call Diagnostics</span>
        {expanded ? (
          <ChevronUp className="h-3.5 w-3.5 shrink-0 opacity-75" />
        ) : (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-75" />
        )}
      </button>

      {expanded && (
        <dl className="mt-2 pt-2 border-t border-current/10 grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-[10px]">
          <div className="truncate">
            <dt className={`inline ${labelClass}`}>audioUnlocked: </dt>
            <dd className={`inline font-semibold ${valClass}`}>{String(state.audioUnlocked)}</dd>
          </div>
          <div className="truncate">
            <dt className={`inline ${labelClass}`}>ctxState: </dt>
            <dd className={`inline font-semibold ${valClass}`}>{state.ctxState}</dd>
          </div>
          <div className="truncate">
            <dt className={`inline ${labelClass}`}>soundToggle: </dt>
            <dd className={`inline font-semibold ${valClass}`}>
              {state.soundToggle ? 'on' : 'off'}
            </dd>
          </div>
          <div className="truncate">
            <dt className={`inline ${labelClass}`}>callStatus: </dt>
            <dd className={`inline font-semibold ${valClass}`}>{state.activeCallStatus}</dd>
          </div>
          <div className="col-span-2 truncate">
            <dt className={`inline ${labelClass}`}>lastSoundEvent: </dt>
            <dd className={`inline font-semibold ${valClass}`}>{state.lastSoundEvent}</dd>
          </div>
        </dl>
      )}
    </div>
  );
};
