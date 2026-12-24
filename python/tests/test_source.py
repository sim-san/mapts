"""Seam 1: open a source, read its meta, read a raw window."""

import pyarrow as pa
import pyarrow.parquet as pq
import pytest

import mapts


def write_parquet(path, columns):
    pq.write_table(pa.table(columns), path)
    return str(path)


@pytest.fixture
def source(tmp_path):
    path = write_parquet(
        tmp_path / "s.parquet",
        {
            "t": pa.array([10, 20, 30, 40, 50], pa.int64()),
            "a": pa.array([1.0, 2.0, 3.0, 4.0, 5.0], pa.float64()),
            "b": pa.array([5, 4, 3, 2, 1], pa.int32()),
        },
    )
    return mapts.open_source(path, time_column="t", unit="ms")


def test_meta_reports_range_signals_rows_unit_and_version(source):
    assert mapts.read_meta(source) == {
        "protocol_version": 1,
        "time_unit": "ms",
        "start": 10,
        "end": 50,
        "row_count": 5,
        "signals": [
            {"name": "a", "dtype": "DOUBLE"},
            {"name": "b", "dtype": "INTEGER"},
        ],
    }


def test_glob_of_several_files_is_one_source(tmp_path):
    write_parquet(tmp_path / "part-1.parquet", {"t": pa.array([3, 4], pa.int64()), "a": [3.0, 4.0]})
    write_parquet(tmp_path / "part-0.parquet", {"t": pa.array([1, 2], pa.int64()), "a": [1.0, 2.0]})
    source = mapts.open_source(str(tmp_path / "*.parquet"), time_column="t")

    meta = mapts.read_meta(source)
    assert (meta["start"], meta["end"], meta["row_count"], meta["time_unit"]) == (1, 4, 4, "unitless")


def test_source_with_negative_first_time_is_rejected_on_open(tmp_path):
    # Its tiles would need negative bounds, which the protocol forbids.
    path = write_parquet(tmp_path / "s.parquet", {"t": pa.array([-5, 0, 5], pa.int64()), "a": [1.0, 2.0, 3.0]})
    with pytest.raises(mapts.InvalidRequest, match="first time -5 is negative"):
        mapts.open_source(path, time_column="t")


def test_source_whose_first_time_turned_negative_is_rejected_on_meta(tmp_path):
    write_parquet(tmp_path / "part-1.parquet", {"t": pa.array([1, 2], pa.int64()), "a": [1.0, 2.0]})
    source = mapts.open_source(str(tmp_path / "*.parquet"), time_column="t")
    write_parquet(tmp_path / "part-0.parquet", {"t": pa.array([-1_000_000], pa.int64()), "a": [0.0]})
    with pytest.raises(mapts.InvalidRequest, match="first time -1000000 is negative"):
        mapts.read_meta(source)


def test_timestamp_time_column_reports_native_unit_and_int64_range(tmp_path):
    path = write_parquet(
        tmp_path / "s.parquet",
        {"time": pa.array([1_000, 2_000], pa.timestamp("ns")), "a": [1.0, 2.0]},
    )
    meta = mapts.read_meta(mapts.open_source(path, time_column="time"))
    assert (meta["time_unit"], meta["start"], meta["end"]) == ("ns", 1_000, 2_000)


def test_window_returns_every_row_in_inclusive_window_ordered_by_time(tmp_path):
    path = write_parquet(
        tmp_path / "s.parquet",
        {
            "t": pa.array([40, 10, 30, 20, 50], pa.int64()),
            "a": pa.array([4.0, 1.0, None, 2.0, 5.0]),
            "b": pa.array([2, 5, 3, 4, 1], pa.int32()),
        },
    )
    source = mapts.open_source(path, time_column="t")

    table = mapts.read_window(source, ["b", "a"], start=20, end=40)

    assert table.schema.types == [pa.int64(), pa.float64(), pa.float64()]
    assert table.column_names == ["t", "b", "a"]
    assert table.to_pydict() == {"t": [20, 30, 40], "b": [4.0, 3.0, 2.0], "a": [2.0, None, 4.0]}
    assert table.schema.metadata == {
        b"sampling_mode": b"raw",
        b"time_unit": b"unitless",
        b"protocol_version": b"1",
    }


def test_omitted_bounds_mean_first_and_last_time(source):
    assert mapts.read_window(source, ["a"], end=20).column("t").to_pylist() == [10, 20]
    assert mapts.read_window(source, ["a"], start=40).column("t").to_pylist() == [40, 50]
    assert mapts.read_window(source, ["a"]).num_rows == 5


# Parquet has no second unit and DuckDB reads Parquet ms timestamps as TIMESTAMP (us),
# so us and ns are the native units a Parquet source can have.
@pytest.mark.parametrize("unit", ["us", "ns"])
def test_window_bounds_on_timestamp_time_are_in_its_native_unit(tmp_path, unit):
    path = write_parquet(
        tmp_path / "s.parquet",
        {"time": pa.array([1, 2, 3, 4], pa.timestamp(unit)), "a": [1.0, 2.0, 3.0, 4.0]},
    )
    table = mapts.read_window(mapts.open_source(path, time_column="time"), ["a"], start=2, end=3)
    assert table.to_pydict() == {"time": [2, 3], "a": [2.0, 3.0]}
    assert table.schema.metadata[b"time_unit"] == unit.encode()


