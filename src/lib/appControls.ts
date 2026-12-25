import { doc, getDoc, onSnapshot } from 'firebase/firestore';
import { db } from './firebaseConfig';

export const IMAGE_DISABLED_MESSAGE = 'Image sharing is disabled by Admin.';
export const IMAGE_DISABLED_TOOLTIP = 'Image sharing disabled by Admin';
export const CALLS_DISABLED_MESSAGE = 'Calling is disabled by Admin.';
export const VIDEO_CALLS_DISABLED_MESSAGE = 'Video calling is disabled by Admin.';

export interface AppControls {
  callsEnabled: boolean;
  voiceCallsEnabled: boolean;
  videoCallsEnabled: boolean;
  imagesEnabled: boolean;
  updatedAt?: unknown;
  updatedBy?: string;
}

export type AppControlToggleKey = 'callsEnabled' | 'videoCallsEnabled' | 'imagesEnabled';

export const DEFAULT_APP_CONTROLS: AppControls = {
  callsEnabled: true,
  voiceCallsEnabled: true,
  videoCallsEnabled: true,
  imagesEnabled: true,
};

export function normalizeAppControls(data?: Partial<AppControls> | null): AppControls {
  return {
    callsEnabled: data?.callsEnabled !== false,
    voiceCallsEnabled: data?.voiceCallsEnabled !== false,
    videoCallsEnabled: data?.videoCallsEnabled !== false,
    imagesEnabled: data?.imagesEnabled !== false,
    updatedAt: data?.updatedAt,
    updatedBy: data?.updatedBy,
  };
}

export function subscribeAppControls(
  onData: (controls: AppControls) => void,
  onError?: (errorCode: string, error: unknown) => void
): () => void {
  return onSnapshot(
    doc(db, 'appConfig', 'controls'),
    (snap) => {
      const data = snap.exists() ? (snap.data() as Partial<AppControls>) : null;
      onData(normalizeAppControls(data));
    },
    (error) => {
      const code = (error as { code?: string })?.code || 'read-failed';
      onError?.(code, error);
    }
  );
}

/**
 * Performs a fresh Firestore read of appConfig/controls right before accepting or sending an image.
 * Returns true when the document does not exist or imagesEnabled is missing/undefined.
 * Falls back to the provided current flag if the network read fails.
 */
export async function fetchLatestImagesEnabled(fallback: boolean): Promise<boolean> {
  try {
    const snap = await getDoc(doc(db, 'appConfig', 'controls'));
    if (!snap.exists()) return true;
    const data = snap.data() as Partial<AppControls>;
    return data.imagesEnabled !== false;
  } catch {
    return fallback;
  }
}
