import net from 'net';
import crypto from 'crypto';

/**
 * Official Cloudflare IPv4 CIDR ranges
 * Source: https://www.cloudflare.com/ips-v4
 */
export const CLOUDFLARE_IPV4_CIDRS: readonly string[] = [
  '173.245.48.0/20',
  '103.21.244.0/22',
  '103.22.200.0/22',
  '103.31.4.0/22',
  '141.101.64.0/18',
  '108.162.192.0/18',
  '190.93.240.0/20',
  '188.114.96.0/20',
  '197.234.240.0/22',
  '198.41.128.0/17',
  '162.158.0.0/15',
  '104.16.0.0/13',
  '104.24.0.0/14',
  '172.64.0.0/13',
  '131.0.72.0/22',
];

/**
 * Official Cloudflare IPv6 CIDR ranges
 * Source: https://www.cloudflare.com/ips-v6
 */
export const CLOUDFLARE_IPV6_CIDRS: readonly string[] = [
  '2400:cb00::/32',
  '2606:4700::/32',
  '2803:f800::/32',
  '2405:b500::/32',
  '2405:8100::/32',
  '2a06:98c0::/29',
  '2c0f:f248::/32',
];

/**
 * Validates whether a string is a valid IPv4 or IPv6 address.
 */
export function isValidIp(ip: string): boolean {
  if (!ip || typeof ip !== 'string') return false;
  return net.isIP(ip.trim()) !== 0;
}

/**
 * Validates whether a string is a valid IPv4 address.
 */
export function isIpv4(ip: string): boolean {
  if (!ip || typeof ip !== 'string') return false;
  return net.isIPv4(ip.trim());
}

/**
 * Validates whether a string is a valid IPv6 address.
 */
export function isIpv6(ip: string): boolean {
  if (!ip || typeof ip !== 'string') return false;
  return net.isIPv6(ip.trim());
}

/**
 * Parses an IPv4 address string to an unsigned 32-bit integer.
 */
export function ipv4ToInt(ip: string): number | null {
  const trimmed = ip.trim();
  if (!net.isIPv4(trimmed)) return null;
  const parts = trimmed.split('.').map((p) => parseInt(p, 10));
  if (parts.length !== 4 || parts.some((p) => isNaN(p) || p < 0 || p > 255)) {
    return null;
  }
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

/**
 * Parses an IPv6 address string to a 128-bit BigInt.
 */
export function ipv6ToBigInt(ip: string): bigint | null {
  const trimmed = ip.trim().toLowerCase();
  if (!net.isIPv6(trimmed)) return null;

  let fullIp = trimmed;
  if (fullIp.includes('::')) {
    const parts = fullIp.split('::');
    if (parts.length !== 2) return null;
    const left = parts[0] ? parts[0].split(':') : [];
    const right = parts[1] ? parts[1].split(':') : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    const middle = new Array(missing).fill('0');
    fullIp = [...left, ...middle, ...right].join(':');
  }

  const groups = fullIp.split(':');
  if (groups.length !== 8) return null;

  let result = 0n;
  for (let i = 0; i < 8; i++) {
    const val = parseInt(groups[i], 16);
    if (isNaN(val) || val < 0 || val > 0xffff) return null;
    result = (result << 16n) | BigInt(val);
  }
  return result;
}

/**
 * Evaluates whether an IPv4 or IPv6 address falls within a specified CIDR block.
 */
export function matchCidr(ip: string, cidr: string): boolean {
  const trimmedIp = ip.trim();
  const trimmedCidr = cidr.trim();
  const [range, prefixStr] = trimmedCidr.split('/');
  if (!range || !prefixStr) return false;

  if (isIpv4(trimmedIp) && isIpv4(range)) {
    const prefix = parseInt(prefixStr, 10);
    if (isNaN(prefix) || prefix < 0 || prefix > 32) return false;
    const ipInt = ipv4ToInt(trimmedIp);
    const rangeInt = ipv4ToInt(range);
    if (ipInt === null || rangeInt === null) return false;
    const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
    return (ipInt & mask) === (rangeInt & mask);
  }

  if (isIpv6(trimmedIp) && isIpv6(range)) {
    const prefix = BigInt(prefixStr);
    if (prefix < 0n || prefix > 128n) return false;
    const ipBig = ipv6ToBigInt(trimmedIp);
    const rangeBig = ipv6ToBigInt(range);
    if (ipBig === null || rangeBig === null) return false;
    const mask = prefix === 0n ? 0n : (((1n << 128n) - 1n) ^ ((1n << (128n - prefix)) - 1n));
    return (ipBig & mask) === (rangeBig & mask);
  }

  return false;
}

/**
 * Checks whether an IP address belongs to the official Cloudflare network ranges.
 */
export function isCloudflareIp(ip: string): boolean {
  const trimmed = ip.trim();
  if (isIpv4(trimmed)) {
    return CLOUDFLARE_IPV4_CIDRS.some((cidr) => matchCidr(trimmed, cidr));
  }
  if (isIpv6(trimmed)) {
    return CLOUDFLARE_IPV6_CIDRS.some((cidr) => matchCidr(trimmed, cidr));
  }
  return false;
}

/**
 * Constant-time comparison between provided proxy authentication secret and expected secret.
 */
export function verifyProxySecret(
  providedSecret: string | undefined,
  expectedSecret: string | undefined,
): boolean {
  if (!providedSecret || !expectedSecret) return false;
  const trimmedProvided = providedSecret.trim();
  const trimmedExpected = expectedSecret.trim();
  if (trimmedProvided.length === 0 || trimmedExpected.length === 0) return false;

  const hashProvided = crypto.createHash('sha256').update(trimmedProvided).digest();
  const hashExpected = crypto.createHash('sha256').update(trimmedExpected).digest();

  return crypto.timingSafeEqual(hashProvided, hashExpected);
}