def test_ipc_stream_carries_rows_and_protocol_metadata(source):
    data = mapts.to_ipc(mapts.read_window(source, ["a"], start=20, end=30))

    decoded = pa.ipc.open_stream(data).read_all()
    assert decoded.to_pydict() == {"t": [20, 30], "a": [2.0, 3.0]}
    assert decoded.schema.metadata == {
        b"sampling_mode": b"raw",
        b"time_unit": b"ms",
        b"protocol_version": b"1",
    }


@pytest.mark.parametrize(
    "signals, message",
    [
        (["a", "nope"], "unknown signal 'nope'"),
        (["t"], "unknown signal 't'"),
        (['a" FROM x; --'], "unknown signal"),
        ([], "non-empty"),
        ("a", "non-empty list"),
        (["a", "a"], "must not repeat"),
    ],
)
def test_invalid_signals_are_rejected(source, signals, message):
    with pytest.raises(mapts.InvalidRequest, match=message):
        mapts.read_window(source, signals)


@pytest.mark.parametrize(
    "bounds, message",
    [
        ({"start": -1}, "start must be a non-negative int64"),
        ({"end": -5}, "end must be a non-negative int64"),
        ({"end": 2**63}, "end must be a non-negative int64"),
        ({"start": 1.5}, "start must be an integer"),
        ({"start": 10.0}, "start must be an integer"),
        ({"end": "20"}, "end must be an integer"),
        ({"end": True}, "end must be an integer"),
    ],
)
def test_invalid_bounds_are_rejected(source, bounds, message):
    with pytest.raises(mapts.InvalidRequest, match=message):
        mapts.read_window(source, ["a"], **bounds)


def test_rows_without_a_time_are_never_returned_or_counted(tmp_path):
    path = write_parquet(
        tmp_path / "s.parquet",
        {"t": pa.array([10, None, 20, 30, None, 40, 50], pa.int64()), "a": [1.0, 9.0, 2.0, 3.0, -9.0, 4.0, 5.0]},
    )
    source = mapts.open_source(path, time_column="t")

    assert mapts.read_meta(source)["row_count"] == 5
    assert mapts.read_window(source, ["a"]).to_pydict() == {"t": [10, 20, 30, 40, 50], "a": [1.0, 2.0, 3.0, 4.0, 5.0]}
    # One M4 bucket: its first, last, min and max rows, none of them a row without a time.
    assert mapts.read_window(source, ["a"], max_points=4).to_pydict() == {"t": [10, 50], "a": [1.0, 5.0]}


# pandas and pyarrow write tz-aware timestamps as UTC-adjusted Parquet timestamps, which
# DuckDB reads as TIMESTAMP WITH TIME ZONE (or TIMESTAMPTZ_NS).
@pytest.mark.parametrize("unit", ["ms", "us", "ns"])
def test_tz_aware_timestamp_time_is_epoch_based_whatever_the_session_time_zone(tmp_path, unit):
    t0 = 1_700_000_000 * 10**6  # epoch us
    times = [t0 + i for i in range(0, 5000, 1000)]  # whole ms, so every Parquet unit holds them
    per_us = {"ms": 1 / 1000, "us": 1, "ns": 1000}[unit]
    path = write_parquet(
        tmp_path / "s.parquet",
        {
            "time": pa.array([int(t * per_us) for t in times], pa.timestamp(unit, tz="Europe/Berlin")),
            "a": [1.0, 2.0, 3.0, 4.0, 5.0],
        },
    )
    source = mapts.open_source(path, time_column="time")
    source._con.sql("SET GLOBAL TimeZone = 'Asia/Kolkata'")
    assert source._con.cursor().sql("SELECT current_setting('TimeZone')").fetchall() == [("Asia/Kolkata",)]
    # DuckDB 2 reads ns as TIMESTAMPTZ_NS, in ns; DuckDB 1 reads every unit as the us type.
    [(dtype,)] = source._sql("SELECT typeof(time) FROM read_parquet($1) LIMIT 1").fetchall()
    expected_unit = {"TIMESTAMP WITH TIME ZONE": "us", "TIMESTAMPTZ_NS": "ns"}[dtype]
    assert expected_unit == "us" or unit == "ns"
    times = [t * (1000 if expected_unit == "ns" else 1) for t in times]

    meta = mapts.read_meta(source)
    assert (meta["time_unit"], meta["start"], meta["end"]) == (expected_unit, times[0], times[-1])
    table = mapts.read_window(source, ["a"], start=times[1], end=times[2])
    assert table.to_pydict() == {"time": times[1:3], "a": [2.0, 3.0]}
    assert table.schema.metadata[b"time_unit"] == expected_unit.encode()
    assert mapts.read_window(source, ["a"], start=times[0], end=times[-1], max_points=4).to_pydict() == {
        "time": [times[0], times[-1]],
        "a": [1.0, 5.0],
    }
