export type PipPosition = {
  x: number;
  y: number;
};

export type PipResizeCorner = {
  horizontal: "left" | "right";
  vertical: "top" | "bottom";
  dirX: 1 | -1;
  dirY: 1 | -1;
};

export const MIN_PIP_WIDTH_PCT = 12;
export const MAX_PIP_WIDTH_PCT = 55;
export const DEFAULT_PIP_WIDTH_PCT = 24;
export const PIP_WIDTH_STEP = 5;
export const DEFAULT_PIP_POSITION: PipPosition = { x: 0, y: 100 };

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clampPipWidthPct(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_PIP_WIDTH_PCT;
  return Math.round(clamp(value, MIN_PIP_WIDTH_PCT, MAX_PIP_WIDTH_PCT) * 10) / 10;
}

export function clampPipPosition(position: PipPosition): PipPosition {
  return {
    x: Number.isFinite(position.x) ? Math.round(clamp(position.x, 0, 100) * 10) / 10 : DEFAULT_PIP_POSITION.x,
    y: Number.isFinite(position.y) ? Math.round(clamp(position.y, 0, 100) * 10) / 10 : DEFAULT_PIP_POSITION.y,
  };
}

/**
 * Posiciona a alça de redimensionamento no canto voltado para o centro do tile,
 * garantindo que expandir a câmera não a empurre para fora da borda.
 */
export function pipResizeHandleCorner(position: PipPosition): PipResizeCorner {
  const onLeft = position.x < 50;
  const onTop = position.y < 50;
  return {
    horizontal: onLeft ? "right" : "left",
    vertical: onTop ? "bottom" : "top",
    dirX: onLeft ? 1 : -1,
    dirY: onTop ? 1 : -1,
  };
}

export function computeResizedPipWidthPct(params: {
  startWidthPx: number;
  tileWidthPx: number;
  deltaX: number;
  deltaY: number;
  dirX: 1 | -1;
  dirY: 1 | -1;
  aspectRatio?: number;
}): number {
  const tileWidth = Math.max(1, params.tileWidthPx);
  const aspectRatio = params.aspectRatio ?? 16 / 9;
  const deltaFromX = params.dirX * params.deltaX;
  const deltaFromY = params.dirY * params.deltaY * aspectRatio;
  const deltaWidth = Math.abs(deltaFromX) >= Math.abs(deltaFromY) ? deltaFromX : deltaFromY;
  const nextWidthPx = params.startWidthPx + deltaWidth;
  return clampPipWidthPct((nextWidthPx / tileWidth) * 100);
}

export function computeDraggedPipPosition(params: {
  startPos: PipPosition;
  tileWidthPx: number;
  tileHeightPx: number;
  pipWidthPx: number;
  pipHeightPx: number;
  paddingPx?: number;
  deltaX: number;
  deltaY: number;
}): PipPosition {
  const padding = params.paddingPx ?? 14;
  const availW = Math.max(1, params.tileWidthPx - padding * 2 - params.pipWidthPx);
  const availH = Math.max(1, params.tileHeightPx - padding * 2 - params.pipHeightPx);
  const startPxX = (clamp(params.startPos.x, 0, 100) / 100) * availW;
  const startPxY = (clamp(params.startPos.y, 0, 100) / 100) * availH;
  return clampPipPosition({
    x: ((startPxX + params.deltaX) / availW) * 100,
    y: ((startPxY + params.deltaY) / availH) * 100,
  });
}
