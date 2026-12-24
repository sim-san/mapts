"""The reference FastAPI app speaks protocol version 1 over HTTP."""

import pyarrow as pa
import pyarrow.parquet as pq
import pytest
from fastapi.testclient import TestClient

import mapts
from mapts.server import create_app


@pytest.fixture
def client(tmp_path):
    path = tmp_path / "s.parquet"
    pq.write_table(pa.table({"t": pa.array([10, 20, 30], pa.int64()), "a": [1.0, 2.0, 3.0], "b": [3, 2, 1]}), path)
    return TestClient(create_app(mapts.open_source(str(path), time_column="t", unit="s")))


def test_meta_endpoint_returns_source_meta(client):
    response = client.get("/meta")
    assert response.status_code == 200
    assert response.json() == {
        "protocol_version": 1,
        "time_unit": "s",
        "start": 10,
        "end": 30,
        "row_count": 3,
        "signals": [{"name": "a", "dtype": "DOUBLE"}, {"name": "b", "dtype": "BIGINT"}],
    }


def test_window_endpoint_returns_arrow_stream_pyarrow_can_decode(client):
    response = client.get("/window", params={"signals": ["b", "a"], "start": 20, "max_points": 1000})

    assert response.status_code == 200
    assert response.headers["content-type"] == "application/vnd.apache.arrow.stream"
    table = pa.ipc.open_stream(response.content).read_all()
    assert table.to_pydict() == {"t": [20, 30], "b": [2.0, 1.0], "a": [2.0, 3.0]}
    assert table.schema.metadata[b"sampling_mode"] == b"raw"


@pytest.mark.parametrize(
    "params, status",
    [
        ({"signals": ["nope"]}, 400),
        ({"signals": ["a"], "start": -1}, 400),
        ({"signals": ["a"], "end": "1.5"}, 422),
        ({}, 422),
    ],
)
def test_window_endpoint_rejects_invalid_requests(client, params, status):
    response = client.get("/window", params=params)
    assert response.status_code == status
    assert response.json()["detail"]
