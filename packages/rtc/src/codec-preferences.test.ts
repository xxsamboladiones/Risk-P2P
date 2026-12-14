import { describe, expect, it, vi } from "vitest";
import {
  applyContentHint,
  applyVideoCodecPreferences,
  preferredCodecNames,
  rankedVideoCodecs,
} from "./codec-preferences";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function codec(mimeType: string, sdpFmtpLine?: string): RTCRtpCodec {
  return { mimeType, clockRate: 90000, channels: undefined as unknown as number, sdpFmtpLine } as RTCRtpCodec;
}

function caps(...mimeTypes: string[]): RTCRtpCapabilities {
  return { codecs: mimeTypes.map((m) => codec(m)), headerExtensions: [] };
}

/** Minimal fake transceiver. currentDirection=null means "never negotiated". */
function makeTransceiver(
  kind: "video" | "audio" = "video",
  currentDirection: RTCRtpTransceiverDirection | null = null,
): RTCRtpTransceiver {
  const received: RTCRtpCodec[][] = [];
  return {
    receiver: { track: { kind } as MediaStreamTrack } as RTCRtpReceiver,
    currentDirection,
    setCodecPreferences: vi.fn((list: RTCRtpCodec[]) => { received.push([...list]); }),
    _received: received,
  } as unknown as RTCRtpTransceiver;
}

function makePc(transceivers: RTCRtpTransceiver[], signalingState: RTCSignalingState = "stable"): RTCPeerConnection {
  return {
    signalingState,
    getTransceivers: () => transceivers,
  } as unknown as RTCPeerConnection;
}

// ─── rankedVideoCodecs ────────────────────────────────────────────────────────

describe("rankedVideoCodecs — discovery", () => {
  it("retorna null quando capabilities é null (API indisponível)", () => {
    expect(rankedVideoCodecs("camera", null)).toBeNull();
  });

  it("retorna null para lista de codecs vazia", () => {
    expect(rankedVideoCodecs("camera", { codecs: [], headerExtensions: [] })).toBeNull();
  });

  it("retorna null quando só há codecs auxiliares e nenhum codec primário", () => {
    expect(rankedVideoCodecs("camera", caps("video/rtx", "video/red", "video/ulpfec"))).toBeNull();
  });
});

describe("rankedVideoCodecs — ordenação câmera (AV1 > VP9 > H264 > VP8)", () => {
  it("ranqueia AV1 antes de VP9, VP9 antes de H264, H264 antes de VP8", () => {
    const result = rankedVideoCodecs("camera", caps("video/VP8", "video/H264", "video/VP9", "video/AV1"));
    expect(result).not.toBeNull();
    const mimes = result!.map((c) => c.mimeType.toLowerCase());
    expect(mimes.indexOf("video/av1")).toBeLessThan(mimes.indexOf("video/vp9"));
    expect(mimes.indexOf("video/vp9")).toBeLessThan(mimes.indexOf("video/h264"));
    expect(mimes.indexOf("video/h264")).toBeLessThan(mimes.indexOf("video/vp8"));
  });

  it("câmera — AV1 é ranqueado antes de VP9 mesmo quando VP9 vem primeiro nas capabilities", () => {
    const result = rankedVideoCodecs("camera", caps("video/VP9", "video/AV1"));
    const mimes = result!.map((c) => c.mimeType.toLowerCase());
    expect(mimes[0]).toBe("video/av1");
  });
});

describe("rankedVideoCodecs — ordenação tela (VP9 > AV1 > H264 > VP8)", () => {
  it("screen — VP9 é ranqueado antes de AV1", () => {
    const result = rankedVideoCodecs("screen", caps("video/AV1", "video/VP9", "video/H264", "video/VP8"));
    expect(result).not.toBeNull();
    const mimes = result!.map((c) => c.mimeType.toLowerCase());
    expect(mimes.indexOf("video/vp9")).toBeLessThan(mimes.indexOf("video/av1"));
    expect(mimes.indexOf("video/av1")).toBeLessThan(mimes.indexOf("video/h264"));
    expect(mimes.indexOf("video/h264")).toBeLessThan(mimes.indexOf("video/vp8"));
  });
});

