-- ============================================================================
-- Saved Addresses (contact + landmark) & Shipment Templates
-- ============================================================================

create table if not exists saved_addresses (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null,
  label          text not null,
  address_line   text not null,
  city           text not null,
  state          text not null,
  pincode        text not null,
  contact_name   text,
  contact_phone  text,
  landmark_notes text,
  latitude       double precision,
  longitude      double precision,
  is_default     boolean not null default false,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

alter table saved_addresses add column if not exists contact_name text;
alter table saved_addresses add column if not exists contact_phone text;
alter table saved_addresses add column if not exists landmark_notes text;
alter table saved_addresses add column if not exists updated_at timestamptz not null default now();

create index if not exists idx_saved_addresses_user
  on saved_addresses (user_id, is_default desc, created_at asc);

create table if not exists shipment_templates (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null,
  name           text not null,
  goods_type     text not null,
  weight_kg      double precision not null check (weight_kg > 0),
  length_cm      double precision not null check (length_cm > 0),
  width_cm       double precision not null check (width_cm > 0),
  height_cm      double precision not null check (height_cm > 0),
  pickup_address text not null,
  drop_address   text not null,
  pickup_lat     double precision,
  pickup_lng     double precision,
  drop_lat       double precision,
  drop_lng       double precision,
  stacked        boolean not null default true,
  fragile        boolean not null default false,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create index if not exists idx_shipment_templates_user
  on shipment_templates (user_id, created_at desc);

alter table saved_addresses enable row level security;
alter table shipment_templates enable row level security;

drop policy if exists "Users manage own saved_addresses" on saved_addresses;
create policy "Users manage own saved_addresses"
  on saved_addresses for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users manage own shipment_templates" on shipment_templates;
create policy "Users manage own shipment_templates"
  on shipment_templates for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
