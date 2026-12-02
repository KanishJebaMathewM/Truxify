# Runbook: Frozen Dispute Past 24 Hours

> **Severity:** `SEV-1` (escrowed funds locked past SLA; customer and driver blocked)  
> **Owner:** `Dispute & Arbitration Operations`  
> **Last Updated:** `2026-12-02`  
> **Related Services:** `truxify-api`, `truxify-postgres`, `truxify-mongo`, `truxify-n8n`  
> **Related Docs / Issues:** [backend/api/src/routes/internalRoutes.js](../../backend/api/src/routes/internalRoutes.js), [backend/api/src/services/escrow.js](../../backend/api/src/services/escrow.js), [README.md](../../README.md)

---

## Symptoms

- An order remains in `status = 'disputed'` and `escrow_status = 'disputed'` for more than 24 hours without escalation or arbitration settlement.
- Automated n8n dispute resolution workflow failed to escalate after the 24-hour SLA window.
- `GET /api/blockchain-monitoring/events` shows `BOOKING_DISPUTED` without a corresponding `DISPUTE_RESOLVED` event.
- Customer or driver support ticket reports funds frozen with no resolution update.

---

## Checks

1. **Check API, n8n, and MongoDB health (needed for GPS/OTP evidence):**
   ```bash
   curl -fsS http://localhost:5000/api/health/ready
   curl -fsS http://localhost:5678/healthz
   ```

2. **Find all disputes frozen past 24 hours in PostgreSQL:**
   ```bash
   docker compose exec -T db psql -U postgres -d truxify -c "
     SELECT id, order_display_id, status, escrow_status, updated_at,
            NOW() - updated_at AS frozen_duration
     FROM orders
     WHERE (status = 'disputed' OR escrow_status = 'disputed')
       AND updated_at < NOW() - INTERVAL '24 hours'
     ORDER BY updated_at ASC;
   "
   ```

3. **Fetch the dispute evidence package (order, parties, GPS trail, OTP logs, geofence validation):**
   ```bash
   curl -fsS -H "x-api-key: ${INTERNAL_API_KEY}" \
     http://localhost:5000/api/internal/dispute-evidence/<ORDER_ID_OR_DISPLAY_ID>
   ```

4. **Inspect `truxify-n8n` logs for failed dispute workflow executions:**
   ```bash
   docker compose logs --tail=200 n8n | grep -iE "dispute|escrow|error|fail"
   ```

---

## Commands

1. **Confirm arbitration decision with Operations/Support before moving funds:**
   - Review the JSON output from `/api/internal/dispute-evidence/<ORDER_ID_OR_DISPLAY_ID>` (GPS trail in MongoDB, OTP verification logs, geofence status).
   - Determine whether the resolution is:
     - **Full release to driver** (delivery confirmed)
     - **Timeout / full refund to customer** (`submitEscrowResolveDisputeTimeout` in `escrow.js`)
     - **Split settlement** (`submitEscrowResolveDispute(orderDisplayId, driverAmountWei)` in `escrow.js`)

2. **If resolved in favor of full release to driver:**
   ```bash
   curl -fsS -X POST http://localhost:5000/api/internal/escrow/release \
     -H "Content-Type: application/json" \
     -H "x-api-key: ${INTERNAL_API_KEY}" \
     -d '{"bookingId": "<ORDER_ID_OR_DISPLAY_ID>"}'
   ```

3. **If resolved via timeout refund (`resolveDisputeTimeout`) or split arbitration (`resolveDispute`):**
   - Run the relayer resolution helper inside `truxify-api` with the approved `driverAmountWei` (or timeout refund):
     ```bash
     # Full customer refund via dispute timeout
     docker compose exec -T api node -e "
       import('./backend/api/src/services/escrow.js').then(async ({ submitEscrowResolveDisputeTimeout }) => {
         const res = await submitEscrowResolveDisputeTimeout('<ORDER_DISPLAY_ID>');
         console.log(res);
         if (res.waitForConfirmation) await res.waitForConfirmation();
         process.exit(0);
       });
     "
     ```
     ```bash
     # Split settlement with explicit driverAmountWei
     docker compose exec -T api node -e "
       import('./backend/api/src/services/escrow.js').then(async ({ submitEscrowResolveDispute }) => {
         const res = await submitEscrowResolveDispute('<ORDER_DISPLAY_ID>', '<DRIVER_AMOUNT_WEI>');
         console.log(res);
         if (res.waitForConfirmation) await res.waitForConfirmation();
         process.exit(0);
       });
     "
     ```

4. **Update order status in PostgreSQL if on-chain settlement succeeded but DB sync lagged:**
   ```bash
   docker compose exec -T db psql -U postgres -d truxify -c "
     UPDATE orders
     SET escrow_status = 'released',
         status = 'completed',
         escrow_released_at = NOW(),
         updated_at = NOW()
     WHERE (id = '<ORDER_ID>' OR order_display_id = '<ORDER_DISPLAY_ID>')
       AND escrow_status = 'disputed';
   "
   ```

---

## Verify Recovery

- [ ] No orders remain in `escrow_status = 'disputed'` with `updated_at < NOW() - INTERVAL '24 hours'`.
- [ ] On-chain transaction receipt is confirmed (`status = 1`) and `DISPUTE_RESOLVED` appears in `/api/blockchain-monitoring/events`.
- [ ] `truxify-n8n` health check (`http://localhost:5678/healthz`) passes and the dispute workflow is active.
- [ ] Both customer and driver records reflect the final settlement state.

---

## Escalation Contacts

| Tier | Role / Channel | Contact | When to Escalate |
|---|---|---|---|
| **Primary (L1)** | On-Call Platform / Support Engineer | `#truxify-ops` / `#truxify-disputes` | Dispute > 24h needing evidence pull and workflow retry |
| **Secondary (L2)** | Arbitration & Blockchain Lead | `@arbitration-lead` / `@blockchain-lead` | Ambiguous GPS/OTP evidence, split-settlement calculation, or contract revert |
| **Security / Incident** | Security & Maintainers | `security@truxify.org` (see [SECURITY.md](../../SECURITY.md)) | Suspected evidence tampering or unauthorized dispute resolution |
