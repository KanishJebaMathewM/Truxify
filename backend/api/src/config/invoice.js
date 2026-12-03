/**
 * Configurable GST Invoice & Numbering Settings.
 *
 * NOTE: Default tax rates and invoice formatting are technical foundations
 * and must be reviewed by a qualified tax professional before production use.
 */

function parseBoundedInt(envName, fallback, min = 0, max = 10000) {
  const raw = Number(process.env[envName]);
  if (!Number.isFinite(raw) || raw < min) return fallback;
  return Math.min(Math.floor(raw), max);
}

export function getInvoiceConfig() {
  return {
    invoicePrefix: (process.env.INVOICE_NUMBER_PREFIX || 'TRX').trim(),
    invoiceFormat: process.env.INVOICE_NUMBER_FORMAT || '{PREFIX}-{FY}-{SEQ}',
    cgstRateBps: parseBoundedInt('INVOICE_CGST_RATE_BPS', 250, 0, 5000), // 2.50%
    sgstRateBps: parseBoundedInt('INVOICE_SGST_RATE_BPS', 250, 0, 5000), // 2.50%
    igstRateBps: parseBoundedInt('INVOICE_IGST_RATE_BPS', 500, 0, 5000), // 5.00%
    taxInclusive: process.env.INVOICE_TAX_INCLUSIVE !== 'false',
    storageBucket: process.env.INVOICE_STORAGE_BUCKET || 'driver-documents',
    signedUrlTtlSeconds: parseBoundedInt('INVOICE_SIGNED_URL_TTL_SECONDS', 300, 60, 3600),
  };
}
