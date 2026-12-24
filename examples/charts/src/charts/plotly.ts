import { attach } from "@mapts/plotly";
import Plotly from "plotly.js-basic-dist-min";
import type { Demo } from "../main";

export const hint = "Scroll to zoom, drag to pan, double-click to reset.";

export async function mount({ el, controller, signals, colors, theme, isTime }: Demo): Promise<void> {
  const axis = { gridcolor: theme.grid, linecolor: theme.grid, zerolinecolor: theme.grid, tickfont: { color: theme.muted } };
  const chart = await Plotly.newPlot(
    el,
    signals.map((name) => ({ name, type: "scatter", mode: "lines", line: { width: 1.5 } })),
    {
      dragmode: "pan",
      hovermode: "x unified",
      hoverlabel: { bgcolor: theme.surface, bordercolor: theme.border, font: { color: theme.text } },
      colorway: colors,
      font: { color: theme.text },
      // The card's color, not transparent: Plotly outlines the hover spike line in the background color.
      paper_bgcolor: theme.surface,
      plot_bgcolor: theme.surface,
      margin: { l: 56, r: 24, t: 40, b: 48 },
      legend: { orientation: "h", x: 0, xanchor: "left", y: 1, yanchor: "bottom" },
      // The hovered time down to the millisecond (a d3 time format), under a thin spike line.
      xaxis: { ...axis, hoverformat: isTime ? "%Y-%m-%d %H:%M:%S.%L" : undefined, spikecolor: theme.muted, spikethickness: 1 },
      yaxis: { ...axis, hoverformat: ".3~f" },
    },
    { scrollZoom: true, displayModeBar: false, responsive: true },
  );
  // All of the mapts wiring: views go into the chart, the chart's x range drives the tiles.
  attach(Plotly, chart, controller);
}
