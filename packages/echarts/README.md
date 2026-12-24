# @mapts/echarts

The [Apache ECharts](https://echarts.apache.org) adapter for [`@mapts/core`](https://www.npmjs.com/package/@mapts/core), part of [mapts](https://github.com/sim-san/mapts): smooth pan and zoom over very large time series. `attach` draws the controller's views in an ECharts chart and drives the controller's viewport from the chart's `dataZoom` window. The look of the chart stays yours.

```sh
npm install @mapts/core @mapts/echarts echarts
```

## Usage

```ts
import { TileController, httpTransport } from "@mapts/core";
import { attach } from "@mapts/echarts";
import * as echarts from "echarts";

const signals = ["temp", "pressure"];
const controller = new TileController({ transport: httpTransport("/api"), signals });
// The x axis type depends on the source's time unit, known by the first view.
await new Promise((resolve) => controller.on("data", resolve));

const el = document.body.appendChild(document.createElement("div"));
el.style.height = "400px";
const chart = echarts.init(el);
chart.setOption({
  animation: false,
  xAxis: { type: controller.timeUnit === "unitless" ? "value" : "time", min: "dataMin", max: "dataMax" },
  yAxis: { type: "value", scale: true },
  dataZoom: [{ type: "inside" }, { type: "slider" }],
  series: signals.map((name) => ({ name, type: "line", symbol: "none", encode: { x: "time", y: name } })),
});
const detach = attach(chart, controller, { signals }); // zooming the chart now fetches sharper tiles
addEventListener("resize", () => chart.resize());
```

Call `detach()` before `chart.dispose()`.

## What the chart's option needs

Set the option before `attach`. The adapter fills the chart's `dataset`, replacing any dataset already there, with a dimension `time` and one dimension per name in `signals`, which must be the controller's signals in the same order. `attach` throws if the option has no series, no x `dataZoom`, a category x axis, or a series that encodes an unknown dimension.

- **Series** with `encode: { x: "time", y: <signal> }`. Do not set `sampling`: the view is already downsampled for the chart's width. A series with its own `data`, such as a limit line, is left alone.
- **At least one `dataZoom` on the x axis.** The first one is read; ECharts keeps several on the same axis in step.
- **An x axis of type `"time"`**, in milliseconds, for a source with a time unit, or `"value"`, with the plain source number, for a unitless one. `min: "dataMin", max: "dataMax"` makes the axis end where the source does.
- **`yAxis.scale: true`** to fit y to the visible window. ECharts does this itself, as long as the `dataZoom` keeps its default `filterMode`.

A resize needs only `chart.resize()`: the adapter picks up the new width. After a controller `reset` or a `select` of another source, the chart shows the whole new source. To show other signals, detach, set the new series and attach again. The zoom window on a `"time"` axis moves in steps of one millisecond, a limit of ECharts.

With the tree-shakable `echarts/core`, register `DatasetComponent`, `DataZoomComponent` and `GridComponent` next to your chart type and renderer.

The server side is the [`mapts` Python package](https://pypi.org/project/mapts/). A full example page is in the [repository](https://github.com/sim-san/mapts).

## License

MIT
