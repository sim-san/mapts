import { timeToFloat, unitsPer, yExtent, type TileController, type View } from "@mapts/core";
import { instants, localExtent } from "./local-time.js";

/** The one Plotly function the adapter calls; every Plotly bundle has it. */
export interface PlotlyLike {
  react(graphDiv: any, data: any, layout?: any): unknown;
}

/** The parts of a Plotly graph div (the element after `Plotly.newPlot`) that the adapter uses. */
export interface GraphDiv {
  /** The traces and layout given to Plotly, which Plotly keeps up to date with the user's changes. */
  data: object[];
  layout: object;
  on(event: "plotly_relayout" | "plotly_relayouting", listener: () => void): unknown;
  /** Always there, but missing from the `@types/plotly.js` element type. */
  removeListener?(event: "plotly_relayout" | "plotly_relayouting", listener: () => void): unknown;
}

export interface AttachOptions {
  /**
   * Fit each y axis to its signals inside the visible x window (padded by 5%) on every
   * view, and fix it against dragging. Default true. When false, the y axes are left
   * as the layout has them: your own range, or Plotly's autorange over the whole view.
   */
  yAutoscale?: boolean;
}

/** How long a gesture must pause, in ms, before a view that arrived during it is drawn. */
const GESTURE_PAUSE_MS = 200;

type Props = Record<string, any>;

/**
 * Draw the controller's views in an existing Plotly chart, and drive the controller's
 * viewport from the chart's x axis. Returns a detach function.
 *
 * Create the chart with `Plotly.newPlot` first, with one trace per signal in the controller's
 * signal order and no `x` or `y`; traces after those are left alone. The adapter sets each
 * signal trace's `x` and `y` (and `mode` to "lines" if unset), and in the layout:
 * - `xaxis`: `type`, `range`, `autorange`, `minallowed`, `maxallowed`, `uirevision`;
 * - with `yAutoscale`, each signal's y axis: `range`, `autorange`, `fixedrange`.
 *
 * x is local time for a source with a time unit, as Plotly shows it, and the plain source
 * number for a unitless one.
 *
 * Every row of a view is pushed, so M4's extremes survive; Plotly itself merges only
 * points closer than it can draw.
 */
export function attach(Plotly: PlotlyLike, graphDiv: GraphDiv, controller: TileController, { yAutoscale = true }: AttachOptions = {}): () => void {
  /** The zoomed x range as Plotly wrote it, or undefined while the whole source is shown. */
  let range: unknown[] | undefined;
  /** How many of the chart's traces, from the first, hold a signal's data. */
  let drawn = 0;
  /** Runs while a zoom or pan is under way, until its end or a pause. */
  let gesture: ReturnType<typeof setTimeout> | undefined;
  /** Whether a view arrived during the gesture and is not drawn yet. */
  let waiting = false;

  /** The window on screen, in source time units; it covers both passes of a repeated local hour. */
  const visible = ({ time }: View): [start: number, end: number] => {
    if (!range) return [Number(time[0]), Number(time[time.length - 1])];
    if (controller.timeUnit === "unitless") return [Number(range[0]), Number(range[1])];
    const per = unitsPer("ms", controller.timeUnit);
    return [instants(range[0])[0] * per, instants(range[1])[1] * per];
  };

  // Start from the chart's current traces and layout, so changes made since (a hidden trace,
  // a relayout of the title) stay. Without a view, the signals are drawn empty.
  const push = (view: View | undefined) => {
    waiting = false;
    const x = view ? timeToFloat(view.time, unitsPer("ms", controller.timeUnit)) : new Float64Array();
    const signalCount = view?.values.length ?? drawn;
    drawn = signalCount;
    const traces = graphDiv.data.map((trace, s) => (s < signalCount ? { mode: "lines", ...trace, x, y: view?.values[s] ?? [] } : trace));
    // Zooming out stops at the source. Of a single row there is no range to stay in. Plotly
    // copies a limit it reaches into the range, where it misreads a number on a date axis: the
    // next drag collapses the range to 1 µs. So limits are given as the local time it writes itself.
    const isTime = controller.timeUnit !== "unitless";
    const [minallowed, maxallowed] = x.length < 2 ? [] : isTime ? localExtent(x) : [x[0], x[x.length - 1]];
    const layout: Props = { ...graphDiv.layout };
    layout.xaxis = {
      ...layout.xaxis,
      ...(view && { type: isTime ? "date" : "linear" }),
      range,
      autorange: !range,
      minallowed,
      maxallowed,
      // The range above is the one to show, also when the layout's own `uirevision` keeps user changes.
      uirevision: false,
    };
    if (view && yAutoscale) {
      const [start, end] = visible(view);
      for (const [axis, signalIndices] of yAxes(traces.slice(0, signalCount))) {
        const extent = yExtent(view, start, end, { signalIndices });
        layout[axis] = { ...layout[axis], fixedrange: true, ...(extent && { range: [extent.min, extent.max], autorange: false }) };
      }
    }
    Plotly.react(graphDiv, traces, layout);
  };

  // Drawing in the middle of a wheel zoom would throw it back to the x range before the gesture,
  // so a view that arrives then waits for the gesture's end, or for a pause: a cancelled gesture
  // has no end event, and a drag held still goes on correctly after a redraw.
  const onData = (view: View) => {
    if (gesture === undefined) push(view);
    else waiting = true;
  };
  const onRelayouting = () => {
    if (!attached) return;
    clearTimeout(gesture);
    gesture = setTimeout(() => {
      gesture = undefined;
      if (waiting) push(controller.view);
    }, GESTURE_PAUSE_MS);
  };

  // A reset (e.g. another source or signal set): draw nothing of the old data, and let the
  // next view, the new overview, show the whole new source.
  const clear = () => {
    range = undefined;
    push(undefined);
  };

  // Fired after a zoom, pan or double-click has ended and after a resize. The event names only what
  // changed; the layout always holds the range on screen.
  const onRelayout = () => {
    clearTimeout(gesture);
    gesture = undefined;
    const { view } = controller;
    if (!attached || !view || view.time.length === 0) return;
    const { xaxis } = graphDiv.layout as Props;
    range = xaxis.autorange ? undefined : [...xaxis.range];
    controller.setViewport(...visible(view), plotWidth(graphDiv) * devicePixelRatio);
  };

  let attached = true;
  graphDiv.on("plotly_relayout", onRelayout);
  graphDiv.on("plotly_relayouting", onRelayouting);
  if (controller.view) push(controller.view);
  const unsubscribe = [controller.on("data", onData), controller.on("reset", clear)];

  return () => {
    if (!attached) return;
    attached = false;
    clearTimeout(gesture);
    for (const stop of unsubscribe) stop();
    graphDiv.removeListener?.("plotly_relayout", onRelayout);
    graphDiv.removeListener?.("plotly_relayouting", onRelayouting);
  };
}

/** The layout key of each y axis the traces are drawn on ("y2" is `yaxis2`), with their indices. */
function yAxes(traces: Props[]): Map<string, number[]> {
  const axes = new Map<string, number[]>();
  traces.forEach(({ yaxis = "y" }, s) => {
    const key = `yaxis${yaxis.slice(1)}`;
    axes.set(key, [...(axes.get(key) ?? []), s]);
  });
  return axes;
}

/**
 * The width of the plot area (without margins) in CSS pixels. The only private Plotly field
 * used: automatic margins make the width unknowable from the layout, and Plotly has no
 * public way to ask for it.
 */
function plotWidth(graphDiv: GraphDiv): number {
  return (graphDiv as Props)._fullLayout.xaxis._length;
}
