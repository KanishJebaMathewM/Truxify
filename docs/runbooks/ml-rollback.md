# Runbook: ML Rollback After Failed Retraining

> **Severity:** `SEV-2` (degraded matching, pricing, or ETA predictions)  
> **Owner:** `ML Engineering & Automation`  
> **Last Updated:** `2026-12-02`  
> **Related Services:** `truxify-ml-engine`, `truxify-api`, `truxify-n8n`, `truxify-postgres`  
> **Related Docs / Issues:** [backend/ml/app/main.py](../../backend/ml/app/main.py), [backend/ml/app/models/generation_rollback.py](../../backend/ml/app/models/generation_rollback.py), [scripts/retrain_eta_model.py](../../scripts/retrain_eta_model.py)

---

## Symptoms

- Weekly n8n ML retraining workflow fails or reports degraded validation metrics (e.g., `should_rollback: true` because `active_mae > previous_mae`).
- `scripts/retrain_eta_model.py` exits with code `1` (`Retraining failed; automation must treat this as a failure` or insufficient rows `< MIN_TRAINING_ROWS`).
- `truxify-ml-engine` returns `500` errors on `/predict/*` or `/models/{model_name}/status` shows an unexpected or regression-prone `active_version`.

---

## Checks

1. **Check ML engine health and list registered models:**
   ```bash
   curl -fsS http://localhost:8001/health
   curl -fsS http://localhost:8001/models
   ```

2. **Check active vs. previous generation status and metrics:**
   ```bash
   # Demand forecast model (includes should_rollback evaluation)
   curl -fsS http://localhost:8001/models/demand/status

   # Any versioned model (e.g. eta_prediction, price_prediction, demand_forecast)
   curl -fsS http://localhost:8001/models/<MODEL_NAME>/status
   ```

3. **Check training readiness and recent ML / n8n logs:**
   ```bash
   curl -fsS -H "x-api-key: ${INTERNAL_API_KEY}" \
     http://localhost:5000/api/internal/training-readiness

   docker compose logs --tail=150 ml-engine
   docker compose logs --tail=150 n8n | grep -iE "retrain|ml|rollback|error"
   ```

---

## Commands

1. **Confirm `rollback_available: true` from `/models/<MODEL_NAME>/status` before rolling back.**

2. **Roll back the affected model via the ML Engine API:**
   ```bash
   # Demand forecast dedicated rollback endpoint
   curl -fsS -X POST http://localhost:8001/train/demand/rollback

   # Generic generation rollback endpoint for any model_name
   curl -fsS -X POST http://localhost:8001/models/<MODEL_NAME>/rollback
   ```

3. **If the container is unhealthy or pointer files are corrupt, inspect generation pointers inside `truxify-ml-engine`:**
   ```bash
   docker compose exec -T ml-engine ls -la /app/app/models/
   docker compose exec -T ml-engine cat /app/app/models/<MODEL_NAME>_active.json
   docker compose exec -T ml-engine cat /app/app/models/<MODEL_NAME>_previous_active.json
   ```
   - Restart `ml-engine` if needed after restoring pointer/artifact consistency:
     ```bash
     docker compose restart ml-engine
     ```

---

## Verify Recovery

- [ ] `GET http://localhost:8001/health` returns `{"status": "healthy"}`.
- [ ] `GET http://localhost:8001/models/<MODEL_NAME>/status` shows `active_version` matches the prior known-good generation.
- [ ] Sample inference request (e.g., `POST http://localhost:8001/predict/demand`) returns `200 OK` with expected `predicted_demand`.
- [ ] `truxify-api` (`GET http://localhost:5000/api/health/ready`) shows no ML-engine connectivity or inference errors.

---

## Escalation Contacts

| Tier | Role / Channel | Contact | When to Escalate |
|---|---|---|---|
| **Primary (L1)** | On-Call Platform / Ops Engineer | `#truxify-ops` / On-call rotation | Standard rollback via `/models/{model_name}/rollback` |
| **Secondary (L2)** | ML Engineering Lead | `@ml-lead` | `rollback_available: false`, `RollbackRecoveryError`, or repeated retraining failures |
| **Security / Incident** | Security & Maintainers | `security@truxify.org` (see [SECURITY.md](../../SECURITY.md)) | Suspected training data poisoning or artifact tampering |
