import test from 'node:test';
import assert from 'node:assert/strict';
import { computeMetrics, computeTenantMetrics } from '../src/metrics.js';
import { createJobRecord, DEFAULT_TENANT_ID, JOB_STATUS } from '../src/schema.js';

function record(id, status, options = {}) {
  const job = createJobRecord({ id, ...options });
  job.status = status;
  job.startedAtMs = options.startedAtMs ?? null;
  job.finishedAtMs = options.finishedAtMs ?? null;
  return job;
}

test('status counts include cancelled records', () => {
  const metrics = computeMetrics([
    record('cancelled', JOB_STATUS.CANCELLED, { createdAtMs: 100 }),
  ]);

  assert.equal(metrics.statusCounts.cancelled, 1);
});

test('failure rate excludes cancelled records from its denominator', () => {
  const metrics = computeMetrics([
    record('complete', JOB_STATUS.COMPLETED, { createdAtMs: 100 }),
    record('failed', JOB_STATUS.FAILED, { createdAtMs: 200 }),
    record('cancelled', JOB_STATUS.CANCELLED, { createdAtMs: 300 }),
  ]);

  assert.equal(metrics.failureRate, 0.5);
});

test('all-cancelled records have a zero failure rate', () => {
  const metrics = computeMetrics([
    record('cancelled-1', JOB_STATUS.CANCELLED),
    record('cancelled-2', JOB_STATUS.CANCELLED),
  ]);

  assert.equal(metrics.failureRate, 0);
});

test('tenant metrics group records and use the default tenant when omitted', () => {
  const defaultTenantRecord = record('default-1', JOB_STATUS.COMPLETED);
  delete defaultTenantRecord.tenantId;
  const metrics = computeTenantMetrics([
    defaultTenantRecord,
    record('tenant-a-1', JOB_STATUS.FAILED, { tenantId: 'tenant-a' }),
    record('tenant-a-2', JOB_STATUS.CANCELLED, { tenantId: 'tenant-a' }),
  ]);

  assert.deepEqual(Object.keys(metrics).sort(), [DEFAULT_TENANT_ID, 'tenant-a'].sort());
  assert.equal(metrics[DEFAULT_TENANT_ID].total, 1);
  assert.equal(metrics[DEFAULT_TENANT_ID].statusCounts.completed, 1);
  assert.equal(metrics['tenant-a'].total, 2);
  assert.equal(metrics['tenant-a'].failureRate, 1);
  assert.equal(metrics['tenant-a'].statusCounts.cancelled, 1);
});

test('tenant metrics return an empty object for no records', () => {
  assert.deepEqual(computeTenantMetrics([]), {});
});

test('tenant metrics reject non-array input', () => {
  assert.throws(() => computeTenantMetrics(null), {
    name: 'TypeError',
    message: 'records must be an array',
  });
});
