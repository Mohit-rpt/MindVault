/**
 * MindVault — Phase 6.4.4: API Extraction Error Classifier Test Suite
 *
 * Verifies that apps/api/src/modules/graph/errors/extraction-error.classifier.ts
 * properly conforms to the blueprint Task 6.4.4 specification.
 */

import { describe, it, expect } from 'vitest';
import {
  ExtractionErrorClassifier,
  ExtractionTransientError,
  ExtractionPermanentError,
  ExtractionFencedError,
} from '../errors/index.js';
import { WaitingError } from 'bullmq';

describe('Phase 6.4.4: API ExtractionErrorClassifier Conformance', () => {
  it('correctly classifies transient HTTP and network errors', () => {
    const rateLimit = Object.assign(new Error('Rate limit exceeded'), { status: 429 });
    expect(ExtractionErrorClassifier.classify(rateLimit)).toBe('TRANSIENT');

    const serverErr = Object.assign(new Error('Bad Gateway'), { status: 502 });
    expect(ExtractionErrorClassifier.classify(serverErr)).toBe('TRANSIENT');

    const socketErr = Object.assign(new Error('ECONNRESET'), { code: 'ECONNRESET' });
    expect(ExtractionErrorClassifier.classify(socketErr)).toBe('TRANSIENT');

    const deadlockErr = Object.assign(new Error('deadlock detected'), { code: '40P01' });
    expect(ExtractionErrorClassifier.classify(deadlockErr)).toBe('TRANSIENT');

    const transient = new ExtractionTransientError('Service unavailable');
    expect(ExtractionErrorClassifier.classify(transient)).toBe('TRANSIENT');
  });

  it('correctly classifies permanent schema and content errors', () => {
    const zodErr = new Error('Validation failed');
    zodErr.name = 'ZodError';
    expect(ExtractionErrorClassifier.classify(zodErr)).toBe('PERMANENT');

    const syntaxErr = new SyntaxError('Unexpected token < in JSON at position 0');
    expect(ExtractionErrorClassifier.classify(syntaxErr)).toBe('PERMANENT');

    const permanent = new ExtractionPermanentError('Unparseable content');
    expect(ExtractionErrorClassifier.classify(permanent)).toBe('PERMANENT');
  });

  it('correctly classifies fenced errors', () => {
    const fenced = new ExtractionFencedError('Worker lease expired');
    expect(ExtractionErrorClassifier.classify(fenced)).toBe('FENCED');
  });

  it('correctly classifies deferred errors', () => {
    const waiting = new WaitingError();
    expect(ExtractionErrorClassifier.classify(waiting)).toBe('DEFERRED');
  });

  it('defaults unknown errors to TRANSIENT', () => {
    expect(ExtractionErrorClassifier.classify(new Error('Mysterious error'))).toBe('TRANSIENT');
    expect(ExtractionErrorClassifier.classify(null)).toBe('TRANSIENT');
  });
});
