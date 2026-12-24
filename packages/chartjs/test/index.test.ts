// The Chart.js adapter against a minimal fake Chart.
import { TileController, type TimeUnit, type Transport, type View } from "@mapts/core";
import type { Chart, Plugin } from "chart.js";
import { describe, expect, test, vi } from "vitest";
import { attach } from "../src/index.js";

/** A transport whose overview is the given columns, in a source with the given time unit. */
function transportIn(timeUnit: TimeUnit, time: bigint[], ...values: number[][]): Transport {
  return {
    meta: async () => ({ timeUnit, start: time[0], end: time.at(-1)!, rowCount: time.length, signals: [] }),
    window: async () => ({ time: BigInt64Array.from(time), values: values.map((v) => Float64Array.from(v)), samplingMode: "raw" }),
  };
}

const transportOf = (time: bigint[], ...values: number[][]) => transportIn("unitless", time, ...values);

type Point = { x: number; y: number };
type ScaleOptions = { min?: number | string; max?: number | string; suggestedMin?: number; suggestedMax?: number };

/**
 * A minimal Chart: `update` links each dataset to its scales, gives every scale the range
 * of its `min`/`max` options (else its suggested range), and fires the plugins' `afterUpdate`,
 * as Chart.js does. `config.plugins` is a getter on the class, as in Chart.js. `resize` updates too.
 */
function fakeChart({ yAxes = ["y"], width = 800, plugins }: { yAxes?: string[]; width?: number; plugins?: Plugin[] } = {}) {
  const options = {
    parsing: undefined as boolean | undefined,
    normalized: undefined as boolean | undefined,
    plugins: { decimation: { enabled: false } },
    scales: Object.fromEntries(["x", ...new Set(yAxes)].map((id) => [id, {} as ScaleOptions])),
  };
  const parse = (value: unknown) => (value == null ? null : typeof value === "string" ? Date.parse(value) : Number(value));
  const metas = yAxes.map(() => ({ xAxisID: null as string | null, yAxisID: null as string | null }));
  const config: { readonly plugins?: Plugin[] } = new (class {
    get plugins() {
      return plugins;
    }
  })();
  const scales: Record<string, { min: number; max: number; width: number; parse: typeof parse }> = {};
  const fire = (hook: "afterUpdate" | "afterDestroy") => {
    for (const plugin of [...(config.plugins ?? [])]) (plugin[hook] as ((chart: unknown) => void) | undefined)?.(chart);
  };
  const chart = {
    config,
    options,
    scales,
    currentDevicePixelRatio: 2,
    data: { datasets: yAxes.map(() => ({ data: [] as Point[] })) },
    getDatasetMeta: (s: number) => metas[s],
    updates: 0,
    update() {
      if (++chart.updates > 100) throw new Error("update loop");
      metas.forEach((meta, s) => Object.assign(meta, { xAxisID: "x", yAxisID: yAxes[s] }));
      for (const [id, o] of Object.entries(options.scales)) {
        scales[id] = { min: parse(o.min) ?? o.suggestedMin ?? 0, max: parse(o.max) ?? o.suggestedMax ?? 1, width, parse };
      }
      fire("afterUpdate");
    },
    resize(to: number) {
      width = to;
      chart.update();
    },
    /** A zoom by any means: the options change and the chart updates. */
    zoom(min?: number | string, max?: number | string) {
      Object.assign(options.scales.x, { min, max });
      chart.update();
    },
    destroy: () => fire("afterDestroy"),
  };
  chart.update();
  chart.updates = 0;
  return { chart, asChart: chart as unknown as Chart, options, xRange: () => [scales.x.min, scales.x.max] };
}

const microtasks = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const nextData = (controller: TileController) => new Promise<View>((resolve) => controller.on("data", resolve));

/** A fake chart attached to a controller that already holds its overview. */
async function attached({ transport = transportOf([1n, 2n, 5n], [10, 20, 50]), signals = ["a"], yAutoscale = true, ...fake }: Parameters<typeof fakeChart>[0] & { transport?: Transport; signals?: string[]; yAutoscale?: boolean } = {}) {
  const controller = new TileController({ transport, signals });
  await nextData(controller);
  const setViewport = vi.spyOn(controller, "setViewport");
  const f = fakeChart(fake);
  const detach = attach(f.asChart, controller, { yAutoscale });
  return { controller, setViewport, detach, ...f };
}

