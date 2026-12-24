import { expect, test } from "vitest";
import { PROTOCOL_VERSION, timeToFloat, unitsPer } from "../src/index.js";

test("speaks protocol version 1", () => {
  expect(PROTOCOL_VERSION).toBe(1);
});

test("timeToFloat converts int64 source time to chart floats", () => {
  // ns epoch near 2026 as seconds: exact to the float's own resolution, not Number(bigint)'s.
  const ns = BigInt64Array.of(1_780_000_000_000_000_000n, 1_780_000_000_000_000_500n, 1_780_000_001_500_000_000n);
  expect([...timeToFloat(ns, unitsPer("s", "ns"))]).toEqual([1_780_000_000, 1_780_000_000 + 5e-7, 1_780_000_001.5]);
  expect([...timeToFloat(BigInt64Array.of(1_700_000_000_000_250n), unitsPer("ms", "us"))]).toEqual([1_700_000_000_000.25]);
  // A unit coarser than the axis, and a unitless source.
  expect([...timeToFloat(BigInt64Array.of(3n), unitsPer("ms", "s"))]).toEqual([3000]);
  expect([...timeToFloat(BigInt64Array.of(7n), unitsPer("ms", "unitless"))]).toEqual([7]);
  expect(timeToFloat(new BigInt64Array(), 1000).length).toBe(0);
});
