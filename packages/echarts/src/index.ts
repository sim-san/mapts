import { timeToFloat, unitsPer, type TileController, type View } from "@mapts/core";
import type { ECharts } from "echarts";

/** The dataset dimension that holds the view's time. */
const TIME = "time";

/** The part of an ECharts instance the adapter uses, so one made with `echarts/core` fits too. */
export type Chart = Pick<ECharts, "on" | "off" | "setOption" | "getOption" | "dispatchAction" | "convertToPixel" | "getDevicePixelRatio">;

export interface AttachOptions {
  /** The controller's signals, in its order: each names the dataset dimension that holds its values. */
  signals: readonly string[];
}

/** The parts of `chart.getOption()` the adapter reads. ECharts reports every component as an array. */
interface ChartOption {
  xAxis?: { type?: string }[];
  /** ECharts puts null in place of a data zoom of its own (from the toolbox). */
  dataZoom?: (DataZoom | null)[];
  series?: { data?: unknown; encode?: { x?: unknown; y?: unknown } }[];
}

interface DataZoom {
  orient?: string;
  xAxisIndex?: number | number[];
  yAxisIndex?: number | number[];
  /** The zoom window on the axis. */
  startValue: number;
  endValue: number;
}

/**
 * Draw the controller's views in an existing ECharts instance, and drive the controller's
 * viewport from the chart's zoom window. Returns a detach function.
 *
 * The adapter owns the chart's dataset: a `time` dimension plus one per signal. All else is
 * the chart's own option, set before attaching: series that `encode` those dimensions, and
 * a `dataZoom` on the x axis. An option that cannot work throws here.
 *
 * x is in milliseconds for a source with a time unit and the plain source number for a
 * unitless one, so give the x axis type "time" or "value" by `controller.timeUnit` (known by
 * the controller's first `data` event).
 */
export function attach(chart: Chart, controller: TileController, { signals }: AttachOptions): () => void {
  const dataZoomIndex = checkOption(chart.getOption() as ChartOption | undefined, signals);
  const readZoom = () => (chart.getOption() as ChartOption).dataZoom![dataZoomIndex]!;
  const xAxisIndex = [readZoom().xAxisIndex].flat()[0] ?? 0;

  /** After a reset: the next view is a new overview, to be shown whole. */
  let showWhole = false;
  /** The zoom window last sent to the controller, and where its ends were on screen. */
  let sent: { window: [number, number]; pixels: [number, number] } | undefined;

  // `replaceMerge`: a plain setOption merges the new arrays index by index into the old
  // ones, which keeps the old length and mixes two views.
  const setColumns = (time: Float64Array, values: Float64Array[]) =>
    chart.setOption(
      { dataset: { dimensions: [TIME, ...signals], source: Object.fromEntries([[TIME, time], ...signals.map((name, s) => [name, values[s]])]) } },
      { replaceMerge: ["dataset"] },
    );

  // The zoom window stays where the user put it: ECharts keeps it as a share of the data,
  // and every view spans the whole source.
  const draw = ({ time, values }: View) => {
    if (values.length !== signals.length) throw new Error(`@mapts/echarts: attached with ${signals.length} signals, but the view has ${values.length}`);
    if (showWhole) chart.dispatchAction({ type: "dataZoom", dataZoomIndex, start: 0, end: 100 }, { silent: true });
    showWhole = false;
    setColumns(timeToFloat(time, unitsPer("ms", controller.timeUnit)), values);
  };

  // A reset (e.g. another source): draw nothing of the old data.
  const clear = () => {
    showWhole = true;
    sent = undefined;
    setColumns(new Float64Array(), signals.map(() => new Float64Array()));
  };

  const pixelsOf = (window: [number, number]) => window.map((x) => chart.convertToPixel({ xAxisIndex }, x)) as [number, number];

  // The controller answers with a view at once, inside `setViewport`. Drawing it here is safe:
  // ECharts fires `datazoom` after its update cycle, and setOption fires none.
  const sendWindow = () => {
    if (!controller.view) return; // nothing is drawn, so the axis shows no source time
    const { startValue, endValue } = readZoom();
    const pixels = pixelsOf([startValue, endValue]);
    sent = { window: [startValue, endValue], pixels };
    const perMs = unitsPer("ms", controller.timeUnit);
    controller.setViewport(startValue * perMs, endValue * perMs, Math.abs(pixels[1] - pixels[0]) * chart.getDevicePixelRatio());
  };

  // ECharts has no resize event, and setOption can move the zoom window without one. Both
  // move the last window's ends on screen, which is cheap to check on every rendered frame
  // (reading the window is not: getOption copies the whole option, data included).
  const checkWindow = () => {
    if (!attached) return;
    if (sent) {
      const [left, right] = pixelsOf(sent.window);
      if (left === sent.pixels[0] && right === sent.pixels[1]) return;
    }
    sendWindow();
  };
  // Deferred: setOption fires `rendered` inside its update cycle, where ECharts drops
  // another setOption, and with it the view the controller answers with.
  const onRendered = () => queueMicrotask(checkWindow);

  let attached = true;
  if (controller.view) {
    draw(controller.view); // before subscribing, so nothing stays subscribed if it throws
    onRendered();
  }
  const unsubscribe = [controller.on("data", draw), controller.on("reset", clear)];
  chart.on("datazoom", sendWindow);
  chart.on("rendered", onRendered);

  return () => {
    attached = false;
    for (const stop of unsubscribe) stop();
    chart.off("datazoom", sendWindow);
    chart.off("rendered", onRendered);
  };
}

/** Throw if the chart's option cannot show the signals; else return the index of the data zoom on the x axis. */
function checkOption(option: ChartOption | undefined, signals: readonly string[]): number {
  const fail = (problem: string): never => {
    throw new Error(`@mapts/echarts: ${problem}`);
  };
  if (!option) return fail("call chart.setOption with your axes, series and dataZoom before attach");
  if (signals.includes(TIME)) fail(`the dimension "${TIME}" holds the view's time; pass another name for the signal "${TIME}" and encode that`);
  // Without an axis index, ECharts puts a data zoom on the axis along its orientation, x by default.
  const dataZoomIndex = (option.dataZoom ?? []).findIndex((zoom) => zoom && (zoom.xAxisIndex != null || (zoom.yAxisIndex == null && zoom.orient !== "vertical")));
  if (dataZoomIndex < 0) fail('the chart needs a dataZoom on its x axis, e.g. dataZoom: [{ type: "inside" }]');
  if (option.xAxis?.some(({ type }) => type === "category")) fail('the x axis must have type "time" or "value", not "category"');
  if (!option.series?.length) fail('the chart needs a series per signal, e.g. { type: "line", encode: { x: "time", y: "temp" } }');
  const dimensions = [TIME, ...signals];
  for (const { data, encode } of option.series ?? []) {
    if (data) continue; // the series brings its own data
    const unknown = [encode?.x, encode?.y].flat().find((name) => typeof name === "string" && !dimensions.includes(name));
    if (unknown !== undefined) fail(`a series encodes "${unknown}", but the dimensions are ${dimensions.map((name) => `"${name}"`).join(", ")}`);
  }
  return dataZoomIndex;
}