describe("views", () => {
  test("the first view reaches the datasets as {x, y} points and shows the whole source", async () => {
    const controller = new TileController({ transport: transportOf([1n, 2n, 5n], [10, NaN, 50], [0, 1, 0]), signals: ["a", "b"] });
    const setViewport = vi.spyOn(controller, "setViewport");
    const { asChart, chart, xRange } = fakeChart({ yAxes: ["y", "y"] });
    attach(asChart, controller);
    expect(chart.updates).toBe(0);

    await nextData(controller);
    await microtasks();

    expect(chart.data.datasets.map(({ data }) => data)).toEqual([
      [{ x: 1, y: 10 }, { x: 2, y: NaN }, { x: 5, y: 50 }],
      [{ x: 1, y: 0 }, { x: 2, y: 1 }, { x: 5, y: 0 }],
    ]);
    expect(xRange()).toEqual([1, 5]);
    expect(setViewport).not.toHaveBeenCalled();
  });

  test("a view that already exists is drawn at once", async () => {
    const { chart } = await attached();
    expect(chart.data.datasets[0].data).toHaveLength(3);
    expect(chart.updates).toBe(1);
  });

  test("a chart whose datasets are not linked to scales yet is updated first", async () => {
    const controller = new TileController({ transport: transportOf([1n, 5n], [10, 50]), signals: ["a"] });
    await nextData(controller);
    const { asChart, chart, options } = fakeChart();
    Object.assign(chart.getDatasetMeta(0), { xAxisID: null, yAxisID: null });

    attach(asChart, controller);

    expect(options.scales.y).toMatchObject({ min: 8, max: 52 });
  });

  test("an x range set before attaching is kept and requested", async () => {
    const controller = new TileController({ transport: transportOf([1n, 2n, 5n], [10, 20, 50]), signals: ["a"] });
    await nextData(controller);
    const setViewport = vi.spyOn(controller, "setViewport");
    const { asChart, chart, xRange } = fakeChart();
    chart.zoom(2, 4);

    attach(asChart, controller);
    await microtasks();

    expect(xRange()).toEqual([2, 4]);
    expect(setViewport.mock.calls).toEqual([[2, 4, 1600]]);
  });
});

describe("viewport", () => {
  test("an x range change sets it once, at the plot's device-pixel width, and keeps the user's range", async () => {
    const { chart, setViewport, xRange } = await attached();
    chart.updates = 0;

    chart.zoom(2, 4);
    await microtasks(); // the controller re-emits its view inside setViewport, and the adapter draws it

    expect(setViewport.mock.calls).toEqual([[2, 4, 1600]]);
    expect(xRange()).toEqual([2, 4]);
    expect(chart.updates).toBe(2); // the zoom's own and the view's
  });

  test("several changes in one task are sent as one, and an update without a change is not sent", async () => {
    const { chart, setViewport } = await attached();

    chart.zoom(2, 4);
    chart.zoom(2, 3);
    await microtasks();
    chart.update();
    await microtasks();

    expect(setViewport.mock.calls).toEqual([[2, 3, 1600]]);
  });

  test("clearing the x range goes back to the whole source", async () => {
    const { chart, setViewport, xRange } = await attached();
    chart.zoom(2, 4);
    await microtasks();

    chart.zoom(undefined, undefined);
    await microtasks();

    expect(xRange()).toEqual([1, 5]);
    expect(setViewport.mock.calls).toEqual([[2, 4, 1600], [1, 5, 1600]]);
  });

  test("a resize sends the new width", async () => {
    const { chart, setViewport } = await attached();

    chart.resize(400);
    await microtasks();

    expect(setViewport.mock.calls).toEqual([[1, 5, 800]]);
  });

  test.each([
    ["s", 1_700_000_000n],
    ["ms", 1_700_000_000_000n],
    ["us", 1_700_000_000_000_000n],
    ["ns", 1_700_000_000_000_000_000n],
  ] as const)("a source in %s is drawn in epoch milliseconds and asked for in its own unit", async (unit, t) => {
    const perSecond = t / 1_700_000_000n;
    const { chart, setViewport } = await attached({ transport: transportIn(unit, [t, t + 10n * perSecond], [1, 2]) });
    expect(chart.data.datasets[0].data.map(({ x }) => x)).toEqual([1_700_000_000_000, 1_700_000_010_000]);

    chart.zoom(1_700_000_001_000, 1_700_000_002_000);
    await microtasks();

    expect(setViewport.mock.calls).toEqual([[Number(t + perSecond), Number(t + 2n * perSecond), 1600]]);
  });

  test("a range set as date strings is parsed by the scale", async () => {
    const start = Date.parse("2026-01-01T00:00:00Z");
    const { chart, setViewport, options } = await attached({ transport: transportIn("ms", [0, 1, 2, 3].map((s) => BigInt(start + s * 1000)), [0, 10, 30, 100]) });

    chart.zoom("2026-01-01T00:00:01Z", "2026-01-01T00:00:02Z");
    await microtasks();

    expect(setViewport.mock.calls).toEqual([[start + 1000, start + 2000, 1600]]);
    expect(options.scales.y).toMatchObject({ min: 9, max: 31 });
  });
});

