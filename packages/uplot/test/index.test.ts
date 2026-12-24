// Seam 5: the uPlot adapter against a minimal fake uPlot.
import { TileController, type TimeUnit, type Transport, type View } from "@mapts/core";
import type uPlot from "uplot";
import { describe, expect, test, vi } from "vitest";
import { attach } from "../src/index.js";

/** A transport whose overview is the given columns, in a unitless source. */
function transportOf(time: bigint[], ...values: number[][]): Transport {
  return transportIn("unitless", time, ...values);
}

/** A transport whose overview is the given columns, in a source with the given time unit. */
function transportIn(timeUnit: TimeUnit, time: bigint[], ...values: number[][]): Transport {
  return {
    meta: async () => ({ timeUnit, start: time[0], end: time.at(-1)!, rowCount: time.length, signals: [] }),
    window: async () => ({ time: BigInt64Array.from(time), values: values.map((v) => Float64Array.from(v)), samplingMode: "raw" }),
  };
}

type Range = { min?: number; max?: number };

/**
 * A minimal uPlot: `setData` resets the x scale to the data unless told not to, and
 * `setScale` updates the scale and fires the `setScale` hooks, as uPlot does on commit.
 * `setSize` fires only the `setSize` hooks, as uPlot does.
 * Setting x also autoscales each y scale that is unset or `auto` to the (unpadded)
 * data range inside the x window, as uPlot does. `ySeriesScales` names each signal's
 * y scale. `bbox` is in device pixels, as in uPlot.
 */
function fakeUPlot(bboxWidth = 1600, ySeriesScales: string[] = ["y"]) {
  const pushed: uPlot.AlignedData[] = [];
  const hooks: uPlot.Hooks.Arrays = {};
  const scales: Record<string, Range & { auto?: (self: uPlot, resetScales: boolean) => boolean }> = { x: {} };
  for (const key of ySeriesScales) scales[key] = { auto: () => true };
  const u = {
    hooks,
    scales,
    series: [{ scale: "x" }, ...ySeriesScales.map((scale) => ({ scale }))],
    bbox: { left: 0, top: 0, width: bboxWidth, height: 600 },
    setSize({ width, height }: { width: number; height: number }) {
      Object.assign(u.bbox, { width: 2 * width, height: 2 * height }); // a device pixel ratio of 2
      for (const hook of hooks.setSize ?? []) hook!(u as unknown as uPlot);
    },
    batch: (fn: (u: uPlot) => void) => fn(u as unknown as uPlot),
    setData(data: uPlot.AlignedData, resetScales = true) {
      pushed.push(data);
      if (resetScales) u.setScale("x", { min: data[0][0] ?? undefined, max: data[0].at(-1) ?? undefined });
    },
    setScale(key: string, { min, max }: Range) {
      if (key === "x") {
        scales.x = { min, max };
        for (const [k, scale] of Object.entries(scales)) {
          if (k !== "x" && (scale.min == null || scale.auto!(u as unknown as uPlot, false))) Object.assign(scale, dataRange(k));
        }
      } else Object.assign(scales[key], { min, max });
      for (const hook of hooks.setScale ?? []) hook!(u as unknown as uPlot, key);
    },
  };
  const dataRange = (key: string): Range => {
    const data = pushed.at(-1)!;
    const inWindow = Array.from(data[0], (x, i) => (x >= scales.x.min! && x <= scales.x.max! ? i : -1)).filter((i) => i >= 0);
    const ys = ySeriesScales.flatMap((k, s) => (k === key ? inWindow.map((i) => data[s + 1][i]) : [])).filter((v) => v != null) as number[];
    return { min: Math.min(...ys), max: Math.max(...ys) };
  };
  return { u: u as unknown as uPlot, pushed, scales };
}

const microtasks = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const nextData = (controller: TileController) => new Promise<View>((resolve) => controller.on("data", resolve));

test("pushes every row of the overview to uPlot as x plus one series per signal", async () => {
  const controller = new TileController({ transport: transportOf([1n, 2n, 5n], [10, 20, 50], [0, 1, 0]), signals: ["a", "b"] });
  const { u, pushed } = fakeUPlot();
  attach(u, controller);

  await nextData(controller);

  expect(pushed).toEqual([[new Float64Array([1, 2, 5]), new Float64Array([10, 20, 50]), new Float64Array([0, 1, 0])]]);
});

