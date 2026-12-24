/**
 * The instants (epoch ms) that a value on a Plotly date axis can stand for, as `[earliest, latest]`.
 *
 * Plotly draws a number on a date axis at its local wall-clock time and reports axis ranges
 * as that time, "YYYY-MM-DD HH:MM:SS.ssss", with zero parts left off the end and no zone.
 * Such a string is one instant, except around a clock change: a time the clocks pass twice
 * is two instants, and for a time they skip the two returned lie on either side of the
 * change. A window from the earliest start to the latest end always covers what is on screen.
 */
export function instants(value: unknown): [earliest: number, latest: number] {
  if (typeof value === "number" || value instanceof Date) return [+value, +value];
  const [, date, hour = "00", minute = "00", second = "00", fraction = "0"] =
    /^(\d{4}-\d\d-\d\d)(?:[ T](\d\d)(?::(\d\d)(?::(\d\d)(?:\.(\d+))?)?)?)?/.exec(String(value)) ?? [];
  // The wall-clock time as if it were UTC. The fraction is added apart: Date drops what is below 1 ms.
  const wall = Date.parse(`${date}T${hour}:${minute}:${second}Z`) + Number(`0.${fraction}`) * 1000;
  // The zone's offsets shortly before and after are the only ones the time can have.
  const candidates = [wall - DAY, wall + DAY].map((near) => wall + offset(near));
  const shown = candidates.filter((t) => t - offset(t) === wall);
  const either = shown.length > 0 ? shown : candidates;
  return [Math.min(...either), Math.max(...either)];
}

/**
 * The first and last local time among the instants `x` (epoch ms, increasing), written as
 * Plotly writes an axis range, rounded outwards to its 0.1 ms. After a clock change these need
 * not belong to the first and last instant: a source that ends in the second pass of a
 * repeated hour has shown later times in the first.
 */
export function localExtent(x: Float64Array): [first: string, last: string] {
  const wall = (t: number) => t - offset(t);
  let [min, max] = [wall(x[0]), wall(x[x.length - 1])];
  if (offset(x[0]) !== offset(x[x.length - 1])) {
    for (const t of x) {
      min = Math.min(min, wall(t));
      max = Math.max(max, wall(t));
    }
  }
  return [written(Math.floor(min * 10)), written(Math.ceil(max * 10))];
}

/** Tenths of a ms of wall-clock time (as if UTC) as "YYYY-MM-DD HH:MM:SS.ssss". */
function written(tenths: number): string {
  const ms = Math.floor(tenths / 10);
  return new Date(ms).toISOString().slice(0, 23).replace("T", " ") + (tenths - ms * 10);
}

const DAY = 86_400_000;

/** Local time to UTC at the instant `t`, in ms. */
const offset = (t: number) => new Date(t).getTimezoneOffset() * 60_000;
