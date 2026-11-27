import readline from 'node:readline';
import { WorkerService } from './worker.js';
import { Logger } from './utils/logger.js';

const logger = new Logger('WorkerRoot');
const worker = new WorkerService();

await worker.start();

// Explicit readiness signal for Supervisor (§LFC-01)
console.log('[MINDVAULT_WORKER_READY] Worker runtime initialized and ready');
if (typeof process.send === 'function') {
  process.send({ type: 'WORKER_READY' });
}

let shuttingDown = false;
let initialSignal: string | null = null;
let shutdownPromise: Promise<void> | null = null;

const SHUTDOWN_TIMEOUT_MS = Number(process.env.WORKER_SHUTDOWN_TIMEOUT_MS) || 60000;

async function handleSignal(signal: string): Promise<void> {
  if (shuttingDown) {
    logger.warn(
      `Shutdown already in progress (initial signal: ${initialSignal || 'UNKNOWN'}). Ignoring duplicate signal: ${signal}`,
    );
    return shutdownPromise || Promise.resolve();
  }
  shuttingDown = true;
  initialSignal = signal;

  logger.info(`🛑 Worker received ${signal}. Commencing graceful shutdown...`);

  // Unreferenced hard safety deadline to allow in-flight chunk inference & cooperative deferral to finish
  const safetyTimer = setTimeout(() => {
    logger.error(
      `Graceful shutdown deadline exceeded (${SHUTDOWN_TIMEOUT_MS}ms); forcing process termination`,
    );
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  safetyTimer.unref();

  shutdownPromise = (async () => {
    try {
      await worker.stop(signal);
      clearTimeout(safetyTimer);
      logger.info(`Graceful shutdown completed successfully [Signal: ${signal}]`);
      process.exit(0);
    } catch (error) {
      logger.error(`❌ Error during worker shutdown [Signal: ${signal}]:`, error);
      clearTimeout(safetyTimer);
      process.exit(1);
    }
  })();

  return shutdownPromise;
}

if (process.platform === 'win32') {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  rl.on('SIGINT', () => {
    process.emit('SIGINT');
  });
}

process.on('SIGTERM', () => void handleSignal('SIGTERM'));
process.on('SIGINT', () => void handleSignal('SIGINT'));
process.on('SIGBREAK', () => void handleSignal('SIGBREAK'));

process.on('uncaughtException', (err) => {
  logger.error('Uncaught Exception in Worker process:', err);
});

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled Rejection in Worker process:', reason);
});
