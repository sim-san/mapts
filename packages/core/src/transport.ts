import { tableFromIPC } from "@uwdata/flechette";

/** The mapts wire protocol major version this client speaks. */
export const PROTOCOL_VERSION = 1;

/** Unit of a source's int64 time values. */
export type TimeUnit = "s" | "ms" | "us" | "ns" | "unitless";

/** Whether a window's rows are every source row in it, or an M4 subset. */
export type SamplingMode = "raw" | "downsample";

/** A source's metadata (`GET <base>/meta`). */
export interface SourceMeta {
  timeUnit: TimeUnit;
  /** First and last time in the source; `null` for an empty source. */
  start: bigint | null;
  end: bigint | null;
  rowCount: number;
  signals: { name: string; dtype: string }[];
}

export interface WindowRequest {
  signals: readonly string[];
  /** Inclusive bounds; omitted means the source's first / last time. */
  start?: bigint;
  end?: bigint;
  maxPoints: number;
  signal?: AbortSignal;
}

/** Decoded window columns. A null signal value decodes to NaN. */
export interface WindowData {
  time: BigInt64Array;
  /** One array per requested signal, in request order. */
  values: Float64Array[];
  samplingMode: SamplingMode;
}

/** The client's way of getting a source's metadata and windows. */
export interface Transport {
  meta(signal?: AbortSignal): Promise<SourceMeta>;
  window(request: WindowRequest): Promise<WindowData>;
}

/** The server speaks a protocol major version this client does not. */
export class ProtocolVersionError extends Error {
  constructor(received: unknown) {
    super(`mapts protocol mismatch: server speaks version ${String(received)}, this client speaks major version ${PROTOCOL_VERSION}`);
    this.name = "ProtocolVersionError";
  }
}

function checkVersion(received: unknown): void {
  if (Number.parseInt(String(received), 10) !== PROTOCOL_VERSION) throw new ProtocolVersionError(received);
}

export interface HttpTransportOptions {
  /** Defaults to the global `fetch`. */
  fetch?: typeof globalThis.fetch;
}

/** Transport for the mapts HTTP protocol (docs/protocol.md) of the source at `baseUrl`. */
export function httpTransport(baseUrl: string, options: HttpTransportOptions = {}): Transport {
  const base = baseUrl.replace(/\/+$/, "");
  const fetch = options.fetch ?? globalThis.fetch.bind(globalThis);

  async function get(path: string, signal?: AbortSignal): Promise<Response> {
    const response = await fetch(`${base}/${path}`, { signal });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`mapts ${path.split("?")[0]} failed: HTTP ${response.status} ${detail}`.trimEnd());
    }
    return response;
  }

  return {
    async meta(signal) {
      const text = await (await get("meta", signal)).text();
      // int64 times exceed Number's exact range: read them from the JSON source text.
      const json = JSON.parse(text, (key, value, context?: { source?: string }) =>
        (key === "start" || key === "end") && value !== null ? BigInt(context?.source ?? Math.round(value)) : value,
      );
      checkVersion(json.protocol_version);
      return {
        timeUnit: json.time_unit,
        start: json.start,
        end: json.end,
        rowCount: json.row_count,
        signals: json.signals,
      };
    },

    async window({ signals, start, end, maxPoints, signal }) {
      const params = new URLSearchParams();
      for (const s of signals) params.append("signals", s);
      if (start !== undefined) params.set("start", String(start));
      if (end !== undefined) params.set("end", String(end));
      params.set("max_points", String(maxPoints));
      const bytes = new Uint8Array(await (await get(`window?${params}`, signal)).arrayBuffer());

      const table = tableFromIPC(bytes, { useBigInt: true });
      const metadata = table.schema.metadata ?? new Map<string, string>();
      checkVersion(metadata.get("protocol_version"));
      const [timeColumn, ...signalColumns] = table.children;
      // toArray() is zero-copy for a single null-free batch; otherwise copy into a typed array.
      const time = timeColumn.toArray();
      return {
        time: time instanceof BigInt64Array ? time : BigInt64Array.from(time as ArrayLike<bigint>),
        values: signalColumns.map((column) => {
          const values = column.toArray();
          return values instanceof Float64Array ? values : Float64Array.from(values as ArrayLike<number | null>, (v) => v ?? NaN);
        }),
        samplingMode: metadata.get("sampling_mode") as SamplingMode,
      };
    },
  };
}
