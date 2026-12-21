/**
 * NR CHATS — Client Notification Utilities
 *
 * Manages localStorage persistence, gentle Web Audio message chimes,
 * browser/PWA Notification permission requests, and pop-up alerts safely
 * wrapped in try/catch blocks.
 */

const NOTIF_ENABLED_PREFIX = 'nr_chats_notifications_enabled_';
const MUTED_CHATS_PREFIX = 'nr_chats_muted_chats_';
export const NOTIF_SOUND_KEY = 'nr_chats_notif_sound';

export const BASE_DOCUMENT_TITLE = 'NR CHATS — Encrypted Virtual-Number Messaging';

export function isNotificationSoundEnabled(): boolean {
  try {
    return localStorage.getItem(NOTIF_SOUND_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setNotificationSoundEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(NOTIF_SOUND_KEY, enabled ? 'on' : 'off');
  } catch {
    // Ignore storage quota errors
  }
}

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

function getOrCreateAudioContext(): AudioContext | null {
  try {
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

/**
 * Safely initializes and resumes the shared AudioContext on user gesture
 * so mobile/desktop autoplay policies allow incoming message chimes.
 */
export function unlockAudioContext(): void {
  try {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
  } catch {
    // Audio silently ignored when blocked or unsupported
  }
}

/**
 * Plays a soft, pleasant WhatsApp-style two-note chime (~0.25s) using Web Audio API.
 * No external MP3 files required. Fully wrapped in try/catch.
 */
export function playIncomingMessageSound(): void {
  try {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    const now = ctx.currentTime;
    const playTone = (
      freq: number,
      startOffset: number,
      duration: number,
      peakGain: number
    ) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.0001, now + startOffset);
      gain.gain.linearRampToValueAtTime(peakGain, now + startOffset + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.02);
    };

    // Soft rising two-note pop chime (~0.25s total)
    playTone(587.33, 0, 0.11, 0.11); // D5
    playTone(880, 0.085, 0.16, 0.09); // A5
  } catch {
    // Audio playback silently ignored when blocked or unsupported
  }
}

export const playNotificationSound = playIncomingMessageSound;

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

