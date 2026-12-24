import type { SourceMeta, Transport, WindowData, WindowRequest } from "../src/index.js";

/** One source row: its time and one value per signal. */
export type Row = { t: bigint } & Record<string, number | bigint>;

/**
 * An in-memory transport over `rows` (sorted by time). Answers a window raw when it holds
 * at most `maxPoints` rows, else with `maxPoints` evenly spaced rows (first and last included).
 * Records each window request, and fails a request when `fail` returns an error.
 * With `latencyMs`, each window answers after that delay (a timer, so fake timers control it);
 * a request aborted meanwhile rejects with an AbortError and is recorded in `aborted`.
 */
export function fakeTransport(
  rows: Row[],
  signals: string[],
  fail?: (request: WindowRequest) => Error | undefined,
  latencyMs = 0,
) {
  const requests: Omit<WindowRequest, "signal">[] = [];
  const aborted: Omit<WindowRequest, "signal">[] = [];
  const transport: Transport = {
    async meta(): Promise<SourceMeta> {
      return {
        timeUnit: "unitless",
        start: rows.length ? rows[0].t : null,
        end: rows.length ? rows[rows.length - 1].t : null,
        rowCount: rows.length,
        signals: signals.map((name) => ({ name, dtype: "DOUBLE" })),
      };
    },
    async window(request): Promise<WindowData> {
      const { signal: _, ...recorded } = request;
      requests.push(recorded);
      if (latencyMs > 0) {
        await new Promise<void>((resolve, reject) => {
          const onAbort = () => {
            clearTimeout(timer);
            aborted.push(recorded);
            reject(new DOMException("aborted", "AbortError"));
          };
          const timer = setTimeout(() => {
            request.signal?.removeEventListener("abort", onAbort);
            resolve();
          }, latencyMs);
          request.signal?.addEventListener("abort", onAbort);
        });
      }
      const error = fail?.(request);
      if (error) throw error;
      let inWindow = rows.filter((r) => (request.start ?? r.t) <= r.t && r.t <= (request.end ?? r.t));
      const downsample = inWindow.length > request.maxPoints;
      if (downsample) {
        const n = inWindow.length;
        inWindow = Array.from({ length: request.maxPoints }, (_, k) => inWindow[Math.round((k * (n - 1)) / (request.maxPoints - 1))]);
      }
      return {
        time: BigInt64Array.from(inWindow, (r) => r.t),
        values: request.signals.map((s) => Float64Array.from(inWindow, (r) => Number(r[s]))),
        samplingMode: downsample ? "downsample" : "raw",
      };
    },
  };
  return { transport, requests, aborted };
}
