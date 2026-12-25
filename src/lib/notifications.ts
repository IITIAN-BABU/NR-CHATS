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
  recordSoundEvent(enabled ? 'sound-toggle-on' : 'sound-toggle-off');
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
let audioUnlocked = false;
let unlockListenersInstalled = false;
let debugCallStatus = 'idle';
let lastSoundEvent = 'none';
const audioUnlockSubscribers = new Set<(unlocked: boolean) => void>();
const audioDebugSubscribers = new Set<(state: AudioDebugState) => void>();

export interface AudioDebugState {
  audioUnlocked: boolean;
  ctxState: AudioContextState | 'unavailable';
  soundToggle: boolean;
  activeCallStatus: string;
  lastSoundEvent: string;
}

function formatDebugTime(): string {
  try {
    return new Date().toLocaleTimeString([], {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '';
  }
}

export function getAudioDebugState(): AudioDebugState {
  return {
    audioUnlocked: isAudioUnlocked(),
    ctxState: sharedAudioCtx ? sharedAudioCtx.state : 'unavailable',
    soundToggle: isNotificationSoundEnabled(),
    activeCallStatus: debugCallStatus,
    lastSoundEvent,
  };
}

function notifyAudioDebugChange(): void {
  if (audioDebugSubscribers.size === 0) return;
  const snapshot = getAudioDebugState();
  audioDebugSubscribers.forEach((cb) => {
    try {
      cb(snapshot);
    } catch {
      // Ignore subscriber errors
    }
  });
}

function recordSoundEvent(event: string): void {
  const stamp = formatDebugTime();
  lastSoundEvent = stamp ? `${event} (${stamp})` : event;
  notifyAudioDebugChange();
}

export function setAudioDebugCallStatus(status: string): void {
  if (debugCallStatus === status) return;
  debugCallStatus = status;
  notifyAudioDebugChange();
}

export function subscribeAudioDebug(cb: (state: AudioDebugState) => void): () => void {
  audioDebugSubscribers.add(cb);
  cb(getAudioDebugState());
  return () => {
    audioDebugSubscribers.delete(cb);
  };
}

function notifyAudioUnlockChange(unlocked: boolean): void {
  audioUnlockSubscribers.forEach((cb) => {
    try {
      cb(unlocked);
    } catch {
      // Ignore subscriber errors
    }
  });
  notifyAudioDebugChange();
}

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
    if (sharedAudioCtx.state === 'running' && !audioUnlocked) {
      audioUnlocked = true;
      notifyAudioUnlockChange(true);
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

export function isAudioUnlocked(): boolean {
  if (sharedAudioCtx && sharedAudioCtx.state === 'running') {
    audioUnlocked = true;
  }
  return audioUnlocked;
}

export function subscribeAudioUnlock(cb: (unlocked: boolean) => void): () => void {
  audioUnlockSubscribers.add(cb);
  return () => {
    audioUnlockSubscribers.delete(cb);
  };
}

/**
 * Safely ensures AudioContext is created and resumed inside try/catch.
 * Never throws unhandled promise rejections.
 */
export async function resumeAudioContext(): Promise<boolean> {
  try {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    const running = ctx.state === 'running';
    if (running !== audioUnlocked) {
      audioUnlocked = running;
      if (running) recordSoundEvent('audio-unlocked');
      notifyAudioUnlockChange(running);
    } else if (running) {
      audioUnlocked = true;
      notifyAudioDebugChange();
    } else {
      notifyAudioDebugChange();
    }
    return running;
  } catch {
    return false;
  }
}

/**
 * Safely initializes and resumes the shared AudioContext on user gesture
 * so mobile/desktop autoplay policies allow incoming chimes and ringtones.
 */
export function unlockAudioContext(): void {
  void resumeAudioContext();
}

/**
 * Installs global once-per-session `pointerdown` and `keydown` listeners
 * anywhere in the app to unlock Web Audio reliably on the first interaction.
 */
export function installGlobalAudioUnlockListeners(): void {
  if (typeof window === 'undefined' || unlockListenersInstalled) return;
  unlockListenersInstalled = true;

  const handleFirstGesture = () => {
    void resumeAudioContext().then((running) => {
      if (running) {
        window.removeEventListener('pointerdown', handleFirstGesture, true);
        window.removeEventListener('keydown', handleFirstGesture, true);
      }
    });
  };

  try {
    window.addEventListener('pointerdown', handleFirstGesture, { capture: true, passive: true });
    window.addEventListener('keydown', handleFirstGesture, { capture: true, passive: true });
  } catch {
    // Ignore listener registration errors
  }
}

// ---------------------------------------------------------------------------
// Dedicated Call Ring Engine (single active ringIntervalRef + activeCallIdRef)
// Completely isolated from the one-shot Message Chime Player.
// ---------------------------------------------------------------------------
let ringIntervalRef: number | null = null;
let activeCallIdRef: string | null = null;
let activeRingMode: 'outgoing' | 'incoming' | null = null;
let ringGeneration = 0;
const ringOscs = new Set<OscillatorNode>();
const msgOscs = new Set<OscillatorNode>();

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

export function isCallRingActive(): boolean {
  return ringIntervalRef !== null || activeCallIdRef !== null;
}

export function stopCallRing(callId?: string): void {
  if (callId && activeCallIdRef && activeCallIdRef !== callId) {
    return;
  }
  ringGeneration += 1;
  if (ringIntervalRef !== null) {
    window.clearInterval(ringIntervalRef);
    ringIntervalRef = null;
  }
  activeCallIdRef = null;
  activeRingMode = null;
  stopOscillatorSet(ringOscs);
  recordSoundEvent('call-ring-stopped');
}

export function stopOutgoingRingback(callId?: string): void {
  if (activeRingMode === 'outgoing' || !callId) {
    stopCallRing(callId);
  }
}

export function stopIncomingRingtone(callId?: string): void {
  if (activeRingMode === 'incoming' || !callId) {
    stopCallRing(callId);
  }
}

export function stopAllCallSounds(): void {
  stopCallRing();
}

/**
 * Starts the repeating soft outgoing ringback tone (440Hz + 480Hz, ~1.1s ON / 2.1s OFF)
 * strictly for the given `callId`. Stops immediately on `stopCallRing()`.
 */
export async function startOutgoingRingback(callId: string): Promise<void> {
  if (!callId) return;
  if (!isNotificationSoundEnabled()) {
    stopCallRing();
    return;
  }
  if (activeCallIdRef === callId && activeRingMode === 'outgoing' && ringIntervalRef !== null) {
    return;
  }

  stopCallRing();
  const myGeneration = ringGeneration;
  activeCallIdRef = callId;
  activeRingMode = 'outgoing';

  try {
    const ctx = getOrCreateAudioContext();
    if (!ctx) {
      if (ringGeneration === myGeneration) stopCallRing(callId);
      return;
    }

    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // Ignore resume failure
      }
    }

    // Abort if call ended/changed while awaiting ctx.resume()
    if (ringGeneration !== myGeneration || activeCallIdRef !== callId) {
      return;
    }
    if (ctx.state === 'running' && !audioUnlocked) {
      audioUnlocked = true;
      notifyAudioUnlockChange(true);
    }

    const playPulse = () => {
      try {
        if (ringGeneration !== myGeneration || activeCallIdRef !== callId) {
          return;
        }
        if (!isNotificationSoundEnabled()) {
          stopCallRing(callId);
          return;
        }
        const activeCtx = getOrCreateAudioContext();
        if (!activeCtx || activeCtx.state !== 'running') return;
        scheduleDualToneBurst(activeCtx, ringOscs, 440, 480, 0, 1.1, 0.032);
      } catch {
        // Ignore transient Web Audio errors
      }
    };

    if (ctx.state === 'running') {
      recordSoundEvent('outgoing-ringback-start');
      playPulse();
    } else {
      recordSoundEvent('outgoing-ringback-suspended');
    }
    ringIntervalRef = window.setInterval(playPulse, 3200);
  } catch {
    if (ringGeneration === myGeneration) stopCallRing(callId);
  }
}

/**
 * Starts the repeating incoming phone ringtone (two crisp bright bursts)
 * strictly for the given `callId`. Returns `{ blocked: true }` if AudioContext
 * is suspended / not unlocked so the UI can show "Tap to Enable Ringtone".
 */
export async function startIncomingRingtone(
  callId: string,
  onBlockedChange?: (blocked: boolean) => void
): Promise<{ blocked: boolean }> {
  if (!callId) {
    onBlockedChange?.(false);
    return { blocked: false };
  }
  if (!isNotificationSoundEnabled()) {
    stopCallRing();
    onBlockedChange?.(false);
    return { blocked: false };
  }

  // Never restart an already-active ring for the exact same call unless resuming from blocked state
  if (
    activeCallIdRef === callId &&
    activeRingMode === 'incoming' &&
    ringIntervalRef !== null &&
    isAudioUnlocked()
  ) {
    onBlockedChange?.(false);
    return { blocked: false };
  }

  stopCallRing();
  const myGeneration = ringGeneration;
  activeCallIdRef = callId;
  activeRingMode = 'incoming';

  try {
    const ctx = getOrCreateAudioContext();
    if (!ctx) {
      if (ringGeneration === myGeneration) stopCallRing(callId);
      onBlockedChange?.(false);
      return { blocked: false };
    }

    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // Autoplay blocked until user gesture
      }
    }

    // Abort if call was answered/declined/ended while awaiting resume()
    if (ringGeneration !== myGeneration || activeCallIdRef !== callId) {
      return { blocked: false };
    }

    const running = ctx.state === 'running';
    if (running) {
      audioUnlocked = true;
      notifyAudioUnlockChange(true);
    }

    const playRingPattern = () => {
      try {
        if (ringGeneration !== myGeneration || activeCallIdRef !== callId) {
          return;
        }
        if (!isNotificationSoundEnabled()) {
          stopCallRing(callId);
          onBlockedChange?.(false);
          return;
        }
        const activeCtx = getOrCreateAudioContext();
        if (!activeCtx) return;
        if (activeCtx.state !== 'running') {
          onBlockedChange?.(true);
          return;
        }
        if (!audioUnlocked) {
          audioUnlocked = true;
          notifyAudioUnlockChange(true);
        }
        onBlockedChange?.(false);
        // Classic double-burst ring pattern distinct from message chime & ringback
        scheduleDualToneBurst(activeCtx, ringOscs, 740, 987.77, 0, 0.3, 0.08);
        scheduleDualToneBurst(activeCtx, ringOscs, 740, 987.77, 0.44, 0.3, 0.08);
        try {
          navigator.vibrate?.([220, 120, 220]);
        } catch {
          // Ignore vibration errors
        }
      } catch {
        // Ignore transient Web Audio errors
      }
    };

    const blocked = !running || !audioUnlocked;
    onBlockedChange?.(blocked);
    if (!blocked) {
      recordSoundEvent('incoming-ring-start');
      playRingPattern();
    } else {
      recordSoundEvent('incoming-ring-blocked');
    }

    ringIntervalRef = window.setInterval(playRingPattern, 2600);
    return { blocked };
  } catch {
    if (ringGeneration === myGeneration) stopCallRing(callId);
    onBlockedChange?.(false);
    return { blocked: false };
  }
}

