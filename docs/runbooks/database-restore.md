# Runbook: Database Restore

> **Severity:** `SEV-1` (service-impacting data recovery)  
> **Owner:** `Database & Infrastructure Operations`  
> **Last Updated:** `2026-12-02`  
> **Related Services:** `truxify-postgres` (`db`), `shard-north`, `shard-south`, `shard-east`, `shard-west`, `truxify-mongo` (`mongo`), `truxify-backup` (`backup`), `truxify-api` (`api`)  
> **Related Docs / Issues:** [infrastructure/backup/backup.sh](../../infrastructure/backup/backup.sh), [infrastructure/backup/test_backup.sh](../../infrastructure/backup/test_backup.sh), [docker-compose.yml](../../docker-compose.yml)

---

## Symptoms

- Accidental destructive migration, table drop, or unrecoverable data corruption in `truxify` (main PostgreSQL), one of the geographic shards (`truxify_north`, `truxify_south`, `truxify_east`, `truxify_west`), or MongoDB (`truxify_telemetry`).
- `GET /api/health/ready` fails database or shard readiness checks.

---

## Checks

1. **Verify which databases are affected and check container health:**
   ```bash
   docker compose ps
   docker compose exec -T db pg_isready -U postgres
   docker compose exec -T mongo mongosh --quiet \
     --username "${MONGO_ROOT_USER}" --password "${MONGO_ROOT_PASSWORD}" \
     --authenticationDatabase admin --eval "db.adminCommand('ping')"
   ```

2. **List available encrypted backups in S3:**
   ```bash
   aws s3 ls "s3://${AWS_S3_BUCKET}/truxify/" | sort | tail -n 10
   ```

3. **Run the static backup script check if validating backup tooling:**
   ```bash
   bash infrastructure/backup/test_backup.sh
   ```

---

## Commands

1. **Stop write-producing services (`api`, `n8n`, `backup`) before restoring:**
   ```bash
   docker compose stop api n8n backup
   ```

2. **Download and decrypt the target backup archive (`<BACKUP_ID>` e.g. `20261201T000000Z`):**
   ```bash
   mkdir -p /tmp/truxify-restore && chmod 0700 /tmp/truxify-restore
   aws s3 cp "s3://${AWS_S3_BUCKET}/truxify/<BACKUP_ID>.tar.gz.age" \
     "/tmp/truxify-restore/<BACKUP_ID>.tar.gz.age"

   # Decrypt with age (use aws kms decrypt if backup used .tar.gz.enc)
   age -d -i "${AGE_IDENTITY_FILE}" \
     -o "/tmp/truxify-restore/backup_<BACKUP_ID>.tar.gz" \
     "/tmp/truxify-restore/<BACKUP_ID>.tar.gz.age"

   tar -xzf "/tmp/truxify-restore/backup_<BACKUP_ID>.tar.gz" -C /tmp/truxify-restore
   ```

3. **Restore the main PostgreSQL database and geographic shards:**
   ```bash
   # Main database
   docker compose exec -T db psql -U postgres -d truxify \
     < "/tmp/truxify-restore/db_<BACKUP_ID>.sql"

   # Geographic shards (north, south, east, west)
   for SHARD in north south east west; do
     docker compose exec -T "shard-${SHARD}" psql -U postgres -d "truxify_${SHARD}" \
       < "/tmp/truxify-restore/shard_${SHARD}_<BACKUP_ID>.sql"
   done
   ```

4. **Restore MongoDB (`truxify_telemetry`):**
   ```bash
   docker compose exec -T mongo mongorestore \
     --uri="mongodb://${MONGO_ROOT_USER}:${MONGO_ROOT_PASSWORD}@localhost:27017/?authSource=admin" \
     --drop --archive < "/tmp/truxify-restore/mongo_<BACKUP_ID>.archive"
   ```

5. **Clean up decrypted artifacts and restart services:**
   ```bash
   rm -rf /tmp/truxify-restore
   docker compose start api n8n backup
   ```

---

## Verify Recovery

- [ ] `curl -fsS http://localhost:5000/api/health/ready` returns `200 OK`.
- [ ] Main DB and shard row counts match expected pre-incident baselines:
  ```bash
  docker compose exec -T db psql -U postgres -d truxify -c "SELECT COUNT(*) AS orders_count FROM orders;"
  ```
- [ ] Escrow reconciliation passes (`docker compose exec -T api node /app/scripts/reconcileEscrowAmounts.js`).
- [ ] Temporary decrypted files in `/tmp/truxify-restore` have been removed.

---

## Escalation Contacts

| Tier | Role / Channel | Contact | When to Escalate |
|---|---|---|---|
| **Primary (L1)** | On-Call Platform / Ops Engineer | `#truxify-ops` / On-call rotation | Standard non-production or single-shard restore |
| **Secondary (L2)** | Database & Infrastructure Lead | `@infra-lead` | Production restore, decryption key failure, or schema mismatch |
| **Security / Incident** | Security & Maintainers | `security@truxify.org` (see [SECURITY.md](../../SECURITY.md)) | Suspected data tampering, ransomware, or backup key compromise |
