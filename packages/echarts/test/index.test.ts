// Seam 5: the ECharts adapter against a minimal fake ECharts.
import { TileController, type TimeUnit, type Transport, type View } from "@mapts/core";
import type { ECharts } from "echarts";
import { describe, expect, test, vi } from "vitest";
import { attach } from "../src/index.js";

/** A transport whose overview is the given columns, in a source with the given time unit. */
function transportOf(time: bigint[], values: number[][], timeUnit: TimeUnit = "unitless"): Transport {
  return {
    meta: async () => ({ timeUnit, start: time[0], end: time.at(-1)!, rowCount: time.length, signals: [] }),
    window: async () => ({ time: BigInt64Array.from(time), values: values.map((v) => Float64Array.from(v)), samplingMode: "raw" }),
  };
}

type Columns = Record<string, ArrayLike<number>>;
interface Zoom { [key: string]: unknown; start?: number; end?: number; startValue?: number; endValue?: number }
interface Option { xAxis?: object[]; dataZoom?: (Zoom | null)[]; series?: object[]; dataset?: { source: Columns } }

const line = (y: string) => ({ type: "line", encode: { x: "time", y } });

/**
 * A minimal ECharts with one x axis. It mimics what the adapter depends on:
 * - `setOption` merges a new dataset index by index into the old one unless told to `replaceMerge` it.
 * - The zoom window is a share of the x data; `getOption` reports it as values too.
 * - `dispatchAction` fires `datazoom` at once unless silent; `setOption` and `resize` never do.
 * - `rendered` fires on the next frame (`frame()`) after an action or a resize, but
 *   inside `setOption`, where ECharts drops any further `setOption`.
 * The plot is 100 px narrower than the chart.
 */
