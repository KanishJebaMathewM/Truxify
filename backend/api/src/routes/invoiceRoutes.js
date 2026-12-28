import express from 'express';
import { authenticate } from '../middleware/auth.js';
import { userLimiter } from '../middleware/rateLimiter.js';
import logger from '../middleware/logger.js';
import { InvoiceError, getOrCreateOrderInvoice } from '../services/invoiceService.js';

const router = express.Router();

router.get('/:orderId/invoice', authenticate, userLimiter, async (req, res) => {
  try {
    const result = await getOrCreateOrderInvoice({
      orderId: req.params.orderId,
      userId: req.user.id,
    });

    if (req.query.format === 'pdf' && result.pdfBuffer) {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${result.invoice.invoice_number}.pdf"`,
      );
      return res.send(result.pdfBuffer);
    }

    return res.json({
      invoice: result.invoice,
      downloadUrl: result.downloadUrl,
    });
  } catch (err) {
    if (err instanceof InvoiceError) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    logger.error({ err: err?.message }, '[InvoiceRoutes] Failed to serve order invoice');
    return res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
