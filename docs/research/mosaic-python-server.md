# Research: can our server be a thin layer over Mosaic's Python DuckDB server?

Researched 2026-10-30, against `uwdata/mosaic` at commit `c66d098` (tag v0.34.3, 2026-10-29) and the PyPI JSON API. Line references point to that commit. `M/` below is short for `https://github.com/uwdata/mosaic/blob/c66d098dd6edd1f180d61193dcf74d87cfa1a993/`.

## Question

Could the Python side of `docs/lod-tiles-concept.md` (`GET /series` and `GET /series/meta`, M4 in DuckDB over Parquet, Arrow IPC out, validated trust boundary) be a thin layer over Mosaic's Python DuckDB server (`duckdb-server`) instead of a new package? Does that make sense?

## TL;DR verdict

**Don't build on it.** `duckdb-server` is a single-route Starlette app that runs whatever SQL the client sends, with no auth and CORS open to every origin. Its whole query path is about six lines of `duckdb` + `pyarrow` that we would write anyway. You can't import it cleanly as a library: the top-level package is named `pkg`, and there's no public Python API. It would add Starlette, Uvicorn, msgspec, platformdirs and a 0.0.x HTTP parser to our two-dependency core. Its wire protocol has also broken five times in the last two months.

**Partial reuse is worth it on the client side.** Define our TS fetch layer so that a second transport can send our M4 SQL through any Mosaic-style connector (`{type:'arrow', sql}` → Arrow IPC bytes). That covers the DuckDB-WASM static demo and trusted local setups. Our own `/series` stays the only server we ship.

## Findings

### 1. What the Python server is