describe("rankedVideoCodecs — preservação de codecs auxiliares", () => {
  it("preserva RTX, RED e ULPFEC no final da lista", () => {
    const result = rankedVideoCodecs("camera", caps(
      "video/VP8", "video/rtx", "video/VP9", "video/red", "video/ulpfec",
    ));
    expect(result).not.toBeNull();
    const mimes = result!.map((c) => c.mimeType.toLowerCase());
    // Primary codecs must come before auxiliaries.
    const lastPrimary = Math.max(mimes.indexOf("video/vp8"), mimes.indexOf("video/vp9"));
    const firstAux = Math.min(mimes.indexOf("video/rtx"), mimes.indexOf("video/red"), mimes.indexOf("video/ulpfec"));
    expect(lastPrimary).toBeLessThan(firstAux);
    // All three auxiliaries must be present.
    expect(mimes).toContain("video/rtx");
    expect(mimes).toContain("video/red");
    expect(mimes).toContain("video/ulpfec");
  });

  it("preserva a ordem relativa dos codecs auxiliares entre si", () => {
    const result = rankedVideoCodecs("camera", caps(
      "video/VP8", "video/rtx", "video/red", "video/ulpfec",
    ));
    const mimes = result!.map((c) => c.mimeType.toLowerCase());
    const rtxIdx = mimes.indexOf("video/rtx");
    const redIdx = mimes.indexOf("video/red");
    const ulpIdx = mimes.indexOf("video/ulpfec");
    expect(rtxIdx).toBeLessThan(redIdx);
    expect(redIdx).toBeLessThan(ulpIdx);
  });

  it("preserva variantes dentro de cada família (múltiplos perfis H264)", () => {
    const c: RTCRtpCapabilities = {
      codecs: [
        codec("video/H264", "profile-level-id=42e01f"),  // constrained baseline
        codec("video/H264", "profile-level-id=640c1f"),  // high
        codec("video/VP8"),
      ],
      headerExtensions: [],
    };
    const result = rankedVideoCodecs("camera", c);
    // Both H264 variants must be present.
    expect(result!.filter((x) => x.mimeType.toLowerCase() === "video/h264")).toHaveLength(2);
  });});

describe("rankedVideoCodecs — fallback automático", () => {
  it("funciona com suporte parcial — somente VP8 (mínimo WebRTC)", () => {
    const result = rankedVideoCodecs("camera", caps("video/VP8"));
    expect(result).not.toBeNull();
    expect(result![0]!.mimeType.toLowerCase()).toBe("video/vp8");
  });

  it("funciona com suporte parcial — apenas VP8 e H264", () => {
    const result = rankedVideoCodecs("screen", caps("video/VP8", "video/H264"));
    expect(result).not.toBeNull();
    const mimes = result!.map((c) => c.mimeType.toLowerCase());
    // No AV1/VP9 → H264 should come first.
    expect(mimes[0]).toBe("video/h264");
  });

  it("codec não reconhecido permanece no resultado como auxiliar", () => {
    const result = rankedVideoCodecs("camera", caps("video/VP8", "video/H265"));
    expect(result).not.toBeNull();
    const mimes = result!.map((c) => c.mimeType.toLowerCase());
    // VP8 is primary → first; H265 is unknown → auxiliary → last.
    expect(mimes[0]).toBe("video/vp8");
    expect(mimes).toContain("video/h265");
  });
});

// ─── applyVideoCodecPreferences ───────────────────────────────────────────────

