import React from 'react';
import { Monitor, Moon, Smartphone, Sparkles, Sun } from 'lucide-react';
import type { ThemeMode, ViewportMode } from '../types/chat';

interface ThemeToggleProps {
  theme: ThemeMode;
  onToggle: () => void;
}

export const ThemeToggle: React.FC<ThemeToggleProps> = ({ theme, onToggle }) => {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
      title={theme === 'dark' ? 'Light mode' : 'Dark mode'}
      className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white transition-colors shrink-0"
    >
      {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
    </button>
  );
};

interface ViewportSwitcherProps {
  mode: ViewportMode;
  onChange: (mode: ViewportMode) => void;
  compact?: boolean;
}

export const ViewportSwitcher: React.FC<ViewportSwitcherProps> = ({
  mode,
  onChange,
  compact = false,
}) => {
  const options: { value: ViewportMode; label: string; icon: React.ReactNode }[] = [
    { value: 'auto', label: 'Auto', icon: <Sparkles className="h-3.5 w-3.5" /> },
    { value: 'desktop', label: 'Desktop', icon: <Monitor className="h-3.5 w-3.5" /> },
    { value: 'mobile', label: 'Mobile', icon: <Smartphone className="h-3.5 w-3.5" /> },
  ];

  return (
    <div
      role="group"
      aria-label="Viewport mode"
      className="inline-flex items-center gap-0.5 rounded-lg bg-slate-200/70 dark:bg-slate-800/80 p-0.5 shrink-0"
    >
      {options.map((opt) => {
        const active = mode === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            onClick={() => onChange(opt.value)}
            title={`${opt.label} view`}
            aria-pressed={active}
            className={`inline-flex items-center gap-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              compact ? 'px-2 py-1.5' : 'px-2.5 py-1.5'
            } ${
              active
                ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-emerald-400'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            {opt.icon}
            {!compact && <span>{opt.label}</span>}
          </button>
        );
      })}
    </div>
  );
};
