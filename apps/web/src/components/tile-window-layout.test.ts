import { describe, expect, it } from "vitest";
import {
  applySnap,
  clampRestoredLayout,
  computeSideBySideLayout,
  DEFAULT_TILE_WINDOW_STATE,
  deserializeWindowPrefs,
  detectSnapZone,
  serializeWindowPrefs,
  shouldShowSnapHint,
  toggleWindowMode,
  type PersistedWindowPrefs,
} from "./tile-window-layout";

// ─── toggleWindowMode ─────────────────────────────────────────────────────────

describe("toggleWindowMode — minimize", () => {
  it("minimiza uma janela normal", () => {
    expect(toggleWindowMode(DEFAULT_TILE_WINDOW_STATE, "minimize")).toMatchObject({ mode: "minimized" });
  });

  it("restaura ao minimizar uma janela já minimizada (toggle)", () => {
    const minimized = { mode: "minimized" as const };
    expect(toggleWindowMode(minimized, "minimize")).toMatchObject({ mode: "normal" });
  });

  it("minimizar não preserva posição do pip", () => {
    const state = toggleWindowMode(DEFAULT_TILE_WINDOW_STATE, "minimize");
    expect(state.savedPipPosition).toBeUndefined();
  });
});

describe("toggleWindowMode — maximize", () => {
  it("maximiza uma janela normal e salva posição atual do pip", () => {
    const pos = { x: 25, y: 75 };
    const state = toggleWindowMode(DEFAULT_TILE_WINDOW_STATE, "maximize", pos, 30);
    expect(state.mode).toBe("maximized");
    expect(state.savedPipPosition).toEqual(pos);
    expect(state.savedPipWidthPct).toBe(30);
  });

  it("maximizar novamente restaura ao modo normal (toggle)", () => {
    const maximized = {
      mode: "maximized" as const,
      savedPipPosition: { x: 10, y: 90 },
      savedPipWidthPct: 24,
    };
    const state = toggleWindowMode(maximized, "maximize");
    expect(state.mode).toBe("normal");
    expect(state.savedPipPosition).toEqual({ x: 10, y: 90 });
  });

  it("maximiza sem posição — savedPipPosition é undefined", () => {
    const state = toggleWindowMode(DEFAULT_TILE_WINDOW_STATE, "maximize");
    expect(state.mode).toBe("maximized");
    expect(state.savedPipPosition).toBeUndefined();
  });
});

describe("toggleWindowMode — restore", () => {
  it("restaura de qualquer modo para normal", () => {
    expect(toggleWindowMode({ mode: "minimized" }, "restore")).toMatchObject({ mode: "normal" });
    expect(toggleWindowMode({ mode: "maximized" }, "restore")).toMatchObject({ mode: "normal" });
    expect(toggleWindowMode(DEFAULT_TILE_WINDOW_STATE, "restore")).toMatchObject({ mode: "normal" });
  });

  it("preserva savedPipPosition ao restaurar", () => {
    const state = {
      mode: "maximized" as const,
      savedPipPosition: { x: 5, y: 95 },
      savedPipWidthPct: 20,
    };
    const restored = toggleWindowMode(state, "restore");
    expect(restored.savedPipPosition).toEqual({ x: 5, y: 95 });
  });
});

// ─── detectSnapZone ───────────────────────────────────────────────────────────

describe("detectSnapZone", () => {
  it("detecta zona esquerda", () => {
    expect(detectSnapZone(5, 50)).toBe("left");
  });

  it("detecta zona direita", () => {
    expect(detectSnapZone(97, 50)).toBe("right");
  });

  it("detecta zona superior", () => {
    expect(detectSnapZone(50, 3)).toBe("top");
  });

  it("detecta zona inferior", () => {
    expect(detectSnapZone(50, 96)).toBe("bottom");
  });

  it("retorna 'none' quando longe de todas as bordas", () => {
    expect(detectSnapZone(50, 50)).toBe("none");
    expect(detectSnapZone(30, 40)).toBe("none");
  });

  it("retorna 'none' para posição fora do limiar (distância > threshold)", () => {
    // At exactly distance=15 (equals threshold), snap does trigger.
    // At distance=16 (above threshold), snap does not trigger.
    expect(detectSnapZone(16, 50)).toBe("none");
    expect(detectSnapZone(50, 16)).toBe("none");
  });

  it("suporta threshold personalizado", () => {
    // With threshold=5, position 10,50 is NOT within 5 of left edge.
    expect(detectSnapZone(10, 50, 5)).toBe("none");
    // Position 2,50 IS within 5 of left edge.
    expect(detectSnapZone(2, 50, 5)).toBe("left");
  });
});

// ─── shouldShowSnapHint ───────────────────────────────────────────────────────

describe("shouldShowSnapHint", () => {
  it("mostra hint quando está arrastando e há zona", () => {
    expect(shouldShowSnapHint(true, "left")).toBe(true);
  });

  it("não mostra hint quando não está arrastando", () => {
    expect(shouldShowSnapHint(false, "left")).toBe(false);
  });

  it("não mostra hint quando zona é 'none'", () => {
    expect(shouldShowSnapHint(true, "none")).toBe(false);
  });
});

// ─── applySnap ────────────────────────────────────────────────────────────────

