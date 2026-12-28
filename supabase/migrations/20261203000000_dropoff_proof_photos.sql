-- ============================================================================
-- Drop-Off Proof Photos (Hash-Verified, Party-Scoped)
-- ============================================================================

create table if not exists order_dropoff_photos (
  id                   uuid primary key default gen_random_uuid(),
  order_id             uuid not null,
  driver_id            uuid not null,
  storage_path         text not null,
  sha256_hash          text not null,
  byte_size            integer not null check (byte_size > 0),
  mime_type            text not null,
  captured_at          timestamptz not null,
  captured_lat         double precision not null,
  captured_lng         double precision not null,
  onchain_receipt_hash text,
  created_at           timestamptz not null default now()
);

create index if not exists idx_order_dropoff_photos_order
  on order_dropoff_photos (order_id, created_at asc);

alter table orders add column if not exists dropoff_photo_hashes text[] default '{}';

alter table order_dropoff_photos enable row level security;

drop policy if exists "Order parties can view dropoff photos" on order_dropoff_photos;
create policy "Order parties can view dropoff photos"
  on order_dropoff_photos for select
  using (
    exists (
      select 1 from orders o
      where o.id = order_dropoff_photos.order_id
        and (o.customer_id = auth.uid() or o.driver_id = auth.uid())
    )
  );

drop policy if exists "Service role full access on order_dropoff_photos" on order_dropoff_photos;
create policy "Service role full access on order_dropoff_photos"
  on order_dropoff_photos for all to service_role using (true) with check (true);
