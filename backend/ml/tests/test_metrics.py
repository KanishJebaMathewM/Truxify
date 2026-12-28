from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from prometheus_client import REGISTRY, generate_latest

from ml_metrics import MODEL_NAMES, metrics_middleware


def _val(name, **labels):
    return REGISTRY.get_sample_value(name, labels) or 0.0


def _make_app():
    app = FastAPI()
    app.middleware("http")(metrics_middleware)

    @app.post("/score/trust")
    async def ok():
        return {"ok": True}

    @app.post("/match/deadhead")
    async def timeout():
        raise HTTPException(status_code=504)

    @app.post("/recommend/loads")
    async def bad():
        raise HTTPException(status_code=422)

    @app.post("/eta/update/{order_id}")
    async def eta(order_id: str):
        return {}

    @app.get("/health")
    async def health():
        return {}

    return app


def test_counts_latency_and_errors():
    c = TestClient(_make_app())
    before = _val("ml_requests_total", model="trust_scorer", status_class="2xx")

    c.post("/score/trust")
    c.post("/match/deadhead")
    c.post("/recommend/loads")
    c.get("/health")

    assert _val("ml_requests_total", model="trust_scorer", status_class="2xx") == before + 1
    assert _val("ml_requests_total", model="deadhead_eliminator", status_class="5xx") >= 1
    assert _val("ml_errors_total", model="deadhead_eliminator", error_type="timeout") >= 1
    assert _val("ml_errors_total", model="collaborative_filter", error_type="client_error") >= 1
    assert _val("ml_request_latency_seconds_count", model="trust_scorer") >= 1
    # unmapped routes must not create series
    assert _val("ml_requests_total", model="health", status_class="2xx") == 0


def test_eta_path_param_uses_template():
    c = TestClient(_make_app())
    before = _val("ml_requests_total", model="eta_prediction", status_class="2xx")
    c.post("/eta/update/abc-123")
    c.post("/eta/update/xyz-999")
    assert _val("ml_requests_total", model="eta_prediction", status_class="2xx") == before + 2
    assert b"abc-123" not in generate_latest()   # no IDs leak into labels


def test_all_ten_models_exist_at_startup():
    assert len(MODEL_NAMES) == 10
    output = generate_latest().decode()
    for name in MODEL_NAMES:
        assert f'model="{name}"' in output