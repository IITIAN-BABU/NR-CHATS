import { useCallback, useEffect, useRef, useState } from 'react';
import type { Unsubscribe } from 'firebase/firestore';
import {
  CALLS_DISABLED_MESSAGE,
  VIDEO_CALLS_DISABLED_MESSAGE,
} from '../lib/appControls';
import { auth } from '../lib/firebaseConfig';
import { formatNrNumber, isValidTenDigitNumber } from '../lib/formatters';
import {
  getNotificationPermission,
  isAudioUnlocked,
  isNotificationSoundEnabled,
  resumeAudioContext,
  setAudioDebugCallStatus,
  showCallNotification,
  startIncomingRingtone,
  startOutgoingRingback,
  stopCallRing,
  subscribeAudioUnlock,
} from '../lib/notifications';
import {
  addIceCandidateDoc,
  createCallSignalingDoc,
  createPeerConnection,
  listenToCallDoc,
  listenToIceCandidates,
  listenToIncomingCalls,
  requestLocalMedia,
  stopMediaStream,
  updateCallStatus,
  writeCallAnswer,
  type CallDocument,
  type CallPeerInfo,
  type CallType,
} from '../lib/webrtcSignaling';

export type CallPhase = 'idle' | 'outgoing' | 'incoming' | 'active';

export interface ActiveCallSession {
  callId: string;
  peerUid: string;
  peerName: string;
  peerNrId: string;
  type: CallType;
  direction: 'outgoing' | 'incoming';
}

interface UseWebRTCCallOptions {
  currentUid: string;
  currentName: string;
  currentNrId: string;
  callsEnabled?: boolean;
  videoCallsEnabled?: boolean;
  onNotice?: (message: string) => void;
}

const RING_TIMEOUT_MS = 60_000;

