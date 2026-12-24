// Seam 2: the HTTP transport decodes golden Arrow responses written by Python
// (`pnpm fixtures` regenerates them; see python/scripts/write_golden_fixtures.py).
import { readFileSync } from "node:fs";
import { tableFromIPC, tableToIPC } from "@uwdata/flechette";
import { describe, expect, test } from "vitest";
import { httpTransport } from "../src/index.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));

/** A fetch that answers every request with `body` and records the requested URLs. */
function fakeFetch(body: string | Uint8Array | (() => Response)) {
  const urls: string[] = [];
  const fetch = async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return typeof body === "function" ? body() : new Response(body as BodyInit);
  };
  return { fetch: fetch as typeof globalThis.fetch, urls };
}

describe("window", () => {
  test("decodes a raw response into a BigInt64Array time and one Float64Array per signal", async () => {
    const { fetch } = fakeFetch(fixture("raw.arrows"));
    const data = await httpTransport("http://x/api", { fetch }).window({ signals: ["temp", "on", "count"], maxPoints: 100 });

    expect(data.samplingMode).toBe("raw");
    expect(data.time).toEqual(new BigInt64Array([10n, 20n, 30n, 40n]));
    expect(data.values).toEqual([
      new Float64Array([1.5, NaN, -3.25, 4]),
      new Float64Array([1, 0, 1, 1]),
      new Float64Array([7, 8, 9, 10]),
    ]);
  });

  test("decodes an empty response into zero-length columns", async () => {
    const { fetch } = fakeFetch(fixture("empty.arrows"));
    const data = await httpTransport("http://x/api", { fetch }).window({ signals: ["temp"], maxPoints: 100 });

    expect(data).toEqual({ time: new BigInt64Array(0), values: [new Float64Array(0)], samplingMode: "raw" });
  });

  test("keeps nanosecond times exact beyond Number's safe range", async () => {
    const { fetch } = fakeFetch(fixture("ns.arrows"));
    const data = await httpTransport("http://x/api", { fetch }).window({ signals: ["v"], maxPoints: 100 });

    expect(data.time).toEqual(new BigInt64Array([1_700_000_000_000_000_001n, 1_700_000_000_000_000_003n]));
    expect(data.values).toEqual([new Float64Array([0.1, 0.2])]);
  });

  test("decodes a downsampled response: M4 rows of every bucket, flagged downsample", async () => {
    const { fetch } = fakeFetch(fixture("downsample.arrows"));
    const data = await httpTransport("http://x/api", { fetch }).window({ signals: ["a", "b"], maxPoints: 16 });

    expect(data).toEqual({
      time: new BigInt64Array([0n, 30n, 49n, 50n, 99n]),
      values: [new Float64Array([0, 30, 49, 50, 99]), new Float64Array([-900, 0, -361, -400, -4761])],
      samplingMode: "downsample",
    });
  });

  test("requests repeated signals, bounds and max_points under the base URL", async () => {
    const { fetch, urls } = fakeFetch(fixture("raw.arrows"));
    await httpTransport("http://x/api/", { fetch }).window({ signals: ["temp", "on"], start: 5n, end: 9_007_199_254_740_993n, maxPoints: 64 });
    await httpTransport("http://x/api", { fetch }).window({ signals: ["temp"], maxPoints: 64 });

    expect(urls).toEqual([
      "http://x/api/window?signals=temp&signals=on&start=5&end=9007199254740993&max_points=64",
      "http://x/api/window?signals=temp&max_points=64",
    ]);
  });

  test("rejects a response from a different protocol major version", async () => {
    const table = tableFromIPC(fixture("raw.arrows"));
    table.schema.metadata!.set("protocol_version", "2");
    const { fetch } = fakeFetch(tableToIPC(table, { format: "stream" })!);

    await expect(httpTransport("http://x/api", { fetch }).window({ signals: ["temp"], maxPoints: 100 })).rejects.toThrow(
      /protocol mismatch: server speaks version 2, this client speaks major version 1/,
    );
  });

  test("an HTTP error rejects with the status and the server's detail", async () => {
    const { fetch } = fakeFetch(() => Response.json({ detail: "unknown signal 'x'" }, { status: 400 }));

    await expect(httpTransport("http://x/api", { fetch }).window({ signals: ["x"], maxPoints: 100 })).rejects.toThrow(
      /HTTP 400.*unknown signal 'x'/,
    );
  });
});

describe("meta", () => {
  const meta = (body: object | string) =>
    httpTransport("http://x/api", { fetch: fakeFetch(typeof body === "string" ? body : JSON.stringify(body)).fetch }).meta();

  test("decodes the source's metadata with exact int64 bounds", async () => {
    const body = `{"protocol_version": 1, "time_unit": "ns", "start": 1700000000000000001, "end": 1700000000000000003,
      "row_count": 2, "signals": [{"name": "v", "dtype": "DOUBLE"}]}`;

    expect(await meta(body)).toEqual({
      timeUnit: "ns",
      start: 1_700_000_000_000_000_001n,
      end: 1_700_000_000_000_000_003n,
      rowCount: 2,
      signals: [{ name: "v", dtype: "DOUBLE" }],
    });
  });

  test("an empty source has null bounds", async () => {
    const m = await meta({ protocol_version: 1, time_unit: "unitless", start: null, end: null, row_count: 0, signals: [] });
    expect([m.start, m.end]).toEqual([null, null]);
  });

  test("rejects a different protocol major version", async () => {
    await expect(meta({ protocol_version: 2, time_unit: "us", start: 0, end: 1, row_count: 2, signals: [] })).rejects.toThrow(
      /protocol mismatch/,
    );
  });
});
