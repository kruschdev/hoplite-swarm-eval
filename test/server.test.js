import test from 'node:test';
import assert from 'node:assert/strict';
import { PriorityTaskQueue } from '../src/queue.js';
import { createQueueServer } from '../src/server.js';

async function withServer(queue, callback) {
  const server = createQueueServer(queue);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await callback(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test('tenant metrics, jobs, and dashboard are scoped to the requested tenant', async () => {
  const queue = new PriorityTaskQueue();
  queue.enqueue({ id: 'a1', tenantId: 'alpha', priority: 5, createdAtMs: 100 });
  queue.enqueue({ id: 'a2', tenantId: 'alpha', priority: 5, createdAtMs: 200 });
  queue.enqueue({ id: 'b1', tenantId: 'beta', priority: 5, createdAtMs: 300 });

  await withServer(queue, async (base) => {
    const metricsResponse = await fetch(`${base}/api/tenants/alpha/metrics`);
    assert.equal(metricsResponse.status, 200);
    const metricsBody = await metricsResponse.json();
    assert.equal(metricsBody.ok, true);
    assert.equal(metricsBody.tenantId, 'alpha');
    assert.equal(metricsBody.metrics.total, 2);

    const jobsResponse = await fetch(`${base}/api/jobs?tenantId=alpha`);
    assert.equal(jobsResponse.status, 200);
    const jobsBody = await jobsResponse.json();
    assert.deepEqual(jobsBody.jobs.map(({ id }) => id), ['a1', 'a2']);

    const dashboard = await fetch(`${base}/?tenantId=alpha`).then((response) => response.text());
    assert.match(dashboard, /Tenant: alpha/);
    assert.match(dashboard, /Total Jobs: 2/);
  });
});

test('tenant metrics decode names and escape them on the dashboard', async () => {
  const queue = new PriorityTaskQueue();
  const tenantId = '<img src="x">';
  queue.enqueue({ id: 'escaped', tenantId, priority: 5, createdAtMs: 100 });

  await withServer(queue, async (base) => {
    const metrics = await fetch(`${base}/api/tenants/${encodeURIComponent(tenantId)}/metrics`).then((response) => response.json());
    assert.equal(metrics.tenantId, tenantId);
    assert.equal(metrics.metrics.total, 1);

    const dashboard = await fetch(`${base}/?tenantId=${encodeURIComponent(tenantId)}`).then((response) => response.text());
    assert.match(dashboard, /Tenant: &lt;img src=&quot;x&quot;&gt;/);
    assert.doesNotMatch(dashboard, /<img src="x">/);
    assert.match(dashboard, /Total Jobs: 1/);
  });
});

test('unknown tenants return empty metrics; malformed and empty tenant IDs are rejected', async () => {
  const queue = new PriorityTaskQueue();

  await withServer(queue, async (base) => {
    const unknown = await fetch(`${base}/api/tenants/unknown/metrics`).then((response) => response.json());
    assert.equal(unknown.ok, true);
    assert.equal(unknown.metrics.total, 0);
    assert.equal(unknown.metrics.failureRate, 0);

    const malformed = await fetch(`${base}/api/tenants/%E0%A4%A/metrics`);
    assert.equal(malformed.status, 400);
    assert.deepEqual(await malformed.json(), { ok: false, error: 'bad_request' });

    for (const path of ['/api/jobs?tenantId=', '/?tenantId=']) {
      const response = await fetch(`${base}${path}`);
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), { ok: false, error: 'bad_request' });
    }

    const missing = await fetch(`${base}/missing`);
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { ok: false, error: 'not_found' });
  });
});
