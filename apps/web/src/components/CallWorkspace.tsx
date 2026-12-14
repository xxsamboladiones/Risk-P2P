import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type FormEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
  Layers,
  Activity,
  AppWindow,
  Copy,
  Gamepad2,
  Hash,
  Maximize2,
  Minimize2,
  Maximize,
  MessageCircle,
  Mic,
  MicOff,
  Minus,
  Monitor,
  MonitorUp,
  PanelLeft,
  PhoneOff,
  Plus,
  Settings2,
  Sparkles,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import type { ChatMessage } from "../application/contracts";
import { useRiskApplication } from "../application/ApplicationContext";
import type { CallController, CallDiagnostics } from "../call";
import type {
  ChatAttachmentProgress,
  ChatAttachmentRecord,
  ChatConnectionStatus,
  ChatController,
} from "../chat";
import { loadLocalGroups } from "../services/offline/social-storage";
import { incompatiblePeerMessage } from "../services/protocol-compatibility";
import { observeVoiceActivity } from "../services/audio/voice-activity";
import { createRemoteAudioPlayback, type RemoteAudioPlayback } from "../services/audio/remote-playback";
import { networkPreferenceLabel } from "../services/network/settings";
import {
  isScreenQuality,
  SCREEN_QUALITY_PROFILES as QUALITY_PROFILES,
  type ScreenQuality,
} from "../services/rtc/screen-quality";
import { useCallStore, type Participant } from "../store";
import { filterScreenSources, screenSourceKind } from "./screen-source-selection";
import { ConversationTimeline } from "./ConversationTimeline";
import { responsiveCallGrid } from "./call-layout";
import { InCallAudioSettings } from "./InCallAudioSettings";
import { MessageComposer } from "./MessageComposer";
import { ProfileAvatar } from "./ProfileAvatar";
import { mergeMessageHistory } from "../services/chat/message-history";
import "./call-workspace.css";
import { GameHostControls, GameTileControls } from "./GameModeControls";
import { IndependentStreamWindows } from "./IndependentStreamWindows";
import type { GameModeController } from "../call/game/GameModeController";
import { observeFullscreenOverlays } from "./fullscreen-overlays";
import {
  clampPipPosition,
  clampPipWidthPct,
  computeDraggedPipPosition,
  computeResizedPipWidthPct,
  DEFAULT_PIP_POSITION,
  DEFAULT_PIP_WIDTH_PCT,
  MAX_PIP_WIDTH_PCT,
  MIN_PIP_WIDTH_PCT,
  PIP_WIDTH_STEP,
  pipResizeHandleCorner,
  type PipPosition,
} from "./pip-layout";
import {
  applySnap,
  clampRestoredLayout,
  computeSideBySideLayout,
  deserializeWindowPrefs,
  detectSnapZone,
  serializeWindowPrefs,
  toggleWindowMode,
  type SideBySideArrangement,
  type TileWindowState,
} from "./tile-window-layout";

type ViewMode = "call" | "chat";

const SCREEN_QUALITY_KEY = "risk.screenShareQuality";
const SCREEN_AUDIO_KEY = "risk.screenShareAudio";
const PIP_WIDTH_KEY = "risk.pipWidthPct";
const PIP_POSITION_KEY = "risk.pipPosition";
const TILE_WINDOW_PREFS_KEY = "risk.tileWindowPrefs";

function initialPipWidthPct(): number {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(PIP_WIDTH_KEY) : null;
    return raw ? clampPipWidthPct(Number(raw)) : DEFAULT_PIP_WIDTH_PCT;
  } catch {
    return DEFAULT_PIP_WIDTH_PCT;
  }
}

function initialPipPosition(): PipPosition {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(PIP_POSITION_KEY) : null;
    if (!raw) return DEFAULT_PIP_POSITION;
    const parsed = JSON.parse(raw) as Partial<PipPosition>;
    return clampPipPosition({
      x: typeof parsed.x === "number" ? parsed.x : DEFAULT_PIP_POSITION.x,
      y: typeof parsed.y === "number" ? parsed.y : DEFAULT_PIP_POSITION.y,
    });
  } catch {
    return DEFAULT_PIP_POSITION;
  }
}

function initialScreenQuality(): ScreenQuality {
  const saved = localStorage.getItem(SCREEN_QUALITY_KEY);
  return isScreenQuality(saved) ? saved : "1080p30";
}

function initialScreenAudio(): boolean {
  return localStorage.getItem(SCREEN_AUDIO_KEY) !== "false";
}

function initialArrangement(): SideBySideArrangement {
  const raw = typeof localStorage !== "undefined" ? localStorage.getItem(TILE_WINDOW_PREFS_KEY) : null;
  const prefs = deserializeWindowPrefs(raw);
  return prefs?.arrangement ?? "pip";
}

function RemoteAudio({ stream, volume }: { stream: MediaStream; volume: number }) {
  const playbackRef = useRef<RemoteAudioPlayback | null>(null);
  const audioTrackKey = stream.getAudioTracks().map((track) => track.id).join(":");

  useEffect(() => {
    const playback = createRemoteAudioPlayback(stream, volume);
    playbackRef.current = playback;
    return () => {
      playback.stop();
      playbackRef.current = null;
    };
  }, [stream, audioTrackKey]);

  useEffect(() => {
    playbackRef.current?.setVolume(volume);
  }, [volume]);

  return null;
}

function useVoiceActivity(stream: MediaStream | null | undefined, enabled: boolean): boolean {
  const [speaking, setSpeaking] = useState(false);
  const audioTrackKey = stream?.getAudioTracks().map((track) => `${track.id}:${track.readyState}`).join(":") ?? "";

  useEffect(() => {
    setSpeaking(false);
    if (!enabled || !stream || !audioTrackKey) return;
    return observeVoiceActivity(stream, setSpeaking);
  }, [audioTrackKey, enabled, stream]);

  return enabled && speaking;
}

function VolumeControl({ label, value, onChange }: { label: string; value: number; onChange(value: number): void }) {
  return <label className="volume-control" title={`${label}: ${value}%`}>
    {value === 0 ? <VolumeX size={15}/> : <Volume2 size={15}/>}<span>{label}</span>
    <input type="range" min="0" max="200" step="5" value={value} onChange={(event) => onChange(Number(event.target.value))} aria-label={`Volume de ${label}`}/>
    <b>{value}%</b>
  </label>;
}

function FullscreenButton({ target }: { target: RefObject<HTMLElement | null> }) {
  return <button
    type="button"
    className="tile-fullscreen"
    title="Tela cheia"
    aria-label="Abrir transmissão em tela cheia"
    onClick={(event) => {
      event.stopPropagation();
      const element = target.current;
      if (element) void element.requestFullscreen().catch(() => undefined);
    }}
  ><Maximize2 size={16}/></button>;
}

