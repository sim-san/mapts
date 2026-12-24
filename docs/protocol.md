# mapts protocol, version 1

The wire contract between a mapts server and a mapts client. Vocabulary follows `GLOSSARY.md`.

## Base URL

One base URL per source. Its two endpoints, `meta` and `window`, sit directly under it (`<base>/meta`, `<base>/window`). To serve several sources, mount the endpoints under several base URLs. The protocol has no source identifier.

All times are int64 integers in the source's `time_unit` (see `meta`). A source's times must be non-negative, since window bounds are: the Python package rejects a source whose first time is negative when it is opened (and again in `meta`), with an `InvalidRequest`.

## `GET <base>/meta`

Returns JSON:

```json
{
  "protocol_version": 1,
  "time_unit": "us",
  "start": 1700000000000000,
  "end": 1700086400000000,
  "row_count": 100000000,
  "signals": [{ "name": "temp", "dtype": "DOUBLE" }, { "name": "on", "dtype": "BOOLEAN" }]
}
```

| Field | Meaning |
| --- | --- |
| `protocol_version` | Integer, `1`. |
| `time_unit` | `s`, `ms`, `us`, `ns`, or `unitless`. Timestamp time columns use their native DuckDB unit (`TIMESTAMP` us, `TIMESTAMP_NS` ns, `TIMESTAMP_MS` ms, `TIMESTAMP_S` s). Time zone aware timestamps (as pandas and pyarrow write them) are instants, sent as UTC epoch times whatever the server's time zone: `TIMESTAMP WITH TIME ZONE` us, `TIMESTAMPTZ_NS` ns (DuckDB 2 reads tz-aware ns Parquet timestamps as this type, DuckDB 1 as `TIMESTAMP WITH TIME ZONE`). Integer time columns use the unit declared when the source was opened, or `unitless`. |
| `start`, `end` | First and last time in the source. `null` for an empty source. |
| `row_count` | Number of rows in the source that have a time. Rows whose time is null are never counted or returned. |
| `signals` | Every column except the time column, in source order, with its DuckDB type name. |

## `GET <base>/window`

Query parameters:

| Parameter | Meaning |
| --- | --- |
| `signals` | Signal name; repeat once per signal (`?signals=a&signals=b`). At least one, no repeats. Response columns follow this order. |
| `start` | Optional. Inclusive lower bound. Omitted means the source's first time. |
| `end` | Optional. Inclusive upper bound. Omitted means the source's last time. |
| `max_points` | Optional. The most rows the client wants: a positive integer. The server clamps it to its `max_points_cap` (default 100,000) rather than erroring; omitted means the cap. After clamping it must be at least `4·N` for N requested signals. |

`start` and `end` must be non-negative integers that fit in int64. A window with `start > end` is empty. A bound past the latest time the source's time type can hold is treated as that latest time.

### Response

`200`, `Content-Type: application/vnd.apache.arrow.stream`: one Arrow IPC stream.

- Column 0: the time, `int64`, named after the source's time column.
- Then one `float64` column per requested signal, in request order, named after the signal. Bool and integer signals are cast to float64. Nulls stay null, and NaN is returned as null.
- Rows ordered by time. Every row is a real source row carrying every requested signal's actual value at that time (NaN as null). Rows whose time is null are never returned.

Arrow schema metadata (all values are UTF-8 strings):

| Key | Value |
| --- | --- |
| `sampling_mode` | `raw`: every source row in the window. `downsample`: an M4 subset (below). |
| `time_unit` | Same as `meta.time_unit`. |
| `protocol_version` | `"1"`. A client rejects a response whose major version differs from its own. |

### Sampling

If the window holds at most `max_points` rows, the response is `raw`. Otherwise it is `downsample`: the time range from `start` to `end` (or, where omitted, the first or last time in the window) is split into `floor(max_points / (4·N))` equal time buckets for N requested signals, and the response is the union, over every signal and every bucket, of the rows holding the bucket's first time, its last time, and that signal's minimum and maximum in the bucket. Time `t` falls in bucket `min(floor((t − start)·n / max(end − start, 1)), n − 1)`, so a row at `end` belongs to the last bucket. Nulls (and NaN, which is null on the wire) are ignored when finding extremes; a bucket where a signal is all null contributes only its first and last rows for that signal. Buckets are by time value, so irregular sampling and gaps keep their true times. Each bucket contributes at most `2 + 2·N` distinct rows, so a downsampled response never exceeds `max_points` rows. Rows with duplicate timestamps stay distinct rows.

## Errors

A request that fails validation gets `400` with JSON `{"detail": "<message>"}`: unknown or repeated signal names, an empty signal list, non-numeric non-bool signals, negative or out-of-range bounds, a `max_points` that is not a positive integer or is below `4·N`. Parameters that are not integers where integers are required may be rejected by the web framework before validation (FastAPI answers `422`, also with a `detail` field).

## Trust boundary

No client input reaches SQL except signal names checked against the source schema (then quoted as identifiers) and integers passed as bound parameters. The server never accepts SQL from clients.
