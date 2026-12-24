import { attach } from "@mapts/uplot";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import type { Demo } from "../main";

export const hint = "Scroll to zoom at the cursor, drag across the chart to zoom to a span, shift + scroll to pan, double-click to reset.";

export function mount({ el, controller, signals, colors, theme, isTime }: Demo): void {
  const axis = { stroke: theme.muted, grid: { stroke: theme.grid, width: 1 }, ticks: { stroke: theme.grid, width: 1 } };
  const u = new uPlot(
    {
      width: el.clientWidth,
      height: el.clientHeight,
      scales: { x: { time: isTime } },
      // 24-hour axis times ("14:30", not "2:30pm"), like the other charts.
      fmtDate: (tpl) => uPlot.fmtDate(tpl.replace(/\{h\}(:\{mm\})?\{aa\}/, "{HH}:{mm}")),
      axes: [axis, axis],
      series: [
        // The legend shows the hovered row's time down to the millisecond.
        { label: "time", value: isTime ? "{YYYY}-{MM}-{DD} {HH}:{mm}:{ss}.{fff}" : undefined },
        ...signals.map((label, i) => ({ label, stroke: colors[i], width: 1.5 })),
      ],
      hooks: { ready: [wheelZoomAndPan] },
    },
    [[], ...signals.map(() => [])],
    el,
  );
  // All of the mapts wiring: views go into the chart, the chart's x range drives the tiles.
  attach(u, controller);

  // The legend is part of uPlot's root element and wraps on narrow pages: the plot gets
  // the height it leaves.
  const legend = u.root.querySelector<HTMLElement>(".u-legend")!;
  const fit = new ResizeObserver(() => u.setSize({ width: el.clientWidth, height: el.clientHeight - legend.offsetHeight }));
  fit.observe(el);
  fit.observe(legend);
}

/** uPlot has drag-to-zoom built in; this adds the wheel, kept inside the data's x range. */
function wheelZoomAndPan(u: uPlot): void {
  u.over.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const { min, max } = u.scales.x;
      const x = u.data[0];
      if (min == null || max == null || x.length === 0) return;
      let [lo, hi] = [min, max];
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const shift = ((max - min) * (e.deltaX || e.deltaY)) / u.over.clientWidth;
        const clamped = Math.min(Math.max(shift, x[0] - min), x[x.length - 1] - max);
        [lo, hi] = [min + clamped, max + clamped];
      } else {
        const at = u.posToVal(e.offsetX, "x");
        const factor = e.deltaY < 0 ? 0.8 : 1.25;
        [lo, hi] = [Math.max(at - (at - min) * factor, x[0]), Math.min(at + (max - at) * factor, x[x.length - 1])];
      }
      u.setScale("x", { min: lo, max: hi });
    },
    { passive: false },
  );
}
