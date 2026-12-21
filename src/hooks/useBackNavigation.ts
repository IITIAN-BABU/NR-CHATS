import { useCallback, useEffect, useRef } from 'react';

interface StackEntry {
  id: string;
  name: string;
  chatId?: string | null;
  onBack: () => void;
  pushed: boolean;
}

interface NrHistoryState {
  nrNavRoot?: boolean;
  nrNavGuard?: boolean;
  nrView?: string;
  chatId?: string | null;
  nrNavId?: string;
  nrNavName?: string;
  depth?: number;
}

const navStack: StackEntry[] = [];
let listenerInitialized = false;
let isHandlingPopState = false;
let pendingProgrammaticBacks = 0;
let pendingDecayTimer: number | null = null;
let rootGuardActive = false;
let exitArmedUntil = 0;
let exitToastCallback: ((message: string) => void) | null = null;
let idCounter = 0;

function readHistoryState(): NrHistoryState | null {
  try {
    return (window.history.state as NrHistoryState | null) ?? null;
  } catch {
    return null;
  }
}

function scheduleProgrammaticBack() {
  pendingProgrammaticBacks++;
  if (pendingDecayTimer !== null) {
    window.clearTimeout(pendingDecayTimer);
  }
  // Safety decay so a dropped popstate can never swallow a future user back press
  pendingDecayTimer = window.setTimeout(() => {
    pendingProgrammaticBacks = 0;
    pendingDecayTimer = null;
  }, 300);
  try {
    window.history.back();
  } catch {
    pendingProgrammaticBacks = Math.max(0, pendingProgrammaticBacks - 1);
  }
}

function ensureRootGuard() {
  if (typeof window === 'undefined') return;
  if (!rootGuardActive) {
    try {
      const current = readHistoryState();
      if (current?.nrNavGuard) {
        rootGuardActive = true;
        return;
      }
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
    if (pendingProgrammaticBacks === 0 && pendingDecayTimer !== null) {
      window.clearTimeout(pendingDecayTimer);
      pendingDecayTimer = null;
    }
    return;
  }

  // If there is an active chat thread, modal, or sub-view on our stack, close the top one
  if (navStack.length > 0) {
    const top = navStack.pop()!;
    top.pushed = false;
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

  // Otherwise user is already on the main Chat List with no thread or modal open
  const now = Date.now();
  if (now < exitArmedUntil) {
    rootGuardActive = false;
    exitArmedUntil = 0;
    try {
      window.history.back();
    } catch {
      // Ignore
    }
    return;
  }

  // First back press at root: re-arm guard & keep user inside the app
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
 * Pushes a browser history state while `isOpen` is true and keeps hardware/gesture
 * Back (`popstate`) and in-app Back Arrow buttons perfectly synchronized.
 *
 * When `chatId` is supplied (active chat thread), pushes `{ nrView: 'chat', chatId }`
 * and updates it via `replaceState` when switching threads so one Back press returns
 * cleanly to the Chat List without duplicate history entries.
 */
export function useBackHandler(
  name: string,
  isOpen: boolean,
  onBack: () => void,
  chatId?: string | null
) {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  const entryRef = useRef<StackEntry | null>(null);
  const isChatEntry = name === 'active-chat';

  // Keep current chatId synced in history.state via replaceState (no duplicate push)
  useEffect(() => {
    if (!isOpen || !isChatEntry) return;
    const entry = entryRef.current;
    if (!entry) return;
    if (entry.chatId === chatId) return;

    entry.chatId = chatId ?? null;
    try {
      const current = readHistoryState();
      if (current?.nrNavId === entry.id || current?.nrView === 'chat') {
        window.history.replaceState(
          {
            nrView: 'chat',
            chatId: chatId ?? null,
            nrNavId: entry.id,
            nrNavName: name,
            depth: navStack.length,
          },
          ''
        );
      }
    } catch {
      // Ignore sandboxed history errors
    }
  }, [isOpen, isChatEntry, chatId, name]);

  useEffect(() => {
    initListener();
    if (!isOpen) return;

    ensureRootGuard();
    const id = `${name}_${++idCounter}`;
    const entry: StackEntry = {
      id,
      name,
      chatId: isChatEntry ? chatId ?? null : undefined,
      onBack: () => onBackRef.current(),
      pushed: false,
    };

    navStack.push(entry);
    entryRef.current = entry;

    const currentState = readHistoryState();
    const isDuplicateChat =
      isChatEntry &&
      currentState?.nrView === 'chat' &&
      currentState?.chatId === (chatId ?? null);

    try {
      const nextState: NrHistoryState = isChatEntry
        ? {
            nrView: 'chat',
            chatId: chatId ?? null,
            nrNavId: id,
            nrNavName: name,
            depth: navStack.length,
          }
        : {
            nrView: name,
            nrNavId: id,
            nrNavName: name,
            depth: navStack.length,
          };

      if (isDuplicateChat) {
        window.history.replaceState(nextState, '');
      } else {
        window.history.pushState(nextState, '');
      }
      entry.pushed = true;
    } catch {
      // Ignore sandboxed history errors
    }

    return () => {
      const idx = navStack.findIndex((item) => item.id === id);
      if (idx !== -1) {
        const isTop = idx === navStack.length - 1;
        navStack.splice(idx, 1);
        const stateNow = readHistoryState();
        // Only pop history if THIS exact entry is still at the top of both stack and browser history.
        // Prevents racing with New Chat -> Chat Thread transitions where the chat pushes immediately.
        const matchesBrowserTop =
          stateNow?.nrNavId === entry.id ||
          (isChatEntry && stateNow?.nrView === 'chat' && stateNow?.chatId === entry.chatId);

        if (isTop && entry.pushed && !isHandlingPopState && matchesBrowserTop) {
          entry.pushed = false;
          scheduleProgrammaticBack();
        }
      }
      if (entryRef.current?.id === id) {
        entryRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, isOpen]);

  /**
   * Call from every visible in-app ArrowLeft Back button (and Cancel/Close buttons).
   * Closes the view immediately and pops the matching browser history entry safely
   * so hardware back and UI never drift out of sync or take an extra tap.
   */
  const requestBack = useCallback(() => {
    const entry = entryRef.current;
    const stateNow = readHistoryState();

    if (entry) {
      const idx = navStack.findIndex((item) => item.id === entry.id);
      if (idx !== -1) {
        navStack.splice(idx, 1);
      }
      const shouldPopHistory =
        entry.pushed &&
        (stateNow?.nrNavId === entry.id ||
          (isChatEntry && stateNow?.nrView === 'chat'));

      entry.pushed = false;
      entryRef.current = null;

      onBackRef.current();

      if (shouldPopHistory) {
        scheduleProgrammaticBack();
      }
      return;
    }

    onBackRef.current();
    if (isChatEntry && stateNow?.nrView === 'chat') {
      scheduleProgrammaticBack();
    }
  }, [isChatEntry]);

  return { requestBack };
}
