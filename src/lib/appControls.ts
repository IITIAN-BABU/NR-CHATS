import { doc, onSnapshot } from 'firebase/firestore';
import { db } from './firebaseConfig';

export const IMAGE_DISABLED_MESSAGE = 'Image sending is disabled by Admin.';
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

export function subscribeAppControls(
  onData: (controls: AppControls) => void,
  onError?: (errorCode: string, error: unknown) => void
): () => void {
  return onSnapshot(
    doc(db, 'appConfig', 'controls'),
    (snap) => {
      const data = snap.exists() ? (snap.data() as Partial<AppControls>) : {};
      onData({
        callsEnabled: true,
        voiceCallsEnabled: true,
        videoCallsEnabled: true,
        imagesEnabled: true,
        ...data,
      });
    },
    (error) => {
      const code = (error as { code?: string })?.code || 'read-failed';
      onError?.(code, error);
    }
  );
}
