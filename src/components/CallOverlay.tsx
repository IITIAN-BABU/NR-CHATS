import React, { useCallback, useEffect, useRef } from 'react';
import {
  BellRing,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  Video,
  VideoOff,
  Volume1,
  Volume2,
} from 'lucide-react';
import { formatNrNumber, getAvatarTone, getInitials } from '../lib/formatters';
import type { CallDocument } from '../lib/webrtcSignaling';
import type { ActiveCallSession, CallPhase } from '../hooks/useWebRTCCall';
import { AudioDebugStrip } from './AudioDebugStrip';

type SinkableMediaElement = HTMLMediaElement & {
  setSinkId?: (sinkId: string) => Promise<void>;
};

interface CallOverlayProps {
  phase: CallPhase;
  activeCall: ActiveCallSession | null;
  incomingCall: CallDocument | null;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  isMuted: boolean;
  isCameraOff: boolean;
  isSpeakerOn: boolean;
  ringBlocked?: boolean;
  callDurationSec: number;
  connectionState: RTCPeerConnectionState;
  onAccept: () => void;
  onDecline: () => void;
  onEnd: () => void;
  onToggleMute: () => void;
  onToggleCamera: () => void;
  onToggleSpeaker: () => void;
  onUnmuteRing?: () => void;
  onNotice?: (message: string) => void;
}

