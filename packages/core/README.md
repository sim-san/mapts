# @mapts/core

The browser client of [mapts](https://github.com/sim-san/mapts): smooth pan and zoom over very large time series. It splits a source's time axis into a pyramid of tiles, fetches the tiles the viewport needs from a mapts server at the right level, caches them, prefetches neighbours, and stitches the best data at hand into one view for your chart. It has no chart dependency.

```sh
npm install @mapts/core
```

## Usage

Serve a Parquet source with the [`mapts` Python package](https://pypi.org/project/mapts/), then wire the controller to any chart: the chart's x range goes in as a viewport, the view comes out on each `data` event.

```ts
import { TileController, httpTransport, timeToFloat, unitsPer, yExtent } from "@mapts/core";

const controller = new TileController({ transport: httpTransport("/api"), signals: ["temp", "pressure"] });
// Source time units per x unit, for a chart whose x axis is in milliseconds.
const per = () => unitsPer("ms", controller.timeUnit);

// View out: draw each new view (one Float64Array per signal, NaN for a gap).
controller.on("data", (view) => myChart.draw(timeToFloat(view.time, per()), view.values));
// Viewport in: on every zoom or pan, the x range and the plot width in device pixels.
myChart.onZoom((xMin, xMax, widthPx) => controller.setViewport(xMin * per(), xMax * per(), widthPx));
```

`yExtent(view, start, end)` gives the y range of the rows inside a window, for charts that do not autoscale to the visible x range. The adapter packages `@mapts/uplot`, `@mapts/echarts`, `@mapts/plotly` and `@mapts/chartjs` do all of this in one call.

Working examples for uPlot, ECharts, Plotly and Chart.js, the wire protocol and the vocabulary are in the [repository](https://github.com/sim-san/mapts).

## License

MIT
