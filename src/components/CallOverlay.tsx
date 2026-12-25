import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BellRing,
  Bluetooth,
  Check,
  ChevronDown,
  Headphones,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  Smartphone,
  Speaker,
  Video,
  VideoOff,
  Volume1,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { formatNrNumber, getAvatarTone, getInitials } from '../lib/formatters';
import type { CallDocument } from '../lib/webrtcSignaling';
import type { ActiveCallSession, CallPhase } from '../hooks/useWebRTCCall';
import { AudioDebugStrip } from './AudioDebugStrip';

type SinkableMediaElement = HTMLMediaElement & {
  setSinkId?: (sinkId: string) => Promise<void>;
};

type OutputKind = 'bluetooth' | 'speaker' | 'earpiece' | 'default' | 'other';

interface AudioOutputOption {
  deviceId: string;
  label: string;
  kind: OutputKind;
}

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

const UNSUPPORTED_SINK_HINT =
  "Use your phone's Bluetooth / Volume menu to switch audio output.";

function formatCallDuration(totalSec: number): string {
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function classifyOutputDevice(label: string, deviceId: string): OutputKind {
  const lower = label.toLowerCase();
  if (
    /bluetooth|airpods|buds|headset|headphone|wireless|hands-free|handsfree|a2dp|earbuds|wh-|wf-/i.test(
      lower
    )
  ) {
    return 'bluetooth';
  }
  if (/speaker|loudspeaker/i.test(lower)) {
    return 'speaker';
  }
  if (/earpiece|handset|receiver/i.test(lower)) {
    return 'earpiece';
  }
  if (deviceId === 'default' || /^default\b/i.test(lower)) {
    return 'default';
  }
  return 'other';
}

function OutputKindIcon({ kind, className }: { kind: OutputKind; className?: string }) {
  switch (kind) {
    case 'bluetooth':
      return <Bluetooth className={className} />;
    case 'speaker':
      return <Speaker className={className} />;
    case 'earpiece':
      return <Smartphone className={className} />;
    case 'default':
      return <Headphones className={className} />;
    default:
      return <Volume2 className={className} />;
  }
}

function detectSetSinkIdSupport(): boolean {
  try {
    return (
      typeof HTMLMediaElement !== 'undefined' &&
      'setSinkId' in HTMLMediaElement.prototype &&
      typeof (HTMLMediaElement.prototype as SinkableMediaElement).setSinkId === 'function'
    );
  } catch {
    return false;
  }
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
  const rawKeepaliveAudioRef = useRef<HTMLAudioElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const outputMenuRef = useRef<HTMLDivElement | null>(null);

  // Dedicated call-scoped Web Audio GainNode graph (closed on End/Decline/unmount)
  const callAudioCtxRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const destNodeRef = useRef<MediaStreamAudioDestinationNode | null>(null);
  const usingGainGraphRef = useRef(false);

  const [volume, setVolume] = useState<number>(100);
  const [prevNonZeroVolume, setPrevNonZeroVolume] = useState<number>(100);
  const [outputDevices, setOutputDevices] = useState<AudioOutputOption[]>([]);
  const [selectedSinkId, setSelectedSinkId] = useState<string>('default');
  const [showOutputMenu, setShowOutputMenu] = useState(false);
  const [supportsSinkId] = useState<boolean>(() => detectSetSinkIdSupport());
  const [outputHint, setOutputHint] = useState<string | null>(null);

  const volumeRef = useRef<number>(volume);
  const selectedSinkIdRef = useRef<string>(selectedSinkId);
  const onNoticeRef = useRef(onNotice);
  volumeRef.current = volume;
  selectedSinkIdRef.current = selectedSinkId;
  onNoticeRef.current = onNotice;

  const isCallInProgress =
    Boolean(activeCall) && (phase === 'outgoing' || phase === 'active');

  const cleanupCallAudioGraph = useCallback(() => {
    usingGainGraphRef.current = false;
    try {
      sourceNodeRef.current?.disconnect();
    } catch {
      // Ignore disconnect errors
    }
    try {
      gainNodeRef.current?.disconnect();
    } catch {
      // Ignore disconnect errors
    }
    try {
      destNodeRef.current?.disconnect();
    } catch {
      // Ignore disconnect errors
    }
    sourceNodeRef.current = null;
    gainNodeRef.current = null;
    destNodeRef.current = null;

    if (callAudioCtxRef.current) {
      const ctx = callAudioCtxRef.current;
      callAudioCtxRef.current = null;
      ctx.close().catch(() => {
        // Ignore close errors
      });
    }

    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = null;
    }
    if (rawKeepaliveAudioRef.current) {
      rawKeepaliveAudioRef.current.srcObject = null;
    }
  }, []);

  const applySinkIdToElement = useCallback(
    async (sinkId: string, showHintOnFailure: boolean): Promise<boolean> => {
      const el = remoteAudioRef.current;
      if (!el) return false;
      el.muted = false;

      if (!('setSinkId' in el) || typeof (el as SinkableMediaElement).setSinkId !== 'function') {
        if (showHintOnFailure) {
          setOutputHint(UNSUPPORTED_SINK_HINT);
        }
        return false;
      }

      try {
        await (el as SinkableMediaElement).setSinkId!(sinkId);
        setOutputHint(null);
        return true;
      } catch {
        if (showHintOnFailure) {
          setOutputHint(UNSUPPORTED_SINK_HINT);
          onNoticeRef.current?.(UNSUPPORTED_SINK_HINT);
        }
        return false;
      }
    },
    []
  );

  // Enumerate audiooutput devices (Bluetooth, Speaker, Earpiece, Default) after permission is granted
  const refreshOutputDevices = useCallback(async (): Promise<AudioOutputOption[]> => {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.enumerateDevices !== 'function'
    ) {
      setOutputDevices([]);
      return [];
    }

    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const seen = new Set<string>();
      const outputs: AudioOutputOption[] = [];

      all.forEach((d) => {
        if (d.kind !== 'audiooutput' || !d.deviceId || seen.has(d.deviceId)) return;
        seen.add(d.deviceId);
        const fallbackLabel =
          d.deviceId === 'default'
            ? 'Default Output'
            : `Audio Output ${outputs.length + 1}`;
        const label = (d.label || fallbackLabel).trim();
        outputs.push({
          deviceId: d.deviceId,
          label,
          kind: classifyOutputDevice(label, d.deviceId),
        });
      });

      setOutputDevices(outputs);

      // If currently selected Bluetooth headset disconnected mid-call, fall back cleanly to default
      const currentSink = selectedSinkIdRef.current;
      if (
        outputs.length > 0 &&
        currentSink !== 'default' &&
        !outputs.some((o) => o.deviceId === currentSink)
      ) {
        const fallback = outputs.find((o) => o.deviceId === 'default') || outputs[0];
        setSelectedSinkId(fallback.deviceId);
        void applySinkIdToElement(fallback.deviceId, false);
      }

      return outputs;
    } catch {
      // Ignore enumerateDevices errors gracefully
      return [];
    }
  }, [applySinkIdToElement]);

  // Listen to devicechange so connecting/disconnecting Bluetooth mid-call updates the picker live
  useEffect(() => {
    if (!isCallInProgress) {
      setShowOutputMenu(false);
      setOutputHint(null);
      return undefined;
    }

    void refreshOutputDevices();

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.addEventListener !== 'function'
    ) {
      return undefined;
    }

    const handleDeviceChange = () => {
      void refreshOutputDevices();
    };
    navigator.mediaDevices.addEventListener('devicechange', handleDeviceChange);
    return () => {
      navigator.mediaDevices.removeEventListener('devicechange', handleDeviceChange);
    };
  }, [isCallInProgress, localStream, refreshOutputDevices]);

  // Show inline hint right away when setSinkId isn't supported on the user's browser
  useEffect(() => {
    if (isCallInProgress && !supportsSinkId) {
      setOutputHint(UNSUPPORTED_SINK_HINT);
    }
  }, [isCallInProgress, supportsSinkId]);

  // Close Output picker popover on outside tap
  useEffect(() => {
    if (!showOutputMenu) return undefined;
    const handlePointerDown = (e: PointerEvent) => {
      if (outputMenuRef.current && !outputMenuRef.current.contains(e.target as Node)) {
        setShowOutputMenu(false);
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    return () => window.removeEventListener('pointerdown', handlePointerDown);
  }, [showOutputMenu]);

  // Route remote WebRTC audio stream through Web Audio GainNode -> MediaStreamDestination -> <audio>
  // so BOTH software volume (0%–100% on mobile) AND setSinkId (Bluetooth/Speaker) work with zero echo.
  useEffect(() => {
    if (!isCallInProgress || !remoteStream) {
      cleanupCallAudioGraph();
      return undefined;
    }

    const outputAudioEl = remoteAudioRef.current;
    const keepaliveEl = rawKeepaliveAudioRef.current;
    if (!outputAudioEl) return undefined;

    // Keep raw stream decoding silently in Chrome when routing via Web Audio
    if (keepaliveEl) {
      keepaliveEl.srcObject = remoteStream;
      keepaliveEl.muted = true;
      keepaliveEl.play().catch(() => {});
    }

    const hasAudioTrack = remoteStream.getAudioTracks().length > 0;

    if (hasAudioTrack) {
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

        if (AudioCtx) {
          cleanupCallAudioGraph();
          // Re-attach keepalive after cleanup cleared it
          if (keepaliveEl) {
            keepaliveEl.srcObject = remoteStream;
            keepaliveEl.muted = true;
            keepaliveEl.play().catch(() => {});
          }

          const ctx = new AudioCtx();
          const source = ctx.createMediaStreamSource(remoteStream);
          const gainNode = ctx.createGain();
          const dest = ctx.createMediaStreamDestination();

          gainNode.gain.value = Math.max(0, Math.min(1, volumeRef.current / 100));
          source.connect(gainNode);
          gainNode.connect(dest);

          callAudioCtxRef.current = ctx;
          sourceNodeRef.current = source;
          gainNodeRef.current = gainNode;
          destNodeRef.current = dest;
          usingGainGraphRef.current = true;

          outputAudioEl.srcObject = dest.stream;
          outputAudioEl.muted = false;
          try {
            outputAudioEl.volume = 1.0;
          } catch {
            // Ignore read-only volume (iOS)
          }

          if (ctx.state === 'suspended') {
            ctx.resume().catch(() => {});
          }
          outputAudioEl.play().catch(() => {});

          if (selectedSinkIdRef.current && selectedSinkIdRef.current !== 'default') {
            void applySinkIdToElement(selectedSinkIdRef.current, false);
          }

          return () => {
            cleanupCallAudioGraph();
          };
        }
      } catch {
        // Fall through to direct <audio> element playback fallback
      }
    }

    // Safe fallback if Web Audio GainNode routing is unsupported
    usingGainGraphRef.current = false;
    outputAudioEl.srcObject = remoteStream;
    outputAudioEl.muted = false;
    try {
      outputAudioEl.volume = Math.max(0, Math.min(1, volumeRef.current / 100));
    } catch {
      // Ignore read-only volume on iOS
    }
    outputAudioEl.play().catch(() => {});

    if (selectedSinkIdRef.current && selectedSinkIdRef.current !== 'default') {
      void applySinkIdToElement(selectedSinkIdRef.current, false);
    }

    return () => {
      cleanupCallAudioGraph();
    };
  }, [isCallInProgress, remoteStream, activeCall?.type, applySinkIdToElement, cleanupCallAudioGraph]);

  // Attach remote video MUTED so video uses the exact same GainNode + setSinkId audio element
  useEffect(() => {
    const el = remoteVideoRef.current;
    if (!el) return;
    el.srcObject = remoteStream || null;
    el.muted = true;
    if (remoteStream) {
      el.play().catch(() => {});
    }
    return () => {
      el.srcObject = null;
    };
  }, [remoteStream, activeCall?.type]);

  // Attach local PiP camera preview (always muted)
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

  // Guarantee AudioContext closes on unmount
  useEffect(() => {
    return () => {
      cleanupCallAudioGraph();
    };
  }, [cleanupCallAudioGraph]);

  const handleVolumeChange = useCallback((nextVal: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(nextVal)));
    setVolume(clamped);
    if (clamped > 0) setPrevNonZeroVolume(clamped);

    const linear = clamped / 100;
    const ctx = callAudioCtxRef.current;
    const gainNode = gainNodeRef.current;
    if (usingGainGraphRef.current && ctx && gainNode) {
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      try {
        gainNode.gain.setTargetAtTime(linear, ctx.currentTime, 0.015);
      } catch {
        gainNode.gain.value = linear;
      }
    }

    const audioEl = remoteAudioRef.current;
    if (audioEl && !usingGainGraphRef.current) {
      audioEl.muted = clamped === 0;
      try {
        audioEl.volume = linear;
      } catch {
        // Ignore read-only element volume on iOS Safari
      }
    }
  }, []);

  const handleToggleVolumeMute = useCallback(() => {
    if (volume > 0) {
      handleVolumeChange(0);
    } else {
      handleVolumeChange(prevNonZeroVolume > 0 ? prevNonZeroVolume : 100);
    }
  }, [volume, prevNonZeroVolume, handleVolumeChange]);

  const handleSelectOutputDevice = useCallback(
    async (device: AudioOutputOption) => {
      setSelectedSinkId(device.deviceId);
      setShowOutputMenu(false);

      // Keep Speaker/Hands-Free button state strictly honest with selected device
      if (device.kind === 'speaker' && !isSpeakerOn) {
        onToggleSpeaker();
      } else if ((device.kind === 'earpiece' || device.kind === 'default') && isSpeakerOn) {
        onToggleSpeaker();
      }

      const applied = await applySinkIdToElement(device.deviceId, true);
      if (applied) {
        onNoticeRef.current?.(`Audio output: ${device.label}`);
      }
    },
    [applySinkIdToElement, isSpeakerOn, onToggleSpeaker]
  );

  // Honest Hands-Free / Speaker toggle: always updates state & switches audiooutput sink when supported
  const handleSpeakerToggle = useCallback(async () => {
    const nextSpeakerOn = !isSpeakerOn;
    onToggleSpeaker();

    if (!supportsSinkId) {
      setOutputHint(UNSUPPORTED_SINK_HINT);
      return;
    }

    let devices = outputDevices;
    if (devices.length <= 1) {
      devices = await refreshOutputDevices();
    }
    if (devices.length <= 1) {
      setOutputHint(UNSUPPORTED_SINK_HINT);
      return;
    }

    const speakerTarget =
      devices.find((d) => d.kind === 'speaker') ||
      devices.find((d) => d.kind === 'bluetooth') ||
      devices.find((d) => d.deviceId !== 'default') ||
      devices[0];

    const standardTarget =
      devices.find((d) => d.kind === 'earpiece') ||
      devices.find((d) => d.deviceId === 'default') ||
      devices.find((d) => d.deviceId !== speakerTarget.deviceId) ||
      devices[0];

    const target = nextSpeakerOn ? speakerTarget : standardTarget;
    if (target) {
      setSelectedSinkId(target.deviceId);
      const ok = await applySinkIdToElement(target.deviceId, true);
      if (ok) {
        onNoticeRef.current?.(`Audio output: ${target.label}`);
      }
    }
  }, [applySinkIdToElement, isSpeakerOn, onToggleSpeaker, outputDevices, refreshOutputDevices, supportsSinkId]);

  const handleEndClick = useCallback(() => {
    cleanupCallAudioGraph();
    onEnd();
  }, [cleanupCallAudioGraph, onEnd]);

  const handleDeclineClick = useCallback(() => {
    cleanupCallAudioGraph();
    onDecline();
  }, [cleanupCallAudioGraph, onDecline]);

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
              onClick={handleDeclineClick}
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

  const selectedOutputOption = outputDevices.find((d) => d.deviceId === selectedSinkId) || null;
  const activeOutputLabel = selectedOutputOption
    ? selectedOutputOption.kind === 'bluetooth'
      ? 'Bluetooth'
      : selectedOutputOption.kind === 'speaker'
      ? 'Speaker'
      : selectedOutputOption.kind === 'earpiece'
      ? 'Earpiece'
      : 'Default'
    : 'Output';

  const volumeIcon =
    volume === 0 ? (
      <VolumeX className="h-3.5 w-3.5 text-amber-300" />
    ) : volume < 60 ? (
      <Volume1 className="h-3.5 w-3.5 text-emerald-300" />
    ) : (
      <Volume2 className="h-3.5 w-3.5 text-emerald-300" />
    );

  const renderAudioOutputPicker = (placement: 'up' | 'down') => (
    <div ref={outputMenuRef} className="relative">
      <button
        type="button"
        onClick={() => {
          void refreshOutputDevices();
          setShowOutputMenu((prev) => !prev);
        }}
        aria-haspopup="listbox"
        aria-expanded={showOutputMenu}
        aria-label="Select audio output device"
        className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-slate-800/90 px-2.5 py-1.5 text-[11px] font-medium text-slate-100 hover:bg-slate-700 transition-colors whitespace-nowrap"
      >
        <OutputKindIcon
          kind={selectedOutputOption?.kind || 'default'}
          className="h-3.5 w-3.5 text-emerald-300 shrink-0"
        />
        <span className="max-w-[78px] truncate">{activeOutputLabel}</span>
        <ChevronDown className="h-3 w-3 text-slate-400 shrink-0" />
      </button>

      {showOutputMenu && (
        <div
          role="listbox"
          aria-label="Audio output devices"
          className={`absolute right-0 w-60 rounded-xl border border-white/15 bg-slate-900/98 p-1.5 shadow-2xl backdrop-blur-md z-[80] ${
            placement === 'up' ? 'bottom-full mb-2' : 'top-full mt-2'
          }`}
        >
          <p className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
            Audio Output
          </p>
          {!supportsSinkId ? (
            <p className="px-2.5 py-2 text-[11px] leading-relaxed text-amber-200">
              {UNSUPPORTED_SINK_HINT}
            </p>
          ) : outputDevices.length === 0 ? (
            <p className="px-2.5 py-2 text-[11px] text-slate-300">
              No audio output devices found. Connect Bluetooth or use device volume settings.
            </p>
          ) : (
            <div className="max-h-48 overflow-y-auto space-y-0.5">
              {outputDevices.map((device) => {
                const isSelected = device.deviceId === selectedSinkId;
                return (
                  <button
                    key={device.deviceId}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => void handleSelectOutputDevice(device)}
                    className={`w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                      isSelected
                        ? 'bg-emerald-600/25 text-emerald-200'
                        : 'text-slate-200 hover:bg-white/10'
                    }`}
                  >
                    <OutputKindIcon
                      kind={device.kind}
                      className={`h-3.5 w-3.5 shrink-0 ${
                        device.kind === 'bluetooth' ? 'text-sky-400' : 'text-slate-300'
                      }`}
                    />
                    <span className="flex-1 min-w-0 truncate">{device.label}</span>
                    {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );

  const volumeSliderControl = (
    <div className="flex items-center gap-2 flex-1 min-w-0">
      <button
        type="button"
        onClick={handleToggleVolumeMute}
        aria-label={volume === 0 ? 'Restore call volume' : 'Silence call volume'}
        title={volume === 0 ? 'Unmute call audio' : 'Mute call audio'}
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-white/10 transition-colors"
      >
        {volumeIcon}
      </button>
      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={volume}
        onChange={(e) => handleVolumeChange(Number(e.target.value))}
        aria-label="Call volume"
        className="h-1.5 flex-1 min-w-0 cursor-pointer accent-emerald-500 rounded-lg bg-slate-700"
      />
      <span className="w-8 text-right font-mono text-[10px] text-slate-300 tabular-nums shrink-0">
        {volume}%
      </span>
    </div>
  );

  // Full responsive video call overlay
  if (activeCall.type === 'video') {
    return (
      <div
        role="dialog"
        aria-label="Active video call"
        className="fixed inset-0 z-[70] bg-slate-950/95 text-white flex flex-col overflow-hidden"
      >
        {/* Dedicated GainNode-routed audio output element + silent keepalive decoder */}
        <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />
        <audio ref={rawKeepaliveAudioRef} autoPlay playsInline muted className="hidden" />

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
            muted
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

        <div className="px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-slate-900/90 shrink-0 w-full space-y-2.5">
          <div className="max-w-md mx-auto flex items-center gap-3">
            {volumeSliderControl}
            {renderAudioOutputPicker('up')}
          </div>

          {outputHint && (
            <p className="max-w-md mx-auto text-center text-[10px] text-amber-200/90">
              {outputHint}
            </p>
          )}

          <div className="flex items-center justify-center gap-3">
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
                isCameraOff
                  ? 'bg-amber-500 text-slate-950'
                  : 'bg-slate-800 text-white hover:bg-slate-700'
              }`}
            >
              {isCameraOff ? <VideoOff className="h-5 w-5" /> : <Video className="h-5 w-5" />}
            </button>
            <button
              type="button"
              onClick={() => void handleSpeakerToggle()}
              aria-label={
                isSpeakerOn ? 'Switch off speaker / hands-free' : 'Turn on speaker / hands-free'
              }
              aria-pressed={isSpeakerOn}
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
              onClick={handleEndClick}
              aria-label="End call"
              title="End call"
              className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-rose-600 text-white hover:bg-rose-700 transition-colors"
            >
              <PhoneOff className="h-5 w-5" />
            </button>
          </div>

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
      <audio ref={rawKeepaliveAudioRef} autoPlay playsInline muted className="hidden" />

      <div className="rounded-2xl border border-emerald-500/30 bg-slate-900/95 text-white backdrop-blur-md px-3.5 py-2.5 shadow-2xl space-y-2.5">
        <div className="flex items-center justify-between gap-2.5">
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
              onClick={() => void handleSpeakerToggle()}
              aria-label={
                isSpeakerOn ? 'Switch off speaker / hands-free' : 'Turn on speaker / hands-free'
              }
              aria-pressed={isSpeakerOn}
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
              onClick={handleEndClick}
              aria-label="End call"
              title="End call"
              className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-rose-600 text-white hover:bg-rose-700 transition-colors"
            >
              <PhoneOff className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Volume Slider (0%-100%) + Bluetooth/Speaker/Default Audio Output Picker */}
        <div className="pt-2 border-t border-white/10 flex items-center gap-2.5">
          {volumeSliderControl}
          {renderAudioOutputPicker('down')}
        </div>

        {outputHint && (
          <p className="text-[10px] leading-snug text-amber-200/90">{outputHint}</p>
        )}
      </div>

      <div className="mt-1.5">
        <AudioDebugStrip darkSurface />
      </div>
    </div>
  );
};


