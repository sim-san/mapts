# @mapts/plotly

The [Plotly.js](https://github.com/plotly/plotly.js) adapter for [`@mapts/core`](https://www.npmjs.com/package/@mapts/core), part of [mapts](https://github.com/sim-san/mapts): smooth pan and zoom over very large time series. `attach` draws the controller's views in a Plotly chart and drives the controller's viewport from the chart's x axis. The y axes autoscale to the visible window.

```sh
npm install @mapts/core @mapts/plotly plotly.js-dist-min
```

The adapter takes the Plotly object as an argument and does not import one, so any bundle works: `plotly.js`, `plotly.js-dist-min`, `plotly.js-basic-dist-min` or the global from a CDN.

## Usage

```ts
import { TileController, httpTransport } from "@mapts/core";
import { attach } from "@mapts/plotly";
import Plotly from "plotly.js-dist-min";

const signals = ["temp", "pressure"];
const controller = new TileController({ transport: httpTransport("/api"), signals });
// One trace per signal, in the same order. The look is yours; the adapter fills in x and y.
const chart = await Plotly.newPlot(
  document.getElementById("chart")!, // an element with a height
  signals.map((name) => ({ name, type: "scatter" })),
  { dragmode: "pan" },
  { scrollZoom: true, responsive: true },
);
const detach = attach(Plotly, chart, controller); // zooming the chart now fetches sharper tiles
```

Traces after the signals' are left alone. To show another number of signals with `controller.select`, detach, draw the chart again with matching traces, and attach again.

## What the adapter sets

Everything else in your traces, layout and config stays as you set it, also when you change it later with `Plotly.restyle` or `Plotly.relayout`.

| Where | Keys |
| --- | --- |
| Each signal's trace | `x`, `y`, and `mode: "lines"` if you set no `mode` |
| `layout.xaxis` | `type`, `range`, `autorange`, `minallowed`, `maxallowed`, `uirevision` |
| The y axis of each signal (`layout.yaxis`, `layout.yaxis2`, ...) | `range`, `autorange`, `fixedrange` |

The chart starts at the whole source. To start or go elsewhere, call `Plotly.relayout(chart, { "xaxis.range": [from, to] })` once the first view is drawn. All signals share the one x axis.

Pass `attach(Plotly, chart, controller, { yAutoscale: false })` to keep the y axes as your layout has them.

## Time

Plotly has no time zone setting: the adapter passes epoch milliseconds, which Plotly shows in the browser's local time, and reads the axis range back as local time. A unitless source gets a linear axis with its plain numbers.

Where the clocks go back, the repeated hour is drawn twice over the same stretch of the axis. Zoomed in there, the adapter requests both passes, so the detail stays that of a window of about an hour. A date axis resolves 0.1 ms; finer steps of a µs or ns source fall together.

The server side is the [`mapts` Python package](https://pypi.org/project/mapts/). A full example page is in the [repository](https://github.com/sim-san/mapts).

## License

MIT
