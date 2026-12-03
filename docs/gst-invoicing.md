# GST PDF Invoicing

> **Important:** The GST invoice format, tax breakdown, and default rates implemented here are technical foundations only and **must be reviewed by a qualified tax professional before production use**.

## Overview

For every completed order (`completed` or `delivered`), Truxify generates a PDF tax invoice containing:

- Unique sequential invoice number (default format `{PREFIX}-{FY}-{SEQ}`, e.g. `TRX-2026-27-000001`)
- Customer and driver/carrier details (including GSTIN where provided)
- Route (`pickup_address -> drop_address`) and goods description
- Freight taxable value, GST breakdown (`CGST` + `SGST` for intrastate, or `IGST` for interstate), and total amount

The generated PDF is stored in private object storage (`order_invoices.storage_path`) and served exclusively to the customer or driver of the order via `GET /api/orders/:orderId/invoice`.

## Configuration

| Environment Variable | Default | Description |
|---|---|---|
| `INVOICE_NUMBER_PREFIX` | `TRX` | Prefix substituted into `{PREFIX}` |
| `INVOICE_NUMBER_FORMAT` | `{PREFIX}-{FY}-{SEQ}` | Numbering template (`{PREFIX}`, `{FY}`, `{SEQ}`) |
| `INVOICE_CGST_RATE_BPS` | `250` | CGST rate in basis points (`250` = `2.50%`) |
| `INVOICE_SGST_RATE_BPS` | `250` | SGST rate in basis points (`250` = `2.50%`) |
| `INVOICE_IGST_RATE_BPS` | `500` | IGST rate in basis points (`500` = `5.00%`) |
| `INVOICE_TAX_INCLUSIVE` | `true` | Extracts GST from order total so `freight + tax == order total` |
| `INVOICE_STORAGE_BUCKET` | `driver-documents` | Private Supabase Storage bucket for invoice PDFs |
| `INVOICE_SIGNED_URL_TTL_SECONDS` | `300` | Expiry for signed download URLs |
