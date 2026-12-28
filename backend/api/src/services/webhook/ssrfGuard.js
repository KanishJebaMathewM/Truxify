import dns from 'node:dns/promises';
import net from 'node:net';

export class SsrfValidationError extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 400;
  }
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
]);

function ipv4ToInt(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
    return null;
  }
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

function inCidr4(ipInt, baseIp, prefix) {
  const baseInt = ipv4ToInt(baseIp);
  if (baseInt === null || ipInt === null) return false;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

export function isPrivateOrInternalIp(ip) {
  if (!ip || typeof ip !== 'string') return true;
  const normalized = ip.trim().toLowerCase();

  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (normalized.startsWith('::ffff:')) {
    const tail = normalized.slice('::ffff:'.length);
    if (net.isIPv4(tail)) {
      return isPrivateOrInternalIp(tail);
    }
    const hexParts = tail.split(':');
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        const mapped4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateOrInternalIp(mapped4);
      }
    }
  }

  if (net.isIPv4(normalized)) {
    const ipInt = ipv4ToInt(normalized);
    return (
      inCidr4(ipInt, '0.0.0.0', 8) ||
      inCidr4(ipInt, '10.0.0.0', 8) ||
      inCidr4(ipInt, '100.64.0.0', 10) ||
      inCidr4(ipInt, '127.0.0.0', 8) ||
      inCidr4(ipInt, '169.254.0.0', 16) ||
      inCidr4(ipInt, '172.16.0.0', 12) ||
      inCidr4(ipInt, '192.0.0.0', 24) ||
      inCidr4(ipInt, '192.0.2.0', 24) ||
      inCidr4(ipInt, '192.168.0.0', 16) ||
      inCidr4(ipInt, '198.18.0.0', 15) ||
      inCidr4(ipInt, '198.51.100.0', 24) ||
      inCidr4(ipInt, '203.0.113.0', 24) ||
      inCidr4(ipInt, '224.0.0.0', 4) ||
      inCidr4(ipInt, '240.0.0.0', 4)
    );
  }

  if (net.isIPv6(normalized)) {
    if (normalized === '::' || normalized === '::1') return true;
    // fc00::/7 (Unique Local Addresses)
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
    // fe80::/10 (Link-local)
    if (/^fe[89ab]/.test(normalized)) return true;
    // ff00::/8 (Multicast)
    if (normalized.startsWith('ff')) return true;
    return false;
  }

  return true;
}

/**
 * Validates that [rawUrl] is an HTTPS URL whose hostname and resolved DNS
 * addresses are all public (non-private, non-loopback, non-link-local).
 */
export async function validateWebhookUrl(rawUrl, { lookup = dns.lookup } = {}) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsrfValidationError('Webhook URL must be a valid URL');
  }

  if (parsed.protocol !== 'https:') {
    throw new SsrfValidationError('Webhook URL must use HTTPS');
  }

  if (parsed.username || parsed.password) {
    throw new SsrfValidationError('Webhook URL must not contain credentials');
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    !hostname ||
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new SsrfValidationError('Webhook URL points to a blocked internal host');
  }

  if (net.isIP(hostname)) {
    if (isPrivateOrInternalIp(hostname)) {
      throw new SsrfValidationError('Webhook URL must not target private or internal IP ranges');
    }
    return parsed.toString();
  }

  let resolved;
  try {
    resolved = await lookup(hostname, { all: true });
  } catch {
    throw new SsrfValidationError('Webhook hostname could not be resolved');
  }

  if (!Array.isArray(resolved) || resolved.length === 0) {
    throw new SsrfValidationError('Webhook hostname resolved to no addresses');
  }

  for (const record of resolved) {
    if (isPrivateOrInternalIp(record.address)) {
      throw new SsrfValidationError('Webhook hostname resolves to a private or internal IP range');
    }
  }

  return parsed.toString();
}
