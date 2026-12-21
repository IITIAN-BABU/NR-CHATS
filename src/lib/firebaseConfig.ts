import { initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';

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
export const db = getFirestore(app);

/**
 * Startup connectivity check to detect offline/misconfigured Firestore early.
 */
export async function testFirestoreConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('NR CHATS: Firestore client is offline. Please verify firebaseConfig.');
    }
  }
}

export function isAdminEmail(email?: string | null): boolean {
  if (!email) return false;
  return email.trim().toLowerCase() === ADMIN_EMAIL.trim().toLowerCase();
}
