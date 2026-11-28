import test from 'node:test';
import assert from 'node:assert/strict';
import { JOB_STATUS } from '../src/schema.js';
import { PriorityTaskQueue } from '../src/queue.js';
import { createQueueServer } from '../src/server.js';

test('claimNext expires overdue queued jobs before choosing by priority', () => {
  const queue = new PriorityTaskQueue();
  queue.enqueue({ id: 'boundary', priority: 9, createdAtMs: 100, ttlMs: 50 });
  queue.enqueue({ id: 'no-ttl', priority: 8, createdAtMs: 100 });

  const claimed = queue.claimNext(150);
  assert.equal(claimed.id, 'boundary');
  assert.equal(queue.expiredJobs().length, 0);
  const next = queue.claimNext(151);
  assert.equal(next.id, 'no-ttl');

  const expiredQueue = new PriorityTaskQueue();
  expiredQueue.enqueue({ id: 'stale', priority: 10, createdAtMs: 100, ttlMs: 50 });
  expiredQueue.enqueue({ id: 'fresh', priority: 1, createdAtMs: 150 });

  const fresh = expiredQueue.claimNext(151);
  assert.equal(fresh.id, 'fresh');
  assert.deepEqual(expiredQueue.expiredJobs().map(({ id, status }) => ({ id, status })), [
    { id: 'stale', status: JOB_STATUS.EXPIRED },
  ]);
  assert.equal(expiredQueue.snapshot()[0].finishedAtMs, 151);
});

test('expired jobs are returned by the HTTP endpoint', async () => {
  const queue = new PriorityTaskQueue();
  queue.enqueue({ id: 'stale', createdAtMs: 100, ttlMs: 10 });
  queue.claimNext(111);
  const server = createQueueServer(queue);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const response = await fetch(`http://127.0.0.1:${port}/api/jobs/expired`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.jobs.length, 1);
    assert.equal(body.jobs[0].id, 'stale');
    assert.equal(body.jobs[0].status, JOB_STATUS.EXPIRED);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
