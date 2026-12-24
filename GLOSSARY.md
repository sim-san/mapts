# mapts

Smooth pan and zoom over very large time series in the browser, by fetching downsampled tiles of a pyramid and stitching the best data at hand, the way a slippy map does for geography.

## Data

**Source**:
One logical wide table of time-series data, however it is stored (one Parquet file, a glob of many, an S3 URL): one time column and one column per signal, one row per timestamp. A chart reads from exactly one source.
_Avoid_: series, dataset, file

**Signal**:
One value column of a source.
_Avoid_: series, channel, column, trace

**Window**:
A time interval of a source, inclusive at both ends, in the source's own time unit.
_Avoid_: range, slice

**Sampling mode**:
Whether a window's rows are every source row in it (**raw**) or a subset of real source rows chosen by M4 (**downsample**).

## Pyramid

**Tile**:
The window at a given level and index; each tile splits into exactly two child tiles at the next level.
_Avoid_: chunk, block

**Level**:
The depth in the pyramid; level 0 is one tile covering the whole source.
_Avoid_: zoom, z (in prose)

**Overview**:
The tile at level 0, fetched first and never evicted; the fallback for any gap.
_Avoid_: floor, zoom-0 floor, base

**Raw tile**:
A tile that came back raw: it already holds every source row in its window, so the pyramid is never descended beneath it. Other parts of the pyramid may go deeper.
_Avoid_: floor, raw floor, observed floor, raw level

## Client

**View**:
The single stitched set of rows for the visible window that the client hands to a chart.
_Avoid_: series, frame

**Transport**:
The client's way of getting a window from somewhere (an HTTP server, or later an in-browser database).
_Avoid_: connector, backend
