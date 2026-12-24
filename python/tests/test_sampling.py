"""Seam 1: raw vs M4 downsample selection, the M4 property, and the max_points cap."""

import random

import duckdb
import pyarrow as pa
import pyarrow.parquet as pq
import pytest

import mapts
from mapts.source import _TIMESTAMP_TYPES


def write_parquet(path, columns):
    pq.write_table(pa.table(columns), path)
    return str(path)


def test_window_over_max_points_is_downsampled_to_at_most_max_points_rows(tmp_path):
    n = 1_000
    path = write_parquet(
        tmp_path / "s.parquet",
        {"t": pa.array(range(n), pa.int64()), "a": [float(i % 7) for i in range(n)]},
    )
    source = mapts.open_source(path, time_column="t")

    table = mapts.read_window(source, ["a"], max_points=40)

    assert table.schema.metadata[b"sampling_mode"] == b"downsample"
    assert 0 < table.num_rows <= 40
    assert table.column_names == ["t", "a"]
    assert table.schema.types == [pa.int64(), pa.float64()]


def generated_source(tmp_path, seed, rows=2_000):
    """Irregular sampling with gaps, three signals of different types, scattered nulls."""
    rng = random.Random(seed)
    times, t = [], 0
    for _ in range(rows):
        t += rng.choice([1, 1, 2, 3, 7]) if rng.random() > 0.01 else rng.randint(500, 5_000)  # gaps
        times.append(t)
    columns = {
        "t": pa.array(times, pa.int64()),
        "a": [rng.gauss(0, 1) if rng.random() > 0.1 else None for _ in times],
        "b": pa.array([rng.randint(-50, 50) for _ in times], pa.int32()),
        "c": [rng.random() > 0.5 for _ in times],
    }
    path = write_parquet(tmp_path / f"gen-{seed}.parquet", columns)
    rows = [dict(zip(columns, r)) for r in zip(times, columns["a"], columns["b"].to_pylist(), columns["c"])]
    return path, rows


