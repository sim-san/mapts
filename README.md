<p align="center"><img src="docs/images/logo.svg" alt="" width="96"></p>

<h1 align="center">mapts</h1>

<p align="center">
  Pan and zoom very large time series in the browser, the way a slippy map does for geography.<br>
  A Python server over Parquet, a TypeScript client, and the chart library you already use.
</p>

<p align="center">
  <a href="https://github.com/sim-san/mapts/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/sim-san/mapts/ci.yml?branch=main&label=CI"></a>
  <a href="https://www.npmjs.com/package/@mapts/core"><img alt="@mapts/core on npm" src="https://img.shields.io/npm/v/@mapts/core?label=%40mapts%2Fcore"></a>
  <a href="https://www.npmjs.com/package/@mapts/uplot"><img alt="@mapts/uplot on npm" src="https://img.shields.io/npm/v/@mapts/uplot?label=%40mapts%2Fuplot"></a>
  <a href="https://pypi.org/project/mapts/"><img alt="mapts on PyPI" src="https://img.shields.io/pypi/v/mapts?label=PyPI"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/github/license/sim-san/mapts?label=license"></a>
</p>

<p align="center">
  <a href="#why">Why</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#bring-your-own-chart">Bring your own chart</a> ·
  <a href="#try-it">Try it</a> ·
  <a href="#guarantees-and-limits">Guarantees and limits</a> ·
  <a href="docs/protocol.md">Protocol</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/zoom-dark.png">
    <img alt="Two line charts of the same source. The upper one shows all 67,108,864 rows over 68 minutes; the lower one is zoomed in to half a second and shows every row." src="docs/images/zoom-light.png" width="900">
  </picture>
  <br>
  <sub>Drawn by uPlot from about 24,000 rows (top) and 9,000 rows (bottom). Data: LIGO strain from <a href="https://gwosc.org">GWOSC</a>, CC BY 4.0, <a href="#real-data-67m-rows-of-ligo-strain">details below</a>.</sub>
</p>

## Why

A chart that is 1,500 pixels wide cannot show 100 million rows, and a browser should not have to load them. Taking every n-th row is small enough, but it drops the spikes you were looking for.

mapts sends only the rows that change the picture. The time axis is split into a pyramid of tiles, like the zoom levels of a map. For each zoom, the client fetches the few tiles in sight, and the server reduces each one with M4: per time bucket, it keeps the first, last, minimum and maximum of each signal. With one bucket per pixel, that draws the same line as the full data. Zoom in far enough and you get every row.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/how-it-works-dark.svg">
    <img alt="How mapts works. 1: the client picks the tiles under the viewport from a pyramid in which each tile splits in two at the next level. 2: the server keeps the first, last, minimum and maximum row of every time bucket. 3: a chart sends its viewport to the TileController, which requests windows over HTTP from the mapts server, which reads Parquet with DuckDB; Arrow rows come back and are stitched into one view." src="docs/images/how-it-works-light.svg" width="880">
  </picture>
</p>

While sharper tiles load, the client draws the best ones it already has, down to the overview of the whole source. The chart does not go blank when you pan or zoom.

## Quick start

### 1. Serve a source

```sh
pip install "mapts[fastapi]" uvicorn
```

```python
# app.py
import mapts
from mapts.server import create_app

app = create_app(mapts.open_source("data/*.parquet", time_column="time"))
```

```sh
uvicorn app:app   # GET /meta and GET /window on port 8000
```

A source is one wide table: a time column and one column per signal, in a Parquet file, a glob of files or an S3 URL.

### 2. Draw it

```sh
npm install @mapts/core @mapts/uplot uplot
```

