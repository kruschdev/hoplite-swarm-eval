export const JOB_STATUS = Object.freeze({
  QUEUED: 'queued',
  RUNNING: 'running',
  COMPLETED: 'completed',
  FAILED: 'failed',
  EXPIRED: 'expired',
});

export const VALID_STATUSES = Object.freeze(Object.values(JOB_STATUS));

export function createJobRecord({
  id,
  priority = 5,
  maxAttempts = 3,
  createdAtMs = Date.now(),
  ttlMs,
}) {
  const record = {
    id,
    status: JOB_STATUS.QUEUED,
    priority,
    createdAtMs,
    startedAtMs: null,
    finishedAtMs: null,
    attempts: 0,
    maxAttempts,
  };
  if (ttlMs !== undefined) record.ttlMs = ttlMs;
  validateJobRecord(record);
  return record;
}

export function validateJobRecord(record) {
  if (!record || typeof record !== 'object') {
    throw new TypeError('JobRecord must be an object');
  }
  if (typeof record.id !== 'string' || record.id.trim().length === 0) {
    throw new TypeError('JobRecord.id must be a non-empty string');
  }
  if (!VALID_STATUSES.includes(record.status)) {
    throw new RangeError(`Invalid JobRecord.status: ${record.status}`);
  }
  if (!Number.isInteger(record.priority) || record.priority < 1 || record.priority > 10) {
    throw new RangeError('JobRecord.priority must be an integer between 1 and 10');
  }
  if (!Number.isInteger(record.attempts) || record.attempts < 0) {
    throw new RangeError('JobRecord.attempts must be a non-negative integer');
  }
  if (!Number.isInteger(record.maxAttempts) || record.maxAttempts < 1) {
    throw new RangeError('JobRecord.maxAttempts must be an integer >= 1');
  }
  if (typeof record.createdAtMs !== 'number' || !Number.isFinite(record.createdAtMs)) {
    throw new TypeError('JobRecord.createdAtMs must be a finite number');
  }
  if (record.ttlMs !== undefined && (typeof record.ttlMs !== 'number' || !Number.isFinite(record.ttlMs) || record.ttlMs < 0)) {
    throw new RangeError('JobRecord.ttlMs must be a non-negative finite number');
  }
  return record;
}
