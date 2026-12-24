"""Write the golden Arrow IPC fixtures the TypeScript transport decodes in its tests.

Regenerating is an explicit step, so a protocol change shows up as a fixture diff:

    pnpm fixtures        # or: uv run --directory python python scripts/write_golden_fixtures.py

Each fixture is a real `read_window` response over a tiny source built here; the
TypeScript tests assert the literal values below, so keep the two in sync.
"""

from __future__ import annotations

import tempfile
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

import mapts

OUT = Path(__file__).resolve().parents[2] / "packages" / "core" / "test" / "fixtures"


def _source(tmp: Path, name: str, columns: dict, **open_kwargs) -> mapts.Source:
    path = tmp / f"{name}.parquet"
    pq.write_table(pa.table(columns), path)
    return mapts.open_source(str(path), **open_kwargs)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as d:
        tmp = Path(d)
        small = _source(
            tmp,
            "small",
            {
                "t": pa.array([10, 20, 30, 40], pa.int64()),
                "temp": pa.array([1.5, None, -3.25, 4.0], pa.float64()),
                "count": pa.array([7, 8, 9, 10], pa.int32()),
                "on": pa.array([True, False, True, True], pa.bool_()),
            },
            time_column="t",
            unit="ms",
        )
        ns = _source(
            tmp,
            "ns",
            {
                "time": pa.array([1_700_000_000_000_000_001, 1_700_000_000_000_000_003], pa.timestamp("ns")),
                "v": pa.array([0.1, 0.2], pa.float64()),
            },
            time_column="time",
        )
        # 100 rows; b peaks at t=30. max_points=16 over 2 signals -> 2 buckets ([0, 49], [50, 99])
        # -> M4 keeps t = 0, 30, 49, 50, 99.
        ramp = _source(
            tmp,
            "ramp",
            {
                "t": pa.array(range(100), pa.int64()),
                "a": pa.array([float(i) for i in range(100)], pa.float64()),
                "b": pa.array([float(-((i - 30) ** 2)) for i in range(100)], pa.float64()),
            },
            time_column="t",
            unit="us",
        )
        fixtures = {
            # Signals requested out of source order: columns follow request order.
            "raw.arrows": mapts.read_window(small, ["temp", "on", "count"], start=10, end=40),
            "empty.arrows": mapts.read_window(small, ["temp"], start=41, end=100),
            "ns.arrows": mapts.read_window(ns, ["v"]),
            "downsample.arrows": mapts.read_window(ramp, ["a", "b"], max_points=16),
        }
        for name, table in fixtures.items():
            (OUT / name).write_bytes(mapts.to_ipc(table))
            print(f"wrote {OUT / name} ({table.num_rows} rows, {table.schema.metadata[b'sampling_mode'].decode()})")


if __name__ == "__main__":
    main()