describe("y autoscale", () => {
  const time = [1n, 2n, 3n, 4n, 5n];
  const ys = [0, 10, 30, 20, 100];

  test("each y scale is fitted to its own signals inside the visible x window, padded by 5%", async () => {
    const { chart, options } = await attached({ transport: transportOf(time, ys, [0, 100, 140, 120, 0]), signals: ["a", "b"], yAxes: ["y", "y2"] });
    expect(options.scales.y).toMatchObject({ min: -5, max: 105 });

    chart.zoom(2, 4);
    await microtasks();

    expect([options.scales.y, options.scales.y2]).toMatchObject([{ min: 9, max: 31 }, { min: 98, max: 142 }]);
  });

  test("turned off, the y scales are left alone", async () => {
    const { chart, options } = await attached({ transport: transportOf(time, ys), yAutoscale: false });

    chart.zoom(2, 4);
    await microtasks();

    expect(options.scales.y).toEqual({});
  });
});

test("after a reset nothing old stays drawn, and the next view shows the whole new source", async () => {
  const { chart, controller, setViewport, xRange } = await attached();
  chart.zoom(2, 4);
  await microtasks();
  setViewport.mockClear();

  controller.select({ transport: transportOf([100n, 300n], [7, 8]) });
  expect(chart.data.datasets[0].data).toEqual([]);
  chart.zoom(0.2, 0.4); // a zoom on the empty chart means nothing
  await nextData(controller);
  await microtasks();

  expect(chart.data.datasets[0].data).toEqual([{ x: 100, y: 7 }, { x: 300, y: 8 }]);
  expect(xRange()).toEqual([100, 300]);
  expect(setViewport).not.toHaveBeenCalled();
});

describe("detaching", () => {
  test("twice restores plugins and options, keeps the user's zoom, and stops both directions", async () => {
    const other: Plugin = { id: "other" };
    const plugins = [other];
    const { chart, controller, detach, options, setViewport } = await attached({ plugins });
    expect(chart.config.plugins).toHaveLength(2);
    expect(options).toMatchObject({ parsing: false, normalized: true });
    chart.zoom(2, 4);
    await microtasks();
    setViewport.mockClear();

    detach();
    detach();
    chart.updates = 0;
    chart.zoom(3, 4);
    controller.setViewport(1, 5, 100);
    await microtasks();

    expect(chart.config.plugins).toBe(plugins);
    expect(plugins).toEqual([other]);
    expect(options).toEqual({ parsing: undefined, normalized: undefined, plugins: { decimation: { enabled: false } }, scales: { x: { min: 3, max: 4 }, y: {} } });
    expect(chart.updates).toBe(1);
    expect(setViewport).toHaveBeenCalledTimes(1);
  });

  test("destroying the chart detaches", async () => {
    const { chart, controller } = await attached();
    chart.destroy();
    chart.updates = 0;

    controller.setViewport(1, 5, 100);

    expect(chart.updates).toBe(0);
  });
});

describe("errors", () => {
  test("decimation must be off", () => {
    const { asChart, options } = fakeChart();
    options.plugins.decimation.enabled = true;
    const controller = new TileController({ transport: transportOf([1n], [1]), signals: ["a"] });

    expect(() => attach(asChart, controller)).toThrow(/decimation/);
  });

  test("there must be one dataset per signal", async () => {
    await expect(attached({ yAxes: ["y", "y"] })).rejects.toThrow("2 datasets for 1 signal(s)");
  });
});
