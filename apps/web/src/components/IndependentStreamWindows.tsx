import { useEffect, useRef, useState } from "react";
import { Maximize, Minimize2, Minus, Plus } from "lucide-react";

type WindowKind = "camera" | "screen";
type WindowLayout = { x: number; y: number; width: number; minimized: boolean; maximized: boolean };
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const defaults: Record<WindowKind, WindowLayout> = {
  screen: { x: 2, y: 4, width: 68, minimized: false, maximized: false },
  camera: { x: 70, y: 15, width: 28, minimized: false, maximized: false },
};

function readLayout(key: string, kind: WindowKind): WindowLayout {
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const value = JSON.parse(raw) as Partial<WindowLayout>;
      if ([value.x, value.y, value.width].every((n) => typeof n === "number" && Number.isFinite(n))) {
        return {
          ...defaults[kind],
          x: clamp(value.x!, 0, 100),
          y: clamp(value.y!, 0, 100),
          width: clamp(value.width!, 16, 100),
          minimized: value.minimized === true,
          maximized: value.maximized === true,
        };
      }
    }
  } catch { /* storage indisponível */ }
  return { ...defaults[kind] };
}

function StreamWindow({ kind, stream, storageKey, label, zIndex }: {
  kind: WindowKind; stream: MediaStream; storageKey: string; label: string; zIndex: number;
}) {
  const [layout, setLayout] = useState(() => readLayout(storageKey, kind));
  const videoRef = useRef<HTMLVideoElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const trackKey = stream.getVideoTracks().map((track) => `${track.id}:${track.readyState}`).join(":");

  // Keep the same video element mounted in every window state. Unmounting it on
  // minimize used to detach srcObject; restoring did not rerun this effect.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.srcObject !== stream) video.srcObject = stream;
    const requestPlayback = () => {
      if (!video.isConnected || video.srcObject !== stream) return;
      void video.play().catch(() => undefined);
    };
    video.addEventListener("loadedmetadata", requestPlayback);
    video.addEventListener("canplay", requestPlayback);
    requestPlayback();
    return () => {
      video.removeEventListener("loadedmetadata", requestPlayback);
      video.removeEventListener("canplay", requestPlayback);
      if (video.srcObject === stream) video.srcObject = null;
    };
  }, [stream, trackKey]);

  // Re-request frame presentation after a window is restored or maximized.
  // This does not stop, replace, or renegotiate the underlying MediaStream.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || layout.minimized) return;
    let secondFrame = 0;
    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        if (!video.isConnected) return;
        if (video.srcObject !== stream) video.srcObject = stream;
        void video.play().catch(() => undefined);
      });
    });
    return () => {
      window.cancelAnimationFrame(firstFrame);
      if (secondFrame) window.cancelAnimationFrame(secondFrame);
    };
  }, [stream, layout.minimized, layout.maximized]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try { localStorage.setItem(storageKey, JSON.stringify(layout)); } catch { /* storage indisponível */ }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [layout, storageKey]);

  function startPointer(event: React.PointerEvent, mode: "move" | "resize") {
    if (event.button !== 0 || layout.maximized || layout.minimized) return;
    if (mode === "move" && (event.target as HTMLElement).closest("button")) return;
    event.preventDefault();
    event.stopPropagation();
    const parent = rootRef.current?.parentElement;
    const rect = parent?.getBoundingClientRect();
    const ownRect = rootRef.current?.getBoundingClientRect();
    if (!rect || !ownRect) return;
    const start = { x: event.clientX, y: event.clientY, layout };
    const onMove = (move: PointerEvent) => {
      const dx = ((move.clientX - start.x) / Math.max(1, rect.width)) * 100;
      const dy = ((move.clientY - start.y) / Math.max(1, rect.height)) * 100;
      setLayout((current) => mode === "move"
        ? {
            ...current,
            x: clamp(start.layout.x + dx, 0, Math.max(0, 100 - (ownRect.width / rect.width) * 100)),
            y: clamp(start.layout.y + dy, 0, Math.max(0, 100 - (ownRect.height / rect.height) * 100)),
          }
        : {
            ...current,
            width: clamp(start.layout.width + dx, 16, Math.min(100 - start.layout.x, (rect.height * (16 / 9) / rect.width) * 100)),
          });
    };
    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  }

  const style: React.CSSProperties = layout.minimized
    ? { left: `${layout.x}%`, top: `${layout.y}%`, width: 44, height: 40, zIndex: zIndex + 30 }
    : layout.maximized
      ? { inset: 0, width: "100%", height: "100%", zIndex: zIndex + 50 }
      : { left: `${layout.x}%`, top: `${layout.y}%`, width: `${layout.width}%`, zIndex };

  return <div
    ref={rootRef}
    className={`risk-stream-window ${kind} ${layout.minimized ? "is-minimized" : ""} ${layout.maximized ? "is-maximized" : ""}`}
    style={style}
    aria-label={label}
  >
    <div className="risk-stream-window-bar" onPointerDown={(event) => startPointer(event, "move")} title="Arraste para mover">
      <span className="risk-stream-window-title">{layout.minimized ? (kind === "screen" ? "Tela" : "Cam") : label}</span>
      <div className="risk-stream-window-actions" onPointerDown={(event) => event.stopPropagation()}>
        <button type="button" title={layout.minimized ? "Restaurar janela" : "Minimizar janela"} aria-label={layout.minimized ? `Restaurar ${label}` : `Minimizar ${label}`} onClick={() => setLayout((v) => ({ ...v, minimized: !v.minimized, maximized: false }))}>
          {layout.minimized ? <Plus size={12}/> : <Minus size={12}/>}
        </button>
        {!layout.minimized && <button type="button" title={layout.maximized ? "Restaurar tamanho" : "Maximizar janela"} aria-label={layout.maximized ? `Restaurar ${label}` : `Maximizar ${label}`} onClick={() => setLayout((v) => ({ ...v, maximized: !v.maximized, minimized: false }))}>
          {layout.maximized ? <Minimize2 size={12}/> : <Maximize size={12}/>}
        </button>}
      </div>
    </div>
    <video ref={videoRef} autoPlay playsInline muted className={`risk-stream-window-video ${kind}`} />
    {!layout.minimized && !layout.maximized && <button type="button" className="risk-stream-window-resize" aria-label={`Redimensionar ${label}`} title="Arraste para redimensionar" onPointerDown={(event) => startPointer(event, "resize")}/>}
  </div>;
}

export function IndependentStreamWindows({ camera, screen, participantId }: {
  camera: MediaStream; screen: MediaStream; participantId: string;
}) {
  return <div className="risk-independent-streams">
    <StreamWindow kind="screen" stream={screen} storageKey={`risk.streamWindow.${participantId}.screen`} label="Tela compartilhada" zIndex={1}/>
    <StreamWindow kind="camera" stream={camera} storageKey={`risk.streamWindow.${participantId}.camera`} label="Câmera" zIndex={3}/>
  </div>;
}
