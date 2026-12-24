import { attach } from "@mapts/echarts";
import * as echarts from "echarts";
import type { Demo } from "../main";

export const hint = "Scroll to zoom, drag to pan, or use the slider under the chart. Double-click to reset.";

export function mount({ el, controller, signals, colors, theme, isTime }: Demo): void {
  const axis = { axisLine: { lineStyle: { color: theme.grid } }, axisLabel: { color: theme.muted, hideOverlap: true }, splitLine: { lineStyle: { color: theme.grid } } };
  const format = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });

  const chart = echarts.init(el);
  chart.setOption({
    animation: false,
    color: colors,
    grid: { left: 56, right: 24, top: 40, bottom: 76 },
    legend: { top: 0, left: 48, icon: "rect", itemWidth: 16, itemHeight: 3, textStyle: { color: theme.text } },
    tooltip: {
      trigger: "axis",
      backgroundColor: theme.surface,
      borderColor: theme.border,
      textStyle: { color: theme.text },
      valueFormatter: (v: unknown) => (typeof v === "number" ? format.format(v) : String(v)),
    },
    xAxis: { ...axis, type: isTime ? "time" : "value", min: "dataMin", max: "dataMax", splitLine: { show: false } },
    // scale: fit y to the rows inside the zoom window, not from zero.
    yAxis: { ...axis, type: "value", scale: true },
    dataZoom: [
      { type: "inside" },
      {
        type: "slider",
        borderColor: theme.border,
        textStyle: { color: theme.muted },
        fillerColor: `${colors[0]}22`,
        handleStyle: { color: theme.surface, borderColor: theme.muted },
        moveHandleStyle: { color: theme.border },
        dataBackground: { lineStyle: { color: theme.muted, opacity: 0.5 }, areaStyle: { color: theme.grid } },
        selectedDataBackground: { lineStyle: { color: colors[0] }, areaStyle: { color: colors[0], opacity: 0.15 } },
        emphasis: { handleStyle: { borderColor: theme.text }, moveHandleStyle: { color: theme.muted } },
      },
    ],
    // No `sampling`: the view is already downsampled for this width, and M4's extremes must survive.
    series: signals.map((name) => ({ name, type: "line", symbol: "none", lineStyle: { width: 1.5 }, encode: { x: "time", y: name } })),
  });

  // All of the mapts wiring: views go into the chart, the chart's zoom window drives the tiles.
  attach(chart, controller, { signals });

  chart.getZr().on("dblclick", () => chart.dispatchAction({ type: "dataZoom", start: 0, end: 100 }));
  new ResizeObserver(() => chart.resize()).observe(el);
}
