# @mapts/echarts

## 0.1.0

### Minor Changes

- 9b964ab: First release. `@mapts/core`: `TileController` keeps a tile pyramid of one source behind a transport (`httpTransport` for the mapts HTTP protocol, version 1), fetches the tiles a viewport needs with an LRU cache and prefetch, and emits one stitched view per change; `destroy()` aborts its requests and drops its listeners when the chart unmounts; `timeToFloat`, `unitsPer` and `yExtent` help wire it to any chart. `@mapts/uplot`: `attach(u, controller)` draws the views in a uPlot chart, drives the viewport from its x scale and autoscales y to the visible window. `@mapts/echarts`, `@mapts/plotly` and `@mapts/chartjs`: the same `attach` for an ECharts 6 instance, a Plotly graph and a Chart.js 4 chart.

### Patch Changes

- Updated dependencies [9b964ab]
  - @mapts/core@0.1.0
