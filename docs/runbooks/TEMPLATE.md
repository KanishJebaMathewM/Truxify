# Runbook: <Short Descriptive Title>

> **Severity:** `SEV-1` | `SEV-2` | `SEV-3`  
> **Owner:** `<Team / Role>`  
> **Last Updated:** `YYYY-MM-DD`  
> **Related Services:** `<e.g., truxify-api, truxify-postgres, truxify-ml-engine>`  
> **Related Docs / Issues:** `<Links to ADRs, architecture docs, or GitHub issues>`

---

## Symptoms

Describe the observable signals that indicate this failure scenario is occurring:

- Alert names, log messages, or HTTP error codes
- Database/on-chain/queue states observed by operators
- Customer or driver impact (e.g., delayed payout, frozen order, degraded ETA)

---

## Checks

Read-only diagnostic steps to confirm the root cause and blast radius before taking action.

1. **Check service health:**
   ```bash
   # Example health check against the local Docker stack
   curl -fsS http://localhost:5000/api/health/ready
   ```

2. **Inspect logs / state:**
   ```bash
   docker compose logs --tail=100 <service>
   ```

3. **Query database / queue / on-chain state:**
   ```bash
   # Include read-only SQL, Redis, Kafka, or script checks
   ```

---

## Commands

Step-by-step remediation commands. Note any preconditions, required environment variables, or safety guards (such as circuit breakers or maintenance mode) before mutating state.

1. **Precondition / Safety Guard:**
   - Verify no active deployment or competing job is mutating the same resource.

2. **Execute Remediation:**
   ```bash
   # Exact commands tested against the local Docker stack
   ```

3. **Fallback / Manual Intervention (if automated step fails):**
   ```bash
   # Secondary recovery path
   ```

---

## Verify Recovery

Concrete checks that confirm the system has returned to a healthy steady state:

- [ ] Service health endpoints return `200 OK`
- [ ] Affected records/events/models are in their expected terminal or healthy state
- [ ] No new errors or alerts appear in logs over a 5–10 minute observation window
- [ ] Post-incident audit or reconciliation script passes cleanly

---

## Escalation Contacts

| Tier | Role / Channel | Contact | When to Escalate |
|---|---|---|---|
| **Primary (L1)** | On-Call Platform / Ops Engineer | `#truxify-ops` / On-call rotation | Initial triage and standard runbook execution |
| **Secondary (L2)** | Domain Lead (`<Backend / Blockchain / ML / Data>`) | `<@domain-lead>` | Commands fail, state diverges, or blast radius > threshold |
| **Security / Incident** | Security & Maintainers | `security@truxify.org` (see [SECURITY.md](../../SECURITY.md)) | Suspected exploit, key compromise, or unrecoverable data loss |