- **PyPI name:** `duckdb-server`. The console script is `duckdb-server`, which runs `pkg.__main__:serve` (`M/packages/server/duckdb-server/pyproject.toml` lines 2, 17-18).
- **Current version:** 0.34.3, uploaded 2026-10-29T02:06:38. PyPI lists 40 releases; the first was 0.0.1 on 2024-02-15 (PyPI JSON API, `https://pypi.org/pypi/duckdb-server/json`). The version comes from `package.json` (`"version": "0.34.3"`, `"private": true`) through a hatch regex (pyproject lines 47-49).
- **Maintenance:** very active. There were 15 releases between 2026-05-02 and 2026-10-29 (PyPI JSON), and releases have been automated since `0dcae8d` ("ci: automatic releases for mosaic (NPM and Python)", 2026-06-22).
  - Recent breaking changes to the Python server, from `git log -- packages/server/duckdb-server`:
    - `dff8f42` (#1213, 2026-09-07): removed server-side result caches and the `persist` option.
    - `e23790a` (#1172, 2026-09-10): removed the `json` query type.
    - `3eb74ea` (#1228, 2026-09-11): `type` is now required.
    - `35a32f3` (#1287, 2026-09-29): removed WebSocket support.
    - `17ab9de` (#1356, 2026-10-26): dropped Python 3.10.
  - The README expects the parameters to change again: "it is expected that the parameters may be simplified to `?type=arrow&sql=select 1`" (`M/packages/server/duckdb-server/README.md` line 58, referencing #1286).
- **License:** BSD 3-Clause, copyright UW Interactive Data Lab (`M/LICENSE`). The wheel's METADATA has no `License` field and the wheel ships no license file (checked by unpacking `duckdb_server-0.34.3-py3-none-any.whl`). PyPI's `info.license` is `None`.
- **Dependencies:** `duckdb>=1.5.2`, `msgspec`, `platformdirs>=4.11.14`, `pyarrow`, `starlette>=1.7.0`, `uvicorn>=0.54.0`, `zttp>=0.0.35`. Requires Python >=3.11 (pyproject lines 6-15; same in wheel METADATA). `zttp` is at 0.0.35 on PyPI: "A sans-IO HTTP/1.1, HTTP/2, and HTTP/3 parser for Python with a Zig core" (`https://pypi.org/pypi/zttp/json`). Uvicorn is configured with `http="zttp"` (`M/packages/server/duckdb-server/pkg/servers/_uvicorn.py` line 52).
- **Siblings:** Mosaic also ships Node, Rust and Go servers (`M/packages/server/README.md`). The Go server is the one with "experimental support for multi-tenant access control, function allowlisting and blocklisting, and other features to harden the server for production use" (`M/README.md` line 56).
- **Out of date in the concept doc:** it says Mosaic is "self-declared not production-ready". The current docs say "Mosaic is used in production by a growing number of companies and projects" (Apple Embedding Atlas, Nozzle, Ridge AI, SQLRooms) and also call it "an active research project" (`M/docs/what-is-mosaic/index.md` lines 86-99; also live at https://idl.uw.edu/mosaic/what-is-mosaic/). The positioning table should be updated.

### 2. Protocol

- **Transport:** HTTP only, since WebSockets were removed in #1287. There is one route, `/`, for GET and POST (`M/packages/server/duckdb-server/pkg/app.py` line 72). HTTP/2 is used only when TLS certificates are found (`_uvicorn.py` lines 31-38; `servers/common.py` lines 75-100). It binds to `127.0.0.1:3000` by default (`servers/common.py` lines 39-42).
- **Request shape:** the client sends raw SQL.
  - GET reads `?query=<JSON>`. POST reads a JSON body. Both decode into `{type, sql}` with msgspec (`app.py` lines 47-59).
  - There are two command types (`M/packages/server/duckdb-server/pkg/commands.py` lines 21-43):
    - `arrow` runs `db.get_arrow(sql)`.
    - `exec` runs `db.execute(sql)`, which can be "several `;` separated statements" (`pkg/protocols.py` lines 13-18).
  - That docstring still mentions a `preagg` type, which no longer exists in `commands.py`.
- **Response:** an Arrow IPC stream with media type `application/vnd.apache.arrow.stream` (`pkg/responses.py` lines 15-16). It's built from `con.query(sql).to_arrow_reader()` written batch by batch to `pa.ipc.new_stream` (`pkg/db.py` lines 66-72). `exec` returns an empty 200. Errors come back as JSON `{"detail": ...}` (`pkg/errors.py`). JSON results were removed in #1172. The docs page https://idl.uw.edu/mosaic/server/ (`M/docs/server/index.md`) still says "Arrow or JSON" and recommends `pipx`, so it is out of date.
- **No custom schema metadata:** the response carries nothing like our `sampling_mode` / `time_unit`. It's a plain DuckDB result.
- **Caching:** none. Server-side result caches were removed in #1213. The commit message says the `persist` flag "carried four server-side caches ... for one query that the client already caches".
- **Client mismatch:** in `GET` mode, mosaic-core's `restConnector` sends `?type=arrow&sql=...` (`M/packages/mosaic/core/src/connectors/rest.ts` lines 143-151). The Python server's GET expects `?query=<json>` (`app.py` line 49). The connector defaults to `POST` (rest.ts line 68), which works with both. So Python GET (the cacheable variant) doesn't currently match the TS client. I inferred this from reading both files and did not run it.
- **Concurrency:** I inferred this from the source and did not benchmark it. The single DuckDB connection is opened once in the app lifespan (`app.py` lines 33-40; `db.py` line 42). The `async def get/post` handlers call the synchronous DuckDB API directly (`app.py` lines 48-59), so a long query blocks the event loop and requests run one at a time.

### 3. Security model

- **Arbitrary SQL by design.** `arrow` runs any single statement and `exec` runs any statement sequence (`commands.py`). The code has no validation, allowlist, read-only mode or auth. CORS is `allow_origins=("*",)`, `allow_headers=("*",)`, methods GET/POST/OPTIONS (`app.py` lines 25, 62-69). The database is in-memory by default, or whatever `MOSAIC_DB_PATH` points to (`db.py` lines 26-31; `servers/common.py` line 20). The connection uses DuckDB defaults, so it is not opened read-only and external access is not disabled (`db.py` line 42: `duckdb.connect(self.path)`).
- **DuckDB's own guidance** is: "Treat SQL in DuckDB like code in Bash or Python. Do not execute SQL from untrusted sources without proper sandboxing". It notes that "malicious inputs can easily cause DuckDB to consume excessive resources", and lists the mitigations `enable_external_access=false`, `allowed_directories`/`allowed_paths`, `lock_configuration`, `memory_limit`/`threads` (https://duckdb.org/docs/2.0/operations_manual/securing_duckdb/overview.html).
- **What that means here:** any browser page can drive a running `duckdb-server` on localhost: it can read local files, ATTACH databases and `COPY ... TO` files. This is acceptable for its intended use as a local dev or notebook backend. It is the opposite of our design, where the server accepts only column names (checked against the Parquet schema), non-negative integer bounds and a capped `max_points`, and builds all SQL itself.
- **Mosaic's hardening is in Go, not Python.** The Go server has a `ValidationPolicy` with allowed/blocked tables and functions (`M/packages/server/duckdb-server-go/pkg/query/validator.go`) and a CORS origin allowlist (`.../pkg/server/security.go`). Mosaic's own README calls this "experimental" (`M/README.md` line 56).

### 4. Where Mosaic's M4 lives, and how it compares to ours

- **It's in the client (JS), not the server.**
  - `m4()` is in `@uwdata/mosaic-sql` (`M/packages/mosaic/sql/src/transforms/m4.ts` lines 24-54).
  - It's invoked by vgplot's `ConnectedMark.query()` (`M/packages/vgplot/plot/src/marks/ConnectedMark.js` lines 19-46). M4 applies when `count / pixelWidth > 10` and the x field is continuous; otherwise the mark does a plain `ORDER BY` (lines 33-45).
  - The server just executes the SQL string it receives.
- **Generated SQL.** I produced this by running `m4(...)` from `@uwdata/mosaic-sql@0.34.3` from npm on a subquery input, with bins `bin1d('t', 0, 1000, 799)`:
  ```sql
  WITH "input" AS MATERIALIZED (SELECT "t", "v" FROM ... WHERE t BETWEEN 0 AND 1000)
  SELECT min("t") AS "t", arg_min("v","t") AS "v" FROM "input" GROUP BY (floor((("t")::DOUBLE - 0) * (0.799)::DOUBLE))::INTEGER
  UNION SELECT max("t") AS "t", arg_max("v","t") AS "v" FROM "input" GROUP BY <same>
  UNION SELECT arg_min("t","v") AS "t", min("v") AS "v" FROM "input" GROUP BY <same>
  UNION SELECT arg_max("t","v") AS "t", max("v") AS "v" FROM "input" GROUP BY <same>
  ORDER BY "t"
  ```
- **Comparison with our design decisions** (`docs/lod-tiles-concept.md` § "Design decisions"):

| Aspect | Mosaic `m4()` | Our design |
|---|---|---|
| Bucketing | By value. Pixel = `int32(floor(bin))`, where `bin1d` maps x linearly from the `[lo, hi]` extent to `n - pad` bins (`m4.ts` line 31; `marks/util/bin-expr.js` lines 11-25). So it buckets by time, not by row number. | By time, `floor((t − start)·n/(end − start))`. Same idea. |
| Passes | Four `GROUP BY pixel` aggregates combined with `UNION`, which deduplicates. For a query input, the source is read once into a `MATERIALIZED` CTE (`m4.ts` lines 35-52). The source comment says "a single scan ... following arXiv 2306.03714". That holds for the source scan, but the CTE is aggregated four times. | One `GROUP BY bucket` computing `min(t)`, `max(t)` and `arg_min`/`arg_max` for every signal. |
| Signals per query | One `y` column. Extra columns are treated as `groups`, as in faceting (`m4.ts` lines 26-29; `ConnectedMark.js` lines 39-42). Multi-series needs long format or one query per mark. | N signals on one shared timestamp axis (union of each signal's M4 rows). |
| Ordering | Explicit `ORDER BY groups, x` (`m4.ts` line 53). | Explicit `ORDER BY t`. Same. |
| Time arithmetic | The bin expression casts to `DOUBLE`. For time scales, vgplot maps values to epoch milliseconds before binning (`bin-expr.js` comment lines 7-9, 22-23). | Integers in the source unit, end to end. Note: DOUBLE is exact only up to 2^53, and int64 nanosecond epochs (~1.7e18) exceed that. This could slightly blur bucket edges if we copied Mosaic's DOUBLE approach. That is my inference, not tested. |
| Bucket count | `n = ceil(plotWidth · devicePixelRatio) − pad` (`ConnectedMark.js` lines 30-31, 38). Up to about 4 rows per pixel. | Derived from `max_points` with `m4ColumnFactor` 4. |
| Ties | `arg_min`/`arg_max` "is affected by ordering". Rows where arg or val is NULL are ignored (https://duckdb.org/docs/2.0/sql/functions/aggregates.html). | Same functions, same caveat. Our tests should not assume which row wins on a tie. |

- **Takeaway:** Mosaic and our design make the same choices on time bucketing and explicit ordering. Ours goes further in two ways: a single aggregate pass over the raw scan, and many signals per query. Our M4 belongs on the server (Python), so the server can stay a validated trust boundary. Mosaic's belongs in the client because its server is a generic SQL executor.

### 5. Extension points

- **No public library API.** The wheel's only top-level package is named `pkg` (`pyproject.toml` lines 44-45; wheel listing: `pkg/app.py`, `pkg/db.py`, …, `pkg/tests/…`). Importing it means writing `from pkg.db import Database`. That generic name could collide with other packages, and nothing in the docs or README describes it as a supported API.
- **`create_app()` takes no parameters.** It returns a Starlette app with one fixed route `/` and the open CORS settings. The database path can only be set through the env var `MOSAIC_DB_PATH` (`app.py` lines 62-75; `db.py` lines 26-31).
  - Technically, FastAPI (which is built on Starlette) could `mount()` that app under a prefix, or a new Starlette app could reuse `Endpoint`.
  - Either way, the raw-SQL endpoint ends up mounted next to ours, which defeats the trust boundary.
  - Neither option is a documented extension point. I found no plugin or hook mechanism.
- **The reusable code is tiny.** The only part we would actually reuse is `Database.get_arrow` (`db.py` lines 66-72): `con.query(sql).to_arrow_reader()` streamed into `pa.ipc.new_stream`. Even that would need changing, because we have to attach schema metadata (`sampling_mode`, `time_unit`) to the stream schema, and it would no longer be a plain DuckDB result.
- **It's really a standalone process.** The README and docs describe it only as a process run with `uvx duckdb-server`, `pip install` or `pipx run` (`README.md` lines 9-17; `docs/server/index.md`).

### 6. Would `/series` fit as a thin layer?

| Factor | Building on `duckdb-server` | Our own `duckdb` + `pyarrow` |
|---|---|---|
| Runtime deps | duckdb, pyarrow, starlette, uvicorn, zttp (0.0.x), msgspec, platformdirs, all pulled in by the core package | duckdb, pyarrow. FastAPI stays an optional extra, as the concept specifies. |
| What we'd reuse | About 6 lines of Arrow streaming, which we'd modify for metadata | n/a |
| Protocol | Generic `{type, sql}` on `/`, which doesn't match `GET /series?columns&start&end&max_points` or `/series/meta`. We would add routes anyway and only share the process. | Matches the spec. |
| Security | Ships an arbitrary-SQL endpoint with CORS `*`. We'd have to not mount it, which leaves nothing to reuse. | A narrow, validated boundary, as designed. |
| Stability | Five breaking changes since 2026-09-07, with more planned (#1286) | We control it. |
| HTTP caching | The cache key would be the SQL text. No server cache. | The URL is the cache key (`/series?...`). This works with HTTP/CDN caches, which the concept wants. |
| Python floor | >=3.11 | Our choice. |

Interop value, which is where Mosaic does help:

- mosaic-core's `Connector` interface is small: `query({type:'arrow', sql}) → Promise<ArrowIPCBytes>` (`M/packages/mosaic/core/src/connectors/Connector.ts` lines 1-29). The REST connector (`rest.ts`) and the DuckDB-WASM connector (`connectors/wasm.ts` lines 23, 69-90) both implement it.
- If our TS core had an optional "SQL transport" that builds the same M4 SQL client-side and sends it through any object with that shape, the same planner/compositor could run against:
  - DuckDB-WASM, for the concept's static demo.
  - An unmodified Mosaic server (Python/Node/Rust/Go) in trusted local setups such as notebooks and dev.
- The catch is that M4 SQL would then be generated in TS as well as in Python. Both builders would need to be tested against the same golden outputs.
- Don't depend on `@uwdata/mosaic-core` for this. It depends on `@duckdb/duckdb-wasm` (`M/packages/mosaic/core/package.json`: `@duckdb/duckdb-wasm`, `@uwdata/flechette`, `@uwdata/mosaic-sql`). Instead, define a structurally compatible one-method interface so that users can pass in a Mosaic connector.
- An unmodified Mosaic server returns plain Arrow without our schema metadata. In SQL-transport mode, the client would need to infer `sampling_mode` itself, for example raw if the row count ≤ the threshold, from a separate `count(*)`.

### 7. Verdict

Covered in the Recommendation below.

## Recommendation

1. **Don't build the server on `duckdb-server`.**
   - Its design goal is the opposite of ours: it's a generic, unauthenticated SQL executor for local use, and ours is a narrow, validated, cacheable endpoint.
   - The reusable part is trivial.
   - It's awkward to import as a library: the package is named `pkg`, `create_app()` takes no parameters, and config comes only from an env var.
   - It would multiply our core dependencies.
   - Its protocol is still changing under active breaking changes.
2. **Keep the concept's Python package as specified** (`m4.py`, `reader.py`, `serialize.py`, optional FastAPI app; dependencies duckdb + pyarrow).
3. **Partial reuse on the client side:**
   - Design `protocol.ts` around a transport interface.
   - Ship a second, optional transport that accepts any Mosaic-shaped `{ query({type:'arrow', sql}): Promise<Uint8Array|ArrayBuffer> }` and builds the M4 SQL in TS.
   - This gives the DuckDB-WASM demo and "point it at your existing Mosaic server" for trusted environments, without a dependency on Mosaic.
   - Document clearly that this mode has no trust boundary.
4. **Credit Mosaic in the docs** as prior art for client-generated, time-bucketed M4 with explicit ordering.
   - Our differences are a single aggregate pass, multiple signals on one shared axis, integer time end to end, a server-side trust boundary, and a tile cache.
   - ~~Fix the "self-declared not production-ready" line in `docs/lod-tiles-concept.md`.~~ Done.

## Open questions

- **#1286 (GET param simplification):** once it lands, the Python GET shape becomes `?type=&sql=`. That only matters if we ship the SQL transport against a Python Mosaic server. Not verified beyond the README footnote.
- **Shared timestamp axis in our own design (not a Mosaic question, but the comparison exposed it):** when signal `a` has an extremum at timestamp `t` and `b` does not, what value does `b` carry in that row: NULL, or `b`'s value at `t`? Mosaic avoids this by running one `y` per query. The wire spec should say which.
- **Does a single-pass GROUP BY (ours) beat Mosaic's materialized-CTE + 4×GROUP BY + `UNION` on large Parquet/S3 inputs?** Neither is benchmarked here. This belongs in the benchmark plan.
- **Event-loop blocking in `duckdb-server`:** inferred from the code (sync DuckDB calls inside `async def` handlers). Not measured.
- **Licence metadata:** the wheel has no license metadata. The repo LICENSE is BSD-3-Clause, and I assumed it applies to the package. This only matters if we vendored code, which isn't recommended.

## Sources

Mosaic repository, commit `c66d098dd6edd1f180d61193dcf74d87cfa1a993` (https://github.com/uwdata/mosaic):

- `packages/server/duckdb-server/pyproject.toml`, `package.json`, `README.md`
- `packages/server/duckdb-server/pkg/app.py`, `db.py`, `commands.py`, `protocols.py`, `responses.py`, `errors.py`, `serde.py`, `servers/common.py`, `servers/_uvicorn.py`, `tests/test_query.py`
- `packages/server/README.md`, `README.md`, `LICENSE`
- `packages/server/duckdb-server-go/pkg/query/validator.go`, `pkg/server/security.go`
- `packages/mosaic/sql/src/transforms/m4.ts`, `packages/mosaic/sql/src/ast/query.ts` (lines 110-139, union variants)
- `packages/vgplot/plot/src/marks/ConnectedMark.js`, `packages/vgplot/plot/src/marks/util/bin-expr.js`
- `packages/mosaic/core/src/connectors/Connector.ts`, `rest.ts`, `wasm.ts`; `packages/mosaic/core/package.json`
- `docs/server/index.md`, `docs/what-is-mosaic/index.md`
- Commits: `dff8f42` (#1213), `e23790a` (#1172), `3eb74ea` (#1228), `f33ccb2` (#1244), `35a32f3` (#1287), `17ab9de` (#1356), `0dcae8d`

Package indexes:

- https://pypi.org/pypi/duckdb-server/json, plus the wheel `duckdb_server-0.34.3-py3-none-any.whl` (contents and METADATA)
- https://pypi.org/pypi/zttp/json
- npm `@uwdata/mosaic-sql@0.34.3` (run locally to render the M4 SQL above)

Docs:

- https://idl.uw.edu/mosaic/server/
- https://idl.uw.edu/mosaic/what-is-mosaic/
- https://duckdb.org/docs/2.0/operations_manual/securing_duckdb/overview.html
- https://duckdb.org/docs/2.0/sql/functions/aggregates.html
