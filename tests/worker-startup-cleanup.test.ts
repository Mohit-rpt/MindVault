import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WorkerService } from '../apps/worker/src/worker.js';
import type { GraphExtractionWorker } from '../apps/worker/src/modules/graph/worker/graph-extraction.worker.js';
import type { DispatchRecoveryService } from '../apps/worker/src/services/dispatch-recovery.service.js';
import type { GraphReconciliationService } from '../apps/worker/src/services/graph-reconciliation.service.js';
import type { IngestionReconciliationService } from '../apps/worker/src/services/ingestion-reconciliation.service.js';
import type { WorkerHeartbeatService } from '../apps/worker/src/services/worker-heartbeat.service.js';

describe('WorkerService Partial Startup Failure Cleanup', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.AUTHORIZED_WORKSPACE_ID;
    delete process.env.AUTHORIZED_WORKSPACE_IDS;
    process.env.NODE_ENV = 'test';
    process.env.WORKER_TYPE = 'cloud';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.useRealTimers();
  });

  const createMockSubsystems = () => {
    const mockGraphWorker = {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      registerWorkspace: vi.fn().mockResolvedValue(undefined),
      unregisterWorkspace: vi.fn().mockResolvedValue(undefined),
      isOperational: vi.fn(() => true),
      isDegraded: vi.fn(() => false),
      isStandby: vi.fn(() => false),
    } as unknown as GraphExtractionWorker;

    const mockReconciliationService = {
      executeStartupReconciliation: vi.fn().mockResolvedValue({ locked: true, errors: [] }),
      start: vi.fn(),
      stop: vi.fn().mockResolvedValue(undefined),
    } as unknown as GraphReconciliationService;

    const mockRecoveryService = {
      start: vi.fn(),
      stop: vi.fn().mockResolvedValue(undefined),
    } as unknown as DispatchRecoveryService;

    const mockIngestionReconciliationService = {
      start: vi.fn(),
      stop: vi.fn().mockResolvedValue(undefined),
    } as unknown as IngestionReconciliationService;

    const mockHeartbeatService = {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      recordJobActivity: vi.fn(),
    } as unknown as WorkerHeartbeatService;

    return {
      mockGraphWorker,
      mockReconciliationService,
      mockRecoveryService,
      mockIngestionReconciliationService,
      mockHeartbeatService,
    };
  };

  it('1. Startup failure after partial initialization triggers complete teardown', async () => {
    const {
      mockGraphWorker,
      mockReconciliationService,
      mockRecoveryService,
      mockIngestionReconciliationService,
      mockHeartbeatService,
    } = createMockSubsystems();

    const worker = new WorkerService(
      undefined,
      mockGraphWorker,
      mockRecoveryService,
      mockReconciliationService,
      mockHeartbeatService,
      undefined,
      mockIngestionReconciliationService,
    );

    // Cause workspace resolution to fail with fatal error after services were started
    process.env.AUTHORIZED_WORKSPACE_ID = 'ws-fail-trigger';
    vi.spyOn(worker, 'resolveWorkspaces').mockRejectedValue(
      new Error('Configured AUTHORIZED_WORKSPACE_ID "ws-fail-trigger" does not exist in the database.'),
    );

    await expect(worker.start()).rejects.toThrow(
      'Configured AUTHORIZED_WORKSPACE_ID "ws-fail-trigger" does not exist in the database.',
    );

    // Verify all initialized services were stopped cleanly
    expect(mockReconciliationService.stop).toHaveBeenCalled();
    expect(mockRecoveryService.stop).toHaveBeenCalled();
    expect(mockIngestionReconciliationService.stop).toHaveBeenCalled();
    expect(mockHeartbeatService.stop).toHaveBeenCalled();
    expect(mockGraphWorker.stop).toHaveBeenCalled();

    // Verify state reset
    expect(worker.getActiveStatus()).toBe(false);
    expect(worker.isDiscoveryTimerActive()).toBe(false);
  });

  it('2. Startup failure when GraphExtractionWorker fails early cleans up prior resources', async () => {
    const {
      mockGraphWorker,
      mockReconciliationService,
      mockRecoveryService,
      mockIngestionReconciliationService,
      mockHeartbeatService,
    } = createMockSubsystems();

    (mockGraphWorker.start as any).mockRejectedValue(
      new Error('Configured AUTHORIZED_WORKSPACE_ID "ws-early-fail" does not exist in the database.'),
    );

    const worker = new WorkerService(
      undefined,
      mockGraphWorker,
      mockRecoveryService,
      mockReconciliationService,
      mockHeartbeatService,
      undefined,
      mockIngestionReconciliationService,
    );

    await expect(worker.start()).rejects.toThrow('does not exist in the database');

    // Startup graph reconciliation was executed in Step 1, so teardown runs cleanly
    expect(mockReconciliationService.stop).toHaveBeenCalled();
    expect(mockGraphWorker.stop).toHaveBeenCalled();
    expect(worker.getActiveStatus()).toBe(false);
  });

  it('3. Startup failure when a service throws midway halts safely and executes cleanup', async () => {
    const {
      mockGraphWorker,
      mockReconciliationService,
      mockRecoveryService,
      mockIngestionReconciliationService,
      mockHeartbeatService,
    } = createMockSubsystems();

    (mockHeartbeatService.start as any).mockRejectedValue(
      new Error('Fatal connection error starting heartbeat service'),
    );

    const worker = new WorkerService(
      undefined,
      mockGraphWorker,
      mockRecoveryService,
      mockReconciliationService,
      mockHeartbeatService,
      undefined,
      mockIngestionReconciliationService,
    );

    await expect(worker.start()).rejects.toThrow('Fatal connection error starting heartbeat service');

    // Services started prior to heartbeat must be stopped
    expect(mockReconciliationService.stop).toHaveBeenCalled();
    expect(mockRecoveryService.stop).toHaveBeenCalled();
    expect(mockIngestionReconciliationService.stop).toHaveBeenCalled();
    expect(mockGraphWorker.stop).toHaveBeenCalled();
    expect(worker.getActiveStatus()).toBe(false);
  });

  it('4. Cleanup failure preserves the primary startup exception without crashing', async () => {
    const {
      mockGraphWorker,
      mockReconciliationService,
      mockRecoveryService,
      mockIngestionReconciliationService,
      mockHeartbeatService,
    } = createMockSubsystems();

    // Make teardown throw an error on heartbeat stop
    (mockHeartbeatService.stop as any).mockRejectedValue(
      new Error('Secondary cleanup network timeout'),
    );

    const worker = new WorkerService(
      undefined,
      mockGraphWorker,
      mockRecoveryService,
      mockReconciliationService,
      mockHeartbeatService,
      undefined,
      mockIngestionReconciliationService,
    );

    process.env.AUTHORIZED_WORKSPACE_ID = 'ws-primary-fail';
    vi.spyOn(worker, 'resolveWorkspaces').mockRejectedValue(
      new Error('PRIMARY_WORKSPACE_FATAL_ERROR'),
    );

    // Primary error must be preserved and thrown
    await expect(worker.start()).rejects.toThrow('PRIMARY_WORKSPACE_FATAL_ERROR');
    expect(worker.getActiveStatus()).toBe(false);
  });

  it('5. Repeated cleanup invocation (manual worker.stop() after failed start) is idempotent', async () => {
    const {
      mockGraphWorker,
      mockReconciliationService,
      mockRecoveryService,
      mockIngestionReconciliationService,
      mockHeartbeatService,
    } = createMockSubsystems();

    const worker = new WorkerService(
      undefined,
      mockGraphWorker,
      mockRecoveryService,
      mockReconciliationService,
      mockHeartbeatService,
      undefined,
      mockIngestionReconciliationService,
    );

    process.env.AUTHORIZED_WORKSPACE_ID = 'ws-fail';
    vi.spyOn(worker, 'resolveWorkspaces').mockRejectedValue(
      new Error('Configured AUTHORIZED_WORKSPACE_ID "ws-fail" does not exist in the database.'),
    );

    await expect(worker.start()).rejects.toThrow('does not exist in the database');

    // Explicit subsequent stops must not crash or double-throw
    await expect(worker.stop('SIGTERM')).resolves.toBeUndefined();
    await expect(worker.stop('SIGINT')).resolves.toBeUndefined();
    expect(worker.getActiveStatus()).toBe(false);
  });

  it('6. Process can exit after startup failure without leaked timers or active handles', async () => {
    const {
      mockGraphWorker,
      mockReconciliationService,
      mockRecoveryService,
      mockIngestionReconciliationService,
      mockHeartbeatService,
    } = createMockSubsystems();

    const worker = new WorkerService(
      undefined,
      mockGraphWorker,
      mockRecoveryService,
      mockReconciliationService,
      mockHeartbeatService,
      undefined,
      mockIngestionReconciliationService,
    );

    process.env.AUTHORIZED_WORKSPACE_ID = 'ws-fail-timers';
    vi.spyOn(worker, 'resolveWorkspaces').mockRejectedValue(
      new Error('Configured AUTHORIZED_WORKSPACE_ID "ws-fail-timers" does not exist in the database.'),
    );

    await expect(worker.start()).rejects.toThrow('does not exist in the database');

    expect(worker.isDiscoveryTimerActive()).toBe(false);
    expect(worker.getRegisteredWorkspaces()).toHaveLength(0);
    expect(worker.getRegisteredQueues()).toHaveLength(0);
    expect(worker.getBullWorkers()).toHaveLength(0);
  });
});
