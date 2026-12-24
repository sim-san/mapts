// The Plotly adapter against a minimal fake Plotly and graph div.
import { TileController, type TimeUnit, type Transport, type View } from "@mapts/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { attach, type AttachOptions } from "../src/index.js";

/** A transport whose overview is the given columns, in a source with the given time unit. */
function transportIn(timeUnit: TimeUnit, time: bigint[], ...values: number[][]): Transport {
  return {
    meta: async () => ({ timeUnit, start: time[0], end: time.at(-1)!, rowCount: time.length, signals: [] }),
    window: async () => ({ time: BigInt64Array.from(time), values: values.map((v) => Float64Array.from(v)), samplingMode: "raw" }),
  };
}

const controllerOf = (timeUnit: TimeUnit, time: bigint[], ...values: number[][]) =>
  new TileController({ transport: transportIn(timeUnit, time, ...values), signals: values.map((_, s) => `s${s}`) });

const nextData = (controller: TileController) => new Promise<View>((resolve) => controller.on("data", resolve));

const pad = (n: number, digits = 2) => String(n).padStart(digits, "0");
/** Plotly's way to write an instant on a date axis: local time, without a zone. */
const local = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
};

/**
 * A minimal Plotly chart: `react` stores the traces and layout on the graph div, and, as
 * Plotly does, writes the range of an autoranged x axis into the layout, as local time on a
 * date axis. `relayout` stands for the user's zoom, pan, double-click or resize: it changes the
 * layout, then fires the listeners.
 */
function fakeChart(traces: object[] = [{}], layout: object = {}, width = 800) {
  const listeners = new Set<() => void>(); // of plotly_relayout
  const gestureListeners = new Set<() => void>(); // of plotly_relayouting
  const of = (event: string) => (event === "plotly_relayout" ? listeners : gestureListeners);
  const gd = {
    data: traces as any[],
    layout: layout as any,
    _fullLayout: { xaxis: { _length: width } },
    on: (event: string, listener: () => void) => of(event).add(listener),
    removeListener: (event: string, listener: () => void) => of(event).delete(listener),
  };
  const autorange = () => {
    const { xaxis } = gd.layout;
    const x = gd.data[0].x;
    if (xaxis.autorange && x?.length) xaxis.range = [x[0], x.at(-1)].map((v) => (xaxis.type === "date" ? local(v) : v));
  };
  const Plotly = {
    react: vi.fn((_: unknown, data: any[], next: any) => {
      Object.assign(gd, { data, layout: next });
      autorange();
    }),
  };
  const relayout = (xaxis: object = {}) => {
    Object.assign(gd.layout.xaxis, xaxis);
    autorange();
    for (const listener of [...listeners]) listener();
  };
  const zoom = (from: unknown, to: unknown) => relayout({ range: [from, to], autorange: false });
  /** One step of a zoom or pan under way: Plotly's layout keeps the range from before the gesture. */
  const gesture = () => gestureListeners.forEach((listener) => listener());
  return { Plotly, gd, relayout, zoom, gesture, listeners, gestureListeners };
}

/** A chart attached to a controller that already holds its overview, with `setViewport` spied on. */
async function attached(controller: TileController, options?: AttachOptions, ...chart: Parameters<typeof fakeChart>) {
  await nextData(controller);
  const setViewport = vi.spyOn(controller, "setViewport");
  const fake = fakeChart(...chart);
  const detach = attach(fake.Plotly, fake.gd, controller, options);
  return { ...fake, setViewport, detach };
}

beforeEach(() => void vi.stubGlobal("devicePixelRatio", 2));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("drawing views", () => {
  test("the first view fills one trace per signal, keeps the trace's look and shows the whole source", async () => {
    const controller = controllerOf("unitless", [1n, 2n, 5n], [10, 20, 50], [0, 1, 0]);
    const { Plotly, gd } = fakeChart([{ name: "a", type: "scattergl", line: { width: 3 } }, { name: "b", mode: "markers" }], { title: "mine", xaxis: { gridcolor: "red" } });
    attach(Plotly, gd, controller);
    expect(Plotly.react).not.toHaveBeenCalled();

    await nextData(controller);

    const x = new Float64Array([1, 2, 5]);
    expect(gd.data).toEqual([
      { name: "a", type: "scattergl", line: { width: 3 }, mode: "lines", x, y: new Float64Array([10, 20, 50]) },
      { name: "b", mode: "markers", x, y: new Float64Array([0, 1, 0]) },
    ]);
    expect(gd.layout).toMatchObject({ title: "mine", xaxis: { gridcolor: "red", type: "linear", autorange: true, range: [1, 5], minallowed: 1, maxallowed: 5 } });
  });

  test("attaching after the overview arrived draws it at once", async () => {
    const { gd } = await attached(controllerOf("unitless", [1n, 2n], [10, 20]));

    expect(gd.data[0].y).toEqual(new Float64Array([10, 20]));
  });

  test("traces after the signals are left alone", async () => {
    const limit = { name: "limit", x: [0, 9], y: [3, 3] };
    const { gd } = await attached(controllerOf("unitless", [1n, 2n], [10, 20]), {}, [{}, limit]);

    expect(gd.data[1]).toBe(limit);
  });

  test("changes made to the chart since stay on the next view", async () => {
    const { gd, zoom } = await attached(controllerOf("unitless", [1n, 2n, 5n], [10, 20, 50]));
    gd.data[0].visible = "legendonly";
    gd.layout.title = "renamed";

    zoom(1, 2);

    expect([gd.data[0].visible, gd.layout.title]).toEqual(["legendonly", "renamed"]);
  });

  test.each([
    ["s", 1_700_000_000n, 1_700_000_000_000],
    ["ms", 1_700_000_000_123n, 1_700_000_000_123],
    ["us", 1_700_000_000_123_400n, 1_700_000_000_123.4],
    ["ns", 1_700_000_000_123_400_000n, 1_700_000_000_123.4],
  ] as const)("a source in %s is drawn at epoch milliseconds on a date axis", async (unit, t, ms) => {
    const { gd } = await attached(controllerOf(unit, [t], [1]));

    expect(gd.data[0].x).toEqual(new Float64Array([ms]));
    expect(gd.layout.xaxis).toMatchObject({ type: "date", minallowed: undefined, maxallowed: undefined });
  });
});

