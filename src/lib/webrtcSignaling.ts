import {
  addDoc,
  collection,
  doc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
  type Unsubscribe,
} from 'firebase/firestore';
import { db } from './firebaseConfig';

/**
 * Configurable WebRTC ICE servers for NR CHATS app-to-app calling.
 * Add your own TURN server credentials below for strict NAT / mobile carrier traversal.
 */
export const ICE_SERVERS: RTCIceServer[] = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  { urls: ['stun:stun2.l.google.com:19302'] },
  // Example TURN entry (uncomment and fill in your credentials later):
  // {
  //   urls: ['turn:your-turn-server.example.com:3478?transport=udp'],
  //   username: 'YOUR_TURN_USERNAME',
  //   credential: 'YOUR_TURN_PASSWORD',
  // },
];

export type CallType = 'audio' | 'video';
export type CallStatus = 'ringing' | 'connected' | 'ended' | 'declined';

export interface SerializedSessionDescription {
  type: RTCSdpType;
  sdp: string;
}

export interface CallDocument {
  callId: string;
  callerUid: string;
  callerName: string;
  callerNrId: string;
  calleeUid: string;
  calleeName: string;
  calleeNrId: string;
  type: CallType;
  status: CallStatus;
  offer?: SerializedSessionDescription | null;
  answer?: SerializedSessionDescription | null;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface CallPeerInfo {
  peerUid: string;
  peerName: string;
  peerNrId: string;
}

export function stopMediaStream(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  try {
    stream.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {
        // Ignore track stop errors during cleanup
      }
    });
  } catch {
    // Ignore stream cleanup errors
  }
}

export async function requestLocalMedia(type: CallType): Promise<MediaStream> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Voice and video calling is not supported in this browser.');
  }

  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video:
        type === 'video'
          ? {
              facingMode: 'user',
              width: { ideal: 640 },
              height: { ideal: 480 },
            }
          : false,
    });
  } catch (err) {
    const name = String((err as { name?: string })?.name ?? '');
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      throw new Error(
        type === 'video'
          ? 'Camera/microphone permission denied. Allow access in browser settings to call.'
          : 'Microphone permission denied. Allow microphone access in browser settings to call.'
      );
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      throw new Error(
        type === 'video'
          ? 'No camera or microphone found on this device.'
          : 'No microphone found on this device.'
      );
    }
    throw new Error('Could not access microphone/camera for this call.');
  }
}

export function createPeerConnection(handlers: {
  onIceCandidate: (candidate: RTCIceCandidate) => void;
  onRemoteStream: (stream: MediaStream) => void;
  onConnectionStateChange: (state: RTCPeerConnectionState) => void;
}): RTCPeerConnection {
  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      handlers.onIceCandidate(event.candidate);
    }
  };

  pc.ontrack = (event) => {
    const [firstStream] = event.streams;
    if (firstStream) {
      handlers.onRemoteStream(firstStream);
    } else if (event.track) {
      const fallbackStream = new MediaStream([event.track]);
      handlers.onRemoteStream(fallbackStream);
    }
  };

  pc.onconnectionstatechange = () => {
    handlers.onConnectionStateChange(pc.connectionState);
  };

  return pc;
}

