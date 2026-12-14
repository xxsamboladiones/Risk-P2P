/**
 * tile-window-layout.ts
 *
 * Pure layout logic for the per-tile window management system (Patch 3.0).
 *
 * This module is intentionally free of React, DOM and MediaStream references.
 * Every function takes plain numbers / strings and returns plain values so
 * the logic can be unit-tested in a Node environment without a browser.
 *
 * Responsibilities
 * ────────────────
 * - WindowState: per-tile minimize / maximize / restore state
 * - Snap zones: detect which snap zone a dragged PiP is closest to
 * - Side-by-side layout: calculate CSS proportions for camera | screen split
 * - Persistence helpers: serialize / deserialize saved layout prefs
 */

// ─── Window state ─────────────────────────────────────────────────────────────

export type WindowMode = "normal" | "minimized" | "maximized";

export type TileWindowState = {
  mode: WindowMode;
  /** Saved pip position before the last maximize — used to restore on un-maximize. */
  savedPipPosition?: { x: number; y: number };
  /** Saved pip width % before the last maximize. */
  savedPipWidthPct?: number;
};

export const DEFAULT_TILE_WINDOW_STATE: TileWindowState = { mode: "normal" };

/** Returns the new state after toggling the given mode. */
export function toggleWindowMode(
  current: TileWindowState,
  action: "minimize" | "maximize" | "restore",
  currentPipPosition?: { x: number; y: number },
  currentPipWidthPct?: number,
): TileWindowState {
  if (action === "minimize") {
    if (current.mode === "minimized") return { ...current, mode: "normal" };
    return { mode: "minimized" };
  }
  if (action === "maximize") {
    if (current.mode === "maximized") {
      // Toggle maximize off → restore saved position.
      return {
        mode: "normal",
        savedPipPosition: current.savedPipPosition,
        savedPipWidthPct: current.savedPipWidthPct,
      };
    }
    return {
      mode: "maximized",
      savedPipPosition: currentPipPosition,
      savedPipWidthPct: currentPipWidthPct,
    };
  }
  // restore
  return {
    mode: "normal",
    savedPipPosition: current.savedPipPosition,
    savedPipWidthPct: current.savedPipWidthPct,
  };
}

// ─── Snap zones ───────────────────────────────────────────────────────────────

/**
 * The four snap zones are defined by which edge of the tile the PiP would snap
 * to. "none" means free positioning (more than snapThresholdPct away from any
 * edge).
 */
export type SnapZone = "left" | "right" | "top" | "bottom" | "none";

/**
 * Determines which snap zone a PiP drag position is closest to, given its
 * normalised position (0–100 on each axis, 0,0 = top-left corner).
 *
 * @param pipX          Current normalised X position (0–100).
 * @param pipY          Current normalised Y position (0–100).
 * @param thresholdPct  Distance from edge (in % units) that triggers a snap.
 *                      Defaults to 15.
 */
export function detectSnapZone(
  pipX: number,
  pipY: number,
  thresholdPct = 15,
): SnapZone {
  const distLeft = pipX;
  const distRight = 100 - pipX;
  const distTop = pipY;
  const distBottom = 100 - pipY;

  const minDist = Math.min(distLeft, distRight, distTop, distBottom);
  if (minDist > thresholdPct) return "none";

  if (minDist === distLeft) return "left";
  if (minDist === distRight) return "right";
  if (minDist === distTop) return "top";
  return "bottom";
}

/**
 * Returns whether the snap zone hint should be shown to the user.
 * We show it whenever the pip is being dragged AND within snap distance.
 */
export function shouldShowSnapHint(
  isDragging: boolean,
  snapZone: SnapZone,
): boolean {
  return isDragging && snapZone !== "none";
}

/**
 * Snaps a pip position to the edge of its snap zone.
 * Returns the unchanged position when zone is "none".
 */
export function applySnap(
  pipX: number,
  pipY: number,
  zone: SnapZone,
  edgePct = 2,
): { x: number; y: number } {
  if (zone === "left") return { x: edgePct, y: pipY };
  if (zone === "right") return { x: 100 - edgePct, y: pipY };
  if (zone === "top") return { x: pipX, y: edgePct };
  if (zone === "bottom") return { x: pipX, y: 100 - edgePct };
  return { x: pipX, y: pipY };
}

// ─── Side-by-side layout ──────────────────────────────────────────────────────

/**
 * Disposition of camera relative to screen in side-by-side mode.
 * "pip" is the existing overlay mode (camera on top of screen).
 */
export type SideBySideArrangement = "left" | "right" | "top" | "bottom" | "pip";

