/** Pure tile-pyramid math: level selection and tile windows. */

export interface IdealLevelInput {
  /** N, the number of signals requested; M4 yields up to 4 rows per signal per bucket (C = 4·N). */
  signalCount: number;
  /** Plot width in device pixels. */
  canvasPx: number;
  /** R, the source's full time span (last time minus first). */
  sourceSpan: number;
  /** P, most rows per request. */
  maxPoints: number;
  /** The visible window's span. */
  span: number;
}

/** The continuous level at which one tile bucket covers about one device pixel. */
export function idealLevel({ signalCount, canvasPx, sourceSpan, maxPoints, span }: IdealLevelInput): number {
  return Math.log2((4 * signalCount * canvasPx * sourceSpan) / (maxPoints * span));
}

/** The source's time anchor: T0 (first time) and R (full span), from `meta`. */
export interface Pyramid {
  start: bigint;
  span: bigint;
}

/**
 * The deepest level whose tiles are still at least one time unit wide, and at most 52,
 * so tile indices (below 2^level) and their children's stay exact in a Number.
 */
export function deepestLevel({ span }: Pyramid): number {
  return span > 0n ? Math.min(span.toString(2).length - 1, 52) : 0;
}

/** Tile (level, index) covers `[T0 + i·R/2^level, T0 + (i+1)·R/2^level]`, widened outward to integers. */
export function tileWindow({ start, span }: Pyramid, level: number, index: number): { start: bigint; end: bigint } {
  const scale = 1n << BigInt(level);
  const ceilDiv = (a: bigint) => (a + scale - 1n) / scale;
  return { start: start + (BigInt(index) * span) / scale, end: start + ceilDiv(BigInt(index + 1) * span) };
}

/**
 * Indices of the tiles at `level` that the window `[from, to]` touches, clamped to the pyramid.
 * Few for a planned level: it is at most 0.5 + hysteresis above the ideal level, so at most
 * about 2^(0.5 + hysteresis) · 4N · canvas px / P + 2 tiles.
 */
export function visibleTiles({ start, span }: Pyramid, level: number, from: number, to: number): number[] {
  const count = 2 ** level;
  if (count === 1) return [0];
  // In bigint: a float holds neither large times nor tile widths exactly. Rows sit at whole times.
  const index = (t: number) => Math.min(Math.max(Number(((BigInt(Math.floor(t)) - start) * BigInt(count)) / span), 0), count - 1);
  const first = index(from);
  const last = index(to);
  return Array.from({ length: last - first + 1 }, (_, k) => first + k);
}

export interface PlanLevelInput {
  ideal: number;
  current: number;
  hysteresis: number;
  maxLevel: number;
}

/** Keep `current` while within `0.5 + hysteresis` of `ideal`, else the rounded ideal; clamped to `[0, maxLevel]`. */
export function planLevel({ ideal, current, hysteresis, maxLevel }: PlanLevelInput): number {
  const level = Math.abs(ideal - current) <= 0.5 + hysteresis ? current : Math.round(ideal);
  return Math.min(Math.max(level, 0), maxLevel);
}