test("attaching after the overview arrived pushes it at once", async () => {
  const controller = new TileController({ transport: transportOf([1n, 2n], [10, 20]), signals: ["a"] });
  await nextData(controller);
  const { u, pushed } = fakeUPlot();

  attach(u, controller);

  expect(pushed).toEqual([[new Float64Array([1, 2]), new Float64Array([10, 20])]]);
});

test("null values (NaN in the view) reach uPlot as null, so gaps stay gaps", async () => {
  const controller = new TileController({ transport: transportOf([1n, 2n, 3n], [10, NaN, 30]), signals: ["a"] });
  const { u, pushed } = fakeUPlot();
  attach(u, controller);

  await nextData(controller);

  expect(pushed[0][1]).toEqual([10, null, 30]);
});

test("detaching stops pushing views", async () => {
  const controller = new TileController({ transport: transportOf([1n], [10]), signals: ["a"] });
  const { u, pushed } = fakeUPlot();
  attach(u, controller)();

  await nextData(controller);

  expect(pushed).toEqual([]);
});

test("an x-scale change sets the controller's viewport to the scale's window at the plot's device-pixel width", async () => {
  const controller = new TileController({ transport: transportOf([1n, 2n, 5n], [10, 20, 50]), signals: ["a"] });
  await nextData(controller);
  const setViewport = vi.spyOn(controller, "setViewport");
  const { u } = fakeUPlot(1600);
  attach(u, controller);

  u.setScale("x", { min: 2, max: 4 });
  await microtasks();

  expect(setViewport.mock.calls).toEqual([[2, 4, 1600]]);
});

test("pushing a view keeps the user's x zoom and sets no further viewport", async () => {
  const controller = new TileController({ transport: transportOf([1n, 2n, 5n], [10, 20, 50]), signals: ["a"] });
  const setViewport = vi.spyOn(controller, "setViewport");
  const { u, pushed, scales } = fakeUPlot();
  attach(u, controller);
  await nextData(controller); // the overview push resets x to the whole source
  expect(scales.x).toEqual({ min: 1, max: 5 });
  expect(setViewport).not.toHaveBeenCalled();

  u.setScale("x", { min: 2, max: 4 });
  await microtasks(); // the controller re-emits its view at once, and the adapter pushes it

  expect(pushed).toHaveLength(2);
  expect(scales.x).toEqual({ min: 2, max: 4 });
  expect(setViewport).toHaveBeenCalledTimes(1);
});

test("after a source change the old data is cleared, and the new overview resets x to the new source", async () => {
  const controller = new TileController({ transport: transportOf([1n, 2n, 5n], [10, 20, 50]), signals: ["a"] });
  const { u, pushed, scales } = fakeUPlot();
  attach(u, controller);
  await nextData(controller);
  u.setScale("x", { min: 2, max: 4 }); // the user zooms in
  await microtasks();
  const setViewport = vi.spyOn(controller, "setViewport");
  pushed.length = 0;

  controller.select({ transport: transportOf([100n, 300n], [7, 8]) });
  expect(pushed).toEqual([[[], []]]); // nothing of the old source stays drawn
  await nextData(controller);

  expect(pushed.at(-1)).toEqual([new Float64Array([100, 300]), new Float64Array([7, 8])]);
  expect(scales.x).toEqual({ min: 100, max: 300 });
  expect(setViewport).not.toHaveBeenCalled();
});

test("detaching stops reacting to x-scale changes", async () => {
  const controller = new TileController({ transport: transportOf([1n, 2n, 5n], [10, 20, 50]), signals: ["a"] });
  await nextData(controller);
  const setViewport = vi.spyOn(controller, "setViewport");
  const { u } = fakeUPlot();
  attach(u, controller)();

  u.setScale("x", { min: 2, max: 4 });
  await microtasks();

  expect(setViewport).not.toHaveBeenCalled();
});

test("detaching twice removes only the adapter's own hook", async () => {
  const controller = new TileController({ transport: transportOf([1n, 2n, 5n], [10, 20, 50]), signals: ["a"] });
  const { u } = fakeUPlot();
  const other = () => {};
  u.hooks.setScale = [other];
  const detach = attach(u, controller);

  detach();
  detach();

  expect(u.hooks.setScale).toEqual([other]);
});