function fakeECharts(option: Option | undefined, { width = 900, devicePixelRatio = 2 } = {}) {
  const drawn: Columns[] = [];
  const listeners: [string, () => void][] = [];
  const zooms = (option?.dataZoom ?? []).map((zoom): Zoom | null => zoom && { start: 0, end: 100, ...zoom });
  let source: Columns = {};
  let dirty = false;
  let inCycle = false;
  const fire = (event: string) => listeners.filter(([e]) => e === event).forEach(([, listener]) => listener());
  const extent = () => [source.time?.[0] ?? 0, source.time?.[source.time.length - 1] ?? 1];
  const valueAt = (percent: number) => extent()[0] + (percent / 100) * (extent()[1] - extent()[0]);
  const windowOf = (zoom: Zoom) => ({ startValue: valueAt(zoom.start!), endValue: valueAt(zoom.end!) });
  const chart = {
    on: (event: string, listener: () => void) => void listeners.push([event, listener]),
    off(event: string, listener: () => void) {
      const i = listeners.findIndex(([e, l]) => e === event && l === listener);
      if (i >= 0) listeners.splice(i, 1);
    },
    getOption: () => option && { ...option, dataZoom: zooms.map((zoom) => zoom && { ...zoom, ...windowOf(zoom) }) },
    setOption({ dataset }: Option, { replaceMerge = [] as string[] } = {}) {
      if (inCycle) return;
      const next = dataset!.source;
      source = replaceMerge.includes("dataset")
        ? next
        : Object.fromEntries(Object.entries(next).map(([k, v]) => [k, Array.from({ length: Math.max(v.length, source[k]?.length ?? 0) }, (_, i) => v[i] ?? source[k][i])]));
      drawn.push(source);
      inCycle = true;
      fire("rendered");
      inCycle = false;
    },
    dispatchAction({ start, end, dataZoomIndex }: { start: number; end: number; dataZoomIndex?: number }, { silent = false } = {}) {
      zooms.forEach((zoom, i) => zoom && (dataZoomIndex ?? i) === i && Object.assign(zoom, { start, end }));
      dirty = true;
      if (!silent) fire("datazoom");
    },
    resize({ width: w }: { width: number }) {
      width = w;
      dirty = true;
    },
    getDevicePixelRatio: () => devicePixelRatio,
    convertToPixel(_finder: object, value: number) {
      const zoom = zooms.find((z) => z && z.orient !== "vertical")!;
      const { startValue, endValue } = windowOf(zoom);
      return 50 + ((value - startValue) / (endValue - startValue)) * (width - 100);
    },
  };
  const frame = async () => {
    if (dirty) fire("rendered");
    dirty = false;
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { chart: chart as unknown as ECharts, fake: chart, drawn, zooms, listeners, frame };
}

const nextData = (controller: TileController) => new Promise<View>((resolve) => controller.on("data", resolve));

const signals = ["a"];
const option: Option = { xAxis: [{ type: "value" }], dataZoom: [{ type: "inside" }], series: [line("a")] };

/** A controller over times 0..100 whose overview has arrived, attached to a fake chart. */
async function attached(opts?: { width?: number; devicePixelRatio?: number }) {
  const controller = new TileController({ transport: transportOf([0n, 50n, 100n], [[1, 2, 3]]), signals });
  await nextData(controller);
  const f = fakeECharts(option, opts);
  const setViewport = vi.spyOn(controller, "setViewport");
  const detach = attach(f.chart, controller, { signals });
  return { ...f, controller, detach, setViewport };
}

describe("views", () => {
  test("the overview is drawn as a time column plus one column per signal, by name", async () => {
    const controller = new TileController({ transport: transportOf([1n, 2n, 5n], [[10, NaN, 50], [0, 1, 0]]), signals: ["a", "b"] });
    const { chart, drawn } = fakeECharts({ ...option, series: [line("a"), line("b")] });
    attach(chart, controller, { signals: ["a", "b"] });
    expect(drawn).toEqual([]);

    await nextData(controller);

    expect(drawn[0]).toEqual({ time: new Float64Array([1, 2, 5]), a: new Float64Array([10, NaN, 50]), b: new Float64Array([0, 1, 0]) });
  });

  test("attaching after the overview arrived draws it at once", async () => {
    const { drawn } = await attached();

    expect(drawn[0]).toEqual({ time: new Float64Array([0, 50, 100]), a: new Float64Array([1, 2, 3]) });
  });

  test("a view replaces the one before, also when it has fewer rows", async () => {
    const { controller, drawn } = await attached();
    controller.select({ transport: transportOf([7n, 9n], [[4, 5]]) });

    await nextData(controller);

    expect(drawn.at(-1)).toEqual({ time: new Float64Array([7, 9]), a: new Float64Array([4, 5]) });
  });

  test("the first view keeps a zoom window set in the chart's option", async () => {
    const controller = new TileController({ transport: transportOf([0n, 100n], [[1, 2]]), signals });
    const { chart, frame } = fakeECharts({ ...option, dataZoom: [{ type: "inside", start: 20, end: 40 }] });
    attach(chart, controller, { signals });
    const setViewport = vi.spyOn(controller, "setViewport");

    await nextData(controller);
    await frame();

    expect(setViewport.mock.calls).toEqual([[20, 40, 1600]]);
  });
});

describe("viewport", () => {
  test("the first view sets the whole source as the viewport, at the plot's device-pixel width", async () => {
    const { frame, setViewport, drawn } = await attached({ width: 900, devicePixelRatio: 3 });

    await frame();

    expect(setViewport.mock.calls).toEqual([[0, 100, 2400]]);
    expect(drawn).toHaveLength(2); // the view the controller answers with is drawn, not dropped by ECharts
  });

  test("a zoom sets the viewport once, and the view drawn in response keeps the zoom", async () => {
    const { fake, frame, setViewport, drawn, zooms } = await attached();
    await frame();
    setViewport.mockClear();
    drawn.length = 0;

    fake.dispatchAction({ start: 20, end: 40 }); // the controller re-emits its view inside setViewport
    for (let i = 0; i < 3; i++) await frame();

    expect(setViewport.mock.calls).toEqual([[20, 40, 1600]]);
    expect(drawn).toHaveLength(1);
    expect(zooms).toMatchObject([{ start: 20, end: 40 }]);
  });

  test("a resize sets the viewport at the new width", async () => {
    const { fake, frame, setViewport } = await attached();
    fake.dispatchAction({ start: 20, end: 40 });
    await frame();
    setViewport.mockClear();

    fake.resize({ width: 500 });
    await frame();
    await frame();

    expect(setViewport.mock.calls).toEqual([[20, 40, 800]]);
  });

  test("a zoom window changed without an event is picked up on the next frame", async () => {
    const { fake, frame, setViewport } = await attached();
    await frame();
    setViewport.mockClear();

    fake.dispatchAction({ start: 20, end: 40 }, { silent: true });
    await frame();

    expect(setViewport.mock.calls).toEqual([[20, 40, 1600]]);
  });

  test("the window is read from the data zoom on the x axis, not from one on y", async () => {
    const controller = new TileController({ transport: transportOf([0n, 100n], [[1, 2]]), signals });
    await nextData(controller);
    const { chart, fake, setViewport } = {
      ...fakeECharts({ ...option, dataZoom: [{ type: "inside", orient: "vertical" }, { type: "slider", yAxisIndex: 0 }, null, { type: "inside" }] }),
      setViewport: vi.spyOn(controller, "setViewport"),
    };
    attach(chart, controller, { signals });

    fake.dispatchAction({ start: 10, end: 20, dataZoomIndex: 3 });

    expect(setViewport.mock.lastCall!.slice(0, 2)).toEqual([10, 20]);
  });
});

describe("time units", () => {
  test.each([
    ["s", 1_700_000_000n, 1_700_000_002n],
    ["ms", 1_700_000_000_000n, 1_700_000_002_000n],
    ["us", 1_700_000_000_000_000n, 1_700_000_002_000_000n],
    ["ns", 1_700_000_000_000_000_000n, 1_700_000_002_000_000_000n],
  ] as const)("a source in %s is drawn at epoch milliseconds, and the viewport is in its own unit", async (unit, start, end) => {
    const controller = new TileController({ transport: transportOf([start, end], [[1, 2]], unit), signals });
    const setViewport = vi.spyOn(controller, "setViewport");
    const { chart, fake, drawn } = fakeECharts(option);
    attach(chart, controller, { signals });
    await nextData(controller);

    fake.dispatchAction({ start: 50, end: 100 });

    expect(drawn[0].time).toEqual(new Float64Array([1_700_000_000_000, 1_700_000_002_000]));
    expect(setViewport.mock.lastCall).toEqual([Number((start + end) / 2n), Number(end), 1600]);
  });

  test("a unitless source keeps its plain numbers", async () => {
    const controller = new TileController({ transport: transportOf([-3n, 7n], [[1, 2]]), signals });
    const setViewport = vi.spyOn(controller, "setViewport");
    const { chart, fake, drawn } = fakeECharts(option);
    attach(chart, controller, { signals });
    await nextData(controller);

    fake.dispatchAction({ start: 50, end: 100 });

    expect(drawn[0].time).toEqual(new Float64Array([-3, 7]));
    expect(setViewport.mock.lastCall).toEqual([2, 7, 1600]);
  });
});

describe("reset", () => {
  test("clears the old data, and the next overview shows the whole new source", async () => {
    const { controller, fake, frame, setViewport, drawn, zooms } = await attached();
    fake.dispatchAction({ start: 20, end: 40 });
    await frame();
    setViewport.mockClear();
    drawn.length = 0;

    controller.select({ transport: transportOf([1000n, 3000n], [[7, 8]]) });
    expect(drawn).toEqual([{ time: new Float64Array(), a: new Float64Array() }]);
    fake.dispatchAction({ start: 30, end: 35 }); // zooming the empty chart means nothing
    expect(setViewport).not.toHaveBeenCalled();
    await nextData(controller);
    await frame();

    expect(drawn.at(-1)).toEqual({ time: new Float64Array([1000, 3000]), a: new Float64Array([7, 8]) });
    expect(zooms).toMatchObject([{ start: 0, end: 100 }]);
    expect(setViewport.mock.calls).toEqual([[1000, 3000, 1600]]);
  });

  test("attaching after a reset draws the next overview", async () => {
    const controller = new TileController({ transport: transportOf([1n, 2n], [[10, 20]]), signals });
    await nextData(controller);
    controller.reset();
    const { chart, drawn } = fakeECharts(option);

    attach(chart, controller, { signals });
    await nextData(controller);

    expect(drawn[0]).toEqual({ time: new Float64Array([1, 2]), a: new Float64Array([10, 20]) });
  });
});

test("detaching stops both directions, and detaching twice removes only the adapter's own listeners", async () => {
  const { controller, chart, fake, frame, detach, drawn, listeners, setViewport } = await attached();
  const other = () => {};
  chart.on("datazoom", other);
  await frame();
  setViewport.mockClear();
  fake.resize({ width: 700 });
  void frame(); // leaves a window check pending
  drawn.length = 0;

  detach();
  detach();
  fake.dispatchAction({ start: 20, end: 40 });
  fake.resize({ width: 500 });
  await frame();
  controller.reset();
  await nextData(controller);

  expect(listeners).toEqual([["datazoom", other]]);
  expect(setViewport).not.toHaveBeenCalled();
  expect(drawn).toEqual([]);
});

describe("an option the adapter cannot work with is rejected on attach", () => {
  const controller = () => new TileController({ transport: transportOf([1n], [[1]]), signals });

  test.each<[string, Option | undefined, string[], RegExp]>([
    ["no option yet", undefined, ["a"], /setOption/],
    ["no data zoom", { ...option, dataZoom: [] }, ["a"], /dataZoom/],
    ["a data zoom on y only", { ...option, dataZoom: [{ type: "inside", yAxisIndex: 0 }] }, ["a"], /dataZoom/],
    ["a category x axis", { ...option, xAxis: [{ type: "category" }] }, ["a"], /category/],
    ["no series", { ...option, series: [] }, ["a"], /series/],
    ["a series that encodes an unknown signal", { ...option, series: [line("tmep")] }, ["a"], /"tmep".*"time", "a"/],
    ["a signal named like the time dimension", option, ["time"], /"time"/],
  ])("%s", (_, option, signals, message) => {
    const { chart, listeners } = fakeECharts(option);

    expect(() => attach(chart, controller(), { signals })).toThrow(message);
    expect(listeners).toEqual([]);
  });

  test("a signal count that does not match the view", async () => {
    const c = controller();
    await nextData(c);
    const { chart, listeners } = fakeECharts({ ...option, series: [line("a")] });

    expect(() => attach(chart, c, { signals: ["a", "b"] })).toThrow(/2 signals.*1/);
    expect(listeners).toEqual([]);
  });

  test("series that bring their own data or encode by index are left alone", () => {
    const { chart } = fakeECharts({ ...option, series: [{ type: "line", data: [[1, 2]], encode: { y: "limit" } }, { type: "line", encode: { x: 0, y: [1] } }] });

    expect(() => attach(chart, controller(), { signals })).not.toThrow();
  });
});
