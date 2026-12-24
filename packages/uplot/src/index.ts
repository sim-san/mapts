import { timeToFloat, unitsPer, yExtent, type TileController, type View } from "@mapts/core";
import type uPlot from "uplot";

export interface AttachOptions {
  /**
   * Fit each y scale to its signals inside the visible x window (padded by 5%) on every
   * view. Default true. When false, the y scales stop autoscaling on x changes and keep
   * the range uPlot gave them from the first view (or the range set in the uPlot options).
   */
  yAutoscale?: boolean;
}

/**
 * Draw the controller's views in an existing uPlot instance, and drive the controller's
 * viewport from uPlot's x scale. Returns a detach function.
 *
 * x is in seconds for a source with a time unit and the plain source number for a
 * unitless one, so create uPlot with `scales.x.time` set to
 * `controller.timeUnit !== "unitless"` (known by the controller's first `data` event).
 *
 * Every row of a view is pushed. uPlot has no lossy downsampling of its own: its
 * default linear paths keep each pixel column's min and max, so M4's extremes
 * survive, and the adapter configures no other decimation.
 */
export function attach(u: uPlot, controller: TileController, { yAutoscale = true }: AttachOptions = {}): () => void {
  let pushing = false;
  let first = true;

  // Each y scale with the indices of the signals drawn on it.
  const yScales = new Map<string, number[]>();
  u.series.slice(1).forEach(({ scale = "y" }, s) => yScales.set(scale, [...(yScales.get(scale) ?? []), s]));

  const push = (view: View) => {
    const perSecond = unitsPer("s", controller.timeUnit);
    const data: uPlot.AlignedData = [timeToFloat(view.time, perSecond), ...view.values.map(withNullGaps)];
    pushing = true;
    try {
      // The first view sets the x range to the whole source; later views keep the user's zoom.
      u.batch(() => {
        let { min, max } = u.scales.x;
        if (first) {
          u.setData(data);
          [min, max] = [-Infinity, Infinity];
        } else {
          u.setData(data, false);
          if (min != null && max != null) u.setScale("x", { min, max });
        }
        if (!yAutoscale || min == null || max == null) return;
        for (const [scale, signalIndices] of yScales) {
          const extent = yExtent(view, min * perSecond, max * perSecond, { signalIndices });
          if (extent) u.setScale(scale, extent);
        }
      });
      first = false;
    } finally {
      pushing = false;
    }
  };

  // A reset (e.g. another source or signal set): draw nothing of the old data, and let the
  // next view, the new overview, set x to the whole new source.
  const clear = () => {
    first = true;
    pushing = true;
    try {
      // In a batch, as in `push`: uPlot commits (and fires its hooks) before `pushing` is reset.
      u.batch(() => u.setData([[], ...u.series.slice(1).map(() => [])]));
    } finally {
      pushing = false;
    }
  };

  // A resize changes the width but fires no setScale hook: treat it as an x change too.
  const onSetSize = (self: uPlot) => onSetScale(self, "x");
  const onSetScale = (self: uPlot, key: string) => {
    if (key !== "x" || pushing) return;
    const { min, max } = self.scales.x;
    if (min == null || max == null) return;
    // Out of uPlot's commit, so the view pushed in response does not re-enter it.
    // bbox is in canvas (device) pixels.
    queueMicrotask(() => {
      const perSecond = unitsPer("s", controller.timeUnit);
      if (attached) controller.setViewport(min * perSecond, max * perSecond, self.bbox.width);
    });
  };

  // Off: stop uPlot's own y autoscale on x changes, which would otherwise refit y anyway.
  const autos = [...yScales.keys()].map((scale) => [u.scales[scale], u.scales[scale].auto] as const);
  if (!yAutoscale) for (const [scale] of autos) scale.auto = () => false;

  let attached = true;
  const hooks = (u.hooks.setScale ??= []);
  const sizeHooks = (u.hooks.setSize ??= []);
  hooks.push(onSetScale);
  sizeHooks.push(onSetSize);
  if (controller.view) push(controller.view);
  const unsubscribe = [controller.on("data", push), controller.on("reset", clear)];

  return () => {
    if (!attached) return;
    attached = false;
    for (const stop of unsubscribe) stop();
    hooks.splice(hooks.indexOf(onSetScale), 1);
    sizeHooks.splice(sizeHooks.indexOf(onSetSize), 1);
    for (const [scale, auto] of autos) scale.auto = auto;
  };
}

/** uPlot draws a gap only at null; the view marks nulls as NaN. */
function withNullGaps(values: Float64Array): Float64Array | (number | null)[] {
  return values.includes(NaN) ? Array.from(values, (v) => (Number.isNaN(v) ? null : v)) : values;
}
