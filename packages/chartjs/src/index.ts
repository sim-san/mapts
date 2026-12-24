import { timeToFloat, unitsPer, yExtent, type TileController, type View } from "@mapts/core";
import type { Chart, Plugin } from "chart.js";

export interface AttachOptions {
  /**
   * Fit each y scale to its signals inside the visible x window (padded by 5%) on every
   * view, by setting the scale's `min` and `max` options. Default true. When false, the
   * adapter leaves the y scales alone: Chart.js then uses your `min` and `max`, or fits
   * the scale itself.
   */
  yAutoscale?: boolean;
}

/** The scale options the adapter sets. */
type Range = { min?: unknown; max?: unknown; suggestedMin?: unknown; suggestedMax?: unknown };

/**
 * Draw the controller's views in an existing Chart.js chart, and drive the controller's
 * viewport from the chart's x scale. Returns a detach function; destroying the chart
 * detaches too.
 *
 * The chart needs one dataset per signal, in the controller's signal order, and a `time`
 * or `linear` x scale. x is in milliseconds for a source with a time unit and the plain
 * source number for a unitless one (`controller.timeUnit`, known by the first `data` event).
 *
 * Every row of a view goes into the datasets. The rows are M4's, already chosen for the
 * plot width, so Chart.js's decimation plugin must stay off.
 */