export function useWebRTCCall({
  currentUid,
  currentName,
  currentNrId,
  callsEnabled = true,
  videoCallsEnabled = true,
  onNotice,
}: UseWebRTCCallOptions) {
  const [phase, setPhase] = useState<CallPhase>('idle');
  const [activeCall, setActiveCall] = useState<ActiveCallSession | null>(null);
  const [incomingCall, setIncomingCall] = useState<CallDocument | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [isCameraOff, setIsCameraOff] = useState(false);
  const [isSpeakerOn, setIsSpeakerOn] = useState(true);
  const [callDurationSec, setCallDurationSec] = useState(0);
  const [connectionState, setConnectionState] = useState<RTCPeerConnectionState>('new');
  const [ringBlocked, setRingBlocked] = useState(false);
  const [outgoingStatus, setOutgoingStatus] = useState<CallDocument['status'] | null>(null);

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const callUnsubRef = useRef<Unsubscribe | null>(null);
  const iceUnsubRef = useRef<Unsubscribe | null>(null);
  const ringTimerRef = useRef<number | null>(null);
  const durationTimerRef = useRef<number | null>(null);
  const pendingCandidatesRef = useRef<RTCIceCandidateInit[]>([]);
  const activeCallIdRef = useRef<string | null>(null);
  const handledCallIdsRef = useRef<Set<string>>(new Set());
  const notifiedCallIdsRef = useRef<Set<string>>(new Set());
  const remoteAnswerSetRef = useRef(false);
  const phaseRef = useRef<CallPhase>('idle');
  const onNoticeRef = useRef(onNotice);
  const callsEnabledRef = useRef(callsEnabled);
  const videoCallsEnabledRef = useRef(videoCallsEnabled);

  phaseRef.current = phase;
  onNoticeRef.current = onNotice;
  callsEnabledRef.current = callsEnabled;
  videoCallsEnabledRef.current = videoCallsEnabled;

  const stopDurationTimer = useCallback(() => {
    if (durationTimerRef.current !== null) {
      window.clearInterval(durationTimerRef.current);
      durationTimerRef.current = null;
    }
  }, []);

  const startDurationTimer = useCallback(() => {
    stopDurationTimer();
    setCallDurationSec(0);
    durationTimerRef.current = window.setInterval(() => {
      setCallDurationSec((s) => s + 1);
    }, 1000);
  }, [stopDurationTimer]);

  const cleanupResources = useCallback(
    (resetState = true) => {
      if (ringTimerRef.current !== null) {
        window.clearTimeout(ringTimerRef.current);
        ringTimerRef.current = null;
      }
      stopCallRing();
      stopDurationTimer();

      callUnsubRef.current?.();
      callUnsubRef.current = null;
      iceUnsubRef.current?.();
      iceUnsubRef.current = null;

      stopMediaStream(localStreamRef.current);
      stopMediaStream(remoteStreamRef.current);
      localStreamRef.current = null;
      remoteStreamRef.current = null;

      if (pcRef.current) {
        try {
          pcRef.current.onicecandidate = null;
          pcRef.current.ontrack = null;
          pcRef.current.onconnectionstatechange = null;
          pcRef.current.close();
        } catch {
          // Ignore close errors
        }
        pcRef.current = null;
      }

      pendingCandidatesRef.current = [];
      remoteAnswerSetRef.current = false;
      activeCallIdRef.current = null;

      if (resetState) {
        setLocalStream(null);
        setRemoteStream(null);
        setActiveCall(null);
        setIncomingCall(null);
        setIsMuted(false);
        setIsCameraOff(false);
        setIsSpeakerOn(true);
        setCallDurationSec(0);
        setConnectionState('new');
        setRingBlocked(false);
        setOutgoingStatus(null);
        setPhase('idle');
      }
    },
    [stopDurationTimer]
  );

  const flushPendingCandidates = useCallback(async (pc: RTCPeerConnection) => {
    if (!pc.remoteDescription || pendingCandidatesRef.current.length === 0) return;
    const queued = [...pendingCandidatesRef.current];
    pendingCandidatesRef.current = [];
    for (const cand of queued) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch {
        // Ignore stale ICE candidates
      }
    }
  }, []);

  const endCall = useCallback(async () => {
    const callId = activeCallIdRef.current;
    if (callId) {
      handledCallIdsRef.current.add(callId);
    }
    cleanupResources(true);
    if (callId) {
      await updateCallStatus(callId, 'ended');
    }
  }, [cleanupResources]);

  const declineIncomingCall = useCallback(async () => {
    const pending = incomingCall;
    if (!pending) return;
    stopCallRing(pending.callId);
    setRingBlocked(false);
    handledCallIdsRef.current.add(pending.callId);
    setIncomingCall(null);
    if (phaseRef.current === 'incoming') {
      setPhase('idle');
    }
    await updateCallStatus(pending.callId, 'declined');
  }, [incomingCall]);

  const startCall = useCallback(
    async (peer: CallPeerInfo, type: CallType) => {
      const uid = auth.currentUser?.uid;
      if (!uid || uid !== currentUid) {
        onNoticeRef.current?.('Please sign in again before placing a call.');
        return;
      }
      if (!peer.peerUid || peer.peerUid === uid) {
        onNoticeRef.current?.('Cannot place a call to this account.');
        return;
      }
      if (phaseRef.current !== 'idle') {
        onNoticeRef.current?.('You are already on another call.');
        return;
      }
      if (!callsEnabledRef.current) {
        onNoticeRef.current?.(CALLS_DISABLED_MESSAGE);
        return;
      }
      if (type === 'video' && !videoCallsEnabledRef.current) {
        onNoticeRef.current?.(VIDEO_CALLS_DISABLED_MESSAGE);
        return;
      }

      let stream: MediaStream;
      try {
        stream = await requestLocalMedia(type);
      } catch (err) {
        onNoticeRef.current?.(err instanceof Error ? err.message : 'Unable to start call.');
        return;
      }

      const callId = `call_${uid.slice(0, 8)}_${peer.peerUid.slice(0, 8)}_${Date.now()}`;
      handledCallIdsRef.current.add(callId);
      activeCallIdRef.current = callId;
      localStreamRef.current = stream;
      setLocalStream(stream);
      setIsMuted(false);
      setIsCameraOff(false);
      setIsSpeakerOn(true);
      setConnectionState('new');
      setOutgoingStatus(null);
      setActiveCall({
        callId,
        peerUid: peer.peerUid,
        peerName: peer.peerName || 'NR User',
        peerNrId: peer.peerNrId || '',
        type,
        direction: 'outgoing',
      });
      setPhase('outgoing');

      const pc = createPeerConnection({
        onIceCandidate: (candidate) => {
          void addIceCandidateDoc(callId, 'caller', candidate);
        },
        onRemoteStream: (streamRemote) => {
          remoteStreamRef.current = streamRemote;
          setRemoteStream(streamRemote);
        },
        onConnectionStateChange: (state) => {
          setConnectionState(state);
          if (state === 'connected') {
            stopCallRing(callId);
            setOutgoingStatus('connected');
            setPhase((prev) => {
              if (prev !== 'active') startDurationTimer();
              return 'active';
            });
          } else if (state === 'failed' || state === 'closed') {
            onNoticeRef.current?.('Call connection lost.');
            cleanupResources(true);
            void updateCallStatus(callId, 'ended');
          }
        },
      });
      pcRef.current = pc;
      stream.getTracks().forEach((track) => pc.addTrack(track, stream));

      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);

        await createCallSignalingDoc({
          callId,
          callerUid: uid,
          callerName: currentName,
          callerNrId: currentNrId,
          calleeUid: peer.peerUid,
          calleeName: peer.peerName,
          calleeNrId: peer.peerNrId,
          type,
          offer,
        });
        if (activeCallIdRef.current === callId) {
          setOutgoingStatus('ringing');
        }
      } catch (err) {
        const code = String((err as { code?: string })?.code ?? '').toLowerCase();
        cleanupResources(true);
        if (code.includes('permission-denied')) {
          onNoticeRef.current?.(
            'Calls need updated firestore.rules published in Firebase Console (nr-chats-a53ff).'
          );
        } else {
          onNoticeRef.current?.('Could not start call. Please try again.');
        }
        return;
      }

      // Auto-end unanswered outgoing call after 60s
      ringTimerRef.current = window.setTimeout(() => {
        if (activeCallIdRef.current === callId && phaseRef.current === 'outgoing') {
          onNoticeRef.current?.('No answer.');
          void endCall();
        }
      }, RING_TIMEOUT_MS);

      // Listen for callee answer & hang-up
      callUnsubRef.current = listenToCallDoc(callId, async (docData) => {
        if (!docData) {
          cleanupResources(true);
          return;
        }
        setOutgoingStatus(docData.status);
        if (docData.status === 'connected') {
          stopCallRing(callId);
        }
        if (docData.status === 'declined') {
          stopCallRing(callId);
          onNoticeRef.current?.('Call declined.');
          cleanupResources(true);
          return;
        }
        if (docData.status === 'ended') {
          stopCallRing(callId);
          cleanupResources(true);
          return;
        }
        if (docData.answer?.sdp && !remoteAnswerSetRef.current && pcRef.current) {
          remoteAnswerSetRef.current = true;
          stopCallRing(callId);
          if (ringTimerRef.current !== null) {
            window.clearTimeout(ringTimerRef.current);
            ringTimerRef.current = null;
          }
          try {
            await pcRef.current.setRemoteDescription(new RTCSessionDescription(docData.answer));
            await flushPendingCandidates(pcRef.current);
            setOutgoingStatus('connected');
            setPhase('active');
            startDurationTimer();
          } catch {
            onNoticeRef.current?.('Call setup failed.');
            void endCall();
          }
        }
      });

      // Listen for callee ICE candidates
      iceUnsubRef.current = listenToIceCandidates(callId, 'callee', async (cand) => {
        const currentPc = pcRef.current;
        if (!currentPc) return;
        if (currentPc.remoteDescription) {
          try {
            await currentPc.addIceCandidate(new RTCIceCandidate(cand));
          } catch {
            // Ignore stale candidates
          }
        } else {
          pendingCandidatesRef.current.push(cand);
        }
      });
    },
    [
      currentUid,
      currentName,
      currentNrId,
      cleanupResources,
      endCall,
      flushPendingCandidates,
      startDurationTimer,
    ]
  );

  const acceptIncomingCall = useCallback(async () => {
    const incoming = incomingCall;
    if (!incoming || !incoming.offer?.sdp) return;

    if (!callsEnabledRef.current) {
      onNoticeRef.current?.(CALLS_DISABLED_MESSAGE);
      stopCallRing(incoming.callId);
      setRingBlocked(false);
      handledCallIdsRef.current.add(incoming.callId);
      setIncomingCall(null);
      setPhase('idle');
      await updateCallStatus(incoming.callId, 'declined');
      return;
    }
    if (incoming.type === 'video' && !videoCallsEnabledRef.current) {
      onNoticeRef.current?.(VIDEO_CALLS_DISABLED_MESSAGE);
      stopCallRing(incoming.callId);
      setRingBlocked(false);
      handledCallIdsRef.current.add(incoming.callId);
      setIncomingCall(null);
      setPhase('idle');
      await updateCallStatus(incoming.callId, 'declined');
      return;
    }

    stopCallRing(incoming.callId);
    setRingBlocked(false);
    handledCallIdsRef.current.add(incoming.callId);
    setIncomingCall(null);

    let stream: MediaStream;
    try {
      stream = await requestLocalMedia(incoming.type);
    } catch (err) {
      onNoticeRef.current?.(err instanceof Error ? err.message : 'Unable to answer call.');
      await updateCallStatus(incoming.callId, 'declined');
      setPhase('idle');
      return;
    }

    activeCallIdRef.current = incoming.callId;
    localStreamRef.current = stream;
    setLocalStream(stream);
    setIsMuted(false);
    setIsCameraOff(false);
    setIsSpeakerOn(true);
    setConnectionState('new');
    setActiveCall({
      callId: incoming.callId,
      peerUid: incoming.callerUid,
      peerName: incoming.callerName || 'NR User',
      peerNrId: incoming.callerNrId || '',
      type: incoming.type,
      direction: 'incoming',
    });
    setPhase('active');

    const pc = createPeerConnection({
      onIceCandidate: (candidate) => {
        void addIceCandidateDoc(incoming.callId, 'callee', candidate);
      },
      onRemoteStream: (streamRemote) => {
        remoteStreamRef.current = streamRemote;
        setRemoteStream(streamRemote);
      },
      onConnectionStateChange: (state) => {
        setConnectionState(state);
        if (state === 'failed' || state === 'closed') {
          onNoticeRef.current?.('Call ended.');
          cleanupResources(true);
          void updateCallStatus(incoming.callId, 'ended');
        }
      },
    });
    pcRef.current = pc;
    stream.getTracks().forEach((track) => pc.addTrack(track, stream));

    try {
      await pc.setRemoteDescription(new RTCSessionDescription(incoming.offer));
      await flushPendingCandidates(pc);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await writeCallAnswer(incoming.callId, answer);
      startDurationTimer();
    } catch {
      onNoticeRef.current?.('Could not answer call.');
      cleanupResources(true);
      await updateCallStatus(incoming.callId, 'ended');
      return;
    }

    // Watch call status for remote hang-up
    callUnsubRef.current = listenToCallDoc(incoming.callId, (docData) => {
      if (!docData || docData.status === 'ended' || docData.status === 'declined') {
        cleanupResources(true);
      }
    });

    // Listen for caller ICE candidates
    iceUnsubRef.current = listenToIceCandidates(incoming.callId, 'caller', async (cand) => {
      const currentPc = pcRef.current;
      if (!currentPc) return;
      if (currentPc.remoteDescription) {
        try {
          await currentPc.addIceCandidate(new RTCIceCandidate(cand));
        } catch {
          // Ignore stale candidates
        }
      } else {
        pendingCandidatesRef.current.push(cand);
      }
    });
  }, [incomingCall, cleanupResources, flushPendingCandidates, startDurationTimer]);

  const toggleMute = useCallback(() => {
    const stream = localStreamRef.current;
    if (!stream) return;
    setIsMuted((prev) => {
      const next = !prev;
      stream.getAudioTracks().forEach((track) => {
        track.enabled = !next;
      });
      return next;
    });
  }, []);

  const toggleCamera = useCallback(() => {
    const stream = localStreamRef.current;
    if (!stream) return;
    setIsCameraOff((prev) => {
      const next = !prev;
      stream.getVideoTracks().forEach((track) => {
        track.enabled = !next;
      });
      return next;
    });
  }, []);

  const toggleSpeaker = useCallback(() => {
    setIsSpeakerOn((prev) => !prev);
  }, []);

  const retryRingtone = useCallback(() => {
    const pending = incomingCall;
    void resumeAudioContext().then((running) => {
      if (phaseRef.current !== 'incoming' || !pending) return;
      if (running) {
        setRingBlocked(false);
        void startIncomingRingtone(pending.callId, (blocked) => {
          setRingBlocked(blocked);
        });
      } else {
        setRingBlocked(true);
      }
    });
  }, [incomingCall]);

  // Keep incoming call ringtone synced if user unlocks audio via any tap/key anywhere in app
  useEffect(() => {
    if (phase !== 'incoming' || !incomingCall || incomingCall.status !== 'ringing') {
      return undefined;
    }
    return subscribeAudioUnlock((unlocked) => {
      if (
        unlocked &&
        phaseRef.current === 'incoming' &&
        incomingCall.calleeUid === currentUid &&
        incomingCall.status === 'ringing'
      ) {
        setRingBlocked(false);
        void startIncomingRingtone(incomingCall.callId, (blocked) => {
          setRingBlocked(blocked);
        });
      }
    });
  }, [phase, incomingCall, currentUid]);

  // Sync activeCallStatus to the singleton audio debug state
  useEffect(() => {
    if (phase === 'idle') {
      setAudioDebugCallStatus('idle');
    } else if (phase === 'outgoing') {
      setAudioDebugCallStatus(outgoingStatus ? `outgoing-${outgoingStatus}` : 'outgoing-setup');
    } else if (phase === 'incoming') {
      setAudioDebugCallStatus(incomingCall ? `incoming-${incomingCall.status}` : 'incoming');
    } else {
      setAudioDebugCallStatus(connectionState === 'connected' ? 'connected' : `active-${connectionState}`);
    }
  }, [phase, outgoingStatus, incomingCall?.status, connectionState]);

  // Manage distinct outgoing ringback and incoming ringtone strictly by callId & status === 'ringing'
  useEffect(() => {
    if (phase === 'outgoing' && activeCall?.callId && outgoingStatus === 'ringing') {
      setRingBlocked(false);
      void startOutgoingRingback(activeCall.callId);
      return () => {
        stopCallRing(activeCall.callId);
      };
    }

    if (
      phase === 'incoming' &&
      incomingCall &&
      incomingCall.calleeUid === currentUid &&
      incomingCall.status === 'ringing'
    ) {
      const soundOn = isNotificationSoundEnabled();
      if (soundOn && !isAudioUnlocked()) {
        setRingBlocked(true);
      }
      void startIncomingRingtone(incomingCall.callId, (blocked) => {
        setRingBlocked(blocked);
      });
      return () => {
        stopCallRing(incomingCall.callId);
        setRingBlocked(false);
      };
    }

    stopCallRing();
    setRingBlocked(false);
    return undefined;
  }, [phase, activeCall?.callId, outgoingStatus, incomingCall?.callId, incomingCall?.calleeUid, incomingCall?.status, currentUid]);

  // Trigger OS/PWA incoming call notification when app is hidden/backgrounded
  useEffect(() => {
    if (phase !== 'incoming' || !incomingCall || incomingCall.status !== 'ringing') return;
    if (notifiedCallIdsRef.current.has(incomingCall.callId)) return;

    const isAppHidden =
      typeof document !== 'undefined' &&
      (document.hidden || document.visibilityState !== 'visible');

    if (isAppHidden && getNotificationPermission() === 'granted') {
      notifiedCallIdsRef.current.add(incomingCall.callId);
      if (notifiedCallIdsRef.current.size > 100) {
        const firstId = notifiedCallIdsRef.current.values().next().value;
        if (firstId) notifiedCallIdsRef.current.delete(firstId);
      }

      const cleanNr = (incomingCall.callerNrId || '').replace(/\D/g, '');
      const callerLabel = isValidTenDigitNumber(cleanNr)
        ? formatNrNumber(cleanNr)
        : incomingCall.callerName || 'NR User';
      const body =
        incomingCall.type === 'video' ? 'Incoming Video Call' : 'Incoming Voice Call';

      try {
        showCallNotification(callerLabel, body, incomingCall.callId);
      } catch {
        // Ignore OS notification errors
      }
    }
  }, [phase, incomingCall]);

  // Listen for incoming calls scoped strictly to calleeUid (no composite index required)
  useEffect(() => {
    const uid = auth.currentUser?.uid;
    if (!uid || uid !== currentUid) return;

    const unsubscribe = listenToIncomingCalls(
      uid,
      (call) => {
        if (!call) {
          setIncomingCall(null);
          if (phaseRef.current === 'incoming') {
            setPhase('idle');
          }
          return;
        }
        if (handledCallIdsRef.current.has(call.callId)) return;
        if (!callsEnabledRef.current) {
          handledCallIdsRef.current.add(call.callId);
          void updateCallStatus(call.callId, 'declined');
          return;
        }
        if (call.type === 'video' && !videoCallsEnabledRef.current) {
          handledCallIdsRef.current.add(call.callId);
          void updateCallStatus(call.callId, 'declined');
          return;
        }
        if (phaseRef.current !== 'idle' && phaseRef.current !== 'incoming') {
          return;
        }
        setIncomingCall(call);
        setPhase('incoming');
      },
      () => {
        // Silently ignore calls listener errors (e.g., before updated firestore.rules are published)
      }
    );

    return () => {
      unsubscribe();
    };
  }, [currentUid]);

  // Immediately end/decline active, outgoing, or incoming calls if Admin disables calling mid-call
  useEffect(() => {
    if (!callsEnabled) {
      if (activeCallIdRef.current) {
        onNoticeRef.current?.(CALLS_DISABLED_MESSAGE);
        void endCall();
      } else if (incomingCall) {
        const pendingId = incomingCall.callId;
        stopCallRing(pendingId);
        setRingBlocked(false);
        handledCallIdsRef.current.add(pendingId);
        setIncomingCall(null);
        if (phaseRef.current === 'incoming') {
          setPhase('idle');
        }
        onNoticeRef.current?.(CALLS_DISABLED_MESSAGE);
        void updateCallStatus(pendingId, 'declined');
      }
      return;
    }

    if (!videoCallsEnabled) {
      if (activeCall?.type === 'video' && activeCallIdRef.current) {
        onNoticeRef.current?.(VIDEO_CALLS_DISABLED_MESSAGE);
        void endCall();
      } else if (incomingCall?.type === 'video') {
        const pendingId = incomingCall.callId;
        stopCallRing(pendingId);
        setRingBlocked(false);
        handledCallIdsRef.current.add(pendingId);
        setIncomingCall(null);
        if (phaseRef.current === 'incoming') {
          setPhase('idle');
        }
        onNoticeRef.current?.(VIDEO_CALLS_DISABLED_MESSAGE);
        void updateCallStatus(pendingId, 'declined');
      }
    }
  }, [callsEnabled, videoCallsEnabled, activeCall?.type, incomingCall, endCall]);

  // Guaranteed cleanup of media tracks, PeerConnection, timers, and listeners on unmount/unload
  useEffect(() => {
    const handleBeforeUnload = () => {
      const callId = activeCallIdRef.current;
      cleanupResources(false);
      if (callId) {
        void updateCallStatus(callId, 'ended');
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      cleanupResources(false);
    };
  }, [cleanupResources]);

  return {
    phase,
    activeCall,
    incomingCall,
    localStream,
    remoteStream,
    isMuted,
    isCameraOff,
    isSpeakerOn,
    ringBlocked,
    callDurationSec,
    connectionState,
    startCall,
    acceptIncomingCall,
    declineIncomingCall,
    endCall,
    toggleMute,
    toggleCamera,
    toggleSpeaker,
    retryRingtone,
  };
}
