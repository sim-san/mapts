"""Serve the generated example source with the reference app.

    uv run --directory python --extra fastapi --with uvicorn uvicorn app:app --app-dir ../examples/server

Set MAPTS_SOURCE to serve another Parquet path or glob (time column `time`).
"""

import os
from pathlib import Path

import mapts
from mapts.server import create_app

location = os.environ.get("MAPTS_SOURCE", str(Path(__file__).resolve().parent / "data" / "example.parquet"))
app = create_app(mapts.open_source(location, time_column="time"))