export function attach(chart: Chart<any, any, any>, controller: TileController, { yAutoscale = true }: AttachOptions = {}): () => void {
  if (chart.options.plugins?.decimation?.enabled) {
    throw new Error("@mapts/chartjs: turn off Chart.js's decimation plugin; the views are already downsampled for the plot width");
  }
  if (controller.view) checkDatasets(chart, controller.view);

  let attached = true;
  let pushing = false;
  let first = true;
  /** Set by a reset: the next view drops the old source's x range. */
  let dropRange = false;
  let queued = false;
  /** The x range (in chart units) and plot width (in device pixels) the controller last got. */
  let sent: { min: number; max: number; width: number } | undefined;

  const scaleOptions = (id: string) => chart.options.scales![id] as Range;
  const xId = () => chart.getDatasetMeta(0).xAxisID!;
  const xNow = () => {
    const { min, max, width } = chart.scales[xId()];
    return { min, max, width: width * chart.currentDevicePixelRatio };
  };

  // The first value of each y scale option the adapter overwrites, for detach.
  const yBefore = new Map<string, Range>();
  const setY = (id: string, extent: Range) => {
    const options = scaleOptions(id);
    if (!yBefore.has(id)) yBefore.set(id, { min: options.min, max: options.max });
    Object.assign(options, extent);
  };

  const update = () => {
    pushing = true;
    try {
      chart.update("none");
    } finally {
      pushing = false;
    }
  };

  const push = (view: View) => {
    checkDatasets(chart, view);
    const { datasets } = chart.data;
    // Chart.js links a dataset to its scales on the first update, which a chart built on a
    // canvas outside the document, or a dataset just added, has not had yet.
    if (datasets.some((_, s) => !chart.getDatasetMeta(s).yAxisID)) update();

    const per = unitsPer("ms", controller.timeUnit);
    const time = timeToFloat(view.time, per);
    datasets.forEach((dataset, s) => (dataset.data = toPoints(time, view.values[s])));

    const x = scaleOptions(xId());
    if (dropRange) Object.assign(x, { min: undefined, max: undefined });
    // Without a range of its own, x shows the whole source. Chart.js would find that range by
    // itself, but only from the rows inside the y scales' `min` and `max`: too narrow while y
    // is still fitted to a zoomed window.
    Object.assign(x, { suggestedMin: time[0], suggestedMax: time[time.length - 1] });
    if (yAutoscale) {
      // The options, not the scale's own range: a new source changes that only with the update
      // below. The scale parses them, as a time scale also takes date strings.
      const scale = chart.scales[xId()];
      const min = (scale.parse(x.min) as number | null) ?? time[0];
      const max = (scale.parse(x.max) as number | null) ?? time[time.length - 1];
      // Each y scale with the indices of the signals drawn on it.
      const yScales = new Map<string, number[]>();
      datasets.forEach((_, s) => {
        const id = chart.getDatasetMeta(s).yAxisID!;
        yScales.set(id, [...(yScales.get(id) ?? []), s]);
      });
      for (const [id, signalIndices] of yScales) {
        const extent = yExtent(view, min * per, max * per, { signalIndices });
        if (extent) setY(id, extent);
      }
    }
    update();

    const now = xNow();
    // The first view is the whole source at overview detail: nothing to ask for until x changes.
    if (first && x.min == null && x.max == null) sent = now;
    // Only the range counts here: new y labels change the width by a few pixels, and
    // answering that could go back and forth.
    else if (now.min !== sent?.min || now.max !== sent.max) queue();
    first = dropRange = false;
  };

  // A reset (e.g. another source or signal set): draw nothing of the old data, and let the
  // next view, the new overview, set x to the whole new source.
  const clear = () => {
    first = dropRange = true;
    for (const dataset of chart.data.datasets) dataset.data = [];
    update();
  };

  // Out of Chart.js's update, so the view pushed in response does not re-enter it.
  const queue = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (!attached || !controller.view) return; // no view: an empty chart's x range means nothing
      const now = xNow();
      if (now.min === sent?.min && now.max === sent.max && now.width === sent.width) return;
      sent = now;
      const per = unitsPer("ms", controller.timeUnit);
      controller.setViewport(now.min * per, now.max * per, now.width);
    });
  };

  const detach = () => {
    if (!attached) return;
    attached = false;
    for (const stop of unsubscribe) stop();
    delete config.plugins;
    Object.assign(chart.options, before);
    for (const [id, range] of yBefore) if (scaleOptions(id)) Object.assign(scaleOptions(id), range);
    const x = scaleOptions(xId() ?? "x");
    if (x) Object.assign(x, xBefore);
  };

  // Chart.js has no event for a scale change, but every one (a zoom plugin's, or your own
  // new `min` and `max`) and every resize ends in an update, which this hook sees.
  const plugin: Plugin = {
    id: "mapts",
    afterUpdate: () => {
      if (!pushing) queue();
    },
    afterDestroy: detach,
  };
  // `config.plugins` is a getter on Chart.js's config: an own property on top of it leaves
  // your array alone (it may be shared between charts, or missing), and goes away on detach.
  const config = chart.config as { plugins?: Plugin[] };
  Object.defineProperty(config, "plugins", { value: [...(config.plugins ?? []), plugin], configurable: true });

  // The points are in Chart.js's internal format and sorted by x: skip its parsing and sorting.
  const before = { parsing: chart.options.parsing, normalized: chart.options.normalized };
  Object.assign(chart.options, { parsing: false, normalized: true });
  const { suggestedMin, suggestedMax } = scaleOptions(xId() ?? "x") ?? {};
  const xBefore = { suggestedMin, suggestedMax };

  if (controller.view) push(controller.view);
  const unsubscribe = [controller.on("data", push), controller.on("reset", clear)];
  return detach;
}

function checkDatasets(chart: Chart<any, any, any>, { values }: View): void {
  const count = chart.data.datasets.length;
  if (count !== values.length) {
    throw new Error(`@mapts/chartjs: the chart has ${count} datasets for ${values.length} signal(s); create one dataset per signal, in the controller's order`);
  }
}

/** A dataset's rows as Chart.js takes them without parsing: one object each. NaN draws as a gap. */
function toPoints(time: Float64Array, values: Float64Array): { x: number; y: number }[] {
  const points = new Array<{ x: number; y: number }>(time.length);
  for (let i = 0; i < time.length; i++) points[i] = { x: time[i], y: values[i] };
  return points;
}
