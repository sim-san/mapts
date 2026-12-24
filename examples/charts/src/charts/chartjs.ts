import { attach } from "@mapts/chartjs";
import Chart from "chart.js/auto";
import "chartjs-adapter-date-fns";
import zoomPlugin from "chartjs-plugin-zoom";
import type { Demo } from "../main";

Chart.register(zoomPlugin);

export const hint = "Scroll or pinch to zoom, drag to pan, double-click to reset.";

export function mount({ el, controller, signals, colors, theme, isTime }: Demo): void {
  const axis = { grid: { color: theme.grid }, border: { color: theme.grid }, ticks: { color: theme.muted } };
  // date-fns formats for the time axis, by the unit Chart.js picks for the zoom.
  const timeFormats = {
    displayFormats: { millisecond: "HH:mm:ss.SSS", second: "HH:mm:ss", minute: "HH:mm", hour: "HH:mm", day: "MMM d" },
    tooltipFormat: "yyyy-MM-dd HH:mm:ss.SSS",
  };

  const chart = new Chart(el.appendChild(document.createElement("canvas")), {
    type: "line",
    data: {
      datasets: signals.map((label, i) => ({ label, data: [], borderColor: colors[i], backgroundColor: colors[i], borderWidth: 1.5, pointRadius: 0 })),
    },
    options: {
      animation: false,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      scales: {
        x: { ...axis, type: isTime ? "time" : "linear", time: timeFormats, grid: { display: false }, ticks: { ...axis.ticks, maxRotation: 0, autoSkipPadding: 24 } },
        // includeBounds: no extra tick at the padded y range's ends.
        y: { ...axis, ticks: { ...axis.ticks, includeBounds: false } },
      },
      plugins: {
        legend: { align: "start", labels: { color: theme.text, boxWidth: 16, boxHeight: 2 } },
        tooltip: { backgroundColor: theme.surface, borderColor: theme.border, borderWidth: 1, titleColor: theme.text, bodyColor: theme.text, boxHeight: 2 },
        zoom: {
          limits: { x: { min: "original", max: "original" } },
          zoom: { mode: "x", wheel: { enabled: true }, pinch: { enabled: true } },
          pan: { mode: "x", enabled: true },
        },
      },
    },
  });

  // All of the mapts wiring: views go into the datasets, the chart's x range drives the tiles.
  attach(chart, controller);

  chart.canvas.addEventListener("dblclick", () => chart.resetZoom("none"));
}