function VideoTile({
  game,
  inputVisible = true,
  participant,
  tileId,
  focused,
  compact,
  deafened,
  onFocus,
}: {
  game?: GameModeController;
  inputVisible?: boolean;
  participant: Participant;
  tileId: string;
  focused: boolean;
  compact: boolean;
  deafened: boolean;
  onFocus(tileId: string): void;
}) {
  const streams = Object.values(participant.streams ?? {});
  const screenStream = participant.state.screenStreamId ? participant.streams?.[participant.state.screenStreamId] : undefined;
  const cameraStream = (participant.state.cameraStreamId ? participant.streams?.[participant.state.cameraStreamId] : undefined)
    ?? streams.find((stream) => stream.id !== screenStream?.id && stream.getVideoTracks().length > 0)
    ?? streams.find((stream) => stream.id !== screenStream?.id);
  const microphoneStream = streams.find((stream) =>
    stream.id !== screenStream?.id
    && stream.getAudioTracks().some((track) => track.readyState === "live"),
  ) ?? (cameraStream?.getAudioTracks().length ? cameraStream : undefined);
  const [source, setSource] = useState<"camera" | "screen" | "both">("camera");
  const [userVolume, setUserVolume] = useState(100);
  const [screenVolume, setScreenVolume] = useState(100);
  const [pipWidthPct, setPipWidthPct] = useState<number>(initialPipWidthPct);
  const [pipPos, setPipPos] = useState<PipPosition>(initialPipPosition);
  const [pipInteracting, setPipInteracting] = useState(false);
  // Patch 3.0: window management state
  const [arrangement, setArrangement] = useState<SideBySideArrangement>(initialArrangement);
  const [windowState, setWindowState] = useState<TileWindowState>({ mode: "normal" });
  const [snapZone, setSnapZone] = useState<"left" | "right" | "top" | "bottom" | "none">("none");
  const videoRef = useRef<HTMLVideoElement>(null);
  const pipVideoRef = useRef<HTMLVideoElement>(null);
  const pipContainerRef = useRef<HTMLDivElement>(null);
  const articleRef = useRef<HTMLElement>(null);
  const wasSharingRef = useRef(false);

  useEffect(() => articleRef.current ? observeFullscreenOverlays(articleRef.current) : undefined, []);

  useEffect(() => {
    const isSharing = Boolean(participant.state.screenShare && screenStream);
    if (isSharing && !wasSharingRef.current) {
      setSource("screen");
    } else if (!participant.state.screenShare) {
      setSource("camera");
    }
    wasSharingRef.current = isSharing;
  }, [participant.state.screenShare, screenStream]);

  const effectiveSource = source === "both" && (!participant.state.camera || !cameraStream)
    ? (participant.state.screenShare && screenStream ? "screen" : "camera")
    : source;

  const mainStream = effectiveSource === "camera" ? cameraStream : screenStream;
  const pipStream = effectiveSource === "both" ? cameraStream : undefined;

  useEffect(() => {
    const isScreenActive = (effectiveSource === "screen" || effectiveSource === "both") && participant.state.screenShare;
    game?.setScreenPlayback(participant.peerId, isScreenActive);
    return () => game?.setScreenPlayback(participant.peerId, false);
  }, [game, participant.peerId, participant.state.screenShare, effectiveSource]);

  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        if (typeof localStorage !== "undefined") localStorage.setItem(PIP_WIDTH_KEY, String(pipWidthPct));
      } catch {
        // Ignora erro de armazenamento local.
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [pipWidthPct]);

  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        if (typeof localStorage !== "undefined") localStorage.setItem(PIP_POSITION_KEY, JSON.stringify(pipPos));
      } catch {
        // Ignora erro de armazenamento local.
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [pipPos]);

  // Persist window management prefs (debounced — do not write on every pointermove)
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        if (typeof localStorage !== "undefined") {
          localStorage.setItem(TILE_WINDOW_PREFS_KEY, serializeWindowPrefs({
            windowMode: windowState.mode,
            pipPosition: pipPos,
            pipWidthPct,
            arrangement,
          }));
        }
      } catch {
        // Ignora erro de armazenamento local.
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [windowState.mode, pipPos, pipWidthPct, arrangement]);

  const mainTrackKey = mainStream?.getVideoTracks().map((track) => track.id).join(":") ?? "";
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !mainStream) return;
    // Reassert the same live MediaStream after minimize/restore/maximize. Some
    // Chromium/Electron builds stop presenting frames after a video is hidden
    // and its containing grid item is resized, even though the track stays live.
    if (video.srcObject !== mainStream) video.srcObject = mainStream;
    let secondFrame = 0;
    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        if (!video.isConnected || video.srcObject !== mainStream) return;
        // Never call HTMLMediaElement.load() for a live WebRTC MediaStream:
        // it resets the media element's resource selection and can black out
        // the remote share until the peer reconnects.
        void video.play().catch(() => undefined);
      });
    });
    return () => {
      window.cancelAnimationFrame(firstFrame);
      if (secondFrame) window.cancelAnimationFrame(secondFrame);
    };
  }, [mainStream, mainTrackKey, windowState.mode]);

  const pipTrackKey = pipStream?.getVideoTracks().map((track) => track.id).join(":") ?? "";
  useEffect(() => {
    if (pipVideoRef.current) {
      pipVideoRef.current.srcObject = pipStream ?? null;
      void pipVideoRef.current.play().catch(() => undefined);
    }
  }, [pipStream, pipTrackKey]);

  const hasMainVideo = Boolean(mainStream?.getVideoTracks().length);
  const hasPipVideo = Boolean(pipStream?.getVideoTracks().length);
  const canSwitch = participant.state.camera && Boolean(cameraStream && screenStream);
  const userHasAudio = Boolean(microphoneStream?.getAudioTracks().some((track) => track.readyState === "live"));
  const screenHasAudio = Boolean(screenStream?.getAudioTracks().some((track) => track.readyState === "live"));
  const speaking = useVoiceActivity(microphoneStream, participant.state.microphone && userHasAudio);
  const pipCorner = pipResizeHandleCorner(pipPos);

  function startPipMove(event: React.PointerEvent<HTMLDivElement>): void {
    if (compact || event.button !== 0 || document.pointerLockElement) return;
    if ((event.target as HTMLElement).closest("button,.tile-pip-resize")) return;
    const tile = articleRef.current;
    const pip = pipContainerRef.current;
    if (!tile || !pip) return;
    event.stopPropagation();
    event.preventDefault();
    const tileRect = tile.getBoundingClientRect();
    const pipRect = pip.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    const startPos = pipPos;
    const paddingPx = document.fullscreenElement === tile || tile.getAttribute("data-risk-native-fullscreen") === "true" ? 24 : 14;
    setPipInteracting(true);

    const onMove = (moveEvent: PointerEvent) => {
      const newPos = computeDraggedPipPosition({
        startPos,
        tileWidthPx: tileRect.width,
        tileHeightPx: tileRect.height,
        pipWidthPx: pipRect.width,
        pipHeightPx: pipRect.height,
        paddingPx,
        deltaX: moveEvent.clientX - startX,
        deltaY: moveEvent.clientY - startY,
      });
      setPipPos(newPos);
      setSnapZone(detectSnapZone(newPos.x, newPos.y));
    };
    const stop = () => {
      setPipInteracting(false);
      setSnapZone("none");
      // Apply snap on drop
      setPipPos((current) => {
        const zone = detectSnapZone(current.x, current.y);
        return zone !== "none" ? applySnap(current.x, current.y, zone) : current;
      });
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  }

  function startPipResize(event: React.PointerEvent<HTMLButtonElement>): void {
    if (compact || event.button !== 0 || document.pointerLockElement) return;
    const tile = articleRef.current;
    const pip = pipContainerRef.current;
    if (!tile || !pip) return;
    event.stopPropagation();
    event.preventDefault();
    const tileRect = tile.getBoundingClientRect();
    const pipRect = pip.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    const startWidthPx = pipRect.width;
    const { dirX, dirY } = pipCorner;
    setPipInteracting(true);

    const onMove = (moveEvent: PointerEvent) => {
      setPipWidthPct(computeResizedPipWidthPct({
        startWidthPx,
        tileWidthPx: tileRect.width,
        deltaX: moveEvent.clientX - startX,
        deltaY: moveEvent.clientY - startY,
        dirX,
        dirY,
      }));
    };
    const stop = () => {
      setPipInteracting(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  }

  // Keep every media element mounted while the participant tile is minimized.
  // Returning a separate compact tree used to unmount <video>, run the srcObject
  // cleanup, and restore a fresh element without a reliable playback restart.
  const sbsActive = effectiveSource === "both" && arrangement !== "pip" && Boolean(cameraStream) && Boolean(screenStream);

  const tileWindowStyle: CSSProperties | undefined = windowState.mode === "minimized"
    ? {
        display: "none",
      }
    : windowState.mode === "maximized"
      ? {
          position: "absolute",
          inset: 0,
          width: "auto",
          height: "auto",
          minWidth: 0,
          minHeight: 0,
          maxWidth: "none",
          maxHeight: "none",
          flex: "none",
          gridColumn: "auto",
          gridRow: "auto",
          zIndex: 2147481000,
          overflow: "hidden",
        }
      : undefined;

  const mainVideoStyle: CSSProperties | undefined = windowState.mode === "maximized"
    ? {
        position: "relative",
        inset: "auto",
        display: "block",
        width: "100%",
        height: "100%",
        minWidth: 0,
        minHeight: 0,
        maxWidth: "100%",
        maxHeight: "100%",
        objectFit: "contain",
      }
    : undefined;

  return <>
  <article
    ref={articleRef}
    data-window-mode={windowState.mode}
    hidden={windowState.mode === "minimized"}
    style={tileWindowStyle}
    className={`tile ${effectiveSource} ${participant.connection === "connected" ? "online" : ""} ${speaking ? "speaking" : ""} ${focused ? "focused" : ""} ${windowState.mode === "maximized" ? "is-window-maximized" : ""} ${windowState.mode === "minimized" ? "is-window-minimized" : ""} ${compact ? "thumbnail" : ""}`}
    onClick={(event) => {
      if (windowState.mode === "minimized") {
        setWindowState((s) => toggleWindowMode(s, "restore"));
        return;
      }
      if ((event.target as HTMLElement).closest("button,input,.tile-pip-container")) return;
      onFocus(tileId);
    }}
    onDoubleClick={(event) => {
      if ((event.target as HTMLElement).closest("button,input,select,.tile-pip-container,.source-switch,.volume-panel,.game-tile-controls,.arrangement-switch,.tile-window-controls")) return;
      void articleRef.current?.requestFullscreen().catch(() => undefined);
    }}
  >
    {/* Snap zone indicator — shown during PiP drag */}
    {effectiveSource === "both" && arrangement === "pip" && !compact && (
      <div className={`tile-snap-zones ${pipInteracting ? "snap-active" : ""}`} aria-hidden="true">
        {(["left", "right", "top", "bottom"] as const).map((zone) => (
          <div key={zone} className={`tile-snap-zone snap-${zone} ${snapZone === zone ? "snap-active-zone" : ""}`}/>
        ))}
      </div>
    )}

    {/* Window controls: minimize / maximize */}
    {!compact && !sbsActive && (
      <div className="tile-window-controls" onPointerDown={(e) => e.stopPropagation()}>
        <button
          type="button"
          className="tile-window-btn"
          title="Minimizar janela"
          aria-label={`Minimizar ${participant.displayName}`}
          onClick={(e) => { e.stopPropagation(); setWindowState((s) => toggleWindowMode(s, "minimize")); }}
        ><Minimize2 size={12}/></button>
        <button
          type="button"
          className={`tile-window-btn ${windowState.mode === "maximized" ? "active" : ""}`}
          title={windowState.mode === "maximized" ? "Restaurar tamanho" : "Maximizar janela"}
          aria-label={windowState.mode === "maximized" ? `Restaurar ${participant.displayName}` : `Maximizar ${participant.displayName}`}
          onClick={(e) => {
            e.stopPropagation();
            setWindowState((s) => toggleWindowMode(s, "maximize", pipPos, pipWidthPct));
            if (windowState.mode === "maximized" && windowState.savedPipPosition) {
              setPipPos(clampRestoredLayout({ windowMode: "normal", pipPosition: windowState.savedPipPosition, pipWidthPct: windowState.savedPipWidthPct ?? DEFAULT_PIP_WIDTH_PCT, arrangement }).pipPosition);
              if (windowState.savedPipWidthPct) setPipWidthPct(windowState.savedPipWidthPct);
            }
          }}
        >{windowState.mode === "maximized" ? <Minimize2 size={12}/> : <Maximize size={12}/>}</button>
      </div>
    )}

    {/* Side-by-side layout (non-PiP "both" mode) */}
    {sbsActive && cameraStream && screenStream ? (
      <IndependentStreamWindows camera={cameraStream} screen={screenStream} participantId={participant.peerId}/>
    ) : (
      <>
        <video ref={videoRef} autoPlay playsInline muted style={mainVideoStyle} className={hasMainVideo ? (effectiveSource === "both" ? "screen" : effectiveSource) : "hidden-video"}/>
        {effectiveSource === "both" && hasPipVideo && (
          <div
            ref={pipContainerRef}
            className="tile-pip-container"
            data-pip-active={pipInteracting ? "true" : undefined}
            style={!compact ? ({
              "--pip-width": `${pipWidthPct}%`,
              "--pip-x": pipPos.x,
              "--pip-y": pipPos.y,
            } as CSSProperties) : undefined}
            onPointerDown={startPipMove}
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            title={!compact ? "Arraste para mover a câmera" : undefined}
          >
            <video ref={pipVideoRef} autoPlay playsInline muted className="tile-pip-video camera"/>
            {!compact && <>
              <div className="tile-pip-controls" onPointerDown={(event) => event.stopPropagation()}>
                <button
                  type="button"
                  disabled={pipWidthPct <= MIN_PIP_WIDTH_PCT}
                  onClick={(event) => {
                    event.stopPropagation();
                    setPipWidthPct((current) => clampPipWidthPct(current - PIP_WIDTH_STEP));
                  }}
                  title="Diminuir câmera"
                  aria-label="Diminuir câmera"
                ><Minus size={12}/></button>
                <button
                  type="button"
                  className="tile-pip-size-badge"
                  onClick={(event) => {
                    event.stopPropagation();
                    setPipWidthPct(DEFAULT_PIP_WIDTH_PCT);
                    setPipPos(DEFAULT_PIP_POSITION);
                  }}
                  title="Restaurar tamanho e posição padrão da câmera"
                  aria-label="Restaurar tamanho padrão da câmera"
                >{Math.round(pipWidthPct)}%</button>
                <button
                  type="button"
                  disabled={pipWidthPct >= MAX_PIP_WIDTH_PCT}
                  onClick={(event) => {
                    event.stopPropagation();
                    setPipWidthPct((current) => clampPipWidthPct(current + PIP_WIDTH_STEP));
                  }}
                  title="Aumentar câmera"
                  aria-label="Aumentar câmera"
                ><Plus size={12}/></button>
              </div>
              <button
                type="button"
                className={`tile-pip-resize ${pipCorner.vertical} ${pipCorner.horizontal}`}
                onPointerDown={startPipResize}
                onClick={(event) => event.stopPropagation()}
                onDoubleClick={(event) => event.stopPropagation()}
                title="Arraste para redimensionar a câmera"
                aria-label="Redimensionar câmera"
              >
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                  <path d="M2 8L8 2M5 8L8 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
                </svg>
              </button>
            </>}
          </div>
        )}
      </>
    )}

    {!hasMainVideo && !sbsActive && <div className="video-off"><ProfileAvatar displayName={participant.displayName} avatar={participant.avatar} className="call-profile-avatar"/><span>Vídeo desligado</span></div>}
    {userHasAudio && <RemoteAudio stream={microphoneStream!} volume={deafened ? 0 : userVolume}/>}
    {screenHasAudio && <RemoteAudio stream={screenStream!} volume={deafened ? 0 : screenVolume}/>}
    <FullscreenButton target={articleRef}/>
    {canSwitch && <div className="source-switch">
      <button className={effectiveSource === "camera" ? "selected" : ""} onClick={(event) => { event.stopPropagation(); setSource("camera"); }} title="Ver apenas câmera"><Video size={14}/> Câmera</button>
      <button className={effectiveSource === "screen" ? "selected" : ""} onClick={(event) => { event.stopPropagation(); setSource("screen"); }} title="Ver apenas tela"><MonitorUp size={14}/> Tela</button>
      <button className={effectiveSource === "both" ? "selected" : ""} onClick={(event) => { event.stopPropagation(); setSource("both"); }} title="Ver câmera e tela ao mesmo tempo"><Layers size={14}/> Ambos</button>
    </div>}
    {/* Arrangement switcher: shown when "both" mode is active */}
    {effectiveSource === "both" && !compact && (
      <div className="arrangement-switch" onPointerDown={(e) => e.stopPropagation()}>
        <button className={arrangement === "pip" ? "selected" : ""} title="Câmera sobreposta à tela" onClick={(e) => { e.stopPropagation(); setArrangement("pip"); }} aria-label="Modo PiP">PiP</button>
        <button className={arrangement !== "pip" ? "selected" : ""} title="Ativar janelas independentes: arraste câmera e tela para posicionar" onClick={(e) => { e.stopPropagation(); setArrangement((current) => current === "pip" ? "left" : "pip"); }} aria-label="Janelas independentes">Janelas livres</button>
      </div>
    )}
    {(userHasAudio || screenHasAudio) && !compact && <div className="volume-panel">
      {userHasAudio && <VolumeControl label="Usuário" value={userVolume} onChange={setUserVolume}/>}
      {screenHasAudio && <VolumeControl label="Transmissão" value={screenVolume} onChange={setScreenVolume}/>}
    </div>}
    <div className="tile-label"><span>{participant.displayName}</span>{!participant.state.microphone && <MicOff size={15}/>} {participant.state.screenAudio && !compact && <em>ÁUDIO DA TELA</em>}</div>
    {game && <GameTileControls game={game} peerId={participant.peerId} target={articleRef} visible={inputVisible && (effectiveSource === "screen" || effectiveSource === "both") && participant.state.screenShare}/>}
  </article>
  {windowState.mode === "minimized" && createPortal(
    <button
      type="button"
      aria-label={`Restaurar transmissão de ${participant.displayName}`}
      title={`Restaurar ${participant.displayName}`}
      onClick={() => setWindowState((current) => toggleWindowMode(current, "restore"))}
      style={{
        position: "fixed",
        left: 20,
        bottom: 112,
        zIndex: 2147483647,
        width: 56,
        height: 56,
        minWidth: 56,
        minHeight: 56,
        padding: 0,
        display: "grid",
        placeItems: "center",
        border: "1px solid #b7f66a88",
        borderRadius: 12,
        background: "#11161e",
        color: "#b7f66a",
        boxShadow: "0 8px 24px #000b",
      }}
    ><Maximize size={18}/></button>,
    document.body,
  )}
  </>;
}

function LocalTileWindowControls({ maximized, onMaximize, onMinimize }: { maximized: boolean; onMaximize(): void; onMinimize(): void }) {
  return <div className="tile-window-controls" onPointerDown={(event) => event.stopPropagation()}>
    <button
      type="button"
      className="tile-window-btn"
      title="Minimizar janela"
      aria-label="Minimizar meu card"
      onClick={(event) => { event.stopPropagation(); onMinimize(); }}
    ><Minus size={12}/></button>
    <button
      type="button"
      className={`tile-window-btn ${maximized ? "active" : ""}`}
      title={maximized ? "Restaurar tamanho" : "Maximizar janela"}
      aria-label={maximized ? "Restaurar meu card" : "Maximizar meu card"}
      aria-pressed={maximized}
      onClick={(event) => { event.stopPropagation(); onMaximize(); }}
    >{maximized ? <Minimize2 size={12}/> : <Maximize size={12}/>}</button>
  </div>;
}

function LocalTileRestoreButton({ label, bottom, onRestore }: { label: string; bottom: number; onRestore(): void }) {
  return createPortal(
    <button
      type="button"
      className="tile-minimized-badge"
      aria-label={`Restaurar ${label}`}
      title={`Restaurar ${label}`}
      onClick={onRestore}
      style={{
        position: "fixed", left: 20, bottom, zIndex: 2147483647,
        width: 56, height: 56, minWidth: 56, minHeight: 56, padding: 0,
        display: "grid", placeItems: "center", border: "1px solid #b7f66a88",
        borderRadius: 12, background: "#11161e", color: "#b7f66a",
        boxShadow: "0 8px 24px #000b",
      }}
    ><Maximize size={18}/></button>,
    document.body,
  );
}

function LocalProfileTile({ displayName, avatar, microphone, microphoneStream, tileId, focused, compact, onFocus }: {
  displayName: string;
  avatar?: string;
  microphone: boolean;
  microphoneStream: MediaStream | null;
  tileId: string;
  focused: boolean;
  compact: boolean;
  onFocus(tileId: string): void;
}) {
  const speaking = useVoiceActivity(microphoneStream, microphone);
  const [windowMode, setWindowMode] = useState<"normal" | "maximized" | "minimized">("normal");
  const maximized = windowMode === "maximized";
  const tileStyle: CSSProperties | undefined = windowMode === "minimized" ? { display: "none" } : maximized ? {
    position: "absolute", inset: 0, width: "auto", height: "auto",
    minWidth: 0, minHeight: 0, maxWidth: "none", maxHeight: "none",
    flex: "none", gridColumn: "auto", gridRow: "auto",
    zIndex: 2147481000, overflow: "hidden",
  } : undefined;
  return <>
    <article
      hidden={windowMode === "minimized"}
      style={tileStyle}
      className={`tile local online profile-only ${speaking ? "speaking" : ""} ${focused ? "focused" : ""} ${maximized ? "is-window-maximized" : ""} ${compact && !maximized ? "thumbnail" : ""}`}
      onClick={() => onFocus(tileId)}
    >
      <LocalTileWindowControls maximized={maximized} onMaximize={() => setWindowMode((mode) => mode === "maximized" ? "normal" : "maximized")} onMinimize={() => setWindowMode("minimized")}/>
      <div className="video-off"><ProfileAvatar displayName={displayName} avatar={avatar} className="call-profile-avatar"/></div>
      <div className="tile-label"><span>Você · {displayName}</span>{!microphone && <MicOff size={15}/>}</div>
    </article>
    {windowMode === "minimized" && <LocalTileRestoreButton label={`Você · ${displayName}`} bottom={112} onRestore={() => setWindowMode("normal")}/>}
  </>;
}

function LocalVideoTile({
  stream,
  tileId,
  label,
  mirrored,
  microphone,
  microphoneStream,
  focused,
  compact,
  onFocus,
}: {
  stream: MediaStream;
  tileId: string;
  label: string;
  mirrored: boolean;
  microphone: boolean;
  microphoneStream?: MediaStream | null;
  focused: boolean;
  compact: boolean;
  onFocus(tileId: string): void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const articleRef = useRef<HTMLElement>(null);
  const [windowMode, setWindowMode] = useState<"normal" | "maximized" | "minimized">("normal");
  useEffect(() => articleRef.current ? observeFullscreenOverlays(articleRef.current) : undefined, []);
  const source = mirrored ? "camera" : "screen";
  const maximized = windowMode === "maximized";
  const tileStyle: CSSProperties | undefined = windowMode === "minimized" ? { display: "none" } : maximized ? {
    position: "absolute", inset: 0, width: "auto", height: "auto",
    minWidth: 0, minHeight: 0, maxWidth: "none", maxHeight: "none",
    flex: "none", gridColumn: "auto", gridRow: "auto",
    zIndex: 2147481000, overflow: "hidden",
  } : undefined;
  const speaking = useVoiceActivity(microphoneStream, microphone && Boolean(microphoneStream));
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.srcObject = stream;
      void videoRef.current.play().catch(() => undefined);
    }
  }, [stream]);

  return <>
    <article
      ref={articleRef}
      hidden={windowMode === "minimized"}
      style={tileStyle}
      className={`tile local online ${source} ${speaking ? "speaking" : ""} ${focused ? "focused" : ""} ${maximized ? "is-window-maximized" : ""} ${compact && !maximized ? "thumbnail" : ""}`}
      onClick={(event) => {
        if ((event.target as HTMLElement).closest("button")) return;
        onFocus(tileId);
      }}
      onDoubleClick={() => { void articleRef.current?.requestFullscreen().catch(() => undefined); }}
    >
      <video ref={videoRef} autoPlay playsInline muted className={`${source}${mirrored ? " mirrored" : ""}`}/>
      <LocalTileWindowControls maximized={maximized} onMaximize={() => setWindowMode((mode) => mode === "maximized" ? "normal" : "maximized")} onMinimize={() => setWindowMode("minimized")}/>
      <div className="tile-label"><span>Você · {label}</span>{!microphone && <MicOff size={15}/>} {!compact && <em>PRÉVIA</em>}</div>
    </article>
    {windowMode === "minimized" && <LocalTileRestoreButton label={`Você · ${label}`} bottom={mirrored ? 112 : 176} onRestore={() => setWindowMode("normal")}/>}
  </>;
}

