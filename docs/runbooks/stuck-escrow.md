# Runbook: Stuck Escrow

> **Severity:** `SEV-1` (touches live funds and driver payouts)  
> **Owner:** `Payments & Blockchain Operations`  
> **Last Updated:** `2026-12-02`  
> **Related Services:** `truxify-api`, `truxify-postgres`, `truxify-n8n`, Polygon Escrow Contract  
> **Related Docs / Issues:** [backend/api/src/services/escrow.js](../../backend/api/src/services/escrow.js), [backend/api/src/routes/internalRoutes.js](../../backend/api/src/routes/internalRoutes.js), [scripts/reconcileEscrowAmounts.js](../../scripts/reconcileEscrowAmounts.js)

---

## Symptoms

- Order delivery is confirmed (OTP/geofence verified), but `orders.escrow_status` remains `'funded'` instead of transitioning to `'released'` or `'payment_released'`.
- Driver reports payout not received after trip completion.
- `truxify-api` logs show `EscrowService.escrowRelease` errors, smart contract reverts, or `Circuit breaker paused — refusing to release`.
- `GET /api/blockchain-monitoring/alerts/active` reports `BLOCKCHAIN_STATE_DIVERGENCE`, `SMART_CONTRACT_REVERT`, or `BALANCE_UPDATE_FAILED`.

---

## Checks

1. **Check API and blockchain monitoring health:**
   ```bash
   curl -fsS http://localhost:5000/api/health/ready
   curl -fsS http://localhost:5000/api/blockchain-monitoring/health
   ```

2. **Check escrow velocity and recent API logs for the affected order:**
   ```bash
   # Requires VALID_API_KEYS header for internal routes
   curl -fsS -H "x-api-key: ${INTERNAL_API_KEY}" http://localhost:5000/api/internal/escrow-velocity

   docker compose logs --tail=200 api | grep -iE "escrow|release|revert|paused"
   ```

3. **Inspect stuck `funded` orders in PostgreSQL:**
   ```bash
   docker compose exec -T db psql -U postgres -d truxify -c "
     SELECT id, order_display_id, status, escrow_status, escrow_released_at, updated_at
     FROM orders
     WHERE escrow_status = 'funded'
       AND status IN ('delivered', 'completed')
     ORDER BY updated_at ASC
     LIMIT 25;
   "
   ```

4. **Run the escrow reconciliation audit to verify on-chain vs. database amounts:**
   ```bash
   docker compose exec -T api node /app/scripts/reconcileEscrowAmounts.js
   ```

---

## Commands

1. **Verify the escrow circuit breaker is not paused:**
   - If the contract was intentionally paused (`isEscrowPaused()`), do **not** force a release until the underlying incident is cleared.
   - Check active blockchain alerts (requires admin/support JWT):
     ```bash
     curl -fsS -H "Authorization: Bearer ${ADMIN_JWT}" \
       http://localhost:5000/api/blockchain-monitoring/alerts/active
     ```

2. **Trigger idempotent escrow release for a confirmed delivered order:**
   - `/api/internal/escrow/release` is idempotent (`alreadyReleased: true` if already settled on-chain) and updates `orders.escrow_status = 'released'` and `escrow_released_at`:
     ```bash
     curl -fsS -X POST http://localhost:5000/api/internal/escrow/release \
       -H "Content-Type: application/json" \
       -H "x-api-key: ${INTERNAL_API_KEY}" \
       -d '{"bookingId": "<ORDER_ID_OR_DISPLAY_ID>"}'
     ```

3. **Emergency circuit breaker (only if runaway/anomalous releases are detected):**
   ```bash
   curl -fsS -X POST http://localhost:5000/api/internal/pause-escrow \
     -H "Content-Type: application/json" \
     -H "x-escrow-operator-key: ${ESCROW_OPERATOR_KEY}" \
     -d '{"paused": true, "reason": "Manual operator pause during stuck-escrow investigation"}'
   ```

---

## Verify Recovery

- [ ] `/api/internal/escrow/release` returns `{"success": true, ...}` with a valid `txHash` (or `alreadyReleased: true`).
- [ ] Database row reflects `escrow_status = 'released'` and non-null `escrow_released_at`:
  ```bash
  docker compose exec -T db psql -U postgres -d truxify -c "
    SELECT id, order_display_id, status, escrow_status, escrow_released_at
    FROM orders
    WHERE id = '<ORDER_ID>' OR order_display_id = '<ORDER_DISPLAY_ID>';
  "
  ```
- [ ] `node /app/scripts/reconcileEscrowAmounts.js` reports `Total underfunded orders found: 0`.
- [ ] No new `SMART_CONTRACT_REVERT` or `BLOCKCHAIN_STATE_DIVERGENCE` events appear in `/api/blockchain-monitoring/alerts/active`.

---

## Escalation Contacts

| Tier | Role / Channel | Contact | When to Escalate |
|---|---|---|---|
| **Primary (L1)** | On-Call Platform / Ops Engineer | `#truxify-ops` / On-call rotation | Single stuck order release or RPC timeout |
| **Secondary (L2)** | Blockchain & Payments Lead | `@blockchain-lead` | On-chain revert, underfunded escrow mismatch, or relayer key/gas exhaustion |
| **Security / Incident** | Security & Maintainers | `security@truxify.org` (see [SECURITY.md](../../SECURITY.md)) | Suspected smart contract exploit, unauthorized pause, or fund discrepancy |
