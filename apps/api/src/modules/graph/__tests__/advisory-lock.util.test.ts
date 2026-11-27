/**
 * MindVault — Phase 6.4.3: API Advisory Lock Utility Conformance Test Suite
 *
 * Verifies that apps/api/src/modules/graph/utils/advisory-lock.util.ts properly
 * conforms to the Phase 6.4.3 specification:
 * - Deterministic 64-bit signed BigInt derivation matching PostgreSQL trigger formula:
 *   ('x' || substr(md5(workspace_id || ':' || relation_id), 1, 16))::bit(64)::bigint
 * - Boundary handling across negative, zero, positive, and 64-bit signed extremes
 * - Deterministic ascending numerical sort ordering preventing AB-BA deadlocks
 */

import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import {
  computeRelationLockKey,
  sortRelationsByLockKey,
} from '../utils/advisory-lock.util.js';

describe('Phase 6.4.3 / Slice 1: API Advisory Lock Utility Conformance', () => {
  it('computes exact 64-bit signed BigInt matching PostgreSQL formula', () => {
    const ws = 'workspace-alpha';
    const rel = 'relation-beta';

    const md5Hex = crypto
      .createHash('md5')
      .update(`${ws}:${rel}`, 'utf8')
      .digest('hex');
    const first16Hex = md5Hex.slice(0, 16);
    const expected = BigInt.asIntN(64, BigInt(`0x${first16Hex}`));

    const result = computeRelationLockKey(ws, rel);
    expect(result).toBe(expected);
  });

  it('sorts relations in ascending numerical signed 64-bit order including extremes', () => {
    const items = [
      { id: 'rel-max', lockKey: 9223372036854775807n },
      { id: 'rel-zero', lockKey: 0n },
      { id: 'rel-min', lockKey: -9223372036854775808n },
      { id: 'rel-neg-one', lockKey: -1n },
      { id: 'rel-pos-one', lockKey: 1n },
    ];

    const sorted = sortRelationsByLockKey(items);

    expect(sorted.map((r) => r.id)).toEqual([
      'rel-min',
      'rel-neg-one',
      'rel-zero',
      'rel-pos-one',
      'rel-max',
    ]);
  });
});
