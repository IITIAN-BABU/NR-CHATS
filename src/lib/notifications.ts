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

export async function resumeAudioContext(): Promise<boolean> {
  try {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    return ctx.state === 'running';
  } catch {
    return false;
  }
}

let ringbackIntervalId: number | null = null;
let ringtoneIntervalId: number | null = null;
const ringbackOscs = new Set<OscillatorNode>();
const ringtoneOscs = new Set<OscillatorNode>();

function stopOscillatorSet(set: Set<OscillatorNode>): void {
  set.forEach((osc) => {
    try {
      osc.stop();
    } catch {
      // Oscillator may already be stopped
    }
    try {
      osc.disconnect();
    } catch {
      // Ignore disconnect errors
    }
  });
  set.clear();
}

function scheduleDualToneBurst(
  ctx: AudioContext,
  oscSet: Set<OscillatorNode>,
  freqA: number,
  freqB: number,
  startOffset: number,
  duration: number,
  peakGain: number
): void {
  const startTime = ctx.currentTime + startOffset;
  const endTime = startTime + duration;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, startTime);
  gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.025);
  gain.gain.setValueAtTime(peakGain, Math.max(startTime + 0.03, endTime - 0.04));
  gain.gain.exponentialRampToValueAtTime(0.0001, endTime);
  gain.connect(ctx.destination);

  for (const freq of [freqA, freqB]) {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, startTime);
    osc.connect(gain);
    oscSet.add(osc);
    osc.onended = () => {
      oscSet.delete(osc);
      try {
        osc.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      if (oscSet.size === 0) {
        try {
          gain.disconnect();
        } catch {
          // Ignore disconnect errors
        }
      }
    };
    osc.start(startTime);
    osc.stop(endTime + 0.03);
  }
}

export function stopOutgoingRingback(): void {
  if (ringbackIntervalId !== null) {
    window.clearInterval(ringbackIntervalId);
    ringbackIntervalId = null;
  }
  stopOscillatorSet(ringbackOscs);
}

export function stopIncomingRingtone(): void {
  if (ringtoneIntervalId !== null) {
    window.clearInterval(ringtoneIntervalId);
    ringtoneIntervalId = null;
  }
  stopOscillatorSet(ringtoneOscs);
}

export function stopAllCallSounds(): void {
  stopOutgoingRingback();
  stopIncomingRingtone();
}

/**
 * Plays a soft, repeating dual-tone outgoing ringback (440Hz + 480Hz, ~1.1s ON / 2.1s OFF)
 * while the caller waits for the callee to answer. No external MP3 required.
 */
export function startOutgoingRingback(): void {
  stopAllCallSounds();
  if (!isNotificationSoundEnabled()) return;

  try {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    const playPulse = () => {
      try {
        if (!isNotificationSoundEnabled()) {
          stopOutgoingRingback();
          return;
        }
        const activeCtx = getOrCreateAudioContext();
        if (!activeCtx || activeCtx.state !== 'running') return;
        scheduleDualToneBurst(activeCtx, ringbackOscs, 440, 480, 0, 1.1, 0.032);
      } catch {
        // Ignore transient Web Audio errors
      }
    };

    if (ctx.state === 'running') {
      playPulse();
    }
    ringbackIntervalId = window.setInterval(playPulse, 3200);
  } catch {
    // Audio silently ignored when blocked or unsupported
  }
}

/**
 * Plays a distinct repeating incoming phone ringtone (two quick bright bursts)
 * while status === 'ringing'. Returns { blocked: true } when autoplay suspends AudioContext
 * so the UI can show a "Tap to Unmute Ring" button.
 */
export function startIncomingRingtone(
  onBlockedChange?: (blocked: boolean) => void
): { blocked: boolean } {
  stopAllCallSounds();
  if (!isNotificationSoundEnabled()) {
    onBlockedChange?.(false);
    return { blocked: false };
  }

  try {
    const ctx = getOrCreateAudioContext();
    if (!ctx) {
      onBlockedChange?.(false);
      return { blocked: false };
    }

    const playRingPattern = () => {
      try {
        if (!isNotificationSoundEnabled()) {
          stopIncomingRingtone();
          onBlockedChange?.(false);
          return;
        }
        const activeCtx = getOrCreateAudioContext();
        if (!activeCtx) return;
        if (activeCtx.state !== 'running') {
          onBlockedChange?.(true);
          return;
        }
        onBlockedChange?.(false);
        // Classic double-burst ring pattern distinct from message chime & ringback
        scheduleDualToneBurst(activeCtx, ringtoneOscs, 740, 987.77, 0, 0.3, 0.075);
        scheduleDualToneBurst(activeCtx, ringtoneOscs, 740, 987.77, 0.44, 0.3, 0.075);
        try {
          navigator.vibrate?.([220, 120, 220]);
        } catch {
          // Ignore vibration errors
        }
      } catch {
        // Ignore transient Web Audio errors
      }
    };

    let initiallyBlocked = ctx.state !== 'running';
    if (initiallyBlocked) {
      ctx
        .resume()
        .then(() => {
          if (ctx.state === 'running' && ringtoneIntervalId !== null) {
            onBlockedChange?.(false);
            playRingPattern();
          } else if (ringtoneIntervalId !== null) {
            onBlockedChange?.(true);
          }
        })
        .catch(() => {
          if (ringtoneIntervalId !== null) {
            onBlockedChange?.(true);
          }
        });
    } else {
      playRingPattern();
    }

    ringtoneIntervalId = window.setInterval(playRingPattern, 2600);
    return { blocked: initiallyBlocked };
  } catch {
    onBlockedChange?.(false);
    return { blocked: false };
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

/**
 * Displays a persistent native/PWA incoming call notification via
 * ServiceWorkerRegistration.showNotification (fallback to `new Notification`).
 */
export function showCallNotification(
  title: string,
  body: string,
  callId: string,
  onClick?: () => void
): void {
  if (getNotificationPermission() !== 'granted') return;

  const options: NotificationOptions & { renotify?: boolean; vibrate?: number[] } = {
    body,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag: `nr-call-${callId}`,
    renotify: true,
    requireInteraction: true,
    vibrate: [300, 150, 300],
    data: { callId },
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
      }, 30000);
    } catch {
      // Silently ignore unsupported direct Notification calls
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
    // Fall through to Notification constructor
  }

  fallbackNewNotification();
}
