"""Write a synthetic wide Parquet source: irregular sampling, gaps, and rare spikes.

    uv run --directory python python ../examples/server/generate.py [--rows N] [--out PATH]

Writes about `--rows` rows (default 100M: about 2 GB, written in seconds).
Time is a TIMESTAMP (us) column `time`, samples about 1 ms apart with random jitter;
one stretch in nine has no samples (gaps). Signals: `temp` (slow sine plus noise),
`pressure` (cosine with rare spikes, which M4 must keep), `valve` (bool).
"""

from __future__ import annotations

import argparse
from pathlib import Path

import duckdb

DEFAULT_OUT = Path(__file__).resolve().parent / "data" / "example.parquet"
DEFAULT_ROWS = 100_000_000


def generate(rows: int, out: Path) -> None:
    out.parent.mkdir(parents=True, exist_ok=True)
    samples = rows * 9 // 8  # one stretch in nine is cut out
    stretch = max(rows // 1000, 100)  # ~110 gaps whatever the size
    # Jitter stays below the 1 ms step, so time already rises with i: no sort needed,
    # and DuckDB keeps insertion order when writing.
    duckdb.sql(
        f"""
        COPY (
            SELECT
                make_timestamp(1700000000000000 + i * 1000 + CAST(random() * 900 AS BIGINT)) AS time,
                sin(i / 50000.0) * 10 + random() AS temp,
                CASE WHEN random() < 0.0002 THEN 30 + random() * 10 ELSE cos(i / 200000.0) * 5 + random() END AS pressure,
                (i // 30000) % 2 = 0 AS valve
            FROM range({int(samples)}) t(i)
            WHERE (i // {stretch}) % 9 <> 4
        ) TO '{out}' (FORMAT parquet)
        """
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--rows", type=int, default=DEFAULT_ROWS, help="about this many rows (default 100M)")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = parser.parse_args()
    generate(args.rows, args.out)
    print(f"wrote {args.out}")
