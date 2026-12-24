import type { View } from "./controller.js";
import { firstAtOrAfter } from "./rows.js";

export interface YExtentOptions {
  /** Indices of the signals to include, in the view's signal order. Default: all. */
  signalIndices?: readonly number[];
  /** Fraction of the value span added below the min and above the max. Default 0.05. */
  padding?: number;
}

/**
 * The y range of a view's values inside the window `[start, end]` (source time units),
 * widened by `padding` on each side. Nulls (NaN) are skipped. A flat line is padded by a
 * fraction of its value (or by 1 at zero). Undefined when the window holds no value.
 */
export function yExtent(view: View, start: number, end: number, options: YExtentOptions = {}): { min: number; max: number } | undefined {
  const { signalIndices = view.values.map((_, s) => s), padding = 0.05 } = options;
  const { time } = view;
  let min = Infinity;
  let max = -Infinity;
  for (let i = firstAtOrAfter(time, start); i < time.length && time[i] <= end; i++) {
    for (const s of signalIndices) {
      const v = view.values[s][i];
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  if (min > max) return undefined;
  const pad = (max - min || Math.abs(min) || 1) * padding;
  return { min: min - pad, max: max + pad };
}
