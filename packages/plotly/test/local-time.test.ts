// The time zone conversion, under several zones. vitest runs each test file in its own
// process, and Node re-reads the zone when TZ is assigned; the first test checks that it did.
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { instants, localExtent } from "../src/local-time.js";

const utc = (iso: string) => Date.parse(iso);
const pad = (n: number, digits = 2) => String(n).padStart(digits, "0");
/** An instant as Plotly writes it on a date axis: local wall-clock time. */
const shown = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
};

describe.each([
  ["UTC", 0, 0],
  ["Europe/Berlin", -60, -120],
  ["America/Los_Angeles", 480, 420],
  ["Asia/Kolkata", -330, -330],
  ["Australia/Lord_Howe", -660, -630], // summer in January, a DST step of half an hour
])("in %s", (zone, january, july) => {
  beforeAll(() => void vi.stubEnv("TZ", zone));
  afterAll(() => void vi.unstubAllEnvs());

  test("the zone is in effect", () => {
    expect([new Date(utc("2024-01-15T00:00Z")).getTimezoneOffset(), new Date(utc("2024-07-15T00:00Z")).getTimezoneOffset()]).toEqual([january, july]);
  });

  test("local time reads back as the instant it shows, all year round", () => {
    for (let t = utc("2024-01-01T00:10:05.250Z"); t < utc("2025-01-01T00:00Z"); t += 1_800_000) {
      const [earliest, latest] = instants(shown(t));
      // Two instants only where the clocks go back, and then `t` is one of them.
      expect(earliest === t || latest === t).toBe(true);
      expect(latest - earliest).toBeLessThanOrEqual(3_600_000);
      expect([shown(earliest), shown(latest)]).toEqual([shown(t), shown(t)]);
    }
  });

  test("a number or Date is the instant itself", () => {
    expect(instants(1_700_000_000_123.5)).toEqual([1_700_000_000_123.5, 1_700_000_000_123.5]);
    expect(instants(new Date(5))).toEqual([5, 5]);
  });
});

describe("in Europe/Berlin", () => {
  beforeAll(() => void vi.stubEnv("TZ", "Europe/Berlin"));
  afterAll(() => void vi.unstubAllEnvs());

  test.each([
    ["2024-07-01", "2024-06-30T22:00:00.000Z"],
    ["2024-07-01 14", "2024-07-01T12:00:00.000Z"],
    ["2024-07-01 14:30", "2024-07-01T12:30:00.000Z"],
    ["2024-07-01 14:30:05", "2024-07-01T12:30:05.000Z"],
    ["2024-07-01 14:30:05.1", "2024-07-01T12:30:05.100Z"],
    ["2024-07-01T14:30:05.123", "2024-07-01T12:30:05.123Z"],
    ["1969-12-31 23:59:59.5", "1969-12-31T22:59:59.500Z"],
  ])("reads Plotly's shortened form %s", (value, iso) => {
    expect(instants(value)).toEqual([utc(iso), utc(iso)]);
  });

  test("Plotly's fourth decimal, a tenth of a millisecond, is kept", () => {
    expect(instants("2024-07-01 14:30:05.1234")[0]).toBeCloseTo(utc("2024-07-01T12:30:05.123Z") + 0.4, 3);
  });

  test("a time the clocks pass twice gives both instants", () => {
    expect(instants("2024-10-27 02:30")).toEqual([utc("2024-10-27T00:30Z"), utc("2024-10-27T01:30Z")]);
  });

  test("a time the clocks skip gives instants on both sides of the change", () => {
    const [earliest, latest] = instants("2024-03-31 02:30");
    expect(earliest).toBeLessThan(utc("2024-03-31T01:00Z"));
    expect(latest).toBeGreaterThan(utc("2024-03-31T01:00Z"));
  });

  test("the extent of a source is written in local time, rounded outwards to 0.1 ms", () => {
    const extent = localExtent(new Float64Array([utc("2024-01-01T00:00Z") + 0.68, utc("2024-07-01T00:00Z") + 0.61]));
    expect(extent).toEqual(["2024-01-01 01:00:00.0006", "2024-07-01 02:00:00.0007"]);
  });

  test("a source that ends in the second pass of a repeated hour extends to the end of the first", () => {
    const x = Float64Array.from({ length: 13 }, (_, i) => utc("2024-10-27T00:00Z") + i * 360_000); // to 02:12, passing 02:54
    expect(localExtent(x)).toEqual(["2024-10-27 02:00:00.0000", "2024-10-27 02:54:00.0000"]);
  });

  test("anything else is not a time", () => {
    expect(instants("soon")).toEqual([NaN, NaN]);
    expect(instants(undefined)).toEqual([NaN, NaN]);
  });
});
