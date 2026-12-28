import { supabaseAdmin } from '../config/db.js';
import { getInvoiceConfig } from '../config/invoice.js';

export class InvoiceError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

export function getIndianFinancialYear(date = new Date()) {
  const d = new Date(date);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1; // 1..12
  const startYear = month >= 4 ? year : year - 1;
  const endShort = String((startYear + 1) % 100).padStart(2, '0');
  return `${startYear}-${endShort}`;
}

export function formatInvoiceNumber(sequenceNumber, date = new Date(), config = getInvoiceConfig()) {
  const fy = getIndianFinancialYear(date);
  const seq = String(sequenceNumber).padStart(6, '0');
  return config.invoiceFormat
    .replaceAll('{PREFIX}', config.invoicePrefix)
    .replaceAll('{FY}', fy)
    .replaceAll('{SEQ}', seq);
}

/**
 * Computes exact integer-paisa GST breakdown so
 * `freightPaisa + cgstPaisa + sgstPaisa + igstPaisa === totalPaisa`
 * with zero floating-point rounding drift.
 */
export function calculateGstBreakdown({
  orderAmountInr,
  isInterstate = false,
  config = getInvoiceConfig(),
}) {
  const totalInputPaisa = Math.round(Number(orderAmountInr) * 100);
  if (!Number.isFinite(totalInputPaisa) || totalInputPaisa <= 0) {
    throw new InvoiceError(400, 'Order amount must be positive to generate an invoice');
  }

  const totalRateBps = isInterstate
    ? config.igstRateBps
    : config.cgstRateBps + config.sgstRateBps;

  if (config.taxInclusive) {
    const freightPaisa = Math.round((totalInputPaisa * 10000) / (10000 + totalRateBps));
    const totalTaxPaisa = totalInputPaisa - freightPaisa;

    let cgstPaisa = 0;
    let sgstPaisa = 0;
    let igstPaisa = 0;

    if (isInterstate) {
      igstPaisa = totalTaxPaisa;
    } else if (config.cgstRateBps + config.sgstRateBps > 0) {
      cgstPaisa = Math.round((totalTaxPaisa * config.cgstRateBps) / (config.cgstRateBps + config.sgstRateBps));
      sgstPaisa = totalTaxPaisa - cgstPaisa;
    }

    return {
      freightPaisa,
      cgstPaisa,
      sgstPaisa,
      igstPaisa,
      totalPaisa: totalInputPaisa,
    };
  }

  const freightPaisa = totalInputPaisa;
  const igstPaisa = isInterstate ? Math.round((freightPaisa * config.igstRateBps) / 10000) : 0;
  const cgstPaisa = isInterstate ? 0 : Math.round((freightPaisa * config.cgstRateBps) / 10000);
  const sgstPaisa = isInterstate ? 0 : Math.round((freightPaisa * config.sgstRateBps) / 10000);

  return {
    freightPaisa,
    cgstPaisa,
    sgstPaisa,
    igstPaisa,
    totalPaisa: freightPaisa + cgstPaisa + sgstPaisa + igstPaisa,
  };
}

function formatInrFromPaisa(paisa) {
  return `INR ${(paisa / 100).toFixed(2)}`;
}

function escapePdfText(text) {
  return String(text ?? '')
    .replaceAll('\\', '\\\\')
    .replaceAll('(', '\\(')
    .replaceAll(')', '\\)');
}

/**
 * Builds a valid, self-contained PDF 1.4 document buffer for the GST invoice.
 */
export function buildGstInvoicePdfBuffer(invoice) {
  const lines = [
    `TRUXIFY TAX INVOICE (${invoice.invoiceNumber})`,
    `Issued At: ${invoice.issuedAt}`,
    `Order ID: ${invoice.orderDisplayId || invoice.orderId}`,
    `Customer: ${invoice.customerName}${invoice.customerGstin ? ` | GSTIN: ${invoice.customerGstin}` : ''}`,
    `Driver / Carrier: ${invoice.driverName}${invoice.driverGstin ? ` | GSTIN: ${invoice.driverGstin}` : ''}`,
    `Route: ${invoice.pickupAddress} -> ${invoice.dropAddress}`,
    `Goods: ${invoice.goodsDescription}`,
    `Freight Taxable Value: ${formatInrFromPaisa(invoice.freightPaisa)}`,
    ...(invoice.igstPaisa > 0
      ? [`IGST: ${formatInrFromPaisa(invoice.igstPaisa)}`]
      : [
          `CGST: ${formatInrFromPaisa(invoice.cgstPaisa)}`,
          `SGST: ${formatInrFromPaisa(invoice.sgstPaisa)}`,
        ]),
    `Total Amount: ${formatInrFromPaisa(invoice.totalPaisa)}`,
    'Note: Invoice format must be reviewed by a tax professional before production use.',
  ];

  const textOps = ['BT', '/F1 11 Tf', '50 760 Td', '16 TL'];
  lines.forEach((line, idx) => {
    if (idx === 0) {
      textOps.push(`(${escapePdfText(line)}) Tj`);
    } else {
      textOps.push(`T* (${escapePdfText(line)}) Tj`);
    }
  });
  textOps.push('ET');
  const streamContent = textOps.join('\n');

  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(streamContent, 'utf8')} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }

  const xrefStart = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;

  return Buffer.from(pdf, 'utf8');
}