def expected_m4(rows, signals, lo, hi, buckets):
    """Per (bucket, signal): the first time, last time, min value and max value (spec: equal time buckets)."""
    by_bucket = {}
    for r in rows:
        if lo <= r["t"] <= hi:
            b = min((r["t"] - lo) * buckets // max(hi - lo, 1), buckets - 1)
            by_bucket.setdefault(b, []).append(r)
    expected = {}
    for b, members in by_bucket.items():
        for s in signals:
            values = [float(r[s]) for r in members if r[s] is not None]
            expected[b, s] = (members[0]["t"], members[-1]["t"], min(values, default=None), max(values, default=None))
    return expected


@pytest.mark.parametrize("seed", range(5))
@pytest.mark.parametrize(
    "signals, bounds, max_points",
    [
        (["a"], {}, 100),
        (["a", "b", "c"], {}, 120),
        (["c", "a"], {"start": 10_000, "end": 40_000}, 64),
        (["b"], {"start": 0, "end": 2**40}, 400),  # buckets span far past the data
    ],
)
def test_m4_keeps_every_buckets_first_last_min_and_max_for_every_signal(tmp_path, seed, signals, bounds, max_points):
    path, rows = generated_source(tmp_path, seed)
    source = mapts.open_source(path, time_column="t")

    table = mapts.read_window(source, signals, max_points=max_points, **bounds)

    assert table.schema.metadata[b"sampling_mode"] == b"downsample"
    assert table.num_rows <= max_points
    got = table.to_pylist()
    times = [r["t"] for r in got]
    assert times == sorted(times)

    # Every returned row is a real source row carrying every requested signal's actual value.
    source_rows = {r["t"]: {s: None if r[s] is None else float(r[s]) for s in signals} for r in rows}
    for r in got:
        assert source_rows[r["t"]] == {s: r[s] for s in signals}

    lo = bounds.get("start", rows[0]["t"])
    hi = bounds.get("end", rows[-1]["t"])
    buckets = max_points // (4 * len(signals))
    got_by_bucket = {}
    for r in got:
        got_by_bucket.setdefault(min((r["t"] - lo) * buckets // max(hi - lo, 1), buckets - 1), []).append(r)
    for (b, s), (first, last, lowest, highest) in expected_m4(rows, signals, lo, hi, buckets).items():
        members = got_by_bucket[b]
        assert {first, last} <= {r["t"] for r in members}
        if lowest is not None:
            assert {lowest, highest} <= {r[s] for r in members}


def test_window_with_exactly_max_points_rows_is_raw(tmp_path):
    path = write_parquet(tmp_path / "s.parquet", {"t": pa.array(range(40), pa.int64()), "a": [0.0] * 40})
    table = mapts.read_window(mapts.open_source(path, time_column="t"), ["a"], max_points=40)
    assert table.schema.metadata[b"sampling_mode"] == b"raw"
    assert table.num_rows == 40


@pytest.fixture
def ramp(tmp_path):
    path = write_parquet(
        tmp_path / "s.parquet", {"t": pa.array(range(0, 1000, 10), pa.int64()), "a": [0.0] * 100, "b": [1.0] * 100}
    )
    return mapts.open_source(path, time_column="t")


@pytest.mark.parametrize("bounds", [{"start": 2_000, "end": 3_000}, {"start": 15, "end": 19}, {"start": 50, "end": 10}])
def test_zero_row_window_is_empty_raw_with_full_schema(ramp, bounds):
    table = mapts.read_window(ramp, ["a"], max_points=8, **bounds)
    assert table.num_rows == 0
    assert table.column_names == ["t", "a"]
    assert table.schema.types == [pa.int64(), pa.float64()]
    assert table.schema.metadata[b"sampling_mode"] == b"raw"


def test_zero_width_window_returns_the_single_row_at_that_time(ramp):
    assert mapts.read_window(ramp, ["a"], start=30, end=30, max_points=8).to_pydict() == {"t": [30], "a": [0.0]}


def test_zero_width_window_over_max_points_downsamples_duplicate_timestamps(tmp_path):
    path = write_parquet(
        tmp_path / "s.parquet", {"t": pa.array([5] * 20, pa.int64()), "a": [float(i) for i in range(20)]}
    )
    source = mapts.open_source(path, time_column="t")

    table = mapts.read_window(source, ["a"], start=5, end=5, max_points=4)

    assert table.schema.metadata[b"sampling_mode"] == b"downsample"
    assert set(table.column("t").to_pylist()) == {5}
    assert {0.0, 19.0} <= set(table.column("a").to_pylist())
    assert table.num_rows <= 4


def test_edge_bucket_includes_rows_at_both_window_bounds(ramp):
    # 2 buckets over [0, 990]: 990 must land in the last bucket, not a third one.
    table = mapts.read_window(ramp, ["a"], max_points=8)
    assert table.schema.metadata[b"sampling_mode"] == b"downsample"
    assert table.column("t").to_pylist() == [0, 490, 500, 990]


@pytest.mark.parametrize("max_points", [10**12, None])
def test_max_points_above_the_cap_or_omitted_is_clamped_to_the_cap(tmp_path, max_points):
    path = write_parquet(
        tmp_path / "s.parquet", {"t": pa.array(range(100), pa.int64()), "a": [0.0] * 100, "b": [1.0] * 100}
    )
    source = mapts.open_source(path, time_column="t", max_points_cap=8)

    table = mapts.read_window(source, ["a"], max_points=max_points)

    assert table.schema.metadata[b"sampling_mode"] == b"downsample"
    assert table.num_rows <= 8


def test_default_cap_is_100_000(tmp_path):
    path = write_parquet(tmp_path / "s.parquet", {"t": pa.array(range(100_001), pa.int64()), "a": [0.0] * 100_001})
    source = mapts.open_source(path, time_column="t")
    assert mapts.read_window(source, ["a"], max_points=100_000).schema.metadata[b"sampling_mode"] == b"downsample"
    assert mapts.read_window(source, ["a"], start=1).schema.metadata[b"sampling_mode"] == b"raw"


@pytest.mark.parametrize(
    "max_points, message",
    [
        (0, "max_points must be a positive integer"),
        (-4, "max_points must be a positive integer"),
        (8.0, "max_points must be a positive integer"),
        (True, "max_points must be a positive integer"),
        (7, "max_points must be at least 4 per signal"),
    ],
)
def test_invalid_max_points_is_rejected(ramp, max_points, message):
    with pytest.raises(mapts.InvalidRequest, match=message):
        mapts.read_window(ramp, ["a", "b"] if max_points == 7 else ["a"], max_points=max_points)


@pytest.mark.parametrize("cap", [0, -1, 2.5])
def test_invalid_cap_is_rejected_when_opening(tmp_path, cap):
    path = write_parquet(tmp_path / "s.parquet", {"t": pa.array([1], pa.int64()), "a": [0.0]})
    with pytest.raises(ValueError, match="max_points_cap"):
        mapts.open_source(path, time_column="t", max_points_cap=cap)


T0 = 1_700_000_000  # 2023-11-14T22:13:20Z, in seconds


@pytest.mark.parametrize(
    "arrow_type, unit, scale",
    [
        (pa.timestamp("us"), "us", 10**6),
        (pa.timestamp("ns"), "ns", 10**9),
        (pa.int64(), "ms", 10**3),
        (pa.int64(), None, 1),
    ],
)
def test_downsampled_window_reports_time_unit_and_int64_times_over_a_window_from_zero(
    tmp_path, arrow_type, unit, scale
):
    times = [(T0 + i) * scale for i in range(100)]
    path = write_parquet(
        tmp_path / "s.parquet", {"time": pa.array(times, arrow_type), "a": [float(i) for i in range(100)]}
    )
    source = mapts.open_source(path, time_column="time", unit=unit if arrow_type == pa.int64() else None)

    # 10 buckets over [0, int64 max]: (ns epoch time) * 10 overflows int64; buckets must still be right.
    table = mapts.read_window(source, ["a"], start=0, end=2**63 - 1, max_points=40)

    assert table.schema.metadata[b"time_unit"] == (unit or "unitless").encode()
    assert table.schema.metadata[b"sampling_mode"] == b"downsample"
    assert table.schema.types[0] == pa.int64()
    # All 100 rows fall in one bucket, so only its first/min and last/max rows survive.
    assert table.to_pydict() == {"time": [times[0], times[-1]], "a": [0.0, 99.0]}


# Parquet cannot carry TIMESTAMP_MS or TIMESTAMP_S into DuckDB (it reads ms as TIMESTAMP,
# and has no second unit), so no source can be opened with them. Test their int64
# conversions directly instead.
@pytest.mark.parametrize(
    "dtype, unit, value",
    [
        ("TIMESTAMP", "us", T0 * 10**6),
        ("TIMESTAMP_NS", "ns", T0 * 10**9),
        ("TIMESTAMP_MS", "ms", T0 * 10**3),
        ("TIMESTAMP_S", "s", T0),
        ("TIMESTAMP WITH TIME ZONE", "us", T0 * 10**6),
        ("TIMESTAMPTZ_NS", "ns", T0 * 10**9),
    ],
)
def test_every_timestamp_type_converts_to_int64_in_its_native_unit_and_back(dtype, unit, value):
    if dtype == "TIMESTAMPTZ_NS":
        try:
            duckdb.sql("SELECT NULL::TIMESTAMPTZ_NS")
        except duckdb.Error:
            pytest.skip("this DuckDB has no TIMESTAMPTZ_NS")
    time_unit, to_int, from_int, max_time = _TIMESTAMP_TYPES[dtype]
    # A TIMESTAMP cast to a time zone type would depend on the session time zone: use an instant.
    native = (
        f"CAST(TIMESTAMPTZ '2023-11-14 22:13:20+00' AS {dtype})"
        if "TZ" in dtype or "ZONE" in dtype
        else f"CAST(TIMESTAMP '2023-11-14 22:13:20' AS {dtype})"
    )
    back = from_int.format(f"{value}::BIGINT")
    [(as_int, round_trip, type_back, max_back)] = duckdb.sql(
        f"SELECT {to_int.format(native)}, {back} = {native}, typeof({back}),"
        f" {to_int.format(from_int.format(f'{max_time}::BIGINT'))}"
    ).fetchall()
    assert (time_unit, as_int, round_trip, type_back, max_back) == (unit, value, True, dtype, max_time)


def test_signal_null_throughout_a_bucket_keeps_that_buckets_first_and_last_rows(tmp_path):
    a = [None] * 50 + [float(i) for i in range(50)]
    path = write_parquet(tmp_path / "s.parquet", {"t": pa.array(range(100), pa.int64()), "a": a})

    table = mapts.read_window(mapts.open_source(path, time_column="t"), ["a"], max_points=8)

    # Bucket 0 ([0, 49]) is all null: only its first and last rows. Bucket 1: first/min and last/max.
    assert table.to_pydict() == {"t": [0, 49, 50, 99], "a": [None, None, 0.0, 49.0]}


def test_non_numeric_signals_are_rejected_and_bool_and_decimal_accepted(tmp_path):
    path = write_parquet(
        tmp_path / "s.parquet",
        {
            "t": pa.array([1, 2], pa.int64()),
            "name": ["x", "y"],
            "day": pa.array([1, 2], pa.date32()),
            "on": [True, False],
            "price": pa.array([1, 2], pa.decimal128(10, 2)),
            "count": pa.array([1, 2], pa.uint64()),
        },
    )
    source = mapts.open_source(path, time_column="t")

    for s in ["name", "day"]:
        with pytest.raises(mapts.InvalidRequest, match=f"signal '{s}' is .*; only numeric and boolean"):
            mapts.read_window(source, ["on", s])
    assert mapts.read_window(source, ["on", "price", "count"]).to_pydict() == {
        "t": [1, 2],
        "on": [1.0, 0.0],
        "price": [1.0, 2.0],
        "count": [1.0, 2.0],
    }


def test_nan_is_null_so_it_hides_no_buckets_extremes(tmp_path):
    nan = float("nan")
    path = write_parquet(
        tmp_path / "s.parquet",
        {
            "t": pa.array(range(8), pa.int64()),
            "a": [1.0, nan, 7.0, 2.0, -3.0, nan, 4.0, 0.5],
            "f": pa.array([1.0, nan, 7.0, 2.0, -3.0, nan, 4.0, 0.5], pa.float32()),
        },
    )
    source = mapts.open_source(path, time_column="t")

    # NaN is ordered above every value: it must not be picked as the maximum.
    for s in ["a", "f"]:
        table = mapts.read_window(source, [s], max_points=4)
        assert table.schema.metadata[b"sampling_mode"] == b"downsample"
        assert table.to_pydict() == {"t": [0, 2, 4, 7], s: [1.0, 7.0, -3.0, 0.5]}
    assert mapts.read_window(source, ["a"], start=0, end=2).to_pydict() == {"t": [0, 1, 2], "a": [1.0, None, 7.0]}


@pytest.mark.parametrize("name", ["r", "w", "v", "picked"])
@pytest.mark.parametrize("is_time", [False, True])
def test_any_column_name_works_downsampled(tmp_path, name, is_time):
    time_name, signal = (name, "a") if is_time else ("t", name)
    path = write_parquet(
        tmp_path / "s.parquet", {time_name: pa.array(range(100), pa.int64()), signal: [float(i) for i in range(100)]}
    )

    table = mapts.read_window(mapts.open_source(path, time_column=time_name), [signal], max_points=8)

    assert table.to_pydict() == {time_name: [0, 49, 50, 99], signal: [0.0, 49.0, 50.0, 99.0]}
