"""Download real LIGO strain data around GW150914 and write it as a wide Parquet source.

    uv run --directory python --with h5py python ../examples/server/download.py [--files N] [--out PATH]

Source: Gravitational Wave Open Science Center (GWOSC), O1 bulk strain at 16384 Hz,
listed at https://gwosc.org/archive/links/O1_16KHZ/H1/1126256640/1126264832/json/ (and L1).
Each block is 4096 s from both LIGO detectors, Hanford (`h1`) and Livingston (`l1`),
sampled on one GPS clock: 67,108,864 rows, about 1 GB to download (two HDF5 files,
fetched one block at a time next to `--out` and deleted once converted).
`--files 1` (default) is the block 2015-09-14 09:03:43 to 10:11:59 UTC, which holds
GW150914 (09:50:45.4 UTC); `--files 2` adds the next block (134M rows). Raw strain is
dominated by low-frequency noise: the chirp itself only shows after whitening.

Changes from the original: converted to Parquet; strain scaled by 1e21 and stored as
float32; samples a detector did not record (NaN) are null; time is UTC, rounded down
to the microsecond (samples are 61 or 62 us apart).

Licence: CC BY 4.0 (https://gwosc.org/acknowledgement/). Attribution: "This research
has made use of data or software obtained from the Gravitational Wave Open Science
Center (gwosc.org), a service of the LIGO Scientific Collaboration, the Virgo
Collaboration, and KAGRA." See R. Abbott et al., "Open data from the first and second
observing runs of Advanced LIGO and Advanced Virgo", SoftwareX 13 (2021) 100658.
"""

from __future__ import annotations

import argparse
import shutil
import sys
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

import h5py
import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

DEFAULT_OUT = Path(__file__).resolve().parent / "data" / "real.parquet"
URL = "https://gwosc.org/archive/data/O1_16KHZ/1126170624/{d}-{d}1_LOSC_16_V1-{gps}-4096.hdf5"
BLOCKS = [1126256640, 1126260736]  # GPS starts; L1 has no data in the blocks after these
CHUNK = 1 << 20  # samples per row group
SCHEMA = pa.schema([("time", pa.timestamp("us")), ("h1", pa.float32()), ("l1", pa.float32())])


def fetch(url: str, path: Path) -> None:
    print(f"downloading {url}")
    try:
        with urllib.request.urlopen(url, timeout=60) as response, open(path, "wb") as f:
            shutil.copyfileobj(response, f, 1 << 20)
    except (urllib.error.URLError, TimeoutError) as e:
        path.unlink(missing_ok=True)
        sys.exit(f"download failed: {url}: {e}")


def write_block(writer: pq.ParquetWriter, h1_path: Path, l1_path: Path) -> None:
    with h5py.File(h1_path, "r") as h1, h5py.File(l1_path, "r") as l1:
        strain = h1["strain/Strain"], l1["strain/Strain"]
        attrs = [(s.attrs["Xstart"], s.attrs["Xspacing"], s.shape) for s in strain]
        if attrs[0] != attrs[1]:
            raise ValueError(f"H1 and L1 blocks do not share a clock: {attrs}")
        utc = datetime.fromisoformat(h1["meta/UTCstart"][()].decode()).replace(tzinfo=timezone.utc)
        start_us = int(utc.timestamp()) * 1_000_000
        rate = round(1 / attrs[0][1])
        for i in range(0, attrs[0][2][0], CHUNK):
            j = min(i + CHUNK, attrs[0][2][0])
            time = start_us + np.arange(i, j, dtype=np.int64) * 1_000_000 // rate
            columns = [pa.array(time, pa.timestamp("us"))]
            columns += [pa.array((s[i:j] * 1e21).astype(np.float32), from_pandas=True) for s in strain]
            writer.write_table(pa.Table.from_arrays(columns, schema=SCHEMA))


def download(files: int, out: Path) -> None:
    out.parent.mkdir(parents=True, exist_ok=True)
    with pq.ParquetWriter(
        out, SCHEMA, compression="zstd", use_dictionary=False, column_encoding={"time": "DELTA_BINARY_PACKED"}
    ) as writer:
        for gps in BLOCKS[:files]:
            paths = [out.parent / f"{d}1-{gps}.hdf5" for d in "HL"]
            for d, path in zip("HL", paths):
                fetch(URL.format(d=d, gps=gps), path)
            write_block(writer, *paths)
            for path in paths:
                path.unlink()
    rows = pq.ParquetFile(out).metadata.num_rows
    print(f"wrote {out}: {rows:,} rows, {out.stat().st_size / 1e9:.2f} GB")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--files", type=int, choices=range(1, len(BLOCKS) + 1), default=1, help="4096 s blocks (default 1)")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = parser.parse_args()
    download(args.files, args.out)
