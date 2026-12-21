import { useCallback, useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export type InstallOutcome = 'accepted' | 'dismissed' | 'unavailable' | 'installed';

// Module-level global capture so beforeinstallprompt is NEVER missed before React mounts
let globalDeferredPrompt: BeforeInstallPromptEvent | null = null;
let globalIsInstalled = false;
let globalListenerAttached = false;
const subscribers = new Set<() => void>();

function notifySubscribers() {
  subscribers.forEach((cb) => {
    try {
      cb();
    } catch {
      // Ignore subscriber errors
    }
  });
}

function detectStandaloneMode(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true
    );
  } catch {
    return false;
  }
}

export function initGlobalPWAInstallCapture(): void {
  if (typeof window === 'undefined' || globalListenerAttached) return;
  globalListenerAttached = true;

  try {
    globalIsInstalled = detectStandaloneMode();
  } catch {
    globalIsInstalled = false;
  }

  try {
    window.addEventListener('beforeinstallprompt', (e: Event) => {
      try {
        e.preventDefault();
        globalDeferredPrompt = e as BeforeInstallPromptEvent;
        notifySubscribers();
      } catch {
        // Ignore if browser disallows preventDefault
      }
    });

    window.addEventListener('appinstalled', () => {
      globalDeferredPrompt = null;
      globalIsInstalled = true;
      notifySubscribers();
    });

    const mql = window.matchMedia?.('(display-mode: standalone)');
    if (mql && typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', (ev) => {
        if (ev.matches) {
          globalDeferredPrompt = null;
          globalIsInstalled = true;
          notifySubscribers();
        }
      });
    }
  } catch {
    // Safe no-op in restricted webviews
  }
}

export function usePWAInstall() {
  initGlobalPWAInstallCapture();

  const [, setTick] = useState(0);
  const [isIOS, setIsIOS] = useState(false);

  useEffect(() => {
    initGlobalPWAInstallCapture();
    try {
      const userAgent = window.navigator.userAgent.toLowerCase();
      setIsIOS(/iphone|ipad|ipod/.test(userAgent));
    } catch {
      // Ignore
    }

    const onChange = () => setTick((t) => t + 1);
    subscribers.add(onChange);
    // Sync immediately in case standalone status changed
    if (detectStandaloneMode() && !globalIsInstalled) {
      globalIsInstalled = true;
      notifySubscribers();
    }
    return () => {
      subscribers.delete(onChange);
    };
  }, []);

  const install = useCallback(async (): Promise<InstallOutcome> => {
    if (globalIsInstalled || detectStandaloneMode()) {
      globalIsInstalled = true;
      globalDeferredPrompt = null;
      notifySubscribers();
      return 'installed';
    }
    const promptEvent = globalDeferredPrompt;
    if (!promptEvent) {
      return 'unavailable';
    }
    try {
      await promptEvent.prompt();
      const { outcome } = await promptEvent.userChoice;
      globalDeferredPrompt = null;
      if (outcome === 'accepted') {
        globalIsInstalled = true;
        notifySubscribers();
        return 'accepted';
      }
      notifySubscribers();
      return 'dismissed';
    } catch {
      return 'unavailable';
    }
  }, []);

  return {
    isInstallable: Boolean(globalDeferredPrompt),
    isInstalled: globalIsInstalled,
    isIOS,
    install,
  };
}

export function useOnlineStatus() {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return isOnline;
}
