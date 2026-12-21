import { initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import appletFirebaseConfig from '../../firebase-applet-config.json';

/**
 * ============================================================================
 * NR CHATS — SINGLE FIREBASE & ADMIN CONFIGURATION SECTION
 * ============================================================================
 * 1. To use your own Firebase project instead of the provisioned workspace DB,
 *    replace the fields inside `firebaseConfig` below with your project keys.
 * 2. Update `ADMIN_EMAIL` to change which email unlocks the integrated Admin Panel.
 *    (Also update `adminEmail()` in `/firestore.rules` to match.)
 */
export const ADMIN_EMAIL = 'rjmathematician0007@gmail.com';

export const firebaseConfig = {
  projectId: appletFirebaseConfig.projectId,
  appId: appletFirebaseConfig.appId,
  apiKey: appletFirebaseConfig.apiKey,
  authDomain: appletFirebaseConfig.authDomain,
  firestoreDatabaseId: appletFirebaseConfig.firestoreDatabaseId,
  storageBucket: appletFirebaseConfig.storageBucket,
  messagingSenderId: appletFirebaseConfig.messagingSenderId,
  measurementId: appletFirebaseConfig.measurementId,
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = firebaseConfig.firestoreDatabaseId
  ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
  : getFirestore(app);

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
