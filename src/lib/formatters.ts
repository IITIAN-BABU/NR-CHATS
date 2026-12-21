import type { Timestamp } from 'firebase/firestore';

export function normalizeNrNumber(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 10);
}

export function formatNrNumber(num?: string | null): string {
  if (!num) return '—';
  const digits = normalizeNrNumber(num);
  if (digits.length !== 10) return digits;
  return `${digits.slice(0, 5)} ${digits.slice(5)}`;
}

export function isValidTenDigitNumber(num: string): boolean {
  return /^[0-9]{10}$/.test(num);
}

export function generateCandidateNumbers(count = 5): string[] {
  const set = new Set<string>();
  const prefixes = ['91', '92', '94', '96', '97', '98', '99', '88', '89', '70', '74', '78', '63'];
  while (set.size < count) {
    const prefix = prefixes[Math.floor(Math.random() * prefixes.length)];
    let rest = '';
    const buf = new Uint32Array(2);
    crypto.getRandomValues(buf);
    rest = String(buf[0] % 100000000).padStart(8, '0');
    set.add(`${prefix}${rest}`);
  }
  return Array.from(set);
}

export function getInitials(name?: string | null): string {
  if (!name) return 'NR';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'NR';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function formatMessageTime(ts: Timestamp | null | undefined): string {
  if (!ts) return '';
  const date = ts.toDate();
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function formatChatListTime(ts: Timestamp | null | undefined): string {
  if (!ts) return '';
  const date = ts.toDate();
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();
  if (isYesterday) return 'Yesterday';
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function formatDayDivider(ts: Timestamp | null | undefined): string {
  if (!ts) return 'Today';
  const date = ts.toDate();
  const now = new Date();
  if (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  ) {
    return 'Today';
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  ) {
    return 'Yesterday';
  }
  return date.toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' });
}

export function formatJoinDate(ts: Timestamp | null | undefined): string {
  if (!ts) return '—';
  return ts.toDate().toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

const AVATAR_TONES = [
  'bg-emerald-700 text-white',
  'bg-slate-800 text-white dark:bg-slate-700',
  'bg-teal-700 text-white',
  'bg-cyan-800 text-white',
  'bg-emerald-900 text-emerald-100',
  'bg-slate-700 text-slate-100',
];

export function getAvatarTone(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_TONES[hash % AVATAR_TONES.length];
}
