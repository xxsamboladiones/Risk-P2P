import { describe, expect, it } from "vitest";
import {
  clampPipPosition,
  clampPipWidthPct,
  computeDraggedPipPosition,
  computeResizedPipWidthPct,
  DEFAULT_PIP_WIDTH_PCT,
  MAX_PIP_WIDTH_PCT,
  MIN_PIP_WIDTH_PCT,
  pipResizeHandleCorner,
} from "./pip-layout";

describe("pip-layout", () => {
  it("limita a largura percentual dentro dos intervalos permitidos", () => {
    expect(clampPipWidthPct(4)).toBe(MIN_PIP_WIDTH_PCT);
    expect(clampPipWidthPct(90)).toBe(MAX_PIP_WIDTH_PCT);
    expect(clampPipWidthPct(32.34)).toBe(32.3);
    expect(clampPipWidthPct(Number.NaN)).toBe(DEFAULT_PIP_WIDTH_PCT);
  });

  it("limita a posição normalizada entre 0 e 100", () => {
    expect(clampPipPosition({ x: -20, y: 150 })).toEqual({ x: 0, y: 100 });
    expect(clampPipPosition({ x: 42.56, y: 73.12 })).toEqual({ x: 42.6, y: 73.1 });
  });

  it("escolhe o canto oposto à borda para a alça de redimensionamento", () => {
    expect(pipResizeHandleCorner({ x: 0, y: 100 })).toEqual({
      horizontal: "right",
      vertical: "top",
      dirX: 1,
      dirY: -1,
    });
    expect(pipResizeHandleCorner({ x: 100, y: 0 })).toEqual({
      horizontal: "left",
      vertical: "bottom",
      dirX: -1,
      dirY: 1,
    });
  });

  it("calcula novo tamanho ao arrastar a alça respeitando a direção do quadrante", () => {
    // Embaixo à esquerda: arrastar para direita (+100px) e para cima (-50px) aumenta o PiP.
    expect(computeResizedPipWidthPct({
      startWidthPx: 240,
      tileWidthPx: 1000,
      deltaX: 100,
      deltaY: -10,
      dirX: 1,
      dirY: -1,
    })).toBe(34);

    // Embaixo à direita: arrastar para esquerda (-100px) aumenta o PiP.
    expect(computeResizedPipWidthPct({
      startWidthPx: 240,
      tileWidthPx: 1000,
      deltaX: -100,
      deltaY: 0,
      dirX: -1,
      dirY: -1,
    })).toBe(34);
  });

  it("calcula a nova posição ao arrastar sem ultrapassar as bordas", () => {
    const moved = computeDraggedPipPosition({
      startPos: { x: 0, y: 100 },
      tileWidthPx: 1000,
      tileHeightPx: 600,
      pipWidthPx: 240,
      pipHeightPx: 135,
      paddingPx: 14,
      deltaX: 366, // metade da área disponível (1000 - 28 - 240 = 732 -> 366 = 50%)
      deltaY: -437, // toda área vertical disponível (600 - 28 - 135 = 437 -> 0%)
    });
    expect(moved).toEqual({ x: 50, y: 0 });
  });
});
