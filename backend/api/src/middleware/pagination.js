/**
 * Strict pagination middleware to prevent memory exhaustion from large 'limit' values.
 * Parses and caps limit and offset parameters.
 */
/**
 * Pagination Middleware
 * 
 * Validates and parses query parameters for pagination (page, limit),
 * attaching standardized pagination metadata to the request object.
 * Uses structured logging for validation errors to ensure request tracing via requestId.
 */

import logger from './logger.js';

export function pagination(defaultLimit = 20, maxLimit = 100) {
  return (req, res, next) => {
    try {
      let page = parseInt(req.query.page, 10);
      let limit = parseInt(req.query.limit, 10);

      let hasError = false;
      let errorMessage = '';

      if (isNaN(page) || page < 1) {
        if (req.query.page !== undefined) {
          hasError = true;
          errorMessage = `Invalid page parameter: "${req.query.page}"`;
        }
        page = 1;
      }

      if (isNaN(limit) || limit < 1) {
        if (req.query.limit !== undefined) {
          hasError = true;
          errorMessage = errorMessage 
            ? `${errorMessage}; Invalid limit parameter: "${req.query.limit}"` 
            : `Invalid limit parameter: "${req.query.limit}"`;
        }
        limit = defaultLimit;
      } else if (limit > maxLimit) {
        limit = maxLimit;
      }

      if (hasError) {
        logger.error(
          {
            requestId: req.requestId || req.id,
            event: 'PAGINATION_VALIDATION_ERROR',
            page: req.query.page,
            limit: req.query.limit,
            error: errorMessage,
          },
          'Pagination validation error detected'
        );
      }

      if (hasError) {
        return res.status(400).json({ error: errorMessage });
      }

      const skip = (page - 1) * limit;

      req.pagination = {
        page,
        limit,
        skip,
      };

      next();
    } catch (err) {
      logger.error(
        {
          requestId: req.requestId || req.id,
          event: 'PAGINATION_MIDDLEWARE_ERROR',
          error: err?.message || err,
        },
        'Unexpected error in pagination middleware'
      );
      
      req.pagination = {
        page: 1,
        limit: defaultLimit,
        skip: 0,
      };
      next();
    }
  };
}

export default pagination;
export function validatePagination(options = {}) {
  const maxLimit = options.maxLimit || 100;
  const maxOffset = options.maxOffset || 10000;
  const defaultLimit = options.defaultLimit || 10;
  const defaultOffset = options.defaultOffset || 0;
  const parseInteger = (value) => {
    if (!/^\d+$/.test(String(value))) {
      return null;
    }
    return Number.parseInt(value, 10);
  };

  return (req, res, next) => {
    // 1. Parse limit
    let limit = defaultLimit;
    if (req.query.limit !== undefined) {
      const parsed = parseInteger(req.query.limit);
      if (Number.isFinite(parsed) && parsed > 0) {
        limit = Math.min(parsed, maxLimit);
      } else {
        return res.status(400).json({ error: 'Invalid limit parameter' });
      }
    }

    // Validate page whenever it is supplied, even when offset takes precedence.
    // This prevents an invalid page from being silently ignored alongside offset.
    if (req.query.page !== undefined) {
      const parsedPage = parseInteger(req.query.page);
      if (parsedPage === null || parsedPage < 1) {
        return res.status(400).json({ error: 'Invalid page parameter' });
      }
    }

    // 2. Parse offset (or page)
    let offset = defaultOffset;
if (req.query.offset !== undefined) {
  const rawOffset = String(req.query.offset);

  if (!/^-?\d+$/.test(rawOffset)) {
    return res.status(400).json({ error: 'Invalid offset parameter' });
  }

  const parsed = Number.parseInt(rawOffset, 10);

  if (!Number.isFinite(parsed) || parsed < 0) {
    return res.status(400).json({ error: 'Invalid offset parameter' });
  }
  offset = Math.min(parsed, maxOffset);
} else if (req.query.page !== undefined) {
      const parsedPage = parseInteger(req.query.page);
      if (parsedPage !== null && parsedPage < 1) {
        return res.status(400).json({ error: 'Invalid page parameter: must be >= 1' });
      }
      if (Number.isFinite(parsedPage) && parsedPage > 0) {
        const computedOffset = (parsedPage - 1) * limit;
        // Guard against NaN (e.g., if limit is 0) and cap at maxOffset
        offset = Number.isNaN(computedOffset) ? defaultOffset : Math.min(computedOffset, maxOffset);
      } else {
        return res.status(400).json({ error: 'Invalid page parameter' });
      }
    }

    // Reassign normalized values back to query so downstream controllers see capped values safely
    offset = Math.max(0, offset);
    req.query.limit = limit;
    req.query.offset = offset;
    
    // Also provide a structured object
    req.pagination = { limit, offset };

    // Intercept res.json to inject X-Total-Count header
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
    
    next();
  };
}
