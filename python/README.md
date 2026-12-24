# mapts

The server side of [mapts](https://github.com/sim-san/mapts): smooth pan and zoom over very large time series in the browser. It reads a Parquet source (a file, a glob, or an S3 URL) with DuckDB and answers window requests with every row when the window is small, otherwise an M4 subset (per time bucket, the first, last, min and max rows of each signal) that draws the same line as the full data. The browser client is [`@mapts/core`](https://www.npmjs.com/package/@mapts/core) on npm.

```sh
pip install "mapts[fastapi]" uvicorn   # or plain `pip install mapts` without the HTTP endpoints
```

## Usage

Serve a source over HTTP:

```python
import mapts
from mapts.server import create_app

app = create_app(mapts.open_source("data/*.parquet", time_column="time"))
# uvicorn app:app  ->  GET /meta, GET /window
```

`mapts.server.router(source)` mounts the same endpoints in your own FastAPI app. Without HTTP, read a window as an Arrow table:

```python
source = mapts.open_source("data/*.parquet", time_column="time")
mapts.read_meta(source)  # time range, time unit, row count, signals
table = mapts.read_window(source, ["temp"], start, end, max_points=32_768)
```

The time column is a DuckDB timestamp type or an integer column (pass `unit="s" | "ms" | "us" | "ns"` to `open_source` for an integer time, or omit it for a unitless one). `max_points_cap` (default 100,000) bounds every window. Requests are validated before they reach DuckDB, and an invalid one raises `mapts.InvalidRequest` (HTTP 400).

The wire protocol is in [`docs/protocol.md`](https://github.com/sim-san/mapts/blob/main/docs/protocol.md), the changes in [`CHANGELOG.md`](https://github.com/sim-san/mapts/blob/main/python/CHANGELOG.md).

## License

MIT
