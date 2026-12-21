import { auth } from './firebaseConfig';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export type AppErrorCode =
  | 'banned'
  | 'deleted'
  | 'unauthenticated'
  | 'number-already-claimed'
  | 'number-reserved'
  | 'permission-denied'
  | 'offline'
  | 'unknown';

export function classifyError(error: unknown): AppErrorCode {
  const code = String((error as { code?: string })?.code ?? '').toLowerCase();
  const msg = (error instanceof Error ? error.message : String(error ?? '')).toLowerCase();

  if (
    code.includes('unauthenticated') ||
    msg.includes('unauthenticated') ||
    msg.includes('sign-in required')
  ) {
    return 'unauthenticated';
  }
  if (msg.includes('account-deleted') || msg.includes('has been deleted') || msg.includes('revoked')) {
    return 'deleted';
  }
  if (msg.includes('banned') || msg.includes('blocked by the admin') || msg.includes('suspended')) {
    return 'banned';
  }
  if (msg.includes('reserved by the admin')) {
    return 'number-reserved';
  }
  if (
    msg.includes('number-already-claimed') ||
    msg.includes('already claimed') ||
    msg.includes('just claimed') ||
    code.includes('already-exists')
  ) {
    return 'number-already-claimed';
  }
  if (
    code.includes('permission-denied') ||
    msg.includes('permission-denied') ||
    msg.includes('missing or insufficient permissions')
  ) {
    return 'permission-denied';
  }
  if (
    code.includes('unavailable') ||
    msg.includes('client is offline') ||
    msg.includes('network-request-failed')
  ) {
    return 'offline';
  }
  return 'unknown';
}

export function getFriendlyFirestoreError(
  error: unknown,
  fallback = 'Something went wrong. Please try again.'
): string {
  const kind = classifyError(error);
  const rawCode = String((error as { code?: string })?.code ?? '').trim();
  const rawMsg = error instanceof Error ? error.message.trim() : String(error ?? '').trim();

  switch (kind) {
    case 'unauthenticated':
      return 'Sign-in required. Please sign in again to continue.';
    case 'deleted':
      return 'This account has been deleted and access has been revoked by the administrator.';
    case 'banned':
      return 'Your account has been banned by the administrator. You cannot send or read messages.';
    case 'number-reserved':
      return 'This 10-Digit NR Virtual ID is reserved by the administrator and cannot be claimed.';
    case 'number-already-claimed':
      return 'That 10-Digit NR Virtual ID is already claimed by another user. Please choose a different ID.';
    case 'permission-denied': {
      if (!auth.currentUser) {
        return 'Sign-in required. Please sign in again to perform this action.';
      }
      const detail = rawMsg && !rawMsg.startsWith('{') ? rawMsg : 'Missing or insufficient permissions.';
      return `Firestore denied this request (${rawCode || 'permission-denied'}): ${detail}`;
    }
    case 'offline':
      return 'Connection unavailable. Please check your internet connection and try again.';
    default:
      if (rawMsg && !rawMsg.startsWith('{')) {
        return rawCode ? `${rawMsg} (${rawCode})` : rawMsg;
      }
      return fallback;
  }
}

export interface FirestoreErrorContext {
  chatId?: string | null;
  myUid?: string | null;
  peerUid?: string | null;
}

export function logFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
  context?: FirestoreErrorContext
): FirestoreErrorInfo {
  const code = String((error as { code?: string })?.code ?? '');
  const message = error instanceof Error ? error.message : String(error);
  const errInfo: FirestoreErrorInfo = {
    error: code ? `[${code}] ${message}` : message,
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('NR CHATS Firestore Error:', {
    code,
    message,
    operationType,
    path,
    chatId: context?.chatId ?? null,
    myUid: context?.myUid ?? auth.currentUser?.uid ?? null,
    peerUid: context?.peerUid ?? null,
    email: auth.currentUser?.email ?? null,
  });
  return errInfo;
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
  context?: FirestoreErrorContext
): string {
  logFirestoreError(error, operationType, path, context);
  return getFriendlyFirestoreError(error);
}

export function getFriendlyAuthError(error: unknown): string {
  const code = (error as { code?: string })?.code ?? '';
  switch (code) {
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/user-disabled':
      return 'This account has been disabled or banned by the administrator.';
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return 'Incorrect email or password. Please check your credentials and try again.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Switch to Sign In instead.';
    case 'auth/weak-password':
      return 'Password should be at least 6 characters long.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a moment and try again.';
    case 'auth/operation-not-allowed':
      return 'Email/Password sign-in is not yet enabled in Firebase Console. Enable it under Authentication → Sign-in method.';
    case 'auth/network-request-failed':
      return 'Network error. Please check your internet connection.';
    default:
      return error instanceof Error ? error.message : 'Authentication failed. Please try again.';
  }
}
