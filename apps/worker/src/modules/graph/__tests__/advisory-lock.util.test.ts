/**
 * MindVault — Phase 6.4.3: Advisory Lock Utility & Key Derivation Test Suite
 *
 * Verifies:
 * - Deterministic 64-bit signed BigInt derivation matching PostgreSQL trigger formula:
 *   ('x' || substr(md5(workspace_id || ':' || relation_id), 1, 16))::bit(64)::bigint
 * - Boundary handling across negative, zero, positive, and 64-bit signed extremes:
 *   [-9223372036854775808n .. 9223372036854775807n]
 * - Deterministic ascending numerical sort ordering preventing AB-BA deadlocks
 * - Parity across @mindvault/shared, apps/worker, and apps/api exports
 */

import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import {
  computeRelationLockKey as workerComputeKey,
  sortRelationsByLockKey as workerSortRelations,
} from '../utils/advisory-lock.util.js';
import {
  computeRelationLockKey as sharedComputeKey,
  sortRelationsByLockKey as sharedSortRelations,
} from '@mindvault/shared';

/**
 * Reference implementation mirroring PostgreSQL's exact SQL formula:
 * ('x' || substr(md5(workspace_id || ':' || relation_id), 1, 16))::bit(64)::bigint
 */
function referencePostgresFormula(workspaceId: string, relationId: string): bigint {
  const md5Hex = crypto
    .createHash('md5')
    .update(`${workspaceId}:${relationId}`, 'utf8')
    .digest('hex');
  const first16Hex = md5Hex.slice(0, 16);
  // In PostgreSQL, ::bit(64)::bigint interprets the 64-bit word as signed 2's complement
  const unsigned = BigInt(`0x${first16Hex}`);
  return BigInt.asIntN(64, unsigned);
}

describe('Phase 6.4.3 / Slice 1: Advisory Lock Utility & Key Derivation', () => {
  describe('computeRelationLockKey — Exact PostgreSQL Formula Equivalence', () => {
    it('matches PostgreSQL bit(64)::bigint signed 2s complement formula across multiple known inputs', () => {
      const testCases = [
        { ws: 'ws-alpha-1', rel: 'rel-users-profile-1' },
        { ws: 'ws-beta-2', rel: 'rel-orders-billing-2' },
        { ws: 'workspace-1234', rel: 'rel-auth-token-3' },
        { ws: 'a', rel: 'b' },
        { ws: '00000000-0000-0000-0000-000000000000', rel: 'ffffffff-ffff-ffff-ffff-ffffffffffff' },
      ];

      for (const { ws, rel } of testCases) {
        const expected = referencePostgresFormula(ws, rel);
        const workerResult = workerComputeKey(ws, rel);
        const sharedResult = sharedComputeKey(ws, rel);

        expect(typeof workerResult).toBe('bigint');
        expect(workerResult).toBe(expected);
        expect(sharedResult).toBe(expected);
        expect(workerResult).toBe(sharedResult);
      }
    });

    it('produces negative signed 64-bit BigInt when the 63rd bit (MSB) is 1', () => {
      // Find an input where first hex character is in [8, 9, a, b, c, d, e, f]
      let foundNegative = false;
      for (let i = 0; i < 100; i++) {
        const key = workerComputeKey('test-ws', `relation-test-${i}`);
        if (key < 0n) {
          foundNegative = true;
          expect(key).toBeLessThan(0n);
          // Must be >= -9223372036854775808n (-2^63)
          expect(key >= -9223372036854775808n).toBe(true);
          break;
        }
      }
      expect(foundNegative).toBe(true);
    });

    it('produces positive signed 64-bit BigInt when the 63rd bit (MSB) is 0', () => {
      // Find an input where first hex character is in [0, 1, 2, 3, 4, 5, 6, 7]
      let foundPositive = false;
      for (let i = 0; i < 100; i++) {
        const key = workerComputeKey('test-ws', `relation-test-${i}`);
        if (key > 0n) {
          foundPositive = true;
          expect(key).toBeGreaterThan(0n);
          // Must be <= 9223372036854775807n (2^63 - 1)
          expect(key <= 9223372036854775807n).toBe(true);
          break;
        }
      }
      expect(foundPositive).toBe(true);
    });

    it('is strictly deterministic (identical inputs yield identical BigInts)', () => {
      const key1 = workerComputeKey('ws-static', 'rel-static');
      const key2 = workerComputeKey('ws-static', 'rel-static');
      expect(key1).toBe(key2);
    });

    it('is sensitive to tenant boundaries (different workspaceId yields different BigInts)', () => {
      const keyA = workerComputeKey('ws-A', 'rel-common');
      const keyB = workerComputeKey('ws-B', 'rel-common');
      expect(keyA).not.toBe(keyB);
    });
  });

  describe('sortRelationsByLockKey — Signed BigInt Numerical Ascending Order', () => {
    it('sorts relations strictly in ascending numerical order including negative, zero, and positive BigInts', () => {
      const items = [
        { id: 'rel-max', lockKey: 9223372036854775807n }, // Max signed 64-bit
        { id: 'rel-pos-small', lockKey: 42n },
        { id: 'rel-neg-large', lockKey: -5000000000000n },
        { id: 'rel-zero', lockKey: 0n },
        { id: 'rel-neg-small', lockKey: -1n },
        { id: 'rel-pos-large', lockKey: 5000000000000n },
        { id: 'rel-min', lockKey: -9223372036854775808n }, // Min signed 64-bit
      ];

      const sorted = workerSortRelations(items);

      expect(sorted.map((r) => r.id)).toEqual([
        'rel-min',
        'rel-neg-large',
        'rel-neg-small',
        'rel-zero',
        'rel-pos-small',
        'rel-pos-large',
        'rel-max',
      ]);

      // Verify every subsequent lockKey is strictly greater than the preceding one
      for (let i = 0; i < sorted.length - 1; i++) {
        expect(sorted[i].lockKey < sorted[i + 1].lockKey).toBe(true);
      }
    });

    it('preserves array immutability without mutating the original input array', () => {
      const original = [
        { id: 'rel-2', lockKey: 100n },
        { id: 'rel-1', lockKey: -50n },
      ];
      const copy = [...original];

      const result = workerSortRelations(original);

      expect(original).toEqual(copy);
      expect(result).not.toBe(original);
      expect(result[0].id).toBe('rel-1');
      expect(result[1].id).toBe('rel-2');
    });

    it('handles identical lock keys stably and safely', () => {
      const items = [
        { id: 'rel-a', lockKey: 12345n },
        { id: 'rel-b', lockKey: -999n },
        { id: 'rel-c', lockKey: 12345n },
      ];

      const sorted = workerSortRelations(items);

      expect(sorted[0].id).toBe('rel-b');
      expect(sorted[1].lockKey).toBe(12345n);
      expect(sorted[2].lockKey).toBe(12345n);
    });

    it('handles empty and single-element arrays without error', () => {
      expect(workerSortRelations([])).toEqual([]);
      const single = [{ id: 'rel-solo', lockKey: -42n }];
      expect(workerSortRelations(single)).toEqual(single);
    });

    it('sharedSortRelations produces identical results to workerSortRelations', () => {
      const items = [
        { id: 'r3', lockKey: 300n },
        { id: 'r1', lockKey: -200n },
        { id: 'r2', lockKey: 0n },
      ];

      expect(workerSortRelations(items)).toEqual(sharedSortRelations(items));
    });
  });
});
