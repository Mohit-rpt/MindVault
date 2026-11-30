import { describe, it, expect } from 'vitest';
import {
  isValidIp,
  isIpv4,
  isIpv6,
  matchCidr,
  isCloudflareIp,
  verifyProxySecret,
  CLOUDFLARE_IPV4_CIDRS,
  CLOUDFLARE_IPV6_CIDRS,
} from '../ipUtils.js';

describe('ipUtils — Production IP & Cloudflare CIDR Validation Suite', () => {
  describe('IPv4 and IPv6 Address Validation', () => {
    it('validates standard IPv4 addresses', () => {
      expect(isValidIp('192.168.1.1')).toBe(true);
      expect(isValidIp('10.0.0.1')).toBe(true);
      expect(isValidIp('203.0.113.195')).toBe(true);
      expect(isIpv4('192.168.1.1')).toBe(true);
      expect(isIpv6('192.168.1.1')).toBe(false);
    });

    it('rejects invalid or malformed IPv4 addresses', () => {
      expect(isValidIp('256.0.0.1')).toBe(false);
      expect(isValidIp('192.168.1')).toBe(false);
      expect(isValidIp('192.168.1.1.1')).toBe(false);
      expect(isValidIp('abc.def.ghi.jkl')).toBe(false);
      expect(isValidIp('')).toBe(false);
      expect(isValidIp('   ')).toBe(false);
      expect(isIpv4('256.0.0.1')).toBe(false);
    });

    it('validates standard and compressed IPv6 addresses', () => {
      expect(isValidIp('2001:0db8:85a3:0000:0000:8a2e:0370:7334')).toBe(true);
      expect(isValidIp('2001:db8::1')).toBe(true);
      expect(isValidIp('::1')).toBe(true);
      expect(isValidIp('2606:4700:4700::1111')).toBe(true);
      expect(isIpv6('2001:db8::1')).toBe(true);
      expect(isIpv4('2001:db8::1')).toBe(false);
    });

    it('rejects invalid or malformed IPv6 addresses', () => {
      expect(isValidIp('2001:db8:::1')).toBe(false);
      expect(isValidIp('2001:xyz::1')).toBe(false);
      expect(isValidIp('2001:db8:1:2:3:4:5:6:7')).toBe(false);
      expect(isIpv6('not-an-ipv6')).toBe(false);
    });

    it('rejects injection strings and malicious payloads', () => {
      expect(isValidIp('<script>alert(1)</script>')).toBe(false);
      expect(isValidIp('127.0.0.1; DROP TABLE users;')).toBe(false);
      expect(isValidIp('127.0.0.1\r\nX-Injected: true')).toBe(false);
    });
  });

  describe('Cloudflare CIDR Boundary Verification', () => {
    it('accurately verifies IPv4 CIDR boundaries for 172.64.0.0/13', () => {
      // 172.64.0.0/13 covers 172.64.0.0 through 172.71.255.255
      expect(matchCidr('172.64.0.0', '172.64.0.0/13')).toBe(true);
      expect(matchCidr('172.70.130.4', '172.64.0.0/13')).toBe(true); // Cloudflare Pages edge node
      expect(matchCidr('172.71.255.255', '172.64.0.0/13')).toBe(true);

      // Boundaries strictly outside
      expect(matchCidr('172.63.255.255', '172.64.0.0/13')).toBe(false);
      expect(matchCidr('172.72.0.0', '172.64.0.0/13')).toBe(false);
    });

    it('accurately verifies IPv4 CIDR boundaries for 104.16.0.0/13 and 104.24.0.0/14', () => {
      // 104.16.0.0/13 covers 104.16.0.0 through 104.23.255.255
      expect(matchCidr('104.16.0.0', '104.16.0.0/13')).toBe(true);
      expect(matchCidr('104.20.1.1', '104.16.0.0/13')).toBe(true);
      expect(matchCidr('104.23.255.255', '104.16.0.0/13')).toBe(true);
      expect(matchCidr('104.15.255.255', '104.16.0.0/13')).toBe(false);

      // 104.24.0.0/14 covers 104.24.0.0 through 104.27.255.255
      expect(matchCidr('104.24.0.0', '104.24.0.0/14')).toBe(true);
      expect(matchCidr('104.27.255.255', '104.24.0.0/14')).toBe(true);
      expect(matchCidr('104.28.0.0', '104.24.0.0/14')).toBe(false);
    });

    it('accurately verifies IPv6 CIDR boundaries for 2606:4700::/32', () => {
      // 2606:4700::/32 covers 2606:4700:0000:0000:0000:0000:0000:0000 through 2606:4700:ffff:ffff:ffff:ffff:ffff:ffff
      expect(matchCidr('2606:4700::', '2606:4700::/32')).toBe(true);
      expect(matchCidr('2606:4700:4700::1111', '2606:4700::/32')).toBe(true);
      expect(matchCidr('2606:4700:ffff:ffff:ffff:ffff:ffff:ffff', '2606:4700::/32')).toBe(true);

      // Outside
      expect(matchCidr('2606:4701::', '2606:4700::/32')).toBe(false);
      expect(matchCidr('2606:46ff:ffff:ffff:ffff:ffff:ffff:ffff', '2606:4700::/32')).toBe(false);
    });

    it('accurately verifies IPv6 CIDR boundaries for 2a06:98c0::/29', () => {
      expect(matchCidr('2a06:98c0::1', '2a06:98c0::/29')).toBe(true);
      expect(matchCidr('2a06:98c7:ffff:ffff:ffff:ffff:ffff:ffff', '2a06:98c0::/29')).toBe(true);
      expect(matchCidr('2a06:98c8::', '2a06:98c0::/29')).toBe(false);
    });
  });

  describe('isCloudflareIp against Official Cloudflare Ranges', () => {
    it('identifies official Cloudflare IPv4 ranges', () => {
      // Known Cloudflare addresses
      expect(isCloudflareIp('172.70.130.4')).toBe(true);
      expect(isCloudflareIp('162.158.1.1')).toBe(true);
      expect(isCloudflareIp('104.20.12.34')).toBe(true);
      expect(isCloudflareIp('198.41.130.1')).toBe(true);
      expect(isCloudflareIp('108.162.193.5')).toBe(true);
      expect(isCloudflareIp('131.0.72.10')).toBe(true);
    });

    it('identifies official Cloudflare IPv6 ranges', () => {
      expect(isCloudflareIp('2606:4700:4700::1111')).toBe(true);
      expect(isCloudflareIp('2400:cb00:2048:1::c629:d7a2')).toBe(true);
      expect(isCloudflareIp('2a06:98c0:3600::103')).toBe(true);
    });

    it('correctly rejects non-Cloudflare public addresses', () => {
      expect(isCloudflareIp('8.8.8.8')).toBe(false); // Google DNS
      expect(isCloudflareIp('1.1.1.1')).toBe(false); // APNIC DNS resolver (not a web proxy egress)
      expect(isCloudflareIp('203.0.113.195')).toBe(false); // Documentation IP
      expect(isCloudflareIp('198.51.100.10')).toBe(false); // Documentation IP
      expect(isCloudflareIp('2001:4860:4860::8888')).toBe(false); // Google IPv6
    });

    it('confirms the complete official list contains 15 IPv4 and 7 IPv6 CIDRs', () => {
      expect(CLOUDFLARE_IPV4_CIDRS.length).toBe(15);
      expect(CLOUDFLARE_IPV6_CIDRS.length).toBe(7);
    });
  });

  describe('verifyProxySecret Constant-Time Comparison', () => {
    const SECRET = 'sec_mindvault_pages_prod_99f8d1e2b4c6a870';

    it('returns true when provided secret exactly matches expected secret', () => {
      expect(verifyProxySecret(SECRET, SECRET)).toBe(true);
      expect(verifyProxySecret(`  ${SECRET}  `, SECRET)).toBe(true);
    });

    it('returns false when provided secret differs', () => {
      expect(verifyProxySecret('wrong_secret', SECRET)).toBe(false);
      expect(verifyProxySecret(SECRET + 'x', SECRET)).toBe(false);
      expect(verifyProxySecret(SECRET.slice(0, -1), SECRET)).toBe(false);
    });

    it('returns false when either secret is missing or empty', () => {
      expect(verifyProxySecret(undefined, SECRET)).toBe(false);
      expect(verifyProxySecret(SECRET, undefined)).toBe(false);
      expect(verifyProxySecret('', SECRET)).toBe(false);
      expect(verifyProxySecret(SECRET, '')).toBe(false);
      expect(verifyProxySecret('   ', '   ')).toBe(false);
    });
  });
});