describe("driving the viewport", () => {
  test("a zoom sets the viewport at the plot's device-pixel width, and the view it brings keeps the zoom", async () => {
    const { Plotly, gd, zoom, setViewport } = await attached(controllerOf("unitless", [1n, 2n, 5n], [10, 20, 50]));
    expect(setViewport).not.toHaveBeenCalled();
    Plotly.react.mockClear();

    zoom(2, 4.5); // the controller re-emits its view inside setViewport, and the adapter draws it

    expect(setViewport.mock.calls).toEqual([[2, 4.5, 1600]]);
    expect(Plotly.react).toHaveBeenCalledTimes(1);
    expect(gd.layout.xaxis).toMatchObject({ range: [2, 4.5], autorange: false, minallowed: 1, maxallowed: 5 });
  });

  test("a double-click returns to the whole source", async () => {
    const { gd, relayout, zoom, setViewport } = await attached(controllerOf("unitless", [1n, 2n, 5n], [10, 20, 50]));
    zoom(2, 4);

    relayout({ autorange: true });

    expect(setViewport).toHaveBeenLastCalledWith(1, 5, 1600);
    expect(gd.layout.xaxis).toMatchObject({ range: [1, 5], autorange: true });
  });

  test("a resize sets the viewport at the new width", async () => {
    const { gd, relayout, zoom, setViewport } = await attached(controllerOf("unitless", [1n, 2n, 5n], [10, 20, 50]));
    zoom(2, 4);
    gd._fullLayout.xaxis._length = 300;

    relayout();

    expect(setViewport.mock.calls).toEqual([[2, 4, 1600], [2, 4, 600]]);
  });

  test("after a reset nothing of the old source stays drawn, and the new one is shown whole", async () => {
    const controller = controllerOf("unitless", [1n, 2n, 5n], [10, 20, 50]);
    const { gd, relayout, zoom, setViewport } = await attached(controller);
    zoom(2, 4);
    setViewport.mockClear();

    controller.select({ transport: transportIn("ms", [100n, 300n], [7, 8]) });
    expect(gd.data[0]).toMatchObject({ x: new Float64Array(), y: [] });
    relayout(); // e.g. a resize, while there is nothing to show
    expect(setViewport).not.toHaveBeenCalled();
    await nextData(controller);

    expect(gd.data[0]).toMatchObject({ x: new Float64Array([100, 300]), y: new Float64Array([7, 8]) });
    expect(gd.layout.xaxis).toMatchObject({ type: "date", autorange: true, minallowed: `${local(100)}0`, maxallowed: `${local(300)}0` });
    expect(setViewport).not.toHaveBeenCalled();
  });

  test("detaching stops both directions, and twice is harmless", async () => {
    const controller = controllerOf("unitless", [1n, 2n, 5n], [10, 20, 50]);
    const { Plotly, gd, zoom, setViewport, detach, listeners, gestureListeners } = await attached(controller);
    const other = () => {};
    gd.on("plotly_relayout", other);
    Plotly.react.mockClear();

    detach();
    detach();
    zoom(2, 4);
    controller.reset();
    await nextData(controller);

    expect(setViewport).not.toHaveBeenCalled();
    expect(Plotly.react).not.toHaveBeenCalled();
    expect([...listeners, ...gestureListeners]).toEqual([other]);
  });
});

