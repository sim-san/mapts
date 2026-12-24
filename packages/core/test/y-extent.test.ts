// Seam 4: the y-extent helper, a pure function over a view.
import { expect, test } from "vitest";
import { yExtent, type View } from "../src/index.js";

const view: View = {
  time: new BigInt64Array([0n, 10n, 20n, 30n, 40n]),
  values: [new Float64Array([100, 1, NaN, 3, -100]), new Float64Array([0, 5, 2, NaN, 0])],
};

test("the padded min and max of every signal within the window, skipping nulls (NaN)", () => {
  // Rows t=10..30: a = 1, null, 3; b = 5, 2, null -> [1, 5], padded by 5% of 4 each side.
  expect(yExtent(view, 10, 30)).toEqual({ min: 0.8, max: 5.2 });
});

test("only the chosen signals, with the chosen padding", () => {
  expect(yExtent(view, 0, 40, { signalIndices: [1], padding: 0.5 })).toEqual({ min: -2.5, max: 7.5 });
});

test("window bounds are inclusive and need not hit a sample", () => {
  expect(yExtent(view, 5, 30, { padding: 0 })).toEqual({ min: 1, max: 5 });
  expect(yExtent(view, 30, 40, { padding: 0 })).toEqual({ min: -100, max: 3 });
});

test("a flat line is padded by a fraction of its value, or by 1 at zero", () => {
  const flat = (v: number): View => ({ time: new BigInt64Array([0n, 1n]), values: [new Float64Array([v, v])] });
  expect(yExtent(flat(20), 0, 1, { padding: 0.5 })).toEqual({ min: 10, max: 30 });
  expect(yExtent(flat(0), 0, 1, { padding: 0.5 })).toEqual({ min: -0.5, max: 0.5 });
});

test("undefined when the window holds no value", () => {
  expect(yExtent(view, 11, 19)).toBeUndefined();
  expect(yExtent(view, 20, 20, { signalIndices: [0] })).toBeUndefined();
});
