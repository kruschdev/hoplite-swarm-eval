import test from 'node:test';
import assert from 'node:assert/strict';
import { JOB_STATUS } from '../src/schema.js';
import { PriorityTaskQueue } from '../src/queue.js';
import { computeMetrics } from '../src/metrics.js';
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

test('http server serves health, jobs, metrics, and dashboard', async () => {
  const q = new PriorityTaskQueue();
  q.enqueue({ id: 'j1', priority: 5, createdAtMs: 1000 });
  const server = createQueueServer(q);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const health = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    const metricsRes = await fetch(`http://127.0.0.1:${port}/api/metrics`).then((r) => r.json());
    assert.equal(metricsRes.metrics.total, 1);
    const jobsRes = await fetch(`http://127.0.0.1:${port}/api/jobs`).then((r) => r.json());
    assert.equal(jobsRes.ok, true);
    assert.equal(jobsRes.jobs.length, 1);

    const htmlRes = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /Task Queue Dashboard/);
    assert.match(html, /Total Jobs: 1 \| Failure Rate: 0\.0%/);
    assert.match(html, /color-scheme:\s*dark/);
    assert.match(html, /\/api\/metrics/);
    assert.match(html, /\/api\/jobs/);
    assert.match(html, /Last updated:/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