```ts
import { TileController, httpTransport } from "@mapts/core";
import { attach } from "@mapts/uplot";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";

const signals = ["temp", "pressure"];
const controller = new TileController({ transport: httpTransport("/api"), signals });

// The first view brings the source's time unit, which decides the type of the x axis.
await new Promise((resolve) => controller.on("data", resolve));

const u = new uPlot(
  {
    width: 800,
    height: 400,
    scales: { x: { time: controller.timeUnit !== "unitless" } },
    series: [{}, { label: "temp", stroke: "#257de0" }, { label: "pressure", stroke: "#f47230" }],
  },
  [[], [], []],
  document.body,
);
attach(u, controller); // drag across the chart to zoom: sharper tiles follow
```

`/api` is the base URL of the Python server as the browser sees it. The reference app sends no CORS headers, so put it behind your page's origin, for example with a dev server proxy ([`vite.config.ts`](examples/charts/vite.config.ts) of the example does this).

### Use it from your own Python code

```python
import mapts
from mapts.server import router

source = mapts.open_source("data/*.parquet", time_column="time")

your_app.include_router(router(source), prefix="/api")  # the same endpoints in your FastAPI app

table = mapts.read_window(source, ["temp"], start, end, max_points=32_768)  # an Arrow table, without HTTP
```

## Bring your own chart

`@mapts/core` has no chart dependency. Four libraries have an adapter package: you create and style the chart, `attach` wires it to the controller and returns a detach function. The example app draws the same source with all four.

