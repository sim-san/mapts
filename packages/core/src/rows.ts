import type { TimeUnit } from "./transport.js";

/** Rows ordered by time: one time array and one value array per signal. A null value is NaN. */
export interface Rows {
  time: BigInt64Array;
  /** One array per signal. */
  values: Float64Array[];
}

/** The first index whose time is at least `t` (binary search over times in increasing order). */
export function firstAtOrAfter(time: BigInt64Array, t: bigint | number): number {
  let lo = 0;
  let hi = time.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (time[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Source time units in one second (`"s"`) or one millisecond (`"ms"`): the factor between
 * a chart's float x axis and source time. A unitless source maps 1:1 onto x.
 */
export function unitsPer(to: "s" | "ms", unit: TimeUnit | undefined): number {
  const perSecond = { s: 1, ms: 1e3, us: 1e6, ns: 1e9 }[unit as string];
  return perSecond === undefined ? 1 : perSecond / (to === "ms" ? 1e3 : 1);
}

/**
 * int64 source time as floats for a chart's x axis, `per` source units each (see `unitsPer`).
 * Converting relative to the first row keeps the int64 -> float step exact within 2^53
 * units of it (~104 days of ns). The floats themselves hold ~0.24 µs near 2026 as seconds,
 * so ns sources cannot be told apart below that on the x axis.
 */
export function timeToFloat(time: BigInt64Array, per: number): Float64Array {
  if (time.length === 0) return new Float64Array();
  // A unit coarser than the axis (s shown as ms): a plain exact multiply.
  if (per < 1) return Float64Array.from(time, (t) => Number(t) / per);
  const big = BigInt(per);
  const origin = (time[0] / big) * big;
  const originFloat = Number(origin / big);
  return Float64Array.from(time, (t) => originFloat + Number(t - origin) / per);
}
