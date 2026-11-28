import test from 'node:test';
import assert from 'node:assert/strict';
import { WeightedFairScheduler } from '../src/scheduler.js';

function setup(options = {}, start = 0) {
  let now = start;
  const scheduler = new WeightedFairScheduler({ ...options, clock: () => now });
  return { scheduler, advance: (ms) => { now += ms; } };
}

test('backlogged flows receive their configured shares regardless of enqueue order', () => {
  const { scheduler } = setup({ weights: { medium: 3, high: 7 } });
  const shares = { low: 1, medium: 3, high: 7 };
  const counts = { low: 0, medium: 0, high: 0 };
  for (const flow of ['high', 'low', 'medium']) {
    for (let i = 0; i < 800; i++) scheduler.enqueue({ id: `${flow}-${i}`, flow });
  }
  for (let round = 1; round <= 100; round++) {
    for (let i = 0; i < 11; i++) {
      const claim = scheduler.claimNext();
      assert.equal(claim.id, `${claim.flow}-${counts[claim.flow]++}`);
      scheduler.complete(claim.id);
    }
    for (const flow of Object.keys(shares)) assert.equal(counts[flow], round * shares[flow]);
  }
});

test('equal finish tags break ties by ready insertion order, even across weights', () => {
  const { scheduler } = setup({ weights: { fast: 2 } });
  scheduler.enqueue({ id: 'a', flow: 'slow' });
  scheduler.enqueue({ id: 'b', flow: 'other' });
  scheduler.enqueue({ id: 'c', flow: 'fast' });
  scheduler.enqueue({ id: 'd', flow: 'fast' });
  assert.deepEqual(Array.from({ length: 4 }, () => scheduler.claimNext().id), ['c', 'a', 'b', 'd']);
  assert.equal(scheduler.claimNext(), null);
});

test('a late flow starts at current virtual time and does not inherit idle credit', () => {
  const { scheduler } = setup();
  for (let i = 0; i < 10; i++) scheduler.enqueue({ id: `old-${i}`, flow: 'old' });
  for (let i = 0; i < 5; i++) assert.equal(scheduler.claimNext().id, `old-${i}`);
  scheduler.enqueue({ id: 'new', flow: 'new' });
  assert.equal(scheduler.claimNext().id, 'old-5');
  assert.equal(scheduler.claimNext().id, 'new');
  assert.equal(scheduler.claimNext().id, 'old-6');
});

test('retries are eligible exactly at the capped exponential deadlines measured from failure', () => {
  const { scheduler, advance } = setup({ baseDelayMs: 10, maxDelayMs: 25 }, 100);
  scheduler.enqueue({ id: 'retry', maxAttempts: 5 });
  assert.equal(scheduler.claimNext().createdAtMs, 100);
  for (const [index, delay] of [10, 20, 25, 25].entries()) {
    advance(3);
    const retry = scheduler.fail('retry');
    assert.equal(retry.status, 'queued');
    assert.equal(retry.startedAtMs, null);
    assert.equal(retry.finishedAtMs, null);
    if (index === 0) {
      assert.equal(retry.readyAtMs, 113);
      scheduler.enqueue({ id: 'fresh' });
      assert.equal(scheduler.claimNext().id, 'fresh');
      scheduler.complete('fresh');
    }
    advance(delay - 1);
    assert.equal(scheduler.claimNext(), null);
    advance(1);
    const claimed = scheduler.claimNext();
    assert.equal(claimed.id, 'retry');
    assert.equal(claimed.startedAtMs, retry.readyAtMs);
    assert.equal(claimed.attempts, index + 2);
  }
  assert.equal(scheduler.complete('retry').status, 'completed');
  assert.deepEqual(scheduler.deadLetters(), []);
});

test('overdue retries enter fairness in deadline order and ties use failure order', () => {
  const { scheduler, advance } = setup({ baseDelayMs: 10 });
  for (const id of ['a', 'b', 'c', 'd']) scheduler.enqueue({ id });
  for (const id of ['a', 'b', 'c', 'd']) assert.equal(scheduler.claimNext().id, id);
  scheduler.fail('d');
  scheduler.fail('b');
  advance(5);
  scheduler.fail('a');
  scheduler.fail('c');
  advance(20);
  scheduler.enqueue({ id: 'new' });
  assert.deepEqual(
    Array.from({ length: 5 }, () => scheduler.claimNext().id),
    ['d', 'b', 'a', 'c', 'new'],
  );
});

test('a later failure with an earlier deadline is promoted first', () => {
  const { scheduler, advance } = setup({ baseDelayMs: 10 });
  scheduler.enqueue({ id: 'second-attempt' });
  scheduler.fail(scheduler.claimNext().id);
  advance(10);
  assert.equal(scheduler.claimNext().attempts, 2);
  assert.equal(scheduler.fail('second-attempt').readyAtMs, 30);
  advance(5);
  scheduler.enqueue({ id: 'first-attempt' });
  assert.equal(scheduler.fail(scheduler.claimNext().id).readyAtMs, 25);
  advance(10);
  assert.equal(scheduler.claimNext().id, 'first-attempt');
  assert.equal(scheduler.claimNext(), null);
  advance(5);
  assert.equal(scheduler.claimNext().id, 'second-attempt');
});