function upsertAttachment(current: ChatAttachmentRecord[], record: ChatAttachmentRecord): ChatAttachmentRecord[] {
  const index = current.findIndex((item) => item.attachmentId === record.attachmentId);
  if (index < 0) return [...current, record].sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  const existing = current[index]!;
  const replacement = record.updatedAt >= existing.updatedAt ? record : existing;
  const next = [...current];
  next[index] = replacement;
  return next.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
}

function ScreenSourcePicker({
  sources,
  loading,
  includeAudio,
  onAudioChange,
  onChoose,
  onClose,
}: {
  sources: RiskDesktopSource[];
  loading: boolean;
  includeAudio: boolean;
  onAudioChange(includeAudio: boolean): void;
  onChoose(source: RiskDesktopSource): void;
  onClose(): void;
}) {
  const [fullscreenGames, setFullscreenGames] = useState(false);
  const visibleSources = filterScreenSources(sources, fullscreenGames);

  return <div className="screen-picker-backdrop" onMouseDown={onClose}>
    <section className="screen-picker" onMouseDown={(event) => event.stopPropagation()}>
      <header>
        <div><MonitorUp/><span><strong>Compartilhar tela</strong><small>Escolha uma tela ou janela</small></span></div>
        <button
          className={`screen-audio-option ${includeAudio ? "active" : ""}`}
          onClick={() => onAudioChange(!includeAudio)}
          aria-pressed={includeAudio}
          title={includeAudio ? "O áudio do sistema será transmitido" : "Apenas o vídeo da tela será transmitido"}
        >{includeAudio ? <Volume2 size={17}/> : <VolumeX size={17}/>}<span>{includeAudio ? "Com áudio" : "Sem áudio"}</span></button>
        <button className="screen-picker-close" onClick={onClose} aria-label="Fechar"><X/></button>
      </header>
      <div className="screen-picker-body">
        <div className={`fullscreen-game-capture ${fullscreenGames ? "active" : ""}`}>
          <button onClick={() => setFullscreenGames(!fullscreenGames)} aria-pressed={fullscreenGames}>
            <Gamepad2 size={18}/>
            <span><strong>Jogos em tela cheia</strong><small>Use para PCSX2, Minecraft e jogos que somem ao entrar em tela cheia</small></span>
          </button>
          {fullscreenGames && <p>Escolha o monitor onde o jogo será aberto. A captura continuará ativa quando o jogo trocar para tela cheia.</p>}
        </div>
        {loading ? <div className="screen-picker-loading"><Sparkles/><span>Buscando telas e janelas…</span></div> :
          <div className="screen-source-grid">
            {visibleSources.map((source) => {
              const kind = screenSourceKind(source);
              return <button key={source.id} className="screen-source" onClick={() => onChoose(source)}>
                <div className="screen-source-preview">{source.thumbnail ? <img src={source.thumbnail} alt=""/> : <MonitorUp/>}</div>
                <span className="screen-source-name" title={source.name}>{source.name}</span>
                <small className={`screen-source-kind ${kind}`}>{kind === "screen" ? <Monitor size={13}/> : <AppWindow size={13}/>} {kind === "screen" ? "Tela inteira" : "Janela"}</small>
              </button>;
            })}
            {!visibleSources.length && <div className="screen-picker-empty">{fullscreenGames ? "Nenhum monitor foi encontrado." : "Nenhuma tela ou janela foi encontrada."}</div>}
          </div>}
      </div>
    </section>
  </div>;
}

