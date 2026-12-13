import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHANNELS,
  ContractError,
  ERROR_CODES,
  LIMITS,
  pageRange,
  validateJobEvent,
  validators,
} from '../shared/contracts.js';

const VALID_ID = 'doc_12345678';

test('IPC payload validators accept valid inputs and reject unknown fields or out-of-range values', () => {
  const readRange = validators[CHANNELS.documentReadRange];
  assert.deepEqual(readRange({ id: VALID_ID, offset: 0, length: 1024 }), {
    id: VALID_ID,
    offset: 0,
    length: 1024,
  });

  assert.throws(
    () => readRange({ id: VALID_ID, offset: 0, length: 1024, extra: true }),
    (err) => err instanceof ContractError && err.code === ERROR_CODES.INVALID_ARGUMENT,
  );
  assert.throws(
    () => readRange({ id: 'bad', offset: 0, length: 1024 }),
    (err) => err instanceof ContractError && err.code === ERROR_CODES.INVALID_ARGUMENT,
  );
  assert.throws(
    () => readRange({ id: VALID_ID, offset: 0, length: LIMITS.MAX_RANGE_BYTES + 1 }),
    (err) => err instanceof ContractError && err.code === ERROR_CODES.INVALID_ARGUMENT,
  );

  const compress = validators[CHANNELS.documentCompress];
  const validCompress = compress({ id: VALID_ID, preset: 'balanced', suggestedName: 'out.pdf' });
  assert.equal(validCompress.id, VALID_ID);
  assert.equal(validCompress.preset, 'balanced');
  assert.throws(
    () => compress({ id: VALID_ID, preset: 'ultra', suggestedName: '../escape.pdf' }),
    (err) => err instanceof ContractError && err.code === ERROR_CODES.INVALID_ARGUMENT,
  );
});

test('pageRange validates canonical ranges and rejects descending or non-numeric syntax', () => {
  assert.equal(pageRange('1-3,5,8-10'), '1-3,5,8-10');
  assert.equal(pageRange('2'), '2');

  for (const bad of ['', '0', '3-1', '1-z', 'odd', '1, 2', '-2']) {
    assert.throws(
      () => pageRange(bad),
      (err) => err instanceof ContractError && err.code === ERROR_CODES.INVALID_ARGUMENT,
    );
  }
});

test('validateJobEvent validates progress, result, and error events', () => {
  const progress = validateJobEvent({ jobId: VALID_ID, type: 'progress', fraction: 0.5, stage: 'compressing' });
  assert.equal(progress.fraction, 0.5);

  const result = validateJobEvent({
    jobId: VALID_ID,
    type: 'result',
    output: { name: 'out.pdf', size: 2048 },
    warnings: ['minor warning'],
  });
  assert.equal(result.output.name, 'out.pdf');

  const failure = validateJobEvent({
    jobId: VALID_ID,
    type: 'error',
    error: { code: 'PROCESS_FAILED', message: 'qpdf failed' },
  });
  assert.equal(failure.error.code, 'PROCESS_FAILED');

  assert.throws(
    () => validateJobEvent({ jobId: VALID_ID, type: 'progress', fraction: 1.5, stage: 'x' }),
    (err) => err instanceof ContractError && err.code === ERROR_CODES.INVALID_ARGUMENT,
  );
  assert.throws(
    () => validateJobEvent({ jobId: VALID_ID, type: 'error', error: { code: 'badCode', message: 'x' } }),
    (err) => err instanceof ContractError && err.code === ERROR_CODES.INVALID_ARGUMENT,
  );
});

test('ContractError formats machine-readable CODE: detail messages', () => {
  const err = new ContractError(ERROR_CODES.FORBIDDEN, 'destination is the open original');
  assert.equal(err.code, ERROR_CODES.FORBIDDEN);
  assert.equal(err.message, 'FORBIDDEN: destination is the open original');
});