test('exhausted jobs enter the dead-letter queue once, in terminal failure order', () => {
  const { scheduler, advance } = setup({ baseDelayMs: 10 }, 100);
  scheduler.enqueue({ id: 'later', maxAttempts: 2 });
  scheduler.enqueue({ id: 'immediate', maxAttempts: 1 });
  scheduler.claimNext();
  scheduler.claimNext();
  scheduler.fail('later');
  assert.throws(() => scheduler.fail('later'), /from status queued/);
  const immediate = scheduler.fail('immediate');
  assert.equal(immediate.status, 'failed');
  assert.equal(immediate.finishedAtMs, 100);
  assert.deepEqual(scheduler.deadLetters(), [immediate]);

  advance(10);
  assert.equal(scheduler.claimNext().attempts, 2);
  const later = scheduler.fail('later');
  assert.equal(later.status, 'failed');
  assert.equal(later.finishedAtMs, 110);
  assert.throws(() => scheduler.fail('later'), /from status failed/);
  assert.throws(() => scheduler.complete('later'), /from status failed/);
  assert.throws(() => scheduler.complete('missing'), /Unknown job id/);
  assert.deepEqual(scheduler.deadLetters(), [immediate, later]);

  scheduler.deadLetters()[0].status = 'queued';
  scheduler.snapshot()[0].status = 'queued';
  advance(1000);
  assert.equal(scheduler.claimNext(), null);
  assert.deepEqual(scheduler.deadLetters(), [immediate, later]);
  assert.deepEqual(scheduler.snapshot(), [later, immediate]);
});

test('bad configuration or jobs are rejected without enqueuing duplicates', () => {
  for (const options of [
    { weights: { a: 0 } }, { weights: { a: Infinity } }, { clock: 0 },
    { baseDelayMs: 0 }, { baseDelayMs: 10, maxDelayMs: 9 }, { jitterSeed: -1 },
  ]) assert.throws(() => new WeightedFairScheduler(options));
  const { scheduler } = setup();
  assert.throws(() => scheduler.enqueue({ id: '' }), /id must/);
  assert.throws(() => scheduler.enqueue({ id: 'a', flow: '' }), /flow must/);
  assert.throws(() => scheduler.enqueue({ id: 'a', maxAttempts: 0 }), /maxAttempts/);
  scheduler.enqueue({ id: 'a' }).attempts = 100;
  assert.throws(() => scheduler.enqueue({ id: 'a' }), /Duplicate job id/);
  assert.equal(scheduler.claimNext().attempts, 1);
  assert.equal(scheduler.claimNext(), null);
});

test('seeded jitter stays within the delay window and reproduces the full trace', () => {
  function run(jitterSeed) {
    const { scheduler, advance } = setup({ baseDelayMs: 100, jitterSeed });
    const trace = [];
    for (let i = 0; i < 12; i++) scheduler.enqueue({ id: String(i), maxAttempts: 2 });
    for (let i = 0; i < 12; i++) {
      const retry = scheduler.fail(scheduler.claimNext().id);
      assert.ok(retry.readyAtMs >= 50 && retry.readyAtMs < 100);
      trace.push(retry);
    }
    for (let i = 0; i < 100; i++) {
      let job;
      while ((job = scheduler.claimNext()) !== null) {
        assert.equal(job.attempts, 2);
        assert.equal(job.startedAtMs, job.readyAtMs);
        trace.push(scheduler.fail(job.id));
      }
      advance(1);
    }
    assert.equal(trace.length, 24);
    return trace;
  }

  const zero = run(0);
  assert.deepEqual(run(0), zero);
  assert.notDeepEqual(run(1), zero);
});

test('stress: 20,000 jobs and mixed retries produce exactly one terminal outcome per job', () => {
  const { scheduler, advance } = setup({ weights: { fast: 4 }, baseDelayMs: 2, maxDelayMs: 4 });
  const total = 20_000;
  const attempts = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    scheduler.enqueue({ id: String(i), flow: i % 2 ? 'fast' : 'slow' });
  }
  let claims = 0;
  for (let tick = 0; tick <= 6; tick++) {
    let job;
    while ((job = scheduler.claimNext()) !== null) {
      const i = Number(job.id);
      assert.equal(job.attempts, ++attempts[i]);
      assert.ok(job.attempts <= (i % 5 === 0 ? 3 : i % 3 === 0 ? 2 : 1));
      if (i % 5 === 0 || (i % 3 === 0 && job.attempts === 1)) scheduler.fail(job.id);
      else scheduler.complete(job.id);
      claims++;
    }
    advance(1);
  }
  assert.equal(scheduler.claimNext(), null);
  assert.equal(claims, 33_333);
  assert.equal(scheduler.deadLetters().length, total / 5);
  const jobs = scheduler.snapshot();
  assert.equal(jobs.length, total);
  for (const job of jobs) {
    const i = Number(job.id);
    assert.equal(job.status, i % 5 === 0 ? 'failed' : 'completed');
    assert.equal(job.attempts, i % 5 === 0 ? 3 : i % 3 === 0 ? 2 : 1);
  }
});
