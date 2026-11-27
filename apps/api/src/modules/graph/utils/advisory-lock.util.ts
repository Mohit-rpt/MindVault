/**
 * MindVault — Knowledge Graph: Advisory Lock Utility & Key Derivation
 *
 * Implements deterministic 64-bit signed integer advisory lock key derivation
 * matching PostgreSQL's relation evidence trigger:
 * ('x' || substr(md5(workspace_id || ':' || relation_id), 1, 16))::bit(64)::bigint
 *
 * Enforces engine-level isolation between administrative locks and relational data locks:
 * - Administrative Leader Locks: pg_try_advisory_xact_lock(10064, 1/2)
 * - Relational Evidence Locks: pg_advisory_xact_lock(lock_key::bigint)
 */

export { computeRelationLockKey, sortRelationsByLockKey } from '@mindvault/shared';