test("a resize sets the controller's viewport at the new device-pixel width", async () => {
  const controller = new TileController({ transport: transportOf([1n, 2n, 5n], [10, 20, 50]), signals: ["a"] });
  await nextData(controller);
  const setViewport = vi.spyOn(controller, "setViewport");
  const { u } = fakeUPlot(1600);
  const detach = attach(u, controller);
  u.setScale("x", { min: 2, max: 4 });
  await microtasks();

  u.setSize({ width: 400, height: 300 });
  await microtasks();
  detach();
  u.setSize({ width: 500, height: 300 });
  await microtasks();

  expect(setViewport.mock.calls).toEqual([[2, 4, 1600], [2, 4, 800]]);
});

test("attaching after a reset draws the next overview", async () => {
  const controller = new TileController({ transport: transportOf([1n, 2n, 5n], [10, 20, 50]), signals: ["a"] });
  await nextData(controller);
  controller.reset();
  const { u, pushed, scales } = fakeUPlot();

  attach(u, controller);
  await nextData(controller);

  expect(pushed).toEqual([[new Float64Array([1, 2, 5]), new Float64Array([10, 20, 50])]]);
  expect(scales.x).toEqual({ min: 1, max: 5 });
});

describe("time units", () => {
  test.each([
    ["s", 1_700_000_000n, 1_700_000_000],
    ["ms", 1_700_000_000_123n, 1_700_000_000.123],
    ["us", 1_700_000_000_123_456n, 1_700_000_000.123456],
    ["ns", 1_700_000_000_123_456_789n, 1_700_000_000.123456789],
  ] as const)("a source in %s is drawn at epoch seconds", async (unit, t, seconds) => {
    const controller = new TileController({ transport: transportIn(unit, [t], [1]), signals: ["a"] });
    const { u, pushed } = fakeUPlot();
    attach(u, controller);

    await nextData(controller);

    expect(pushed[0][0]).toEqual(new Float64Array([seconds]));
  });

  test("a unitless source keeps its plain numbers on x", async () => {
    const controller = new TileController({ transport: transportOf([-3n, 7n], [1, 2]), signals: ["a"] });
    const { u, pushed } = fakeUPlot();
    attach(u, controller);

    await nextData(controller);

    expect(pushed[0][0]).toEqual(new Float64Array([-3, 7]));
  });

  test("an x-scale change in seconds sets the viewport in the source's unit", async () => {
    const controller = new TileController({ transport: transportIn("ms", [1_700_000_000_000n, 1_700_000_002_000n], [1, 2]), signals: ["a"] });
    await nextData(controller);
    const setViewport = vi.spyOn(controller, "setViewport");
    const { u } = fakeUPlot(1600);
    attach(u, controller);

    u.setScale("x", { min: 1_700_000_000.5, max: 1_700_000_001 });
    await microtasks();

    expect(setViewport.mock.calls).toEqual([[1_700_000_000_500, 1_700_000_001_000, 1600]]);
  });
});

describe("y autoscale", () => {
  const ys = [0, 10, 30, 20, 100];

  test("is on by default: each push fits y to the view inside the visible x window, padded by 5%", async () => {
    const controller = new TileController({ transport: transportOf([1n, 2n, 3n, 4n, 5n], ys), signals: ["a"] });
    const { u, scales } = fakeUPlot();
    attach(u, controller);

    await nextData(controller);
    expect(scales.y).toMatchObject({ min: -5, max: 105 });

    u.setScale("x", { min: 2, max: 4 }); // a quieter stretch: 10..30
    await microtasks();
    expect(scales.y).toMatchObject({ min: 9, max: 31 });
  });

  test("signals on separate y scales are fitted separately", async () => {
    const controller = new TileController({ transport: transportOf([1n, 2n, 3n, 4n, 5n], ys, [0, 100, 140, 120, 0]), signals: ["a", "b"] });
    const { u, scales } = fakeUPlot(1600, ["y", "z"]);
    attach(u, controller);
    await nextData(controller);

    u.setScale("x", { min: 2, max: 4 });
    await microtasks();

    expect([scales.y, scales.z]).toMatchObject([
      { min: 9, max: 31 },
      { min: 98, max: 142 },
    ]);
  });

  test("turned off, y keeps the range it got from the overview while zooming", async () => {
    const controller = new TileController({ transport: transportOf([1n, 2n, 3n, 4n, 5n], ys), signals: ["a"] });
    const { u, scales } = fakeUPlot();
    attach(u, controller, { yAutoscale: false });
    await nextData(controller);
    expect(scales.y).toMatchObject({ min: 0, max: 100 });

    u.setScale("x", { min: 2, max: 4 });
    await microtasks();

    expect(scales.y).toMatchObject({ min: 0, max: 100 });
  });
});
