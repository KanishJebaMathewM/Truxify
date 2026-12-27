import { describe, it, expect } from 'vitest';
import { driverStatementSchema } from '../../src/validation/requestSchemas.js';

const accepts = (query) => driverStatementSchema.safeParse(query).success;

describe('driverStatementSchema date range', () => {
  it.each([
    {},
    { start_date: '2026-06-01' },
    { end_date: '2026-06-30' },
    { start_date: '2026-06-01', end_date: '2026-06-30' },
    { start_date: '2026-06-01', end_date: '2026-06-01' },
    { start_date: '2028-02-29' },
  ])('accepts %o', (query) => {
    expect(accepts(query)).toBe(true);
  });

  it.each([
    { start_date: '2026-02-30' },
    { start_date: 'March 5 2026' },
    { start_date: '2026' },
    { end_date: 'foo 1' },
    { end_date: '2026-06-01T10:00:00Z' },
    { start_date: '2026-06-10', end_date: '2026-06-01' },
  ])('rejects %o', (query) => {
    expect(accepts(query)).toBe(false);
  });
});
