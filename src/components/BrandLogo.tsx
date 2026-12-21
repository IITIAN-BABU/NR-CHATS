import React from 'react';

interface BrandLogoProps {
  size?: 'sm' | 'md' | 'lg';
  showWordmark?: boolean;
  className?: string;
}

const SIZE_MAP = {
  sm: 'h-8 w-8',
  md: 'h-10 w-10',
  lg: 'h-12 w-12',
};

const TEXT_MAP = {
  sm: 'text-base',
  md: 'text-lg',
  lg: 'text-2xl',
};

export const BrandLogo: React.FC<BrandLogoProps> = ({
  size = 'md',
  showWordmark = true,
  className = '',
}) => {
  return (
    <div className={`inline-flex items-center gap-2.5 shrink-0 ${className}`}>
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 64 64"
        fill="none"
        className={`${SIZE_MAP[size]} shrink-0`}
        aria-label="NR CHATS logo"
      >
        <defs>
          <linearGradient id="nrBubbleGrad" x1="4" y1="4" x2="60" y2="60" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#059669" />
            <stop offset="100%" stopColor="#0F172A" />
          </linearGradient>
        </defs>
        <rect width="64" height="64" rx="16" fill="url(#nrBubbleGrad)" />
        <path
          d="M15 20C15 16.6863 17.6863 14 21 14H43C46.3137 14 49 16.6863 49 20V38C49 41.3137 46.3137 44 43 44H28L18.5 50.5C17.2 51.38 15 50.46 15 48.85V20Z"
          fill="#FFFFFF"
        />
        <path
          d="M21.5 35.5V23H24.6L29.9 31.3V23H32.7V35.5H29.7L24.3 27.1V35.5H21.5Z"
          fill="#0F172A"
        />
        <path
          d="M35.4 35.5V23H40.4C42.8 23 44.6 24.6 44.6 26.9V27C44.6 28.7 43.6 30.1 42 30.6L44.9 35.5H41.7L39.2 31.1H38.2V35.5H35.4ZM38.2 25.5V28.7H40.2C41.1 28.7 41.8 28.1 41.8 27.1C41.8 26.1 41.1 25.5 40.2 25.5H38.2Z"
          fill="#059669"
        />
      </svg>
      {showWordmark && (
        <span
          className={`font-display font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap ${TEXT_MAP[size]}`}
        >
          NR <span className="text-emerald-600 dark:text-emerald-400">CHATS</span>
        </span>
      )}
    </div>
  );
};
