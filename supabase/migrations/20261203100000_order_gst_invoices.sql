-- ============================================================================
-- GST PDF Invoices for Completed Orders
-- ============================================================================

create sequence if not exists order_invoice_seq start 1;

create table if not exists order_invoices (
  id                   uuid primary key default gen_random_uuid(),
  order_id             uuid not null unique,
  invoice_number       text not null unique,
  customer_id          uuid not null,
  driver_id            uuid not null,
  customer_gstin       text,
  driver_gstin         text,
  freight_amount_paisa bigint not null,
  cgst_paisa           bigint not null default 0,
  sgst_paisa           bigint not null default 0,
  igst_paisa           bigint not null default 0,
  total_amount_paisa   bigint not null,
  storage_path         text not null,
  issued_at            timestamptz not null default now()
);

create index if not exists idx_order_invoices_order
  on order_invoices (order_id);

alter table order_invoices enable row level security;

drop policy if exists "Order parties can view own invoices" on order_invoices;
create policy "Order parties can view own invoices"
  on order_invoices for select
  using (auth.uid() = customer_id or auth.uid() = driver_id);

drop policy if exists "Service role full access on order_invoices" on order_invoices;
create policy "Service role full access on order_invoices"
  on order_invoices for all to service_role using (true) with check (true);