describe("a view that arrives during a zoom or pan", () => {
  /** A chart in mid-gesture; `arrive` makes the controller emit a view, as an arriving tile does. */
  async function midGesture() {
    const controller = controllerOf("unitless", [1n, 2n, 5n], [10, 20, 50]);
    const chart = await attached(controller);
    vi.useFakeTimers();
    chart.Plotly.react.mockClear();
    chart.gesture();
    return { ...chart, arrive: () => controller.setViewport(1, 5, 1600) };
  }

  test("is drawn when the gesture ends, with the range it ended at", async () => {
    const { Plotly, gd, zoom, arrive } = await midGesture();

    arrive();
    expect(Plotly.react).not.toHaveBeenCalled();
    zoom(2, 4);
    expect(Plotly.react).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);

    expect(Plotly.react).toHaveBeenCalledTimes(1);
    expect(gd.layout.xaxis.range).toEqual([2, 4]);
  });

  test("is drawn when the gesture pauses, as a cancelled one has no end", async () => {
    const { Plotly, gesture, arrive } = await midGesture();

    arrive();
    vi.advanceTimersByTime(150);
    gesture();
    vi.advanceTimersByTime(150);
    expect(Plotly.react).not.toHaveBeenCalled();
    vi.advanceTimersByTime(50);

    expect(Plotly.react).toHaveBeenCalledTimes(1);
  });

  test("is not drawn after detaching", async () => {
    const { Plotly, detach, arrive } = await midGesture();

    arrive();
    detach();
    vi.advanceTimersByTime(1000);

    expect(Plotly.react).not.toHaveBeenCalled();
  });
});

describe.each(["Europe/Berlin", "America/Los_Angeles"])("a timed source in %s", (zone) => {
  beforeEach(() => void vi.stubEnv("TZ", zone));

  const start = Date.parse("2024-01-01T00:00Z");
  const end = Date.parse("2025-01-01T00:00Z");

  test.each([
    ["s", 1e-3],
    ["ms", 1],
    ["us", 1e3],
    ["ns", 1e6],
  ] as const)("a zoom in local time sets the viewport in %s, in winter and in summer", async (unit, per) => {
    const { zoom, setViewport } = await attached(controllerOf(unit, [start, end].map((t) => (BigInt(t) * BigInt(per * 1e3)) / 1000n), [1, 2]));

    for (const day of ["2024-02-01T12:00:00.500Z", "2024-07-01T12:00:00.500Z"]) {
      const t = Date.parse(day);
      zoom(local(t), local(t + 2000));
      expect(setViewport).toHaveBeenLastCalledWith(t * per, (t + 2000) * per, 1600);
    }
  });

  test("a zoom across a clock change covers what is on screen", async () => {
    const { zoom, setViewport } = await attached(controllerOf("ms", [BigInt(start), BigInt(end)], [1, 2]));
    const [from, to] = [Date.parse("2024-03-01T00:00Z"), Date.parse("2024-11-20T00:00Z")];

    zoom(local(from), local(to));

    expect(setViewport).toHaveBeenLastCalledWith(from, to, 1600);
  });
});

test("inside a repeated local hour the viewport covers both passes, as both are on screen", async () => {
  vi.stubEnv("TZ", "Europe/Berlin");
  const [start, end] = [Date.parse("2024-10-26T00:00Z"), Date.parse("2024-10-28T00:00Z")];
  const { zoom, setViewport } = await attached(controllerOf("ms", [BigInt(start), BigInt(end)], [1, 2]));

  zoom("2024-10-27 02:10", "2024-10-27 02:20");

  expect(setViewport).toHaveBeenLastCalledWith(Date.parse("2024-10-27T00:10Z"), Date.parse("2024-10-27T01:20Z"), 1600);
});

describe("y autoscale", () => {
  const time = [1n, 2n, 3n, 4n, 5n];
  const ys = [0, 10, 30, 20, 100];

  test("is on by default: each view fits y to the visible x window, padded by 5%", async () => {
    const { gd, zoom } = await attached(controllerOf("unitless", time, ys), {}, [{}], { yaxis: { title: "bar" } });
    expect(gd.layout.yaxis).toEqual({ title: "bar", range: [-5, 105], autorange: false, fixedrange: true });

    zoom(2, 4); // a quieter stretch: 10..30

    expect(gd.layout.yaxis.range).toEqual([9, 31]);
  });

  test("signals on separate y axes are fitted separately", async () => {
    const { gd, zoom } = await attached(controllerOf("unitless", time, ys, [0, 100, 140, 120, 0]), {}, [{}, { yaxis: "y2" }]);

    zoom(2, 4);

    expect([gd.layout.yaxis.range, gd.layout.yaxis2.range]).toEqual([[9, 31], [98, 142]]);
  });

  test("a stretch without values keeps the last y range", async () => {
    const { gd, zoom } = await attached(controllerOf("unitless", time, ys));

    zoom(2.2, 2.8);

    expect(gd.layout.yaxis.range).toEqual([-5, 105]);
  });

  test("turned off, the y axis is left as the layout has it", async () => {
    const { gd, zoom } = await attached(controllerOf("unitless", time, ys), { yAutoscale: false }, [{}], { yaxis: { range: [0, 7] } });

    zoom(2, 4);

    expect(gd.layout.yaxis).toEqual({ range: [0, 7] });
  });
});
