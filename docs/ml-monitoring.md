# ML Engine monitoring (Prometheus + Grafana)

The ML service exposes per-model request, latency and error metrics at `GET /metrics`
in Prometheus format. This guide shows how to turn that on and view it in Grafana.

## What is measured

All metrics are recorded by one HTTP middleware (`backend/ml/ml_metrics.py`).
Only routes in its `ROUTE_TO_MODEL` allow-list are measured.

| Metric | Type | Labels | Meaning |
|---|---|---|---|
| `ml_requests_total` | counter | `model`, `status_class` | Requests received (`1xx`..`5xx`, `other`) |
| `ml_request_latency_seconds` | histogram | `model` | End-to-end request latency, including time queued for an inference slot |
| `ml_errors_total` | counter | `model`, `error_type` | `client_error` (4xx), `server_error` (other 5xx), `unavailable` (503), `timeout` (504) |

`model` is one of: `demand_forecast`, `price_forecast`, `driver_profit`, `bilateral_matcher`,
`bin_packing`, `collaborative_filter`, `trust_scorer`, `deadhead_eliminator`,
`mid_trip_reoptimiser`, `eta_prediction`.

**Privacy and cardinality.** Labels come from fixed lists, never from request data. Order IDs,
user IDs, coordinates and raw URLs never appear in labels, and the number of series is bounded
(it cannot grow with traffic).

## 1. Enable the endpoint

`/metrics` is **off by default** and, when on, requires the same `X-API-Key` header as the other
ML routes.

```bash
METRICS_ENABLED=true
ML_API_KEY=<your key>
```

Check it:

```bash
curl -H "X-API-Key: $ML_API_KEY" http://localhost:8000/metrics | grep ml_requests_total
```

Without the key you get `401`; with `METRICS_ENABLED` unset you get `404`.
Do not expose `/metrics` to the public internet.

## 2. Start Prometheus and Grafana (Docker)

Run from the repository root:

```bash
# one-time: store the API key where Prometheus can read it (no trailing newline)
mkdir -p backend/ml/monitoring/prometheus/secrets
printf '%s' "$ML_API_KEY" > backend/ml/monitoring/prometheus/secrets/ml-api-key

docker compose \
  -f docker-compose.yml \
  -f backend/ml/monitoring/docker-compose.monitoring.yml \
  up --build
```

PowerShell equivalent for the key file:

```powershell
New-Item -ItemType Directory -Force backend\ml\monitoring\prometheus\secrets | Out-Null
Set-Content -NoNewline -Path backend\ml\monitoring\prometheus\secrets\ml-api-key -Value $env:ML_API_KEY
```

- Prometheus: <http://localhost:9090> (check **Status → Targets**: `truxify-ml-engine` should be `UP`)
- Grafana: <http://localhost:3000> (default login `admin` / `admin`, change it; set
  `GRAFANA_ADMIN_USER` / `GRAFANA_ADMIN_PASSWORD` to override)

The dashboard **Truxify ML Engine - Per-Model Metrics** is provisioned automatically in the
*Truxify* folder. Use the **Model** drop-down to filter.

The secret file is git-ignored. Prometheus must be version 2.55 or newer, because the API key is
sent with `http_headers`.

### Using your own Prometheus / Grafana

- Copy the `scrape_configs` job from `backend/ml/monitoring/prometheus/prometheus.yml`
  (adjust the target and the secret file path).
- In Grafana: **Dashboards → New → Import**, upload
  `backend/ml/monitoring/grafana/dashboards/ml-engine.json`.
  The dashboard expects a Prometheus data source with UID `prometheus` (the one provisioned by this repo).
  If yours has a different UID, replace `"uid": "prometheus"` in the JSON with it, or set that UID on your data source.

## 3. Useful queries

```promql
# requests per second, per model
sum by (model) (rate(ml_requests_total[5m]))

# p95 latency, per model
histogram_quantile(0.95, sum by (model, le) (rate(ml_request_latency_seconds_bucket[5m])))

# server error ratio (5xx), per model
sum by (model) (rate(ml_errors_total{error_type!="client_error"}[5m]))
  / sum by (model) (rate(ml_requests_total[5m]))
```

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| Target is `DOWN`, 401 | Secret file value differs from `ML_API_KEY`, or has a trailing newline |
| Target is `DOWN`, 404 | `METRICS_ENABLED` is not `true` in the ML container |
| Target is `DOWN`, 503 | `ML_API_KEY` is not set in the ML container |
| Target is `DOWN`, connection refused | Wrong target host/port in `prometheus.yml` |
| Panels say "No data" | No traffic yet, or Prometheus has not scraped yet (wait ~30 s) |
| A model never appears | Its route is missing from `ROUTE_TO_MODEL` in `ml_metrics.py` |

## Notes

- The service runs a single uvicorn worker. With several workers, `prometheus_client`
  needs its multiprocess mode.
- Only inference routes are counted. Admin routes (`/health`, `/models`, `/train/*`) are not.