describe("applySnap", () => {
  it("snap à esquerda mantém Y e aplica edgePct ao X", () => {
    const result = applySnap(8, 50, "left", 2);
    expect(result).toEqual({ x: 2, y: 50 });
  });

  it("snap à direita", () => {
    expect(applySnap(90, 50, "right", 2)).toEqual({ x: 98, y: 50 });
  });

  it("snap ao topo", () => {
    expect(applySnap(50, 5, "top", 2)).toEqual({ x: 50, y: 2 });
  });

  it("snap ao fundo", () => {
    expect(applySnap(50, 95, "bottom", 2)).toEqual({ x: 50, y: 98 });
  });

  it("sem snap retorna posição original", () => {
    expect(applySnap(50, 50, "none")).toEqual({ x: 50, y: 50 });
  });
});

// ─── computeSideBySideLayout ─────────────────────────────────────────────────

describe("computeSideBySideLayout", () => {
  it("câmera à esquerda: câmera na coluna 1, tela na coluna 2", () => {
    const layout = computeSideBySideLayout("left", 0.3);
    expect(layout.cameraColumn).toBe("1");
    expect(layout.screenColumn).toBe("2");
    expect(layout.gridTemplateRows).toBe("1fr");
    // Camera takes 30% → 30fr, screen takes 70fr
    expect(layout.gridTemplateColumns).toBe("30fr 70fr");
  });

  it("câmera à direita: câmera na coluna 2, tela na coluna 1", () => {
    const layout = computeSideBySideLayout("right", 0.3);
    expect(layout.cameraColumn).toBe("2");
    expect(layout.screenColumn).toBe("1");
  });

  it("câmera em cima: câmera na linha 1, tela na linha 2", () => {
    const layout = computeSideBySideLayout("top", 0.3);
    expect(layout.cameraRow).toBe("1");
    expect(layout.screenRow).toBe("2");
    expect(layout.gridTemplateColumns).toBe("1fr");
  });

  it("câmera embaixo: câmera na linha 2, tela na linha 1", () => {
    const layout = computeSideBySideLayout("bottom", 0.3);
    expect(layout.cameraRow).toBe("2");
    expect(layout.screenRow).toBe("1");
  });

  it("pip: retorna grid 1×1 (overlay existente)", () => {
    const layout = computeSideBySideLayout("pip");
    expect(layout.gridTemplateColumns).toBe("1fr");
    expect(layout.gridTemplateRows).toBe("1fr");
    expect(layout.cameraColumn).toBe("1");
    expect(layout.screenColumn).toBe("1");
  });

  it("cameraShare é limitado a 0.1–0.9", () => {
    const tooSmall = computeSideBySideLayout("left", 0.01);
    const tooLarge = computeSideBySideLayout("left", 0.99);
    expect(tooSmall.gridTemplateColumns).toBe("10fr 90fr");
    expect(tooLarge.gridTemplateColumns).toBe("90fr 10fr");
  });
});

// ─── Persistence ──────────────────────────────────────────────────────────────

const VALID_PREFS: PersistedWindowPrefs = {
  windowMode: "normal",
  pipPosition: { x: 25, y: 75 },
  pipWidthPct: 30,
  arrangement: "left",
};

describe("serializeWindowPrefs / deserializeWindowPrefs", () => {
  it("serializa e desserializa sem perda de dados", () => {
    const raw = serializeWindowPrefs(VALID_PREFS);
    expect(deserializeWindowPrefs(raw)).toEqual(VALID_PREFS);
  });

  it("retorna null para string inválida", () => {
    expect(deserializeWindowPrefs("not-json")).toBeNull();
    expect(deserializeWindowPrefs(null)).toBeNull();
  });

  it("retorna null quando campo obrigatório está ausente", () => {
    const { windowMode: _wm, ...noMode } = VALID_PREFS;
    expect(deserializeWindowPrefs(JSON.stringify(noMode))).toBeNull();
  });

  it("retorna null quando windowMode é inválido", () => {
    expect(deserializeWindowPrefs(JSON.stringify({ ...VALID_PREFS, windowMode: "floating" }))).toBeNull();
  });

  it("retorna null quando arrangement é inválido", () => {
    expect(deserializeWindowPrefs(JSON.stringify({ ...VALID_PREFS, arrangement: "diagonal" }))).toBeNull();
  });

  it("valores de posição são pinçados entre 0 e 100", () => {
    const raw = JSON.stringify({ ...VALID_PREFS, pipPosition: { x: -50, y: 150 } });
    const result = deserializeWindowPrefs(raw);
    expect(result?.pipPosition).toEqual({ x: 0, y: 100 });
  });
});

describe("clampRestoredLayout", () => {
  it("mantém layout válido sem alteração", () => {
    expect(clampRestoredLayout(VALID_PREFS)).toEqual(VALID_PREFS);
  });

  it("limita pipWidthPct ao intervalo 12–55", () => {
    expect(clampRestoredLayout({ ...VALID_PREFS, pipWidthPct: 2 }).pipWidthPct).toBe(12);
    expect(clampRestoredLayout({ ...VALID_PREFS, pipWidthPct: 90 }).pipWidthPct).toBe(55);
  });

  it("limita posição do pip entre 0 e 100", () => {
    const result = clampRestoredLayout({ ...VALID_PREFS, pipPosition: { x: -10, y: 110 } });
    expect(result.pipPosition).toEqual({ x: 0, y: 100 });
  });
});