// ---------------------------------------------------------------------------
// Dedicated One-Shot Message Chime Player (NEVER loops, NEVER touches call ring)
// ---------------------------------------------------------------------------
export async function playIncomingMessageSound(options?: { force?: boolean }): Promise<void> {
  const force = Boolean(options?.force);
  if (!force) {
    if (!isNotificationSoundEnabled()) {
      recordSoundEvent('chime-skipped-sound-off');
      return;
    }
    // Never let a message chime cancel, overwrite, or overlap an active call ringtone
    if (isCallRingActive()) {
      recordSoundEvent('chime-skipped-call-ring-active');
      return;
    }
  }

  try {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        recordSoundEvent('chime-blocked-suspended');
        return;
      }
    }
    if (ctx.state !== 'running') {
      recordSoundEvent('chime-blocked-suspended');
      return;
    }
    if (!audioUnlocked) {
      audioUnlocked = true;
      notifyAudioUnlockChange(true);
    }
    // Re-check after await in case a call started ringing in the meantime
    if (!force && (isCallRingActive() || !isNotificationSoundEnabled())) return;
    recordSoundEvent('message-chime');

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
      msgOscs.add(osc);
      osc.onended = () => {
        msgOscs.delete(osc);
        try {
          osc.disconnect();
        } catch {
          // Ignore disconnect errors
        }
        try {
          gain.disconnect();
        } catch {
          // Ignore disconnect errors
        }
      };
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.02);
    };

    // Soft rising one-shot two-note pop chime (~0.25s total)
    playTone(587.33, 0, 0.11, 0.11); // D5
    playTone(880, 0.085, 0.16, 0.09); // A5
  } catch {
    // Audio playback silently ignored when blocked or unsupported
  }
}

/**
 * Displays a native system/PWA message notification via
 * ServiceWorkerRegistration.showNotification (with fallback to `new Notification(...)`).
 * Uses `tag: 'nr-msg-' + messageId` and `renotify: false` so duplicates never buzz twice.
 */
export function showBrowserNotification(
  title: string,
  body: string,
  chatId?: string,
  onClick?: () => void,
  messageId?: string
): void {
  if (getNotificationPermission() !== 'granted') return;

  const tag = messageId
    ? `nr-msg-${messageId}`
    : chatId
    ? `nr-msg-${chatId}`
    : 'nr-chats-message';

  const options: NotificationOptions & { renotify?: boolean } = {
    body,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag,
    renotify: false,
    silent: false,
    data: { chatId: chatId || '', messageId: messageId || '' },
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
    silent: false,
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
