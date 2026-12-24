"""Open a source and read its meta and windows (protocol version 1, see docs/protocol.md)."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

import duckdb
import pyarrow as pa

PROTOCOL_VERSION = 1

# DuckDB time column type -> (time_unit, native time -> int64 SQL, int64 -> native time SQL,
# largest int64 time the type can hold). Window bounds are converted to the native type so
# DuckDB can prune Parquet row groups; bounds past the type's range are clamped first.
# Time zone types (tz-aware timestamps from pandas/pyarrow) are instants: both directions
# are UTC epoch based, whatever the session time zone.
_INT64_MAX = 2**63 - 1
_TIMESTAMP_TYPES = {
    "TIMESTAMP": ("us", "epoch_us({})", "make_timestamp({})", _INT64_MAX - 1),
    "TIMESTAMP_NS": ("ns", "epoch_ns({})", "make_timestamp_ns({})", _INT64_MAX - 1),
    "TIMESTAMP_MS": ("ms", "epoch_ms({})", "CAST(epoch_ms({}) AS TIMESTAMP_MS)", (_INT64_MAX - 1) // 1000),
    "TIMESTAMP_S": (
        "s",
        "epoch_ms({}) // 1000",
        "CAST(make_timestamp({} * 1000000) AS TIMESTAMP_S)",
        _INT64_MAX // 10**6,
    ),
    "TIMESTAMP WITH TIME ZONE": ("us", "epoch_us({})", "make_timestamptz({})", _INT64_MAX - 1),
    # DuckDB 2 reads tz-aware ns Parquet timestamps as TIMESTAMPTZ_NS (1.x as the us type above).
    "TIMESTAMPTZ_NS": ("ns", "epoch_ns({})", "timezone('UTC', make_timestamp_ns({}))", _INT64_MAX - 1),
}
_INTEGER_TYPES = {"TINYINT", "SMALLINT", "INTEGER", "BIGINT", "UTINYINT", "USMALLINT", "UINTEGER"}
_UNITS = {"s", "ms", "us", "ns"}
# Signal types readable as float64 (plus DECIMAL(p,s)).
_SIGNAL_TYPES = _INTEGER_TYPES | {"BOOLEAN", "UBIGINT", "HUGEINT", "UHUGEINT", "FLOAT", "DOUBLE"}
DEFAULT_MAX_POINTS_CAP = 100_000


class InvalidRequest(ValueError):
    """A client request that fails validation at the trust boundary."""


def _quote(identifier: str) -> str:
    return '"' + identifier.replace('"', '""') + '"'


@dataclass(frozen=True)
class Source:
    """One logical wide table: a time column and one column per signal."""

    location: str
    time_column: str
    time_unit: str
    signals: dict[str, str]  # name -> DuckDB dtype, in source column order
    max_points_cap: int  # the most rows one window returns, whatever the client asks
    _to_int: str  # SQL template: native time -> int64
    _from_int: str  # SQL template: int64 -> native time
    _max_time: int  # largest int64 time the native type holds
    _con: duckdb.DuckDBPyConnection

    def _sql(self, sql: str, params: Sequence = ()) -> duckdb.DuckDBPyRelation:
        # $1 is always the location. One cursor per query: connections are not thread-safe.
        return self._con.cursor().sql(sql, params=[self.location, *params])


def open_source(
    location: str, time_column: str, unit: str | None = None, max_points_cap: int = DEFAULT_MAX_POINTS_CAP
) -> Source:
    """Open a Parquet source: a local path, a glob, or an S3 URL (via DuckDB httpfs).

    `unit` declares the unit of an integer time column (s, ms, us, ns); omit it for a
    unitless source. Timestamp time columns always use their native unit.
    `max_points_cap` bounds every window's `max_points` (larger requests are clamped).
    Raises `InvalidRequest` if the source's first time is negative (see `read_meta`).
    """
    if not _is_positive_int(max_points_cap):
        raise ValueError(f"max_points_cap must be a positive integer, got {max_points_cap!r}")
    con = duckdb.connect()
    # DuckDB 2 trusts Parquet float min/max statistics, which leave NaN out (as pyarrow writes
    # them), and folds isnan() to false; without this a NaN would win its bucket's max.
    con.sql("SET disabled_optimizers = 'statistics_propagation'")
    columns = {
        name: dtype
        for name, dtype, *_ in con.sql("DESCRIBE SELECT * FROM read_parquet($1)", params=[location]).fetchall()
    }
    if time_column not in columns:
        raise ValueError(f"time column {time_column!r} not found in source")
    time_type = columns.pop(time_column)
    if time_type in _TIMESTAMP_TYPES:
        if unit is not None:
            raise ValueError(f"time column {time_column!r} is {time_type}; its unit is fixed, do not pass unit")
        time_unit, to_int, from_int, max_time = _TIMESTAMP_TYPES[time_type]
    elif time_type in _INTEGER_TYPES:
        if unit is not None and unit not in _UNITS:
            raise ValueError(f"unit must be one of {sorted(_UNITS)} or None, got {unit!r}")
        time_unit, to_int, from_int, max_time = unit or "unitless", "CAST({} AS BIGINT)", "{}", _INT64_MAX
    else:
        raise ValueError(f"time column {time_column!r} has unsupported type {time_type}")
    source = Source(location, time_column, time_unit, columns, max_points_cap, to_int, from_int, max_time, con)
    read_meta(source)  # rejects a negative first time now rather than on the first request
    return source


def read_meta(source: Source) -> dict:
    """The source's time range, signals with dtypes, row count, time unit and protocol version.

    Raises `InvalidRequest` if the source's first time is negative: its tiles would need
    negative window bounds, which the protocol forbids.
    """
    t = _quote(source.time_column)
    [(start, end, row_count)] = source._sql(
        f"SELECT {source._to_int.format(f'min({t})')}, {source._to_int.format(f'max({t})')}, count({t})"
        " FROM read_parquet($1)"
    ).fetchall()
    if start is not None and start < 0:
        raise InvalidRequest(f"source first time {start} is negative; mapts needs non-negative int64 times")
    return {
        "protocol_version": PROTOCOL_VERSION,
        "time_unit": source.time_unit,
        "start": start,
        "end": end,
        "row_count": row_count,
        "signals": [{"name": n, "dtype": d} for n, d in source.signals.items()],
    }


def read_window(
    source: Source,
    signals: Sequence[str],
    start: int | None = None,
    end: int | None = None,
    max_points: int | None = None,
) -> pa.Table:
    """Every source row with `start <= time <= end`, ordered by time.

    Columns: the int64 time column, then one float64 column per requested signal.
    Omitted bounds mean the source's first/last time. Rows without a time are never
    returned; a NaN signal value is returned as null. Schema metadata carries
    `sampling_mode`, `time_unit` and `protocol_version`. Raises `InvalidRequest`
    for unknown, repeated or non-numeric signals, bounds that are not non-negative
    int64 integers, and a `max_points` that is not a positive integer or below 4 per signal.

    `max_points` is clamped to the source's `max_points_cap` (omitted means the cap).
    If the window holds more rows than that, the result is instead an M4 subset of at
    most `max_points` rows (`sampling_mode` `downsample`, see `_m4_sql`).
    """
    _validate_signals(source, signals)
    for name, value in (("start", start), ("end", end)):
        _validate_bound(name, value)
    max_points = _clamp_max_points(source, max_points, len(signals))

    t = _quote(source.time_column)
    where, params = [f"{t} IS NOT NULL"], []
    for op, value in ((">=", start), ("<=", end)):
        if value is not None:
            # No stored time exceeds the type's max, so clamping keeps the filter's meaning
            # (a start past the max would only also match rows at exactly the max).
            params.append(min(value, source._max_time))
            where.append(f"{t} {op} {source._from_int.format(f'${len(params) + 1}::BIGINT')}")
    scan = "FROM read_parquet($1) WHERE " + " AND ".join(where)
    # Output column -> SQL expression: int64 time, then float64 signals in request order.
    # NaN becomes null: DuckDB orders NaN above every value, so it would always be a bucket's max.
    # (nullif(x, 'nan') misses the NaN of a Parquet scan; isnan catches it.)
    columns = {t: source._to_int.format(t)} | {
        _quote(s): f"CASE WHEN isnan(CAST({_quote(s)} AS DOUBLE)) THEN NULL ELSE CAST({_quote(s)} AS DOUBLE) END"
        for s in signals
    }
    select = ", ".join(f"{e} AS {c}" for c, e in columns.items())

    # Count first: a window that fits in max_points is returned raw. The first and last
    # times are needed only for an omitted bound (they anchor the M4 buckets).
    extent = f", min({columns[t]}), max({columns[t]})" if start is None or end is None else ""
    [(rows, *extent)] = source._sql(f"SELECT count(*){extent} {scan}", params).fetchall()
    if rows <= max_points:
        sql, mode = f"SELECT {select} {scan} ORDER BY {t}", "raw"
    else:
        lo = start if start is not None else extent[0]
        hi = end if end is not None else extent[1]
        n = max_points // (4 * len(signals))
        # (t - lo) * n can overflow int64 (ns times, wide windows); HUGEINT is exact but slower.
        int_type = "BIGINT" if (hi - lo) * n <= _INT64_MAX else "HUGEINT"
        sql, mode = _m4_sql(list(columns), select, scan, len(params) + 2, int_type), "downsample"
        params += [lo, hi, n]
    table = source._sql(sql, params).to_arrow_table()
    return table.replace_schema_metadata(
        {"sampling_mode": mode, "time_unit": source.time_unit, "protocol_version": str(PROTOCOL_VERSION)}
    )


def _m4_sql(columns: list[str], select: str, scan: str, first_param: int, int_type: str) -> str:
    """M4 in one aggregate pass over the window.

    Splits [lo, hi] into n equal time buckets (params `first_param`.. = lo, hi, n) and
    keeps, per bucket, the rows holding the first and last time and each signal's min
    and max. Each row travels as a struct `r` of all output columns, so every returned row
    is a real source row, even with duplicate timestamps. arg_min/arg_max skip nulls.
    Past `w`, columns are read only as fields of `r`, so no column name can clash with `r`.
    """
    t, signals = columns[0], columns[1:]
    lo, hi, n = (f"${first_param + i}::BIGINT" for i in range(3))
    # Time == hi lands in the last bucket; greatest(..., 1) makes a zero-width window
    # (all rows at one time) one bucket. `int_type` must hold (hi - lo) * n.
    bucket = f"least(((r.{t} - {lo})::{int_type} * {n}) // greatest({hi} - {lo}, 1), {n} - 1)"
    picks = [f"arg_min(r, r.{t})", f"arg_max(r, r.{t})"] + [
        f"arg_{f}(r, r.{s})" for s in signals for f in ("min", "max")
    ]
    row = f"struct_pack({', '.join(f'{c} := {c}' for c in columns)})"
    return (
        f"WITH w AS (SELECT {select} {scan}),"
        f" v AS (SELECT {row} AS r FROM w),"
        f" picked AS (SELECT unnest([{', '.join(picks)}]) AS r FROM v GROUP BY {bucket})"
        f" SELECT * FROM (SELECT DISTINCT r.* FROM picked WHERE r IS NOT NULL) ORDER BY {t}"
    )


def to_ipc(table: pa.Table) -> bytes:
    """Serialise a `read_window` result as an Arrow IPC stream, keeping its protocol metadata."""
    sink = pa.BufferOutputStream()
    with pa.ipc.new_stream(sink, table.schema) as writer:
        writer.write_table(table)
    return sink.getvalue().to_pybytes()


def _validate_signals(source: Source, signals: Sequence[str]) -> None:
    if isinstance(signals, str) or not signals:
        raise InvalidRequest("signals must be a non-empty list of signal names")
    for s in signals:
        if s not in source.signals:
            raise InvalidRequest(f"unknown signal {s!r}; available: {sorted(source.signals)}")
        dtype = source.signals[s]
        if dtype not in _SIGNAL_TYPES and not dtype.startswith("DECIMAL"):
            raise InvalidRequest(f"signal {s!r} is {dtype}; only numeric and boolean signals can be read")
    if len(set(signals)) != len(signals):
        raise InvalidRequest("signals must not repeat")


def _validate_bound(name: str, value: object) -> None:
    if value is None:
        return
    if not isinstance(value, int) or isinstance(value, bool):
        raise InvalidRequest(f"{name} must be an integer, got {value!r}")
    if not 0 <= value <= _INT64_MAX:
        raise InvalidRequest(f"{name} must be a non-negative int64, got {value}")


def _is_positive_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def _clamp_max_points(source: Source, max_points: object, n_signals: int) -> int:
    if max_points is None:
        return source.max_points_cap
    if not _is_positive_int(max_points):
        raise InvalidRequest(f"max_points must be a positive integer, got {max_points!r}")
    max_points = min(max_points, source.max_points_cap)
    # M4 keeps up to 4 rows per signal per bucket and needs at least one bucket.
    if max_points < 4 * n_signals:
        raise InvalidRequest(f"max_points must be at least 4 per signal ({4 * n_signals}), got {max_points}")
    return max_points
