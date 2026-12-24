"""Reference FastAPI app: serves one source's `meta` and `window` (docs/protocol.md).

Short enough to copy into your own app. Serve several sources by mounting
`router(source)` under several base URLs.
"""

from __future__ import annotations

from fastapi import APIRouter, FastAPI, HTTPException, Query, Response

import mapts


def router(source: mapts.Source) -> APIRouter:
    r = APIRouter()

    @r.get("/meta")
    def meta() -> dict:
        return mapts.read_meta(source)

    @r.get("/window")
    def window(
        signals: list[str] = Query(),
        start: int | None = None,
        end: int | None = None,
        max_points: int | None = None,
    ) -> Response:
        try:
            table = mapts.read_window(source, signals, start, end, max_points)
        except mapts.InvalidRequest as e:
            raise HTTPException(status_code=400, detail=str(e)) from e
        return Response(mapts.to_ipc(table), media_type="application/vnd.apache.arrow.stream")

    return r


def create_app(source: mapts.Source) -> FastAPI:
    app = FastAPI()
    app.include_router(router(source))
    return app