export async function createCallSignalingDoc(params: {
  callId: string;
  callerUid: string;
  callerName: string;
  callerNrId: string;
  calleeUid: string;
  calleeName: string;
  calleeNrId: string;
  type: CallType;
  offer: RTCSessionDescriptionInit;
}): Promise<void> {
  const callRef = doc(db, 'calls', params.callId);
  await setDoc(callRef, {
    callId: params.callId,
    callerUid: params.callerUid,
    callerName: params.callerName.slice(0, 60) || 'NR User',
    callerNrId: params.callerNrId.replace(/\D/g, '').slice(0, 10),
    calleeUid: params.calleeUid,
    calleeName: params.calleeName.slice(0, 60) || 'NR User',
    calleeNrId: params.calleeNrId.replace(/\D/g, '').slice(0, 10),
    type: params.type,
    status: 'ringing',
    offer: {
      type: params.offer.type || 'offer',
      sdp: params.offer.sdp || '',
    },
    answer: null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
}

export async function writeCallAnswer(
  callId: string,
  answer: RTCSessionDescriptionInit
): Promise<void> {
  await updateDoc(doc(db, 'calls', callId), {
    answer: {
      type: answer.type || 'answer',
      sdp: answer.sdp || '',
    },
    status: 'connected',
    updatedAt: serverTimestamp(),
  });
}

export async function updateCallStatus(callId: string, status: CallStatus): Promise<void> {
  try {
    await updateDoc(doc(db, 'calls', callId), {
      status,
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Ignore errors when call doc was already closed or rules deny update
  }
}

export async function addIceCandidateDoc(
  callId: string,
  role: 'caller' | 'callee',
  candidate: RTCIceCandidate
): Promise<void> {
  const subCol = role === 'caller' ? 'callerCandidates' : 'calleeCandidates';
  try {
    await addDoc(collection(db, 'calls', callId, subCol), {
      candidate: candidate.candidate,
      sdpMid: candidate.sdpMid ?? null,
      sdpMLineIndex: candidate.sdpMLineIndex ?? null,
    });
  } catch {
    // Ignore transient ICE candidate write failures
  }
}

export function listenToCallDoc(
  callId: string,
  onChange: (data: CallDocument | null) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    doc(db, 'calls', callId),
    (snap) => {
      if (!snap.exists()) {
        onChange(null);
        return;
      }
      onChange({ ...(snap.data() as CallDocument), callId: snap.id });
    },
    (err) => {
      onError?.(err);
    }
  );
}

export function listenToIceCandidates(
  callId: string,
  fromRole: 'caller' | 'callee',
  onCandidate: (candidate: RTCIceCandidateInit) => void
): Unsubscribe {
  const subCol = fromRole === 'caller' ? 'callerCandidates' : 'calleeCandidates';
  return onSnapshot(
    collection(db, 'calls', callId, subCol),
    (snap) => {
      snap.docChanges().forEach((change) => {
        if (change.type === 'added') {
          const data = change.doc.data() as RTCIceCandidateInit;
          if (data?.candidate) {
            onCandidate({
              candidate: data.candidate,
              sdpMid: data.sdpMid ?? null,
              sdpMLineIndex: data.sdpMLineIndex ?? null,
            });
          }
        }
      });
    },
    () => {
      // Silently ignore candidate listener close/permission errors
    }
  );
}

/**
 * Single-field listener for incoming calls (requires NO Firestore composite index).
 * Filters strictly client-side for fresh `status === 'ringing'` documents.
 */
export function listenToIncomingCalls(
  calleeUid: string,
  onIncoming: (call: CallDocument | null) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const q = query(collection(db, 'calls'), where('calleeUid', '==', calleeUid));
  const MAX_RING_AGE_MS = 90_000;

  return onSnapshot(
    q,
    (snap) => {
      const now = Date.now();
      let freshest: CallDocument | null = null;
      let freshestMs = 0;

      for (const d of snap.docs) {
        const data = d.data() as Partial<CallDocument>;
        if (data.status !== 'ringing' || !data.offer?.sdp || !data.callerUid) continue;
        const createdMs =
          typeof data.createdAt?.toMillis === 'function' ? data.createdAt.toMillis() : now;
        if (now - createdMs > MAX_RING_AGE_MS) continue;
        if (createdMs >= freshestMs) {
          freshestMs = createdMs;
          freshest = {
            callId: d.id,
            callerUid: data.callerUid,
            callerName: data.callerName || 'NR User',
            callerNrId: data.callerNrId || '',
            calleeUid: data.calleeUid || calleeUid,
            calleeName: data.calleeName || 'NR User',
            calleeNrId: data.calleeNrId || '',
            type: data.type === 'video' ? 'video' : 'audio',
            status: 'ringing',
            offer: data.offer,
            answer: data.answer ?? null,
            createdAt: data.createdAt ?? null,
            updatedAt: data.updatedAt ?? null,
          };
        }
      }

      onIncoming(freshest);
    },
    (err) => {
      onError?.(err);
    }
  );
}
