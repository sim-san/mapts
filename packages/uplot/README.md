# @mapts/uplot

The [uPlot](https://github.com/leeoniya/uPlot) adapter for [`@mapts/core`](https://www.npmjs.com/package/@mapts/core), part of [mapts](https://github.com/sim-san/mapts): smooth pan and zoom over very large time series. `attach` draws the controller's views in a uPlot chart and drives the controller's viewport from uPlot's x scale. Each y scale autoscales to the visible window.

```sh
npm install @mapts/core @mapts/uplot uplot
```

## Usage

```ts
import { TileController, httpTransport } from "@mapts/core";
import { attach } from "@mapts/uplot";
import uPlot from "uplot";

const signals = ["temp", "pressure"];
const controller = new TileController({ transport: httpTransport("/api"), signals });
// The x axis type depends on the source's time unit, known by the first view.
await new Promise((resolve) => controller.on("data", resolve));
const u = new uPlot(
  { width: 800, height: 400, scales: { x: { time: controller.timeUnit !== "unitless" } }, series: [{}, ...signals.map((label) => ({ label }))] },
  [[], ...signals.map(() => [])],
  document.body,
);
const detach = attach(u, controller); // zooming the chart now fetches sharper tiles
```

x is in seconds for a source with a time unit, and the plain source number for a unitless one. Pass `attach(u, controller, { yAutoscale: false })` to keep your own y ranges.

The server side is the [`mapts` Python package](https://pypi.org/project/mapts/). A full example page is in the [repository](https://github.com/sim-san/mapts).

## License

MIT
