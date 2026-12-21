import { useCallback, useEffect, useRef } from 'react';

interface StackEntry {
  id: string;
  onBack: () => void;
  pushed: boolean;
}

const navStack: StackEntry[] = [];
let listenerInitialized = false;
let isHandlingPopState = false;
let pendingProgrammaticBacks = 0;
let rootGuardActive = false;
let exitArmedUntil = 0;
let exitToastCallback: ((message: string) => void) | null = null;
let idCounter = 0;

function ensureRootGuard() {
  if (typeof window === 'undefined') return;
  if (!rootGuardActive) {
    try {
      window.history.replaceState({ nrNavRoot: true }, '');
      window.history.pushState({ nrNavGuard: true }, '');
      rootGuardActive = true;
    } catch {
      // Ignore sandboxed history restrictions
    }
  }
}

function handleGlobalPopState() {
  // Ignore popstate events triggered by our own programmatic history.back() cleanup
  if (pendingProgrammaticBacks > 0) {
    pendingProgrammaticBacks--;
    return;
  }

  // If there is an active overlay/screen/tab on our stack, pop the top one
  if (navStack.length > 0) {
    const top = navStack.pop()!;
    exitArmedUntil = 0;
    isHandlingPopState = true;
    try {
      top.onBack();
    } finally {
      window.setTimeout(() => {
        isHandlingPopState = false;
      }, 0);
    }
    return;
  }

  // Otherwise we are at the root Chat List / entry screen
  const now = Date.now();
  if (now < exitArmedUntil) {
    // User pressed back twice quickly — allow normal browser back/exit
    rootGuardActive = false;
    exitArmedUntil = 0;
    try {
      window.history.back();
    } catch {
      // Ignore
    }
    return;
  }

  // First back press at root: re-arm guard & show toast
  exitArmedUntil = now + 2200;
  try {
    window.history.pushState({ nrNavGuard: true }, '');
    rootGuardActive = true;
  } catch {
    // Ignore
  }
  exitToastCallback?.('Press back again to exit');
}

function initListener() {
  if (typeof window === 'undefined' || listenerInitialized) return;
  listenerInitialized = true;
  window.addEventListener('popstate', handleGlobalPopState);
}

/**
 * Registers the toast callback used when user presses back once on the root screen.
 */
export function useRootExitToast(onShowToast: (message: string) => void, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    initListener();
    ensureRootGuard();
    exitToastCallback = onShowToast;
    return () => {
      if (exitToastCallback === onShowToast) {
        exitToastCallback = null;
      }
    };
  }, [onShowToast, enabled]);
}

/**
 * Pushes a lightweight history entry while `isOpen` is true and invokes `onBack`
 * cleanly on hardware/browser back (`popstate`) OR when `requestBack()` is called
 * from an in-app ArrowLeft back button.
 */
export function useBackHandler(name: string, isOpen: boolean, onBack: () => void) {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  const entryRef = useRef<StackEntry | null>(null);

  useEffect(() => {
    initListener();
    if (!isOpen) return;

    ensureRootGuard();
    const id = `${name}_${++idCounter}`;
    const entry: StackEntry = {
      id,
      onBack: () => onBackRef.current(),
      pushed: false,
    };

    navStack.push(entry);
    entryRef.current = entry;

    try {
      window.history.pushState({ nrNavId: id, nrNavName: name, depth: navStack.length }, '');
      entry.pushed = true;
    } catch {
      // Ignore sandboxed history errors
    }

    return () => {
      const idx = navStack.findIndex((item) => item.id === id);
      if (idx !== -1) {
        const isTop = idx === navStack.length - 1;
        navStack.splice(idx, 1);
        if (isTop && entry.pushed && !isHandlingPopState) {
          entry.pushed = false;
          try {
            pendingProgrammaticBacks++;
            window.history.back();
          } catch {
            pendingProgrammaticBacks = Math.max(0, pendingProgrammaticBacks - 1);
          }
        }
      }
      if (entryRef.current?.id === id) {
        entryRef.current = null;
      }
    };
  }, [name, isOpen]);

  /**
   * Call this from every visible in-app ArrowLeft Back button (and Cancel/Close buttons).
   * Pops browser history synchronously so mobile hardware back and UI stay in sync.
   */
  const requestBack = useCallback(() => {
    const entry = entryRef.current;
    if (entry && entry.pushed && navStack[navStack.length - 1]?.id === entry.id) {
      try {
        window.history.back();
        return;
      } catch {
        // Fall back to direct close
      }
    }
    onBackRef.current();
  }, []);

  return { requestBack };
}