function formatCallDuration(totalSec: number): string {
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const CallOverlay: React.FC<CallOverlayProps> = ({
  phase,
  activeCall,
  incomingCall,
  localStream,
  remoteStream,
  isMuted,
  isCameraOff,
  isSpeakerOn,
  ringBlocked = false,
  callDurationSec,
  connectionState,
  onAccept,
  onDecline,
  onEnd,
  onToggleMute,
  onToggleCamera,
  onToggleSpeaker,
  onUnmuteRing,
  onNotice,
}) => {
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const speakerFallbackNotifiedRef = useRef(false);
  const onNoticeRef = useRef(onNotice);
  onNoticeRef.current = onNotice;

  // Reset one-time audio-routing fallback notice when call ends or changes
  useEffect(() => {
    speakerFallbackNotifiedRef.current = false;
  }, [activeCall?.callId]);

  const notifySpeakerFallbackOnce = useCallback((message: string) => {
    if (speakerFallbackNotifiedRef.current) return;
    speakerFallbackNotifiedRef.current = true;
    onNoticeRef.current?.(message);
  }, []);

  const applyAudioOutputRouting = useCallback(
    async (el: HTMLMediaElement | null, speakerOn: boolean, userTriggered: boolean) => {
      if (!el) return;
      // Never mute the remote peer when toggling Speaker / Hands-Free mode
      el.muted = false;
      try {
        el.volume = speakerOn ? 1.0 : 0.72;
      } catch {
        // Ignore volume assignment errors on platforms with hardware-only volume (e.g. iOS)
      }

      const sinkable = el as SinkableMediaElement;
      if (typeof sinkable.setSinkId !== 'function') {
        if (userTriggered) {
          notifySpeakerFallbackOnce(
            'Speaker switching is controlled by your browser/device audio output.'
          );
        }
        return;
      }

      try {
        if (
          typeof navigator === 'undefined' ||
          !navigator.mediaDevices ||
          typeof navigator.mediaDevices.enumerateDevices !== 'function'
        ) {
          if (userTriggered) {
            notifySpeakerFallbackOnce(
              'Audio output device switching is unavailable on this browser.'
            );
          }
          return;
        }

        const devices = await navigator.mediaDevices.enumerateDevices();
        const outputs = devices.filter((d) => d.kind === 'audiooutput' && d.deviceId);
        if (outputs.length <= 1) {
          if (userTriggered) {
            notifySpeakerFallbackOnce(
              'Only one audio output device detected; use device controls to switch speaker.'
            );
          }
          return;
        }

        const speakerDevice =
          outputs.find((d) => /speaker/i.test(d.label)) ||
          outputs.find((d) => d.deviceId === 'default') ||
          outputs[0];

        const earpieceDevice =
          outputs.find((d) => /earpiece|communications|headset|handset/i.test(d.label)) ||
          outputs.find((d) => d.deviceId !== speakerDevice.deviceId);

        const targetId = speakerOn
          ? speakerDevice.deviceId
          : earpieceDevice?.deviceId || speakerDevice.deviceId;

        if (targetId) {
          await sinkable.setSinkId(targetId);
        }
      } catch {
        if (userTriggered) {
          notifySpeakerFallbackOnce(
            'Browser blocked audio output switching; adjust speaker from your device menu.'
          );
        }
      }
    },
    [notifySpeakerFallbackOnce]
  );

  const handleSpeakerToggle = useCallback(() => {
    const nextSpeakerOn = !isSpeakerOn;
    onToggleSpeaker();
    const targetEl =
      activeCall?.type === 'video' ? remoteVideoRef.current : remoteAudioRef.current;
    void applyAudioOutputRouting(targetEl, nextSpeakerOn, true);
  }, [activeCall?.type, applyAudioOutputRouting, isSpeakerOn, onToggleSpeaker]);

  useEffect(() => {
    const el = remoteAudioRef.current;
    if (!el) return;
    el.srcObject = remoteStream || null;
    el.muted = false;
    void applyAudioOutputRouting(el, isSpeakerOn, false);
    if (remoteStream) {
      el.play().catch(() => {});
    }
    return () => {
      el.srcObject = null;
    };
  }, [remoteStream, isSpeakerOn, applyAudioOutputRouting]);

  useEffect(() => {
    const el = remoteVideoRef.current;
    if (!el) return;
    el.srcObject = remoteStream || null;
    el.muted = false;
    void applyAudioOutputRouting(el, isSpeakerOn, false);
    if (remoteStream) {
      el.play().catch(() => {});
    }
    return () => {
      el.srcObject = null;
    };
  }, [remoteStream, isSpeakerOn, activeCall?.type, applyAudioOutputRouting]);

  useEffect(() => {
    const el = localVideoRef.current;
    if (!el) return;
    el.srcObject = localStream || null;
    if (localStream) {
      el.play().catch(() => {});
    }
    return () => {
      el.srcObject = null;
    };
  }, [localStream, activeCall?.type]);

  // Incoming Call Card
  if (phase === 'incoming' && incomingCall) {
    return (
      <div
        role="dialog"
        aria-label="Incoming call"
        className="fixed top-[max(1rem,env(safe-area-inset-top))] left-1/2 -translate-x-1/2 z-[70] w-full max-w-sm px-3 sm:px-0"
      >
        <div className="rounded-2xl border border-emerald-500/30 bg-slate-900/95 text-white backdrop-blur-md p-4 shadow-2xl">
          <div className="flex items-center gap-3">
            <div
              className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-sm font-bold ring-2 ring-emerald-400/70 animate-pulse ${getAvatarTone(
                incomingCall.callerUid
              )}`}
            >
              {getInitials(incomingCall.callerName)}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-medium text-emerald-400 uppercase tracking-wide flex items-center gap-1">
                {incomingCall.type === 'video' ? (
                  <Video className="h-3.5 w-3.5" />
                ) : (
                  <Phone className="h-3.5 w-3.5" />
                )}
                <span>Incoming {incomingCall.type === 'video' ? 'Video' : 'Voice'} Call</span>
              </p>
              <p className="text-sm font-semibold truncate mt-0.5">
                {incomingCall.callerName || 'NR User'}
              </p>
              {incomingCall.callerNrId && (
                <p className="font-mono text-[11px] text-slate-300 tabular-nums">
                  ID: {formatNrNumber(incomingCall.callerNrId)}
                </p>
              )}
            </div>
          </div>

          {ringBlocked && onUnmuteRing && (
            <button
              type="button"
              onClick={onUnmuteRing}
              className="mt-3 w-full inline-flex items-center justify-center gap-2 rounded-xl border border-amber-300/60 bg-amber-500 px-3.5 py-2.5 text-xs font-bold text-slate-950 shadow-lg shadow-amber-500/20 hover:bg-amber-400 active:scale-[0.99] transition-all animate-pulse"
            >
              <BellRing className="h-4 w-4" />
              <span>Tap to Enable Ringtone</span>
            </button>
          )}

          <div className="mt-3.5 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onDecline}
              className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-rose-700 transition-colors"
            >
              <PhoneOff className="h-4 w-4" />
              <span>Decline</span>
            </button>
            <button
              type="button"
              onClick={onAccept}
              className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors"
            >
              {incomingCall.type === 'video' ? (
                <Video className="h-4 w-4" />
              ) : (
                <Phone className="h-4 w-4" />
              )}
              <span>Accept</span>
            </button>
          </div>
          <div className="mt-2.5">
            <AudioDebugStrip darkSurface />
          </div>
        </div>
      </div>
    );
  }

  if (!activeCall || (phase !== 'outgoing' && phase !== 'active')) {
    return null;
  }

  const statusLabel =
    phase === 'outgoing'
      ? 'Calling...'
      : connectionState === 'connecting'
      ? 'Connecting...'
      : formatCallDuration(callDurationSec);

  // Full responsive video call overlay
  if (activeCall.type === 'video') {
    return (
      <div
        role="dialog"
        aria-label="Active video call"
        className="fixed inset-0 z-[70] bg-slate-950/95 text-white flex flex-col overflow-hidden"
      >
        <div className="px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 flex items-center justify-between gap-3 shrink-0 bg-slate-900/70">
          <div className="min-w-0">
            <p className="text-sm font-semibold truncate">{activeCall.peerName}</p>
            <p className="font-mono text-[11px] text-slate-300 tabular-nums truncate">
              {activeCall.peerNrId ? `ID: ${formatNrNumber(activeCall.peerNrId)} · ` : ''}
              {statusLabel}
            </p>
          </div>
        </div>

        <div className="relative flex-1 min-h-0 flex items-center justify-center bg-slate-950">
          <video
            ref={remoteVideoRef}
            autoPlay
            playsInline
            className={`w-full h-full object-cover ${remoteStream ? 'opacity-100' : 'opacity-0'}`}
          />
          {!remoteStream && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
              <div
                className={`flex h-20 w-20 items-center justify-center rounded-full text-2xl font-bold ${getAvatarTone(
                  activeCall.peerUid
                )}`}
              >
                {getInitials(activeCall.peerName)}
              </div>
              <p className="text-sm font-medium text-slate-300">{statusLabel}</p>
            </div>
          )}

          {/* Local PiP preview */}
          <div className="absolute bottom-4 right-4 w-28 sm:w-36 aspect-[3/4] rounded-2xl overflow-hidden border border-white/20 bg-slate-900 shadow-xl">
            <video
              ref={localVideoRef}
              autoPlay
              playsInline
              muted
              className={`w-full h-full object-cover -scale-x-100 ${
                isCameraOff ? 'opacity-0' : 'opacity-100'
              }`}
            />
            {isCameraOff && (
              <div className="absolute inset-0 flex items-center justify-center text-slate-400">
                <VideoOff className="h-5 w-5" />
              </div>
            )}
          </div>
        </div>

        <div className="px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] bg-slate-900/90 flex items-center justify-center gap-3 shrink-0">
          <button
            type="button"
            onClick={onToggleMute}
            aria-label={isMuted ? 'Unmute microphone' : 'Mute microphone'}
            title={isMuted ? 'Unmute' : 'Mute'}
            className={`inline-flex h-12 w-12 items-center justify-center rounded-full transition-colors ${
              isMuted ? 'bg-amber-500 text-slate-950' : 'bg-slate-800 text-white hover:bg-slate-700'
            }`}
          >
            {isMuted ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
          </button>
          <button
            type="button"
            onClick={onToggleCamera}
            aria-label={isCameraOff ? 'Turn camera on' : 'Turn camera off'}
            title={isCameraOff ? 'Camera on' : 'Camera off'}
            className={`inline-flex h-12 w-12 items-center justify-center rounded-full transition-colors ${
              isCameraOff ? 'bg-amber-500 text-slate-950' : 'bg-slate-800 text-white hover:bg-slate-700'
            }`}
          >
            {isCameraOff ? <VideoOff className="h-5 w-5" /> : <Video className="h-5 w-5" />}
          </button>
          <button
            type="button"
            onClick={handleSpeakerToggle}
            aria-label={isSpeakerOn ? 'Switch off speaker / hands-free' : 'Turn on speaker / hands-free'}
            title={isSpeakerOn ? 'Hands-Free / Speaker On' : 'Standard Output'}
            className={`inline-flex h-12 w-12 items-center justify-center rounded-full transition-colors ${
              isSpeakerOn
                ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
            }`}
          >
            {isSpeakerOn ? <Volume2 className="h-5 w-5" /> : <Volume1 className="h-5 w-5" />}
          </button>
          <button
            type="button"
            onClick={onEnd}
            aria-label="End call"
            title="End call"
            className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-rose-600 text-white hover:bg-rose-700 transition-colors"
          >
            <PhoneOff className="h-5 w-5" />
          </button>
        </div>
        <div className="px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-slate-900/90 shrink-0 w-full">
          <div className="max-w-md mx-auto">
            <AudioDebugStrip darkSurface />
          </div>
        </div>
      </div>
    );
  }

  // Compact active / outgoing voice call bar
  return (
    <div
      role="status"
      aria-label="Active voice call"
      className="fixed top-[max(0.75rem,env(safe-area-inset-top))] left-1/2 -translate-x-1/2 z-[70] w-full max-w-md px-3 sm:px-0"
    >
      <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />
      <div className="rounded-2xl border border-emerald-500/30 bg-slate-900/95 text-white backdrop-blur-md px-3.5 py-2.5 shadow-2xl flex items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-bold ${getAvatarTone(
              activeCall.peerUid
            )}`}
          >
            {getInitials(activeCall.peerName)}
          </div>
          <div className="min-w-0">
            <p className="text-xs font-semibold truncate">{activeCall.peerName}</p>
            <p className="font-mono text-[10px] text-emerald-400 tabular-nums truncate">
              {activeCall.peerNrId ? `${formatNrNumber(activeCall.peerNrId)} · ` : ''}
              {statusLabel}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onToggleMute}
            aria-label={isMuted ? 'Unmute microphone' : 'Mute microphone'}
            title={isMuted ? 'Unmute' : 'Mute'}
            className={`inline-flex h-8 w-8 items-center justify-center rounded-full transition-colors ${
              isMuted ? 'bg-amber-500 text-slate-950' : 'bg-slate-800 text-white hover:bg-slate-700'
            }`}
          >
            {isMuted ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={handleSpeakerToggle}
            aria-label={isSpeakerOn ? 'Switch off speaker / hands-free' : 'Turn on speaker / hands-free'}
            title={isSpeakerOn ? 'Hands-Free / Speaker On' : 'Standard Output'}
            className={`inline-flex h-8 w-8 items-center justify-center rounded-full transition-colors ${
              isSpeakerOn
                ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
            }`}
          >
            {isSpeakerOn ? <Volume2 className="h-3.5 w-3.5" /> : <Volume1 className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={onEnd}
            aria-label="End call"
            title="End call"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-rose-600 text-white hover:bg-rose-700 transition-colors"
          >
            <PhoneOff className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      <div className="mt-1.5">
        <AudioDebugStrip darkSurface />
      </div>
    </div>
  );
};

