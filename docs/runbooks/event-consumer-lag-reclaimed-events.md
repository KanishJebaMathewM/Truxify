# Runbook: Event Consumer Lag & Reclaimed Events

> **Severity:** `SEV-1` (risk of duplicate side effects or stalled order/payment projections)  
> **Owner:** `Event Streaming & Backend Platform`  
> **Last Updated:** `2026-12-02`  
> **Related Services:** `kafka`, `zookeeper`, `truxify-api`, `truxify-postgres`, `truxify-redis`  
> **Related Docs / Issues:** [Issue #14857 — Kafka consumer re-applies exactly-once side effects when an event is reclaimed after the 5-min stale window](https://github.com/KanishJebaMathewM/Truxify/issues/14857), [backend/kafka/consumers/order.consumer.js](../../backend/kafka/consumers/order.consumer.js), [backend/kafka/repositories/processedEvent.repository.js](../../backend/kafka/repositories/processedEvent.repository.js), [backend/kafka/README.md](../../backend/kafka/README.md)

---

## Symptoms

- Kafka consumer group lag climbs on `truxify.orders.v1` or `truxify.telemetry.v1` (or side-effect topics such as `payment.confirmed`, `escrow.released`).
- Logs in `OrderConsumer` / `ProcessedEventRepository` show:
  - `[ProcessedEventRepository] Lost Redis lock during heartbeat for kafka:claim:...`
  - `[OrderConsumer] Claim for event <eventId> on <topic> was superseded or expired before completion`
- Rows in `kafka_processed_events` stay in `status = 'processing'` longer than `DEFAULT_STALE_PROCESSING_MS` (`5 * 60 * 1000` = 5 minutes), allowing a second replica to reclaim the event and re-apply side effects (see [#14857](https://github.com/KanishJebaMathewM/Truxify/issues/14857)).
- `kafka_dead_letters` table grows with failed consumer messages.

---

## Checks

1. **Check Kafka consumer group lag (using the Kafka container):**
   ```bash
   docker compose -f backend/kafka/docker-compose.kafka.yml exec -T kafka \
     kafka-consumer-groups --bootstrap-server localhost:9092 --describe --all-groups
   ```

2. **Check `kafka_processed_events` for claims stuck in `'processing'` beyond the 5-minute stale window:**
   ```bash
   docker compose exec -T db psql -U postgres -d truxify -c "
     SELECT consumer_group, topic, event_id, order_id, status, started_at,
            NOW() - started_at AS age
     FROM kafka_processed_events
     WHERE status = 'processing'
       AND started_at < NOW() - INTERVAL '5 minutes'
     ORDER BY started_at ASC
     LIMIT 50;
   "
   ```

3. **Check active Redis claim locks (`kafka:claim:*`):**
   ```bash
   docker compose exec -T redis redis-cli -a "${REDIS_PASSWORD}" --scan --pattern "kafka:claim:*"
   ```

4. **Check dead-letter queue backlog (`kafka_dead_letters`):**
   ```bash
   docker compose exec -T db psql -U postgres -d truxify -c "
     SELECT id, topic, error, retry_count, created_at
     FROM kafka_dead_letters
     ORDER BY created_at DESC
     LIMIT 25;
   "
   ```

---

## Commands

1. **Stop or scale down the stalled consumer replica first to prevent concurrent re-claims:**
   ```bash
   # If running via Docker Compose or local process, stop the consumer before mutating claims
   docker compose stop api
   ```

2. **Audit any events that were reclaimed after 5 minutes for duplicate side effects:**
   - Cross-check `order_id` values from the stale `kafka_processed_events` query against `orders` and wallet/escrow ledger tables before marking events completed or replaying.
   - If the side effect was **already applied** by the original consumer before it lost its lock, mark the claim `'completed'` so it is not re-executed:
     ```bash
     docker compose exec -T db psql -U postgres -d truxify -c "
       UPDATE kafka_processed_events
       SET status = 'completed'
       WHERE topic = '<TOPIC>'
         AND event_id = '<EVENT_ID>'
         AND consumer_group = '<CONSUMER_GROUP>'
         AND status = 'processing';
     "
     ```
   - If the side effect **did not** complete and is safe to retry, mark it `'failed'` (or delete the stale `kafka:claim:*` Redis key if orphaned):
     ```bash
     docker compose exec -T redis redis-cli -a "${REDIS_PASSWORD}" \
       DEL "kafka:claim:<CONSUMER_GROUP>:<TOPIC>:<EVENT_ID>"
     ```

3. **Restart the API / Kafka consumer and replay dead letters (if any):**
   ```bash
   docker compose start api
   node -e "import('./backend/kafka/consumers/order.consumer.js').then(m => m.replayDeadLetters())"
   ```

---

## Verify Recovery

- [ ] `kafka-consumer-groups --describe --all-groups` shows `LAG = 0` (or steadily draining to `0`) across all partitions.
- [ ] Zero rows in `kafka_processed_events` remain in `status = 'processing'` with `started_at < NOW() - INTERVAL '5 minutes'`.
- [ ] `GET /api/health/full` returns `200 OK` with Kafka health check passing.
- [ ] No duplicate wallet credits or escrow releases exist for affected `order_id`s.

---

## Escalation Contacts

| Tier | Role / Channel | Contact | When to Escalate |
|---|---|---|---|
| **Primary (L1)** | On-Call Platform / Ops Engineer | `#truxify-ops` / On-call rotation | Transient consumer lag or single DLQ replay |
| **Secondary (L2)** | Backend Streaming & Concurrency Lead | `@backend-lead` | Reclaimed events caused duplicate financial side effects (#14857) |
| **Security / Incident** | Security & Maintainers | `security@truxify.org` (see [SECURITY.md](../../SECURITY.md)) | Widespread ledger corruption or unrecoverable broker state |
