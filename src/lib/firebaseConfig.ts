import { initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { getStorage } from 'firebase/storage';
import {
  doc,
  enableNetwork,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  type Firestore,
} from 'firebase/firestore';

/**
 * ============================================================================
 * NR CHATS — SINGLE FIREBASE & ADMIN CONFIGURATION SECTION
 * ============================================================================
 * 1. Connected to your Firebase project (`nr-chats-a53ff`) using the default
 *    Cloud Firestore database.
 * 2. Update `ADMIN_EMAIL` to change which email unlocks the integrated Admin Panel.
 *    (Also update `adminEmail()` in `/firestore.rules` to match.)
 */
export const ADMIN_EMAIL = 'rjmathematician0007@gmail.com';

export const firebaseConfig = {
  apiKey: 'AIzaSyBUnZzsytdJHtJ3WOVKqMp6IdgYscGdaEk',
  authDomain: 'nr-chats-a53ff.firebaseapp.com',
  projectId: 'nr-chats-a53ff',
  storageBucket: 'nr-chats-a53ff.firebasestorage.app',
  messagingSenderId: '837773021984',
  appId: '1:837773021984:web:5741903d07d21f43467d45',
  measurementId: 'G-WZ7QQYKGG0',
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const storage = getStorage(app);

function initFirestoreWithFallback(): Firestore {
  try {
    return initializeFirestore(app, {
      experimentalAutoDetectLongPolling: true,
    });
  } catch {
    return getFirestore(app);
  }
}

export const db = initFirestoreWithFallback();

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    enableNetwork(db).catch(() => {
      // Ignore transient network resume failures
    });
  });
}

/**
 * Startup connectivity check to detect offline/misconfigured Firestore early.
 * Skips probing when the browser is offline and safely ignores transient
 * `unavailable` / `permission-denied` responses from default-deny rules.
 */
export async function testFirestoreConnection(): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return;
  }
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    const code = String((error as { code?: string })?.code ?? '').toLowerCase();
    const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
    if (
      code.includes('permission-denied') ||
      code.includes('unavailable') ||
      message.includes('could not reach cloud firestore')
    ) {
      return;
    }
    if (message.includes('the client is offline')) {
      console.warn('NR CHATS: Firestore client is offline. Waiting for connection...');
    }
  }
}

export function isAdminEmail(email?: string | null): boolean {
  if (!email) return false;
  return email.trim().toLowerCase() === ADMIN_EMAIL.trim().toLowerCase();
}
