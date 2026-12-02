-- ============================================================================
-- DPDPA Technical Foundations: Privacy Requests, Audit Logs & Telemetry Aggregates
-- ============================================================================

create table if not exists account_deletion_requests (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null,
  status             text not null default 'pending' check (status in ('pending', 'cancelled', 'completed')),
  reason             text,
  requested_at       timestamptz not null default now(),
  scheduled_purge_at timestamptz not null,
  cancelled_at       timestamptz,
  completed_at       timestamptz
);

create index if not exists idx_account_deletion_requests_user_status
  on account_deletion_requests (user_id, status);

create table if not exists privacy_audit_logs (
  id            uuid primary key default gen_random_uuid(),
  action        text not null check (action in ('data_export', 'deletion_requested', 'deletion_cancelled', 'deletion_completed')),
  subject_hash  text not null,
  record_counts jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now()
);

create index if not exists idx_privacy_audit_logs_created_at
  on privacy_audit_logs (created_at desc);

create table if not exists telemetry_daily_aggregates (
  id          uuid primary key default gen_random_uuid(),
  bucket_date date not null,
  booking_id  text not null,
  point_count integer not null,
  avg_speed   double precision,
  created_at  timestamptz not null default now(),
  unique (bucket_date, booking_id)
);

alter table account_deletion_requests enable row level security;
alter table privacy_audit_logs enable row level security;
alter table telemetry_daily_aggregates enable row level security;

drop policy if exists "Service role full access on account_deletion_requests" on account_deletion_requests;
create policy "Service role full access on account_deletion_requests"
  on account_deletion_requests for all to service_role using (true) with check (true);

drop policy if exists "Service role full access on privacy_audit_logs" on privacy_audit_logs;
create policy "Service role full access on privacy_audit_logs"
  on privacy_audit_logs for all to service_role using (true) with check (true);

drop policy if exists "Service role full access on telemetry_daily_aggregates" on telemetry_daily_aggregates;
create policy "Service role full access on telemetry_daily_aggregates"
  on telemetry_daily_aggregates for all to service_role using (true) with check (true);

revoke all on table account_deletion_requests from anon, authenticated;
revoke all on table privacy_audit_logs from anon, authenticated;
revoke all on table telemetry_daily_aggregates from anon, authenticated;
