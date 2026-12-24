# Changelog

Changes to the `mapts` Python package. The npm packages keep their own changelogs in `packages/*/CHANGELOG.md`.

## 0.1.0 (2026-12-24)

First release.

- `open_source` opens a Parquet source (a path, a glob, or an S3 URL) with one time column: a DuckDB timestamp type (including `TIMESTAMP WITH TIME ZONE`) or an integer column with a declared unit or none.
- `read_meta` and `read_window` implement protocol version 1 (`docs/protocol.md`): a window comes back raw when it fits in `max_points`, otherwise as an M4 subset of real source rows, as an Arrow table.
- Requests are validated at the trust boundary (signal names, non-negative int64 bounds, `max_points` clamped to the source's `max_points_cap`) and an invalid one raises `InvalidRequest`.
- `mapts.server.create_app` and `mapts.server.router` serve `GET /meta` and `GET /window` with FastAPI (the `fastapi` extra).
