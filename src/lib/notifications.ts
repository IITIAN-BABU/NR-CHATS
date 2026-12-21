/**
 * NR CHATS — Client Notification Utilities
 *
 * Manages localStorage persistence, gentle Web Audio message chimes,
 * browser/PWA Notification permission requests, and pop-up alerts safely
 * wrapped in try/catch blocks.
 */

const NOTIF_ENABLED_PREFIX = 'nr_chats_notifications_enabled_';
const MUTED_CHATS_PREFIX = 'nr_chats_muted_chats_';

export const BASE_DOCUMENT_TITLE = 'NR CHATS — Encrypted Virtual-Number Messaging';

export function readLocalNotificationEnabled(uid: string): boolean {
  try {
    const raw = localStorage.getItem(`${NOTIF_ENABLED_PREFIX}${uid}`);
    if (raw === null) return true;
    return raw === 'true';
  } catch {
    return true;
  }
}

export function writeLocalNotificationEnabled(uid: string, enabled: boolean): void {
  try {
    localStorage.setItem(`${NOTIF_ENABLED_PREFIX}${uid}`, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage quota errors
  }
}

export function readLocalMutedChats(uid: string): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(`${MUTED_CHATS_PREFIX}${uid}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, boolean>;
    }
    return {};
  } catch {
    return {};
  }
}

export function writeLocalMutedChats(uid: string, mutedMap: Record<string, boolean>): void {
  try {
    localStorage.setItem(`${MUTED_CHATS_PREFIX}${uid}`, JSON.stringify(mutedMap));
  } catch {
    // Ignore storage quota errors
  }
}

export function getNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  try {
    return Notification.permission;
  } catch {
    return 'unsupported';
  }
}

export async function requestBrowserNotificationPermission(): Promise<
  NotificationPermission | 'unsupported'
> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return getNotificationPermission();
  }
}

let sharedAudioCtx: AudioContext | null = null;

/**
 * Plays a gentle, short two-note chime via the Web Audio API.
 * Safe no-op if audio autoplay is restricted or unsupported.
 */
export function playNotificationSound(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      sharedAudioCtx.resume().catch(() => {});
    }

    const now = sharedAudioCtx.currentTime;
    const playTone = (freq: number, startOffset: number, duration: number, peakGain: number) => {
      if (!sharedAudioCtx) return;
      const osc = sharedAudioCtx.createOscillator();
      const gain = sharedAudioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.0001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(peakGain, now + startOffset + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);
      osc.connect(gain);
      gain.connect(sharedAudioCtx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.02);
    };

    playTone(660, 0, 0.14, 0.08);
    playTone(880, 0.1, 0.2, 0.06);
  } catch {
    // Audio playback silently ignored when blocked or unsupported
  }
}

/**
 * Displays a native system/PWA notification via serviceWorkerRegistration.showNotification
 * (with fallback to `new Notification(...)`). Fully wrapped in try/catch so unsupported
 * or blocked environments never throw errors.
 */
export function showBrowserNotification(
  title: string,
  body: string,
  chatId?: string,
  onClick?: () => void
): void {
  if (getNotificationPermission() !== 'granted') return;

  const options: NotificationOptions & { renotify?: boolean } = {
    body,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag: chatId || 'nr-chats-message',
    renotify: true,
    data: { chatId: chatId || '' },
  };

  const fallbackNewNotification = () => {
    try {
      const notification = new Notification(title, options);
      notification.onclick = () => {
        try {
          window.focus();
        } catch {
          // Ignore focus errors
        }
        try {
          onClick?.();
        } catch {
          // Ignore callback errors
        }
        try {
          notification.close();
        } catch {
          // Ignore close errors
        }
      };

      window.setTimeout(() => {
        try {
          notification.close();
        } catch {
          // Ignore close errors
        }
      }, 5000);
    } catch {
      // Silently ignore environments blocking direct Notification constructor
    }
  };

  try {
    if (
      typeof navigator !== 'undefined' &&
      'serviceWorker' in navigator &&
      navigator.serviceWorker
    ) {
      navigator.serviceWorker
        .getRegistration()
        .then((registration) => {
          if (registration && typeof registration.showNotification === 'function') {
            return registration.showNotification(title, options);
          }
          fallbackNewNotification();
          return undefined;
        })
        .catch(() => {
          fallbackNewNotification();
        });
      return;
    }
  } catch {
    // Fall through to standard Notification API
  }

  fallbackNewNotification();
}

