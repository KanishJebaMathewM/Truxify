import time

from fastapi import Request
from prometheus_client import Counter, Histogram

# Fixed allow-list: route TEMPLATE -> model name. Only these routes are measured,
# so label values can never grow without limit.
ROUTE_TO_MODEL = {
    "/predict/demand": "demand_forecast",
    "/predict/price": "price_forecast",
    "/predict/driver-profit": "driver_profit",
    "/match/bilateral": "bilateral_matcher",
    "/optimise/packing": "bin_packing",
    "/recommend/loads": "collaborative_filter",
    "/recommend/trucks": "collaborative_filter",
    "/score/trust": "trust_scorer",
    "/match/deadhead": "deadhead_eliminator",
    "/optimise/mid-trip": "mid_trip_reoptimiser",
    "/eta/predict": "eta_prediction",
    "/eta/update/{order_id}": "eta_prediction",
    "/eta/forecast/{route_id}": "eta_prediction",
}

MODEL_NAMES = sorted(set(ROUTE_TO_MODEL.values()))   # 10 models
STATUS_CLASSES = ("1xx", "2xx", "3xx", "4xx", "5xx", "other")
ERROR_TYPES = ("client_error", "server_error", "unavailable", "timeout")

REQUESTS = Counter(
    "ml_requests_total", "Requests received per ML model", ["model", "status_class"]
)
LATENCY = Histogram(
    "ml_request_latency_seconds",
    "End-to-end request latency per ML model",
    ["model"],
    buckets=(0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30),
)
ERRORS = Counter(
    "ml_errors_total", "Failed requests per ML model", ["model", "error_type"]
)

# Create every series at startup so all 10 models show up (as 0) before any traffic.
for _m in MODEL_NAMES:
    LATENCY.labels(_m)
    for _s in STATUS_CLASSES:
        REQUESTS.labels(_m, _s)
    for _e in ERROR_TYPES:
        ERRORS.labels(_m, _e)


def _status_class(status: int) -> str:
    return f"{status // 100}xx" if 1 <= status // 100 <= 5 else "other"


def _error_type(status: int) -> str | None:
    if status == 503:
        return "unavailable"
    if status == 504:
        return "timeout"
    if status >= 500:
        return "server_error"
    if status >= 400:
        return "client_error"
    return None


async def metrics_middleware(request: Request, call_next):
    start = time.perf_counter()
    status = 500  # if call_next raises, count it as a server error
    try:
        response = await call_next(request)
        status = response.status_code
        return response
    finally:
        # The matched route template is only known after routing, so read it
        # here, after call_next, never from the raw URL.
        route = request.scope.get("route")
        model = ROUTE_TO_MODEL.get(getattr(route, "path", None))
        if model:
            REQUESTS.labels(model, _status_class(status)).inc()
            LATENCY.labels(model).observe(time.perf_counter() - start)
            etype = _error_type(status)
            if etype:
                ERRORS.labels(model, etype).inc()