-- ============================================================================
-- Customer Order Webhooks & Delivery Logs
-- ============================================================================

create table if not exists customer_webhooks (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null,
  url        text not null,
  secret     text not null,
  events     text[] not null default array['booked','picked_up','in_transit_milestone','delivered','cancelled','dispute_opened'],
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_customer_webhooks_user
  on customer_webhooks (user_id, created_at desc);

create table if not exists customer_webhook_deliveries (
  id              uuid primary key default gen_random_uuid(),
  webhook_id      uuid not null references customer_webhooks(id) on delete cascade,
  user_id         uuid not null,
  event_id        text not null,
  event_type      text not null,
  order_id        text not null,
  payload         jsonb not null,
  status          text not null default 'pending' check (status in ('pending', 'delivered', 'retrying', 'dead_letter')),
  attempt_count   integer not null default 0,
  max_attempts    integer not null default 5,
  next_attempt_at timestamptz,
  response_status integer,
  error_message   text,
  delivered_at    timestamptz,
  created_at      timestamptz not null default now()
);

create index if not exists idx_customer_webhook_deliveries_webhook
  on customer_webhook_deliveries (webhook_id, created_at desc);

create index if not exists idx_customer_webhook_deliveries_retry
  on customer_webhook_deliveries (status, next_attempt_at)
  where status in ('pending', 'retrying');

alter table customer_webhooks enable row level security;
alter table customer_webhook_deliveries enable row level security;

drop policy if exists "Users manage own customer_webhooks" on customer_webhooks;
create policy "Users manage own customer_webhooks"
  on customer_webhooks for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users view own customer_webhook_deliveries" on customer_webhook_deliveries;
create policy "Users view own customer_webhook_deliveries"
  on customer_webhook_deliveries for select
  using (auth.uid() = user_id);