export type SideBySideLayout = {
  /** CSS grid-template-columns value for the tile container. */
  gridTemplateColumns: string;
  /** CSS grid-template-rows value for the tile container. */
  gridTemplateRows: string;
  /** Grid column for the camera video element (1-based). */
  cameraColumn: string;
  /** Grid row for the camera video element (1-based). */
  cameraRow: string;
  /** Grid column for the screen video element (1-based). */
  screenColumn: string;
  /** Grid row for the screen video element (1-based). */
  screenRow: string;
};

/**
 * Computes a CSS grid layout for simultaneous camera + screen display.
 *
 * @param arrangement  Where to place the camera relative to the screen.
 * @param cameraShare  Fraction of the tile taken by the camera (0.1 – 0.9).
 *                     Defaults to 0.3 (30%).
 */
export function computeSideBySideLayout(
  arrangement: SideBySideArrangement,
  cameraShare = 0.3,
): SideBySideLayout {
  const share = Math.min(0.9, Math.max(0.1, cameraShare));
  const screenShare = 1 - share;
  const cameraFr = `${Math.round(share * 100)}fr`;
  const screenFr = `${Math.round(screenShare * 100)}fr`;

  if (arrangement === "left") {
    return {
      gridTemplateColumns: `${cameraFr} ${screenFr}`,
      gridTemplateRows: "1fr",
      cameraColumn: "1",
      cameraRow: "1",
      screenColumn: "2",
      screenRow: "1",
    };
  }
  if (arrangement === "right") {
    return {
      gridTemplateColumns: `${screenFr} ${cameraFr}`,
      gridTemplateRows: "1fr",
      cameraColumn: "2",
      cameraRow: "1",
      screenColumn: "1",
      screenRow: "1",
    };
  }
  if (arrangement === "top") {
    return {
      gridTemplateColumns: "1fr",
      gridTemplateRows: `${cameraFr} ${screenFr}`,
      cameraColumn: "1",
      cameraRow: "1",
      screenColumn: "1",
      screenRow: "2",
    };
  }
  if (arrangement === "bottom") {
    return {
      gridTemplateColumns: "1fr",
      gridTemplateRows: `${screenFr} ${cameraFr}`,
      cameraColumn: "1",
      cameraRow: "2",
      screenColumn: "1",
      screenRow: "1",
    };
  }
  // "pip" — no grid split, falls back to the existing PiP overlay logic
  return {
    gridTemplateColumns: "1fr",
    gridTemplateRows: "1fr",
    cameraColumn: "1",
    cameraRow: "1",
    screenColumn: "1",
    screenRow: "1",
  };
}

// ─── Persistence ──────────────────────────────────────────────────────────────

export type PersistedWindowPrefs = {
  windowMode: WindowMode;
  pipPosition: { x: number; y: number };
  pipWidthPct: number;
  arrangement: SideBySideArrangement;
};

export function serializeWindowPrefs(prefs: PersistedWindowPrefs): string {
  return JSON.stringify(prefs);
}

export function deserializeWindowPrefs(raw: string | null): PersistedWindowPrefs | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<PersistedWindowPrefs>;
    if (
      !isWindowMode(value.windowMode) ||
      typeof value.pipPosition?.x !== "number" ||
      typeof value.pipPosition?.y !== "number" ||
      typeof value.pipWidthPct !== "number" ||
      !isArrangement(value.arrangement)
    ) return null;
    return {
      windowMode: value.windowMode,
      pipPosition: { x: clampPct(value.pipPosition.x), y: clampPct(value.pipPosition.y) },
      pipWidthPct: clampPct(value.pipWidthPct),
      arrangement: value.arrangement,
    };
  } catch {
    return null;
  }
}

function isWindowMode(value: unknown): value is WindowMode {
  return value === "normal" || value === "minimized" || value === "maximized";
}

function isArrangement(value: unknown): value is SideBySideArrangement {
  return value === "left" || value === "right" || value === "top" || value === "bottom" || value === "pip";
}

function clampPct(value: number): number {
  return Math.min(100, Math.max(0, Number.isFinite(value) ? value : 0));
}

/**
 * Checks whether the restored layout fits within the current tile dimensions.
 * If the saved pip position would put the pip outside the tile (e.g. the user
 * resized the window), it returns a clamped position instead.
 */
export function clampRestoredLayout(
  prefs: PersistedWindowPrefs,
): PersistedWindowPrefs {
  return {
    ...prefs,
    pipPosition: {
      x: clampPct(prefs.pipPosition.x),
      y: clampPct(prefs.pipPosition.y),
    },
    pipWidthPct: Math.min(55, Math.max(12, prefs.pipWidthPct)),
  };
}
