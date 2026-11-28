import test from 'node:test';
import assert from 'node:assert/strict';
import { JOB_STATUS, DEFAULT_TENANT_ID } from '../src/schema.js';
import { PriorityTaskQueue } from '../src/queue.js';

test('cancel queued jobs and return an independent copy', () => {
  const queue = new PriorityTaskQueue();
  queue.enqueue({ id: 'queued', createdAtMs: 10, tags: ['urgent'] });

  const cancelled = queue.cancel('queued', 20);
  assert.equal(cancelled.status, JOB_STATUS.CANCELLED);
  assert.equal(cancelled.finishedAtMs, 20);
  assert.equal(cancelled.startedAtMs, null);
  cancelled.tags.push('external');
  assert.deepEqual(queue.snapshot()[0].tags, ['urgent']);
});

test('cancel running jobs while preserving startedAtMs', () => {
  const queue = new PriorityTaskQueue();
  queue.enqueue({ id: 'running', createdAtMs: 10 });
  queue.claimNext(15);

  const cancelled = queue.cancel('running', 20);
  assert.equal(cancelled.status, JOB_STATUS.CANCELLED);
  assert.equal(cancelled.startedAtMs, 15);
  assert.equal(cancelled.finishedAtMs, 20);
});

test('cancellation rejects terminal and unknown jobs', () => {
  const queue = new PriorityTaskQueue();
  queue.enqueue({ id: 'completed', createdAtMs: 1 });
  queue.claimNext(2);
  queue.complete('completed', 3);

  queue.enqueue({ id: 'failed', maxAttempts: 1, createdAtMs: 4 });
  queue.claimNext(5);
  queue.fail('failed', 6);

  queue.enqueue({ id: 'cancelled', createdAtMs: 7 });
  queue.cancel('cancelled', 8);

  for (const id of ['completed', 'failed', 'cancelled']) {
    assert.throws(() => queue.cancel(id, 9), /Cannot cancel job/);
  }
  assert.throws(() => queue.cancel('unknown', 9), /Unknown job id/);
});

test('cancelled jobs cannot be claimed or failed', () => {
  const queue = new PriorityTaskQueue();
  queue.enqueue({ id: 'cancelled', createdAtMs: 1 });
  queue.cancel('cancelled', 2);

  assert.equal(queue.claimNext(3), null);
  assert.throws(() => queue.fail('cancelled', 4), /Cannot fail job/);
});

test('snapshot filters by tenant, tag, or both in enqueue order', () => {
  const queue = new PriorityTaskQueue();
  queue.enqueue({ id: 'first', tenantId: 'tenant-a', tags: ['blue', 'shared'], createdAtMs: 1 });
  queue.enqueue({ id: 'second', tenantId: 'tenant-b', tags: ['blue'], createdAtMs: 2 });
  queue.enqueue({ id: 'third', tenantId: 'tenant-a', tags: ['green', 'shared'], createdAtMs: 3 });
  queue.enqueue({ id: 'default', createdAtMs: 4 });

  assert.deepEqual(queue.snapshot({ tenantId: 'tenant-a' }).map((job) => job.id), ['first', 'third']);
  assert.deepEqual(queue.snapshot({ tag: 'blue' }).map((job) => job.id), ['first', 'second']);
  assert.deepEqual(queue.snapshot({ tenantId: 'tenant-a', tag: 'shared' }).map((job) => job.id), ['first', 'third']);
  assert.deepEqual(queue.snapshot({ tenantId: 'tenant-b', tag: 'shared' }), []);
  assert.deepEqual(queue.snapshot({ tenantId: 'missing' }), []);
  assert.equal(queue.snapshot().find((job) => job.id === 'default').tenantId, DEFAULT_TENANT_ID);
  assert.deepEqual(queue.snapshot().find((job) => job.id === 'default').tags, []);

  const copy = queue.snapshot()[0];
  copy.tags.push('mutated');
  assert.deepEqual(queue.snapshot()[0].tags, ['blue', 'shared']);
});