export function CallWorkspace({ call, chat: fallbackChat, onMinimize }: { call: CallController; chat: ChatController; onMinimize(): void }) {
  const { gateway: api, backgroundChats } = useRiskApplication();
  const token = useCallStore((state) => state.token)!;
  const roomId = useCallStore((state) => state.roomId)!;
  const callContext = useCallStore((state) => state.callContext);
  const setCallContext = useCallStore((state) => state.setCallContext);
  const participants = useCallStore((state) => state.participants);
  const localPreviews = useCallStore((state) => state.localPreviews);
  const localState = useCallStore((state) => state.localState);
  const callError = useCallStore((state) => state.error);
  const setError = useCallStore((state) => state.setError);
  const setRoom = useCallStore((state) => state.setRoom);
  const peers = Object.values(participants);
  const [view, setView] = useState<ViewMode>("call");
  const [focusedTile, setFocusedTile] = useState<string | null>(null);
  const [chatStatus, setChatStatus] = useState<ChatConnectionStatus>("disconnected");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [attachments, setAttachments] = useState<ChatAttachmentRecord[]>([]);
  const [attachmentProgress, setAttachmentProgress] = useState<Record<string, ChatAttachmentProgress | undefined>>({});
  const [quality, setQuality] = useState<ScreenQuality>(initialScreenQuality);
  const gameState = useSyncExternalStore(call.game.subscribe, call.game.getSnapshot);
  const displayedQuality = gameState.quality ?? quality;
  const [screenAudioEnabled, setScreenAudioEnabled] = useState(initialScreenAudio);
  const [audioSettingsOpen, setAudioSettingsOpen] = useState(false);
  const [sourcePickerOpen, setSourcePickerOpen] = useState(false);
  const [screenSources, setScreenSources] = useState<RiskDesktopSource[]>([]);
  const [screenSourcesLoading, setScreenSourcesLoading] = useState(false);
  const [networkQuality, setNetworkQuality] = useState("Boa");
  const [deafened, setDeafened] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [diagnostics, setDiagnostics] = useState<CallDiagnostics | null>(null);
  const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
  const [typingUsers, setTypingUsers] = useState<string[]>([]);
  const workspaceOpen = useCallStore((state) => state.callWorkspaceOpen);
  useEffect(() => { if (view !== "call" || !workspaceOpen) call.game.pauseInput(); }, [call, view, workspaceOpen]);

  const context = callContext;
  const chat = context?.textChannelId ? backgroundChats.groupController(context.textChannelId) : fallbackChat;

  useEffect(() => {
    if (view === "chat" && context?.textChannelId && useCallStore.getState().callWorkspaceOpen && document.visibilityState === "visible") {
      backgroundChats.clear(context.textChannelId);
    }
  }, [backgroundChats, context?.textChannelId, view, messages]);

  useEffect(() => {
    if (context) return;
    let alive = true;
    void (async () => {
      try {
        const [localGroups, profile] = await Promise.all([loadLocalGroups(), api.me(token)]);
        if (!alive) return;
        const localGroup = localGroups.find((item) => item.channels.some((channel) => channel.kind === "voice" && channel.voiceRoomId === roomId));
        if (localGroup) {
          const voiceChannel = localGroup.channels.find((channel) => channel.kind === "voice" && channel.voiceRoomId === roomId) ?? null;
          const textChannel = localGroup.channels.find((channel) => channel.kind === "text") ?? null;
          setCallContext({
            groupId: localGroup.groupId,
            groupName: localGroup.name,
            voiceChannelId: voiceChannel?.id ?? null,
            voiceChannelName: voiceChannel?.name ?? null,
            textChannelId: textChannel?.id ?? null,
            textChannelName: textChannel?.name ?? null,
            displayName: profile.displayName,
            avatar: profile.avatar,
          });
          return;
        }

        const communities = await api.communities(token).catch(() => []);
        for (const community of communities) {
          if (!alive) return;
          const channels = await api.channels(token, community.id).catch(() => []);
          const voiceChannel = channels.find((channel) => channel.kind === "voice" && channel.voiceRoomId === roomId);
          if (!voiceChannel) continue;
          const textChannel = channels.find((channel) => channel.kind === "text") ?? null;
          setCallContext({
            groupId: community.id,
            groupName: community.name,
            voiceChannelId: voiceChannel.id,
            voiceChannelName: voiceChannel.name,
            textChannelId: textChannel?.id ?? null,
            textChannelName: textChannel?.name ?? null,
            displayName: profile.displayName,
            avatar: profile.avatar,
          });
          return;
        }
      } catch {
        // A chamada continua funcionando mesmo se não conseguirmos resolver o chat.
      }
    })();
    return () => { alive = false; };
  }, [context, roomId, setCallContext, token]);

  useEffect(() => {
    const channelId = context?.textChannelId;
    setMessages([]);
    if (!channelId) {
      setChatStatus("disconnected");
      return;
    }
    let alive = true;
    const offMessage = chat.onMessage((message) => {
      if (!alive || message.channelId !== channelId) return;
      setMessages((current) => {
        const index = current.findIndex((item) => item.id === message.id);
        if (index < 0) return [...current, message].sort((left, right) => left.createdAt.localeCompare(right.createdAt));
        const next = [...current];
        next[index] = message;
        return next;
      });
    });
    const offTyping = chat.onTyping((participants) => {
      if (alive) setTypingUsers(participants.map((participant) => participant.displayName));
    });
    const offStatus = chat.onStatus((status) => {
      if (!alive) return;
      setChatStatus(status);
      if (status === "incompatible") setError(incompatiblePeerMessage());
    });
    const offAttachment = chat.onAttachment((record) => {
      if (alive && record.channelId === channelId) setAttachments((current) => upsertAttachment(current, record));
    });
    const offProgress = chat.onAttachmentProgress((progress) => {
      if (!alive || progress.record.channelId !== channelId) return;
      setAttachmentProgress((current) => ({ ...current, [progress.record.attachmentId]: progress }));
      setAttachments((current) => upsertAttachment(current, progress.record));
    });

    void (async () => {
      try {
        const [{ iceServers }, history, storedAttachments] = await Promise.all([
          api.turnCredentials(token),
          chat.history(channelId),
          chat.attachmentHistory(channelId),
        ]);
        if (!alive) return;
        setMessages((current) => mergeMessageHistory(history, current));
        setAttachments(storedAttachments.reduce<ChatAttachmentRecord[]>((items, record) => upsertAttachment(items, record), []));
        await backgroundChats.connectGroup(channelId, context.displayName, iceServers);
      } catch (cause) {
        if (alive) setError(cause instanceof Error ? cause.message : "Não foi possível conectar o chat do grupo.");
      }
    })();

    return () => {
      alive = false;
      offMessage();
      offTyping();
      offStatus();
      offAttachment();
      offProgress();
      setReplyingTo(null);
      setTypingUsers([]);
    };
  }, [chat, context?.displayName, context?.textChannelId, setError, token]);

  useEffect(() => {
    localStorage.setItem(SCREEN_QUALITY_KEY, quality);
    void call.updateScreenQuality(QUALITY_PROFILES[quality]).catch((cause) => {
      setError(cause instanceof Error ? cause.message : "Não foi possível atualizar a qualidade da transmissão.");
    });
  }, [call, quality, setError]);

  useEffect(() => {
    localStorage.setItem(SCREEN_AUDIO_KEY, String(screenAudioEnabled));
  }, [screenAudioEnabled]);

  const { performance: performanceCoordinator } = useRiskApplication();
  const { diagnosticsIntervalMs } = useSyncExternalStore(
    performanceCoordinator.subscribe,
    performanceCoordinator.getSnapshot,
  );

  useEffect(() => {
    // When the performance policy says diagnostics are off (window hidden,
    // no active call) skip the loop entirely to save CPU + getStats() calls.
    if (diagnosticsIntervalMs === null) return;
    let alive = true;
    const update = async () => {
      const diagnostics = await call.getLiveDiagnostics().catch(() => null);
      if (!alive || !diagnostics) return;
      setDiagnostics(diagnostics);
      const degraded = diagnostics.peerConnections.some((peer) => (peer.roundTripTimeMs ?? 0) > 350 || (peer.jitterMs ?? 0) > 60 || (peer.packetsLost ?? 0) > 20);
      const disconnected = diagnostics.peerConnections.some((peer) => !["connected", "connecting", "new"].includes(peer.connectionState));
      setNetworkQuality(disconnected ? "Instável" : degraded ? "Limitada" : "Boa");
    };
    void update();
    const timer = window.setInterval(() => void update(), diagnosticsIntervalMs);
    return () => { alive = false; window.clearInterval(timer); };
  }, [call, diagnosticsIntervalMs]);

  const tileIds = useMemo(() => {
    const ids: string[] = [];
    if (!localPreviews.camera) ids.push("local-profile");
    if (localPreviews.camera) ids.push("local-camera");
    if (localPreviews.screen) ids.push("local-screen");
    peers.forEach((peer) => ids.push(`peer-${peer.peerId}`));
    return ids;
  }, [localPreviews.camera, localPreviews.screen, peers]);

  useEffect(() => {
    if (focusedTile && !tileIds.includes(focusedTile)) setFocusedTile(null);
  }, [focusedTile, tileIds]);

  async function showScreenPicker(): Promise<void> {
    if (localState.screenShare) {
      await call.toggleScreen(roomId);
      return;
    }
    if (!window.desktop?.listScreenSources) {
      await call.toggleScreen(roomId, undefined, screenAudioEnabled, QUALITY_PROFILES[quality]);
      return;
    }
    setSourcePickerOpen(true);
    setScreenSourcesLoading(true);
    try {
      setScreenSources(await window.desktop.listScreenSources());
    } catch (cause) {
      setSourcePickerOpen(false);
      setError(cause instanceof Error ? cause.message : "Não foi possível listar as telas disponíveis.");
    } finally {
      setScreenSourcesLoading(false);
    }
  }

  async function chooseScreen(source: RiskDesktopSource): Promise<void> {
    setSourcePickerOpen(false);
    try {
      await call.toggleScreen(roomId, source.id, screenAudioEnabled, QUALITY_PROFILES[quality]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível iniciar o compartilhamento.");
    }
  }

  async function submitMessage(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const input = event.currentTarget.elements.namedItem("message") as HTMLInputElement;
    const content = input.value.trim();
    if (!content) return;
    try {
      await chat.send(content, replyingTo ? { replyToId: replyingTo.id } : {});
      input.value = "";
      chat.setTyping(false);
      setReplyingTo(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao enviar mensagem.");
    }
  }

  async function sendFiles(files: File[]): Promise<void> {
    try {
      for (const file of files) await chat.sendAttachment(file);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao enviar arquivo.");
      throw cause;
    }
  }

  async function attachmentAction(action: (record: ChatAttachmentRecord) => Promise<void>, record: ChatAttachmentRecord): Promise<void> {
    try { await action(record); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Falha na operação com o arquivo."); }
  }

  async function messageAction(action: () => Promise<void>, fallback: string): Promise<void> {
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : fallback); }
  }

  const focused = focusedTile && tileIds.includes(focusedTile) ? focusedTile : null;
  const responsiveGrid = responsiveCallGrid(tileIds.length);
  const stageStyle = {
    "--call-portrait-columns": responsiveGrid.portrait.columns,
    "--call-portrait-rows": responsiveGrid.portrait.rows,
    "--call-compact-columns": responsiveGrid.compactLandscape.columns,
    "--call-compact-rows": responsiveGrid.compactLandscape.rows,
    position: "relative",
  } as CSSProperties;
  const timeline = <ConversationTimeline
    messages={messages}
    attachments={attachments}
    progress={attachmentProgress}
    connected={chatStatus === "ready"}
    localPeerId={chat.localPeerId()}
    typingUsers={typingUsers}
    loadBlob={(record) => chat.attachmentBlob(record)}
    onDownload={(record) => attachmentAction((item) => chat.downloadAttachment(item), record)}
    onRequest={(record) => attachmentAction((item) => chat.requestAttachment(item), record)}
    onPause={(record) => attachmentAction((item) => chat.pauseAttachment(item), record)}
    onResume={(record) => attachmentAction((item) => chat.resumeAttachment(item), record)}
    onCancel={(record) => attachmentAction((item) => chat.cancelAttachment(item), record)}
    onReply={setReplyingTo}
    onEdit={(message, content) => messageAction(() => chat.editMessage(message.id, content), "Falha ao editar a mensagem.")}
    onDelete={(message) => messageAction(() => chat.deleteMessage(message.id), "Falha ao excluir a mensagem.")}
    onReaction={(message, emoji, active) => messageAction(() => chat.setReaction(message.id, emoji, active), "Falha ao reagir à mensagem.")}
    onPin={(message, pinned) => messageAction(() => chat.setPinned(message.id, pinned), "Falha ao fixar a mensagem.")}
  />;

  return <main className="room call-workspace">
    <header>
      <div className="brand"><Sparkles/> Risk</div>
      <div><strong>{context?.voiceChannelName ?? "Sala ao vivo"}</strong><span>{context?.groupName ? `${context.groupName} · ` : ""}{roomId}</span></div>
      <div className="call-header-actions">
        <button className="minimize-call" onClick={() => {
          setAudioSettingsOpen(false);
          setSourcePickerOpen(false);
          onMinimize();
        }} title="Voltar para o Risk"><PanelLeft size={17}/><span>Voltar ao menu</span></button>
        <div className="call-view-tabs">
          <button className={view === "call" ? "active" : ""} onClick={() => setView("call")}><Video size={16}/><span>Chamada</span></button>
          <button className={view === "chat" ? "active" : ""} onClick={() => setView("chat")} disabled={!context?.textChannelId}><MessageCircle size={16}/><span>Chat</span></button>
        </div>
        <button
          className={`network-header-button network-${networkQuality.toLocaleLowerCase()}`}
          title="Abrir diagnóstico da conexão"
          onClick={() => { void call.getLiveDiagnostics().then((value) => { setDiagnostics(value); setDiagnosticsOpen(true); }); }}
        ><Activity size={17}/><span>Rede</span><small>{networkQuality} · {peers.length + 1}</small></button>
      </div>
    </header>

    {callError && <div className="global-error" onClick={() => setError(null)}>{callError}</div>}

    <section className={`call-view ${view === "call" ? "" : "is-hidden"}`}>
      <section className={`stage ${focused ? "stage-focused" : ""}`} style={stageStyle} onMouseDown={(event) => {
        if (event.target === event.currentTarget) setFocusedTile(null);
      }}>
        {!localPreviews.camera && <LocalProfileTile
          displayName={context?.displayName ?? "Você"}
          avatar={context?.avatar}
          microphone={localState.microphone}
          microphoneStream={localPreviews.microphone}
          tileId="local-profile"
          focused={focused === "local-profile"}
          compact={Boolean(focused && focused !== "local-profile")}
          onFocus={(id) => setFocusedTile((current) => current === id ? null : id)}
        />}
        {localPreviews.camera && <LocalVideoTile
          stream={localPreviews.camera}
          tileId="local-camera"
          label="Câmera"
          mirrored
          microphone={localState.microphone}
          microphoneStream={localPreviews.microphone}
          focused={focused === "local-camera"}
          compact={Boolean(focused && focused !== "local-camera")}
          onFocus={(id) => setFocusedTile((current) => current === id ? null : id)}
        />}
        {localPreviews.screen && <LocalVideoTile
          stream={localPreviews.screen}
          tileId="local-screen"
          label={localState.screenAudio ? `Tela · ${QUALITY_PROFILES[displayedQuality].label}` : `Tela · sem áudio · ${QUALITY_PROFILES[displayedQuality].label}`}
          mirrored={false}
          microphone={localState.microphone}
          focused={focused === "local-screen"}
          compact={Boolean(focused && focused !== "local-screen")}
          onFocus={(id) => setFocusedTile((current) => current === id ? null : id)}
        />}
        {peers.map((participant) => {
          const id = `peer-${participant.peerId}`;
          return <VideoTile
            game={call.game}
            inputVisible={view === "call" && workspaceOpen}
            key={participant.peerId}
            participant={participant}
            tileId={id}
            focused={focused === id}
            compact={Boolean(focused && focused !== id)}
            deafened={deafened}
            onFocus={(next) => setFocusedTile((current) => current === next ? null : next)}
          />;
        })}
      </section>
    </section>

    <section className={`call-chat-view ${view === "chat" ? "" : "is-hidden"}`}>
      <header className="call-chat-header">
        <div><Hash/><span><strong>#{context?.textChannelName ?? "chat"}</strong><small>{context?.groupName ?? "Grupo atual"}</small></span></div>
        <div className={`call-chat-status ${chatStatus}`}><i/>{chatStatus === "ready" ? "P2P conectado" : chatStatus === "connected" ? "Aguardando peers" : chatStatus === "connecting" ? "Conectando" : chatStatus === "incompatible" ? "Versão incompatível" : "Offline"}</div>
        <button onClick={() => setView("call")}><Video size={16}/> Voltar para chamada</button>
      </header>
      <div className="messages call-chat-messages">
        {timeline}
        {!messages.length && !attachments.length && <div className="channel-welcome"><MessageCircle/><h2>Chat da chamada</h2><p>O chat P2P conecta automaticamente enquanto você permanece na sala de voz.</p></div>}
      </div>
      <MessageComposer
        key={context?.textChannelId}
        placeholder={context?.textChannelName ? `Conversar em #${context.textChannelName}` : "Chat indisponível"}
        canAttach={chatStatus === "ready"}
        onSubmit={submitMessage}
        onFiles={sendFiles}
        replyingTo={replyingTo}
        onCancelReply={() => setReplyingTo(null)}
        onTyping={(active) => chat.setTyping(active)}
        mentionCandidates={[context?.displayName ?? "", ...peers.map((peer) => peer.displayName)]}
      />
    </section>

    <footer>
      <button className={localState.microphone ? "" : "off"} onClick={() => void call.toggleMicrophone(roomId)}>{localState.microphone ? <Mic/> : <MicOff/>}<span>Microfone</span></button>
      <button className={deafened ? "off" : ""} onClick={() => setDeafened((value) => !value)} title="Silenciar todo o áudio recebido">{deafened ? <VolumeX/> : <Volume2/>}<span>Ensurdecer</span></button>
      <button className={audioSettingsOpen ? "active" : ""} onClick={() => setAudioSettingsOpen((current) => !current)} title="Configurações de áudio"><Settings2/><span>Áudio</span></button>
      <button className={localState.camera ? "active" : ""} onClick={() => void call.toggleCamera(roomId)}>{localState.camera ? <Video/> : <VideoOff/>}<span>Câmera</span></button>
      <GameHostControls game={call.game} sharing={localState.screenShare} names={Object.fromEntries(peers.map((peer) => [peer.peerId, peer.displayName]))}/>
      <div className="share-control">
        <button className={localState.screenShare ? "active" : ""} onClick={() => void showScreenPicker()}><MonitorUp/><span>{localState.screenShare ? "Parar transmissão" : "Compartilhar"}</span></button>
        <select
          value={screenAudioEnabled ? "audio" : "silent"}
          onChange={(event) => setScreenAudioEnabled(event.target.value === "audio")}
          disabled={localState.screenShare}
          aria-label="Áudio da transmissão de tela"
          title={localState.screenShare ? "Pare a transmissão para mudar o áudio" : "Escolha se o áudio do sistema será transmitido"}
        >
          <option value="audio">Com áudio</option>
          <option value="silent">Sem áudio</option>
        </select>
        <select value={displayedQuality} disabled={Boolean(gameState.host)} onChange={(event) => setQuality(event.target.value as ScreenQuality)} aria-label="Qualidade da transmissão" title={gameState.host ? "Qualidade automática do Modo Jogo" : "Qualidade da transmissão"}>
          {Object.entries(QUALITY_PROFILES).map(([value, profile]) => <option key={value} value={value}>{profile.label}</option>)}
        </select>
      </div>
      <button className="hangup" onClick={() => {
        setAudioSettingsOpen(false);
        setRoom(null);
        setCallContext(null);
        void call.leave(roomId);
      }}><PhoneOff/><span>Sair</span></button>
    </footer>

    {audioSettingsOpen && <InCallAudioSettings call={call} onClose={() => setAudioSettingsOpen(false)}/>} 
    {diagnosticsOpen && <section className="network-diagnostics" role="dialog" aria-label="Diagnóstico da conexão">
      <header><strong>Diagnóstico da conexão</strong><button onClick={() => setDiagnosticsOpen(false)}><X/></button></header>
      <p>Signaling: <b>{diagnostics?.signaling?.status ?? "indisponível"}</b></p>
      <p>Canal Supabase: <b>{diagnostics?.signaling?.channelStatus ?? "indisponível"}</b></p>
      <p>Peers presentes: <b>{diagnostics?.signaling?.presencePeers.length ?? 0}</b></p>
      <p>Transporte: <b>{diagnostics?.transport.label ?? "verificando"}</b></p>
      {diagnostics?.transport.migrationRecommended && <p>
        Mudança de topologia recomendada: <b>{diagnostics.transport.active?.toUpperCase()} → {diagnostics.transport.selected.toUpperCase()}</b>
      </p>}
      {diagnostics?.signaling?.clockSkewMs !== null && diagnostics?.signaling?.clockSkewMs !== undefined && <p>
        Diferença de relógio: <b>{Math.round(Math.abs(diagnostics.signaling.clockSkewMs) / 1_000)}s ({diagnostics.signaling.clockSkewMs > 0 ? "peer adiantado" : "peer atrasado"})</b>
        {diagnostics.signaling.clockSkewRejectedMessages > 0 ? ` · ${diagnostics.signaling.clockSkewRejectedMessages} mensagens rejeitadas` : ""}
      </p>}
      <p>Conectividade: <b>{diagnostics?.connectivity.label ?? "verificando"}</b></p>
      <p>Preferência de rede: <b>{diagnostics ? networkPreferenceLabel(diagnostics.network.preference) : "verificando"}</b></p>
      <p>VPN local: <b>{diagnostics?.network.vpnProviders.length ? diagnostics.network.vpnProviders.map((provider) => provider === "zerotier" ? "ZeroTier" : provider === "tailscale" ? "Tailscale" : provider === "wireguard" ? "WireGuard" : "VPN").join(", ") : "não detectada"}</b></p>
      {(diagnostics?.peerConnections ?? []).map((peer) => {
        const path = peer.selectedConnectionPath;
        const routeLabel = path.kind === "unknown" && ["new", "connecting"].includes(peer.connectionState)
          ? "Conectando..."
          : path.label;
        const candidateTypes = [path.localCandidateType, path.remoteCandidateType].filter(Boolean).join(" → ");
        return <article key={peer.peerId}>
          <strong>{participants[peer.peerId]?.displayName ?? peer.peerId.slice(0, 8)}</strong>
          <span>WebRTC {peer.connectionState} · ICE {peer.iceConnectionState}</span>
          <span>{routeLabel}{path.protocol ? ` · ${path.protocol.toLocaleUpperCase()}` : ""}</span>
          {candidateTypes && <small>Candidates {candidateTypes}{path.provider ? ` · VPN ${path.provider}` : ""}</small>}
          <small>RTT {peer.roundTripTimeMs ?? 0} ms · jitter {peer.jitterMs ?? 0} ms · perdas {peer.packetsLost ?? 0}</small>
        </article>;
      })}
      <button onClick={() => void navigator.clipboard.writeText(JSON.stringify(diagnostics, null, 2))}><Copy/> Copiar relatório sanitizado</button>
    </section>}
    {sourcePickerOpen && <ScreenSourcePicker
      sources={screenSources}
      loading={screenSourcesLoading}
      includeAudio={screenAudioEnabled}
      onAudioChange={setScreenAudioEnabled}
      onChoose={(source) => void chooseScreen(source)}
      onClose={() => setSourcePickerOpen(false)}
    />}
  </main>;
}