| Library | Package | Wiring | Example |
| --- | --- | --- | --- |
| [uPlot](https://github.com/leeoniya/uPlot) | [`@mapts/uplot`](packages/uplot) | `attach(u, controller)` | [`uplot.ts`](examples/charts/src/charts/uplot.ts) |
| [ECharts](https://echarts.apache.org/) 6 | [`@mapts/echarts`](packages/echarts) | `attach(chart, controller, { signals })` | [`echarts.ts`](examples/charts/src/charts/echarts.ts) |
| [Plotly](https://plotly.com/javascript/) | [`@mapts/plotly`](packages/plotly) | `attach(Plotly, graphDiv, controller)` | [`plotly.ts`](examples/charts/src/charts/plotly.ts) |
| [Chart.js](https://www.chartjs.org/) 4 | [`@mapts/chartjs`](packages/chartjs) | `attach(chart, controller)` | [`chartjs.ts`](examples/charts/src/charts/chartjs.ts) |

Each package's README lists what the chart must contain and what the adapter sets.

For any other library:

1. **Viewport in.** When the chart's x range changes, call `controller.setViewport(start, end, widthPx)`, with the range in source time units and the plot width in device pixels.
2. **View out.** On each `data` event, draw the view: `time` is a `BigInt64Array` in source time units, `values` holds one `Float64Array` per signal, with `NaN` for a null. Draw every row and turn off the chart's own decimation, because the view is already downsampled for that width.
3. **Helpers.** `unitsPer("ms" | "s", controller.timeUnit)` is the number of source time units per x unit. `timeToFloat(view.time, per)` turns int64 times into the float x values a chart wants. `yExtent(view, start, end)` is the y range inside the visible window, for charts that do not fit y to it themselves.

```ts
import { timeToFloat, unitsPer } from "@mapts/core";

const per = () => unitsPer("ms", controller.timeUnit); // for an x axis in milliseconds

controller.on("data", (view) => myChart.draw(timeToFloat(view.time, per()), view.values));
myChart.onZoom((xMin, xMax, widthPx) => controller.setViewport(xMin * per(), xMax * per(), widthPx));
```

Failed requests arrive as `error` events. Call `controller.destroy()` when the chart goes away: it aborts the requests under way and drops the listeners.

## Try it

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/demo-dark.png">
    <img alt="The example app: a line chart of three signals from a generated source, with row and request counts above it and one tab per chart library" src="docs/images/demo-light.png" width="760">
  </picture>
  <br>
  <sub>The example app with a generated source of 20M rows.</sub>
</p>

You need [uv](https://docs.astral.sh/uv/) and Node with [pnpm](https://pnpm.io/).

### Generated data: 100M rows

```sh
git clone https://github.com/sim-san/mapts.git
cd mapts && pnpm install
cd examples/charts

pnpm data      # write about 100M rows, about 2 GB (--rows N for fewer)
pnpm run api   # serve them on 127.0.0.1:8000
pnpm dev       # in a second terminal: the page on localhost:5173
```

The source has three signals: `temp`, `pressure` with rare spikes, and a boolean `valve`. Samples are about 1 ms apart with jitter, and one stretch in nine is a gap. Use `pnpm run api` as written: `pnpm server` is a pnpm built-in.

`pnpm smoke` checks that a window read on this source takes under 1 s, for the whole source and for 1% of it. It is a local sanity check, not a benchmark, and does not run in CI.

### Real data: 67M rows of LIGO strain

```sh
pnpm data:real      # download about 1 GB and convert it to 0.5 GB of Parquet
pnpm run api:real   # serve it instead of the generated source
```

This is the source in the picture at the top: 4096 s of 16 kHz strain around GW150914 from both LIGO detectors, `h1` (Hanford) and `l1` (Livingston), on one clock. [`download.py`](examples/server/download.py) lists the changes made in the conversion. On a laptop, one read of the whole source took 0.59 s and one of a 1 s raw window 0.07 s.

The data is from the [Gravitational Wave Open Science Center](https://gwosc.org), licensed [CC BY 4.0](https://gwosc.org/acknowledgement/): "This research has made use of data or software obtained from the Gravitational Wave Open Science Center (gwosc.org), a service of the LIGO Scientific Collaboration, the Virgo Collaboration, and KAGRA."

## Guarantees and limits

What you can rely on:

- **Real rows only.** Every returned row is a source row with its actual time and values (NaN arrives as null). Nothing is averaged or interpolated.
- **Extremes survive.** M4 keeps each signal's minimum and maximum in every bucket, so a one-sample spike is in the data at every level.
- **Raw when it fits.** A window with at most `max_points` rows comes back complete. The client never fetches below a raw tile.
- **Bounded responses.** The server caps every window at 100,000 rows by default (`max_points_cap`), whatever the client asks for.
- **int64 times.** Times stay int64 from the server to the view. They become floats only when you convert them for the chart.
- **Bounded cache.** Tiles are evicted least recently used first, over a budget of 64 MB by default (`cacheBytes`). The overview is not counted and is never evicted.
- **No SQL from clients.** Signal names are checked against the source schema, and times are integers passed as bound parameters.

What to know before you start:

- The server reads Parquet, with signals as numeric or boolean columns of one table.
- Times must not be negative, so a source cannot start before 1970 if its times are timestamps.
- Times should be unique. The server returns rows that share a time, but when the client stitches tiles it keeps only the first of them.
- The reference app has no authentication. Mount `router(source)` in your own FastAPI app to add it.

The full contract is in [`docs/protocol.md`](docs/protocol.md). The terms used here (source, signal, window, tile, level, view) are defined in [`GLOSSARY.md`](GLOSSARY.md).

## Prior art

- [Mosaic](https://idl.uw.edu/mosaic/) (UW Interactive Data Lab) runs M4 in DuckDB for its own charts. mapts keeps that idea, works with any chart, and adds a client tile cache. [ADR 0001](docs/adr/0001-own-server-not-mosaic.md) explains why it has its own server.
- HoloViz has a multi-resolution pyramid ([large multichannel example](https://examples.holoviz.org/gallery/multichannel_timeseries/1_large_multichan.html), [HoloViews downsample](https://dev.holoviz.org/reference_manual/holoviews.operation.downsample.html)): coarse levels when zoomed out, finer tiles on zoom. It is the model for the tiles and levels in mapts.
- The M4 paper: Jugel, Jerzak, Hackenbroich, Markl, ["M4: A Visualization-Oriented Time Series Data Aggregation"](http://www.vldb.org/pvldb/vol7/p797-jugel.pdf), VLDB 2014.

## Status

0.1.0 is the first release. The wire protocol is version 1, and the client checks it. The Python and TypeScript APIs may still change before 1.0.

## Contributing

Issues and pull requests are welcome. Report security problems privately, as described in [`SECURITY.md`](SECURITY.md).

| Path | Content |
| --- | --- |
| [`python/`](python) | `mapts`, the Python package |
| [`packages/core`](packages/core) | `@mapts/core`, the TypeScript client |
| [`packages/uplot`](packages/uplot), [`echarts`](packages/echarts), [`plotly`](packages/plotly), [`chartjs`](packages/chartjs) | `@mapts/uplot`, `@mapts/echarts`, `@mapts/plotly`, `@mapts/chartjs`: the chart adapters |
| [`examples/charts`](examples/charts) | the example page, one file per chart library |
| [`examples/server`](examples/server) | the source generator, the LIGO download and the app that serves them |
| [`docs/`](docs) | the wire protocol and architecture decisions |

The Python side uses [uv](https://docs.astral.sh/uv/):

```sh
uv sync --directory python        # install
uv run --directory python pytest  # test
```

The TypeScript side uses [pnpm](https://pnpm.io/), pinned in `package.json` (`corepack enable` or `npx pnpm@10` works):

```sh
pnpm install     # install
pnpm test        # Vitest in every package
pnpm typecheck   # tsc --noEmit in every package and the example
pnpm build       # ESM output to packages/*/dist, and the example page
```

Run `pnpm changeset` to record a change to an npm package, and add an entry to [`python/CHANGELOG.md`](python/CHANGELOG.md) for a change to the Python package. After changing the protocol or the fixture script, run `pnpm fixtures` and commit the result: CI regenerates the fixtures and fails if they differ.

### Releasing

<details>
<summary>For maintainers: how a release works, and the one-time setup</summary>

<br>

`.github/workflows/release.yml` publishes both sides:

- **npm** (`@mapts/core` and the four adapters): on every push to `main`, Changesets opens or updates a "Version Packages" PR from the pending changesets, which bumps versions and writes each package's `CHANGELOG.md`. Merging it builds and publishes the packages with npm provenance (`pnpm release`) and pushes tags and GitHub releases.
- **PyPI** (`mapts`): bump `version` in `python/pyproject.toml` (then `uv lock --directory python`), add the `python/CHANGELOG.md` entry, merge, then push a tag `py-v<version>` (for example `py-v0.1.0`). The workflow checks that the tag matches the version, builds the sdist and wheel with uv, and publishes through trusted publishing. Nothing else bumps the Python version.

The "Version Packages" PR is opened with the workflow's own token, so GitHub runs no CI on it. If branch protection requires status checks, push a commit to the PR branch (or close and reopen the PR) to run them.

One-time setup:

1. **npm token**: create the `@mapts` npm organization, then a granular access token with read and write on its packages, and add it as the repository secret `NPM_TOKEN`.
2. **Actions permissions**: in Settings > Actions > General, enable "Allow GitHub Actions to create and approve pull requests". Changesets needs it for the version PR; the workflow requests its own write permissions.
3. **PyPI trusted publisher**: on PyPI, add a pending trusted publisher for project `mapts` with this repo's owner and name, workflow `release.yml`, and environment `pypi`. No PyPI token is stored.
4. **`pypi` environment**: in Settings > Environments, create `pypi`, optionally with required reviewers and a deployment tag rule `py-v*`.
5. **Security reports**: in Settings > Security, enable private vulnerability reporting (`SECURITY.md` points there).
6. **Branch**: Changesets and the release workflow assume the default branch is `main` (`baseBranch` in `.changeset/config.json`).

Optional later: switch npm to trusted publishing too. Configure it per package on npmjs.com after the first publish, then drop `NPM_TOKEN`.

</details>

## License

[MIT](LICENSE)
