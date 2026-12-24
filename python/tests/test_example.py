"""The example source: generator output shape, and an opt-in smoke check on the full-size source."""

import importlib.util
import os
import statistics
import time
from pathlib import Path

import pytest

import mapts

EXAMPLE_SERVER = Path(__file__).resolve().parents[2] / "examples" / "server"


def load_generator():
    spec = importlib.util.spec_from_file_location("generate", EXAMPLE_SERVER / "generate.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture(scope="module")
def example(tmp_path_factory):
    out = tmp_path_factory.mktemp("example") / "example.parquet"
    load_generator().generate(200_000, out)
    return mapts.open_source(str(out), time_column="time")


def test_generator_writes_about_the_requested_rows_of_several_signals(example):
    meta = mapts.read_meta(example)
    assert meta["time_unit"] == "us"
    assert 190_000 <= meta["row_count"] <= 210_000
    assert len(meta["signals"]) >= 3


def test_generator_samples_irregularly_with_gaps_in_time_order(example):
    times = mapts.read_window(example, ["temp"], max_points=10**6)["time"].to_pylist()
    steps = [b - a for a, b in zip(times, times[1:])]
    assert min(steps) > 0
    assert len(set(steps)) > 100  # jittered, not a fixed rate
    typical = statistics.median(steps)
    assert sum(s > 100 * typical for s in steps) >= 10  # stretches with no samples


SMOKE_SOURCE = os.environ.get("MAPTS_SMOKE_SOURCE")


@pytest.mark.skipif(not SMOKE_SOURCE, reason="opt-in: set MAPTS_SMOKE_SOURCE to a generated example source")
@pytest.mark.parametrize("fraction", [1.0, 0.01], ids=["whole-source", "one-percent"])
def test_smoke_window_read_on_example_source_takes_under_a_second(fraction):
    """Not a benchmark: a local sanity check that a window read on the ~100M-row source feels instant."""
    source = mapts.open_source(SMOKE_SOURCE, time_column="time")
    meta = mapts.read_meta(source)
    start = meta["start"] + int((meta["end"] - meta["start"]) * (1 - fraction) / 2)
    end = start + int((meta["end"] - meta["start"]) * fraction)
    signals = [s["name"] for s in meta["signals"]]

    timings = []
    for _ in range(3):  # median of three, so one cold or noisy read does not decide
        began = time.perf_counter()
        window = mapts.read_window(source, signals, start, end, max_points=32768)
        timings.append(time.perf_counter() - began)

    print(f"\n{fraction:.0%} of {meta['row_count']:,} rows -> {window.num_rows:,} rows in", [f"{s:.3f} s" for s in timings])
    assert window.schema.metadata[b"sampling_mode"] == b"downsample"
    assert statistics.median(timings) < 1.0
