/**
 * Pagination middleware used by API endpoints that accept page, limit, or offset.
 * Explicitly supplied malformed values are rejected instead of treated as defaults.
 */
import logger from './logger.js';

export function pagination(defaultLimit = 20, maxLimit = 100) {
  return (req, res, next) => {
    const rawPage = req.query.page;
    const rawLimit = req.query.limit;
    const page = rawPage === undefined ? 1 : Number(rawPage);
    const limit = rawLimit === undefined ? defaultLimit : Number(rawLimit);

    if ((rawPage !== undefined && (!/^\\d+$/.test(rawPage) || !Number.isSafeInteger(page) || page < 1)) ||
        (rawLimit !== undefined && (!/^\\d+$/.test(rawLimit) || !Number.isSafeInteger(limit) || limit < 1))) {
      return res.status(400).json({ error: 'Invalid pagination parameters' });
    }

    const normalizedLimit = Math.min(limit, maxLimit);
    req.pagination = { page, limit: normalizedLimit, skip: (page - 1) * normalizedLimit };
    return next();
  };
}

export default pagination;

/**
 * Strictly validates optional page/limit/offset query parameters.
 * Page is validated independently of offset so an empty page cannot be hidden by offset precedence.
 */
export function validatePagination(options = {}) {
  const maxLimit = options.maxLimit ?? 100;
  const maxOffset = options.maxOffset ?? 10000;
  const defaultLimit = options.defaultLimit ?? 10;
  const defaultOffset = options.defaultOffset ?? 0;
  const parseUnsignedInteger = (value) => {
    if (typeof value !== 'string' || !/^\\d+$/.test(value)) return null;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  };

  return (req, res, next) => {
    let limit = defaultLimit;
    if (req.query.limit !== undefined) {
      const parsedLimit = parseUnsignedInteger(req.query.limit);
      if (parsedLimit === null || parsedLimit < 1) {
        return res.status(400).json({ error: 'Invalid limit parameter' });
      }
      limit = Math.min(parsedLimit, maxLimit);
    }

    let page;
    if (req.query.page !== undefined) {
      page = parseUnsignedInteger(req.query.page);
      if (page === null || page < 1) {
        return res.status(400).json({ error: 'Invalid page parameter' });
      }
    }

    let offset = defaultOffset;
    if (req.query.offset !== undefined) {
      const parsedOffset = parseUnsignedInteger(req.query.offset);
      if (parsedOffset === null) {
        return res.status(400).json({ error: 'Invalid offset parameter' });
      }
      offset = Math.min(parsedOffset, maxOffset);
    } else if (page !== undefined) {
      offset = Math.min((page - 1) * limit, maxOffset);
    }

    req.query.limit = limit;
    req.query.offset = offset;
    req.pagination = { limit, offset };

    const originalJson = res.json;
    res.json = function (body) {
      if (body && typeof body === 'object') {
        const count = body.totalCount ?? body.count ?? body.total;
        if (count !== undefined) {
          res.setHeader('X-Total-Count', String(count));
          res.setHeader('Access-Control-Expose-Headers', 'X-Total-Count');
        }
      }
      return originalJson.call(this, body);
    };
    return next();
  };
}