function createDefaultDeps() {
  return {
    async getOrderWithParties(orderId) {
      if (!supabaseAdmin) return null;
      const { data: order, error } = await supabaseAdmin
        .from('orders')
        .select('*')
        .or(`id.eq.${orderId},order_display_id.eq.${orderId}`)
        .maybeSingle();
      if (error) throw error;
      if (!order) return null;

      const { data: profiles } = await supabaseAdmin
        .from('profiles')
        .select('id, full_name, gstin')
        .in('id', [order.customer_id, order.driver_id].filter(Boolean));

      const byId = new Map((profiles || []).map((p) => [p.id, p]));
      return {
        ...order,
        customer_name: byId.get(order.customer_id)?.full_name || 'Customer',
        customer_gstin: byId.get(order.customer_id)?.gstin || order.customer_gstin || null,
        driver_name: byId.get(order.driver_id)?.full_name || 'Driver',
        driver_gstin: byId.get(order.driver_id)?.gstin || order.driver_gstin || null,
      };
    },
    async findInvoiceByOrderId(orderId) {
      if (!supabaseAdmin) return null;
      const { data, error } = await supabaseAdmin
        .from('order_invoices')
        .select('*')
        .eq('order_id', orderId)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    async nextSequence() {
      if (!supabaseAdmin) return Date.now() % 1000000;
      const { data, error } = await supabaseAdmin.rpc('nextval', {
        seq_name: 'order_invoice_seq',
      });
      if (!error && data != null) return Number(data);
      return Date.now() % 1000000;
    },
    async insertInvoice(row) {
      if (!supabaseAdmin) return row;
      const { data, error } = await supabaseAdmin
        .from('order_invoices')
        .insert(row)
        .select('*')
        .single();
      if (error) throw error;
      return data;
    },
    async uploadPdf(bucket, storagePath, pdfBuffer) {
      if (!supabaseAdmin) return;
      const { error } = await supabaseAdmin.storage
        .from(bucket)
        .upload(storagePath, pdfBuffer, {
          contentType: 'application/pdf',
          upsert: true,
        });
      if (error) throw error;
    },
    async createSignedDownloadUrl(bucket, storagePath, ttlSeconds) {
      if (!supabaseAdmin) return null;
      const { data, error } = await supabaseAdmin.storage
        .from(bucket)
        .createSignedUrl(storagePath, ttlSeconds);
      if (error) throw error;
      return data?.signedUrl || null;
    },
  };
}

export async function getOrCreateOrderInvoice({
  orderId,
  userId,
  deps = createDefaultDeps(),
  config = getInvoiceConfig(),
  now = new Date(),
}) {
  const order = await deps.getOrderWithParties(orderId);
  if (!order) {
    throw new InvoiceError(404, 'Order not found');
  }

  const uid = String(userId);
  if (String(order.customer_id) !== uid && String(order.driver_id) !== uid) {
    throw new InvoiceError(403, 'Only the customer and driver of the order can access this invoice');
  }

  const normalizedStatus = String(order.status || '').toLowerCase();
  if (!['completed', 'delivered'].includes(normalizedStatus)) {
    throw new InvoiceError(400, 'Invoice is only available for completed orders');
  }

  let existing = await deps.findInvoiceByOrderId(order.id);
  let pdfBuffer = null;

  if (!existing) {
    const seq = await deps.nextSequence();
    const invoiceNumber = formatInvoiceNumber(seq, now, config);
    const issuedAt = now.toISOString();
    const breakdown = calculateGstBreakdown({
      orderAmountInr: order.final_price ?? order.price ?? order.amount_inr ?? 0,
      isInterstate: Boolean(order.is_interstate),
      config,
    });

    const storagePath = `invoices/${order.id}/${invoiceNumber}.pdf`;
    pdfBuffer = buildGstInvoicePdfBuffer({
      invoiceNumber,
      issuedAt,
      orderId: order.id,
      orderDisplayId: order.order_display_id,
      customerName: order.customer_name || 'Customer',
      customerGstin: order.customer_gstin || null,
      driverName: order.driver_name || 'Driver',
      driverGstin: order.driver_gstin || null,
      pickupAddress: order.pickup_address || 'Origin',
      dropAddress: order.drop_address || 'Destination',
      goodsDescription: order.goods_type || order.goods_description || 'Freight',
      ...breakdown,
    });

    await deps.uploadPdf(config.storageBucket, storagePath, pdfBuffer);

    existing = await deps.insertInvoice({
      order_id: order.id,
      invoice_number: invoiceNumber,
      customer_id: order.customer_id,
      driver_id: order.driver_id,
      customer_gstin: order.customer_gstin || null,
      driver_gstin: order.driver_gstin || null,
      freight_amount_paisa: breakdown.freightPaisa,
      cgst_paisa: breakdown.cgstPaisa,
      sgst_paisa: breakdown.sgstPaisa,
      igst_paisa: breakdown.igstPaisa,
      total_amount_paisa: breakdown.totalPaisa,
      storage_path: storagePath,
      issued_at: issuedAt,
    });
  }

  const downloadUrl = await deps.createSignedDownloadUrl(
    config.storageBucket,
    existing.storage_path,
    config.signedUrlTtlSeconds,
  );

  return {
    invoice: existing,
    downloadUrl,
    pdfBuffer,
  };
}
