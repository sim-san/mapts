# @mapts/chartjs

The [Chart.js](https://www.chartjs.org) adapter for [`@mapts/core`](https://www.npmjs.com/package/@mapts/core), part of [mapts](https://github.com/sim-san/mapts): smooth pan and zoom over very large time series. `attach` draws the controller's views in a Chart.js chart and drives the controller's viewport from the chart's x scale. Each y scale autoscales to the visible window.

```sh
npm install @mapts/core @mapts/chartjs chart.js chartjs-plugin-zoom chartjs-adapter-date-fns date-fns
```

Only `chart.js` is required. Chart.js itself has no zoom and needs a date adapter for time axes; the example uses `chartjs-plugin-zoom` and `chartjs-adapter-date-fns`, and any others work too.

## Usage

```ts
import { TileController, httpTransport } from "@mapts/core";
import { attach } from "@mapts/chartjs";
import Chart from "chart.js/auto";
import "chartjs-adapter-date-fns";
import zoomPlugin from "chartjs-plugin-zoom";

Chart.register(zoomPlugin);

const signals = ["temp", "pressure"];
const controller = new TileController({ transport: httpTransport("/api"), signals });
// The x axis type depends on the source's time unit, known by the first view.
await new Promise((resolve) => controller.on("data", resolve));

const canvas = document.body.appendChild(document.createElement("canvas"));
const chart = new Chart(canvas, {
  type: "line",
  data: { datasets: signals.map((label) => ({ label, data: [], borderWidth: 1.5, pointRadius: 0 })) },
  options: {
    animation: false,
    interaction: { mode: "index", intersect: false },
    scales: {
      x: { type: controller.timeUnit !== "unitless" ? "time" : "linear" },
      y: { ticks: { includeBounds: false } }, // no extra ticks at the ends of the fitted range
    },
    plugins: {
      zoom: {
        limits: { x: { min: "original", max: "original" } },
        zoom: { mode: "x", wheel: { enabled: true }, pinch: { enabled: true } },
        pan: { mode: "x", enabled: true },
      },
    },
  },
});
const detach = attach(chart, controller); // zooming the chart now fetches sharper tiles
```

x is in milliseconds for a source with a time unit, and the plain source number for a unitless one.

Every way of changing the x range works, because the adapter looks at the x scale after each chart update: a zoom plugin, or your own `chart.options.scales.x.min` and `max` followed by `chart.update()`. A resize is noticed the same way.

## What the chart needs

- One dataset per signal, in the controller's signal order. `attach` throws if the counts differ. After `controller.select` with other signals, change `chart.data.datasets` to match before the next view arrives.
- A `time` or `linear` x scale.
- Chart.js's `decimation` plugin off (its default). `attach` throws if it is on: the views are already downsampled for the plot width.
- For speed, `animation: false` and `pointRadius: 0`.

## What the adapter sets

- `data` of each dataset, on every view.
- `parsing: false` and `normalized: true` in the chart options.
- `min` and `max` of each y scale, fitted to the signals drawn on it. Pass `attach(chart, controller, { yAutoscale: false })` to keep your own y ranges, for example when the zoom plugin also zooms y.
- `suggestedMin` and `suggestedMax` of the x scale: the ends of the source, shown when x has no `min` and `max`. A `controller.reset()` or `select()` clears the x scale's `min` and `max`.
- One inline plugin on this chart, with the id `mapts`.

`detach()` stops the updates and restores these options, except the x range, which stays where the user left it, and the data. Destroying the chart detaches too.

The server side is the [`mapts` Python package](https://pypi.org/project/mapts/). A full example page is in the [repository](https://github.com/sim-san/mapts).

## License

MIT
