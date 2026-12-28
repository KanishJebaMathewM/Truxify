import test from 'node:test';
import assert from 'node:assert/strict';

import {
  InvoiceError,
  getIndianFinancialYear,
  formatInvoiceNumber,
  calculateGstBreakdown,
  buildGstInvoicePdfBuffer,
  getOrCreateOrderInvoice,
} from '../../src/services/invoiceService.js';

test('formatInvoiceNumber follows configured prefix, Indian FY, and zero-padded sequence', () => {
  assert.equal(getIndianFinancialYear(new Date('2026-04-01T00:00:00Z')), '2026-27');
  assert.equal(getIndianFinancialYear(new Date('2026-03-31T23:59:59Z')), '2025-26');

  const config = {
    invoicePrefix: 'TRX',
    invoiceFormat: '{PREFIX}-{FY}-{SEQ}',
  };

  const n1 = formatInvoiceNumber(1, new Date('2026-12-03T00:00:00Z'), config);
  const n2 = formatInvoiceNumber(42, new Date('2026-12-03T00:00:00Z'), config);

  assert.equal(n1, 'TRX-2026-27-000001');
  assert.equal(n2, 'TRX-2026-27-000042');
  assert.notEqual(n1, n2);
});

test('calculateGstBreakdown matches order totals exactly with integer-paisa rounding', () => {
  const inclusiveConfig = {
    cgstRateBps: 250,
    sgstRateBps: 250,
    igstRateBps: 500,
    taxInclusive: true,
  };

  // Test multiple odd/fractional amounts to verify zero rounding drift
  for (const amountInr of [100, 100.01, 333.33, 999.99, 12345.67, 1.01]) {
    const intra = calculateGstBreakdown({
      orderAmountInr: amountInr,
      isInterstate: false,
      config: inclusiveConfig,
    });
    assert.equal(
      intra.freightPaisa + intra.cgstPaisa + intra.sgstPaisa + intra.igstPaisa,
      Math.round(amountInr * 100),
    );
    assert.equal(intra.igstPaisa, 0);

    const inter = calculateGstBreakdown({
      orderAmountInr: amountInr,
      isInterstate: true,
      config: inclusiveConfig,
    });
    assert.equal(
      inter.freightPaisa + inter.cgstPaisa + inter.sgstPaisa + inter.igstPaisa,
      Math.round(amountInr * 100),
    );
    assert.equal(inter.cgstPaisa, 0);
    assert.equal(inter.sgstPaisa, 0);
  }

  const exclusiveConfig = {
    cgstRateBps: 250,
    sgstRateBps: 250,
    igstRateBps: 500,
    taxInclusive: false,
  };
  const ex = calculateGstBreakdown({
    orderAmountInr: 1000.01,
    isInterstate: false,
    config: exclusiveConfig,
  });
  assert.equal(ex.freightPaisa + ex.cgstPaisa + ex.sgstPaisa, ex.totalPaisa);
});

test('only customer and driver can download invoice, and PDF contains all required fields', async () => {
  const uploaded = new Map();
  const invoices = new Map();
  let seq = 0;

  const deps = {
    async getOrderWithParties(orderId) {
      if (orderId !== 'ord-100') return null;
      return {
        id: 'ord-100',
        order_display_id: 'ORD-100',
        customer_id: 'cust-1',
        driver_id: 'drv-1',
        customer_name: 'Acme Textiles Pvt Ltd',
        customer_gstin: '27AAACR5055K1Z5',
        driver_name: 'Suresh Transport',
        driver_gstin: '27BBBBB1234B1Z2',
        pickup_address: 'Bhiwandi Hub',
        drop_address: 'Chakan Phase 2',
        goods_type: 'Textiles',
        final_price: 10500.33,
        is_interstate: false,
        status: 'completed',
      };
    },
    async findInvoiceByOrderId(orderId) {
      return invoices.get(orderId) || null;
    },
    async nextSequence() {
      return ++seq;
    },
    async insertInvoice(row) {
      invoices.set(row.order_id, row);
      return row;
    },
    async uploadPdf(_bucket, storagePath, pdfBuffer) {
      uploaded.set(storagePath, pdfBuffer);
    },
    async createSignedDownloadUrl(_bucket, storagePath) {
      return `https://storage.example.com/${storagePath}?token=signed`;
    },
  };

  // Outsider is rejected with 403
  await assert.rejects(
    () => getOrCreateOrderInvoice({ orderId: 'ord-100', userId: 'outsider-1', deps }),
    (err) => err instanceof InvoiceError && err.statusCode === 403,
  );

  // Customer generates and downloads invoice
  const resCust = await getOrCreateOrderInvoice({
    orderId: 'ord-100',
    userId: 'cust-1',
    deps,
    now: new Date('2026-12-03T10:00:00Z'),
  });
  assert.equal(resCust.invoice.invoice_number, 'TRX-2026-27-000001');
  assert.equal(resCust.invoice.total_amount_paisa, 1050033);
  assert.ok(resCust.downloadUrl.includes('TRX-2026-27-000001.pdf'));

  const pdfBytes = uploaded.get(resCust.invoice.storage_path);
  const pdfText = pdfBytes.toString('utf8');
  assert.ok(pdfText.startsWith('%PDF-1.4'));
  assert.ok(pdfText.trimEnd().endsWith('%%EOF'));
  assert.ok(pdfText.includes('27AAACR5055K1Z5'));
  assert.ok(pdfText.includes('Bhiwandi Hub -> Chakan Phase 2'));
  assert.ok(pdfText.includes('reviewed by a tax professional'));

  // Driver can also access the same existing invoice (no duplicate invoice created)
  const resDrv = await getOrCreateOrderInvoice({
    orderId: 'ord-100',
    userId: 'drv-1',
    deps,
  });
  assert.equal(resDrv.invoice.invoice_number, 'TRX-2026-27-000001');
  assert.equal(seq, 1);

  const manualPdf = buildGstInvoicePdfBuffer({
    invoiceNumber: 'TRX-2026-27-000002',
    issuedAt: '2026-12-03T10:00:00Z',
    orderId: 'ord-200',
    customerName: 'Buyer',
    driverName: 'Driver',
    pickupAddress: 'A',
    dropAddress: 'B',
    goodsDescription: 'Goods',
    freightPaisa: 10000,
    cgstPaisa: 250,
    sgstPaisa: 250,
    igstPaisa: 0,
    totalPaisa: 10500,
  });
  assert.ok(manualPdf.toString('utf8').includes('TRX-2026-27-000002'));
});
