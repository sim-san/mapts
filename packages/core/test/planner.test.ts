// Seam 4: planner level selection, with worked numbers.
import { expect, test } from "vitest";
import { deepestLevel, idealLevel, planLevel } from "../src/planner.js";

test("ideal level is log2(4N · canvas px · R / (P · span))", () => {
  // 4·2 · 1000 · 1e6 / (32768 · 1e4) = 24.414..., log2 = 4.6096...
  expect(idealLevel({ signalCount: 2, canvasPx: 1000, sourceSpan: 1_000_000, maxPoints: 32_768, span: 10_000 })).toBeCloseTo(4.6096, 4);
  // Whole source on a 2048 px canvas with one signal: 4 · 2048 · R / (32768 · R) = 0.25, log2 = -2.
  expect(idealLevel({ signalCount: 1, canvasPx: 2048, sourceSpan: 5000, maxPoints: 32_768, span: 5000 })).toBe(-2);
});

test("keeps the current level while the ideal is within 0.5 + hysteresis", () => {
  expect(planLevel({ ideal: 4.6096, current: 4, hysteresis: 0.2, maxLevel: 20 })).toBe(4);
  expect(planLevel({ ideal: 3.35, current: 4, hysteresis: 0.2, maxLevel: 20 })).toBe(4);
});

test("switches to the rounded ideal once it is further than 0.5 + hysteresis away", () => {
  expect(planLevel({ ideal: 4.6096, current: 3, hysteresis: 0.2, maxLevel: 20 })).toBe(5);
  expect(planLevel({ ideal: 3.25, current: 4, hysteresis: 0.2, maxLevel: 20 })).toBe(3);
  // Without hysteresis the band is ±0.5: 4.6 is 0.6 from 4, so it switches.
  expect(planLevel({ ideal: 4.6096, current: 4, hysteresis: 0, maxLevel: 20 })).toBe(5);
});

test("clamps the level to [0, maxLevel]", () => {
  expect(planLevel({ ideal: -2, current: 3, hysteresis: 0.2, maxLevel: 20 })).toBe(0);
  expect(planLevel({ ideal: 12.4, current: 3, hysteresis: 0.2, maxLevel: 10 })).toBe(10);
});

test("the deepest level has tiles at least one time unit wide, and stops at 52 so tile indices stay exact", () => {
  expect(deepestLevel({ start: 0n, span: 1000n })).toBe(9); // 1000 / 2^9 = 1.95
  expect(deepestLevel({ start: 0n, span: 2n ** 53n })).toBe(52);
  expect(deepestLevel({ start: 0n, span: 2n ** 63n - 1n })).toBe(52);
});
