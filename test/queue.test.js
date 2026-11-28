import test from 'node:test';
import assert from 'node:assert/strict';
import { JOB_STATUS, createJobRecord, validateJobRecord } from '../src/schema.js';
import { PriorityTaskQueue } from '../src/queue.js';
import { computeMetrics, computeTenantMetrics } from '../src/metrics.js';
import { createQueueServer } from '../src/server.js';

test('priority ordering, FIFO tie-break, retries, and metrics', () => {
  const q = new PriorityTaskQueue();
  q.enqueue({ id: 'low', priority: 2, maxAttempts: 2, createdAtMs: 100 });
  q.enqueue({ id: 'high-1', priority: 9, maxAttempts: 2, createdAtMs: 200 });
  q.enqueue({ id: 'high-2', priority: 9, maxAttempts: 1, createdAtMs: 300 });

  const first = q.claimNext(500);
  assert.equal(first.id, 'high-1');
  assert.equal(first.status, JOB_STATUS.RUNNING);
  q.complete(first.id, 900);

  const second = q.claimNext(1000);
  assert.equal(second.id, 'high-2');
  const failed = q.fail(second.id, 1300);
  assert.equal(failed.status, JOB_STATUS.FAILED);

  const third = q.claimNext(1400);
  assert.equal(third.id, 'low');
  const requeued = q.fail(third.id, 1500);
  assert.equal(requeued.status, JOB_STATUS.QUEUED);

  const metrics = computeMetrics(q.snapshot());
  assert.equal(metrics.total, 3);
  assert.equal(metrics.statusCounts.completed, 1);
  assert.equal(metrics.statusCounts.failed, 1);
  assert.equal(metrics.statusCounts.queued, 1);
  assert.equal(metrics.failureRate, 0.5);
});

test('jobs default and validate tenant and tag fields', () => {
  const defaults = createJobRecord({ id: 'defaults' });
  assert.equal(defaults.tenantId, 'default');
  assert.deepEqual(defaults.tags, []);

  const tagged = createJobRecord({ id: 'tagged', tenantId: 'acme', tags: ['urgent'] });
  assert.equal(tagged.tenantId, 'acme');
  assert.deepEqual(tagged.tags, ['urgent']);
  assert.equal(validateJobRecord(tagged), tagged);

  assert.throws(() => createJobRecord({ id: 'bad-tenant', tenantId: 42 }));
  assert.throws(() => createJobRecord({ id: 'bad-tags', tags: 'urgent' }));
  assert.throws(() => validateJobRecord({ ...tagged, tenantId: '' }));
  assert.throws(() => validateJobRecord({ ...tagged, tags: [1] }));
});

test('cancellation handles queued and running jobs and rejects terminal or unknown jobs', () => {
  const q = new PriorityTaskQueue();
  q.enqueue({ id: 'queued' });
  q.enqueue({ id: 'running' });
  q.enqueue({ id: 'completed' });
  q.enqueue({ id: 'failed', maxAttempts: 1 });

  assert.equal(q.cancel('queued', 100).status, JOB_STATUS.CANCELLED);
  assert.equal(q.claimNext(200).id, 'running');
  assert.equal(q.cancel('running', 300).status, JOB_STATUS.CANCELLED);

  assert.equal(q.claimNext(400).id, 'completed');
  q.complete('completed', 500);
  assert.equal(q.claimNext(600).id, 'failed');
  q.fail('failed', 700);
  assert.throws(() => q.cancel('completed', 800));
  assert.throws(() => q.cancel('failed', 800));
  assert.throws(() => q.cancel('missing', 800));
});

test('tenant and tag filters and cancellation metrics are isolated correctly', () => {
  const q = new PriorityTaskQueue();
  q.enqueue({ id: 'alpha-cancelled', tenantId: 'alpha', tags: ['blue'] });
  q.enqueue({ id: 'alpha-failed', tenantId: 'alpha', tags: ['red'], maxAttempts: 1 });
  q.enqueue({ id: 'beta-queued', tenantId: 'beta', tags: ['blue'] });
  q.cancel('alpha-cancelled', 100);
  q.claimNext(200);
  q.fail('alpha-failed', 300);

  assert.deepEqual(q.snapshot({ tenantId: 'alpha' }).map((job) => job.id), ['alpha-cancelled', 'alpha-failed']);
  assert.deepEqual(q.snapshot({ tag: 'blue' }).map((job) => job.id), ['alpha-cancelled', 'beta-queued']);
  assert.deepEqual(q.snapshot({ tenantId: 'alpha', tag: 'blue' }).map((job) => job.id), ['alpha-cancelled']);

  const metrics = computeMetrics(q.snapshot());
  assert.equal(metrics.statusCounts.cancelled, 1);
  assert.equal(metrics.failureRate, 1);
  const byTenant = computeTenantMetrics(q.snapshot());
  assert.equal(byTenant.alpha.total, 2);
  assert.equal(byTenant.alpha.statusCounts.cancelled, 1);
  assert.equal(byTenant.alpha.failureRate, 1);
  assert.equal(byTenant.beta.total, 1);
});

test('http server serves global and tenant-filtered jobs, metrics, and dashboard', async () => {
  const q = new PriorityTaskQueue();
  q.enqueue({ id: 'alpha-1', tenantId: 'alpha', tags: ['urgent'], priority: 5, createdAtMs: 1000 });
  q.enqueue({ id: 'alpha-2', tenantId: 'alpha', priority: 5, createdAtMs: 1000 });
  q.enqueue({ id: 'beta-1', tenantId: 'beta', priority: 5, createdAtMs: 1000 });
  const server = createQueueServer(q);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;
    const health = await fetch(`${base}/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    const jobs = await fetch(`${base}/api/jobs`).then((r) => r.json());
    assert.equal(jobs.jobs.length, 3);
    const tenantJobs = await fetch(`${base}/api/jobs?tenantId=alpha`).then((r) => r.json());
    assert.deepEqual(tenantJobs.jobs.map((job) => job.id), ['alpha-1', 'alpha-2']);
    const globalMetrics = await fetch(`${base}/api/metrics`).then((r) => r.json());
    assert.equal(globalMetrics.metrics.total, 3);
    const tenantMetrics = await fetch(`${base}/api/tenants/alpha/metrics`).then((r) => r.json());
    assert.equal(tenantMetrics.tenantId, 'alpha');
    assert.equal(tenantMetrics.metrics.total, 2);
    const dashboard = await fetch(`${base}/?tenantId=alpha`).then((r) => r.text());
    assert.match(dashboard, /Total Jobs: 2/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