describe("applyVideoCodecPreferences — idempotência (aplicação duplicada)", () => {
  it("não chama setCodecPreferences duas vezes no mesmo transceiver", () => {
    const t = makeTransceiver("video", null);
    const pc = makePc([t]);
    const preferred = rankedVideoCodecs("camera", caps("video/VP9", "video/VP8"));
    if (!preferred) return; // capabilities API not available in test env

    // Provide capabilities explicitly so the function does not call RTCRtpSender.getCapabilities.
    // We test the WeakSet guard directly by calling applyVideoCodecPreferences twice.
    // Since RTCRtpSender is not available in the test env, we stub it.
    vi.stubGlobal("RTCRtpSender", {
      getCapabilities: () => caps("video/VP9", "video/VP8"),
    });
    try {
      applyVideoCodecPreferences(pc, "camera");
      applyVideoCodecPreferences(pc, "camera");
      // Should have been called exactly once.
      expect((t as unknown as { setCodecPreferences: ReturnType<typeof vi.fn> }).setCodecPreferences).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("applyVideoCodecPreferences — transceivers sem vídeo", () => {
  it("não toca transceivers de áudio", () => {
    const audio = makeTransceiver("audio", null);
    const video = makeTransceiver("video", null);
    const pc = makePc([audio, video]);
    vi.stubGlobal("RTCRtpSender", { getCapabilities: () => caps("video/VP9", "video/VP8") });
    try {
      applyVideoCodecPreferences(pc, "camera");
      expect((audio as unknown as { setCodecPreferences: ReturnType<typeof vi.fn> }).setCodecPreferences).not.toHaveBeenCalled();
      expect((video as unknown as { setCodecPreferences: ReturnType<typeof vi.fn> }).setCodecPreferences).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("applyVideoCodecPreferences — renegociação", () => {
  it("não aplica ao transceiver já negociado (currentDirection != null)", () => {
    const negotiated = makeTransceiver("video", "sendrecv");
    const pc = makePc([negotiated]);
    vi.stubGlobal("RTCRtpSender", { getCapabilities: () => caps("video/VP9", "video/VP8") });
    try {
      applyVideoCodecPreferences(pc, "camera");
      expect((negotiated as unknown as { setCodecPreferences: ReturnType<typeof vi.fn> }).setCodecPreferences).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("não chama setCodecPreferences quando signalingState é closed", () => {
    const t = makeTransceiver("video", null);
    const pc = makePc([t], "closed");
    vi.stubGlobal("RTCRtpSender", { getCapabilities: () => caps("video/VP9", "video/VP8") });
    try {
      applyVideoCodecPreferences(pc, "camera");
      expect((t as unknown as { setCodecPreferences: ReturnType<typeof vi.fn> }).setCodecPreferences).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("applyVideoCodecPreferences — sem capabilities disponíveis", () => {
  it("retorna silenciosamente quando RTCRtpSender.getCapabilities não existe", () => {
    const t = makeTransceiver("video", null);
    const pc = makePc([t]);
    // No RTCRtpSender stub → capabilities will be null → function returns early.
    expect(() => applyVideoCodecPreferences(pc, "camera")).not.toThrow();
    expect((t as unknown as { setCodecPreferences: ReturnType<typeof vi.fn> }).setCodecPreferences).not.toHaveBeenCalled();
  });
});

// ─── applyContentHint ────────────────────────────────────────────────────────

describe("applyContentHint", () => {
  it("aplica 'motion' à câmera", () => {
    const track = { kind: "video", contentHint: "" } as unknown as MediaStreamTrack;
    applyContentHint(track, "camera");
    expect((track as unknown as { contentHint: string }).contentHint).toBe("motion");
  });

  it("aplica 'detail' ao compartilhamento de tela", () => {
    const track = { kind: "video", contentHint: "" } as unknown as MediaStreamTrack;
    applyContentHint(track, "screen");
    expect((track as unknown as { contentHint: string }).contentHint).toBe("detail");
  });

  it("não toca tracks de áudio", () => {
    const track = { kind: "audio", contentHint: "speech" } as unknown as MediaStreamTrack;
    applyContentHint(track, "camera");
    expect((track as unknown as { contentHint: string }).contentHint).toBe("speech");
  });

  it("não lança mesmo quando contentHint não é suportado", () => {
    const track = {
      kind: "video",
      get contentHint() { return ""; },
      set contentHint(_v: string) { throw new Error("not supported"); },
    } as unknown as MediaStreamTrack;
    expect(() => applyContentHint(track, "screen")).not.toThrow();
  });
});

// ─── preferredCodecNames ─────────────────────────────────────────────────────

describe("preferredCodecNames", () => {
  it("retorna nomes únicos sem duplicatas", () => {
    vi.stubGlobal("RTCRtpSender", {
      getCapabilities: () => caps("video/AV1", "video/VP9", "video/H264", "video/H264", "video/VP8"),
    });
    try {
      const names = preferredCodecNames("camera");
      expect(names).toEqual(["AV1", "VP9", "H264", "VP8"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("retorna array vazio quando capabilities não está disponível", () => {
    // RTCRtpSender.getCapabilities not stubbed → returns []
    expect(preferredCodecNames("camera")).toEqual([]);
  });

  it("screen retorna VP9 antes de AV1", () => {
    vi.stubGlobal("RTCRtpSender", {
      getCapabilities: () => caps("video/AV1", "video/VP9", "video/H264", "video/VP8"),
    });
    try {
      const names = preferredCodecNames("screen");
      expect(names.indexOf("VP9")).toBeLessThan(names.indexOf("AV1"));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
