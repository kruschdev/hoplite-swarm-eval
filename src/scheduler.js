import { JOB_STATUS } from './schema.js';

class MinHeap {
  #items = [];
  #compare;

  constructor(compare) {
    this.#compare = compare;
  }

  peek() {
    return this.#items[0];
  }

  push(item) {
    const items = this.#items;
    let index = items.length;
    items.push(item);
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (this.#compare(items[parent], item) <= 0) break;
      items[index] = items[parent];
      index = parent;
    }
    items[index] = item;
  }

  pop() {
    const items = this.#items;
    const first = items[0];
    const last = items.pop();
    if (!items.length) return first;

    let index = 0;
    while (2 * index + 1 < items.length) {
      let child = 2 * index + 1;
      if (child + 1 < items.length && this.#compare(items[child + 1], items[child]) < 0) {
        child += 1;
      }
      if (this.#compare(last, items[child]) <= 0) break;
      items[index] = items[child];
      index = child;
    }
    items[index] = last;
    return first;
  }
}

function requirePositiveInteger(value, name) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
}

// One unit of service per claimed attempt. Weights are keyed by flow; an omitted
// weight is 1. The clock returns monotonic integer milliseconds. By default
// backoff has no jitter; a uint32 seed enables jitter in the upper half of each delay.
// maxAttempts includes the initial claim; deadLetters() lists terminal failures.
export class WeightedFairScheduler {
  #clock;
  #weights;
  #baseDelayMs;
  #maxDelayMs;
  #jitterState;
  #jobs = new Map();
  #deadLetters = [];
  #ready = new MinHeap((a, b) => a.finish - b.finish || a.sequence - b.sequence);
  #delayed = new MinHeap((a, b) => a.job.readyAtMs - b.job.readyAtMs || a.sequence - b.sequence);
  #sequence = 0;
  #flows = new Map();
  #activeWeight = 0n;
  #virtualTime = 0;

  constructor({
    clock = Date.now,
    weights = {},
    baseDelayMs = 100,
    maxDelayMs = 30_000,
    jitterSeed,
  } = {}) {
    if (typeof clock !== 'function') throw new TypeError('clock must be a function');
    this.#weights = new Map(Object.entries(weights));
    for (const weight of this.#weights.values()) requirePositiveInteger(weight, 'weight');
    requirePositiveInteger(baseDelayMs, 'baseDelayMs');
    requirePositiveInteger(maxDelayMs, 'maxDelayMs');
    if (maxDelayMs < baseDelayMs) throw new RangeError('maxDelayMs must be at least baseDelayMs');
    if (jitterSeed !== undefined &&
        (!Number.isInteger(jitterSeed) || jitterSeed < 0 || jitterSeed > 0xffffffff)) {
      throw new RangeError('jitterSeed must be an unsigned 32-bit integer');
    }
    this.#clock = clock;
    this.#baseDelayMs = baseDelayMs;
    this.#maxDelayMs = maxDelayMs;
    this.#jitterState = jitterSeed;
  }

  enqueue({ id, flow = 'default', maxAttempts = 3 }) {
    if (typeof id !== 'string' || !id.trim()) throw new TypeError('id must be a non-empty string');
    if (typeof flow !== 'string' || !flow.trim()) throw new TypeError('flow must be a non-empty string');
    requirePositiveInteger(maxAttempts, 'maxAttempts');
    if (this.#jobs.has(id)) throw new Error(`Duplicate job id: ${id}`);

    const now = this.#clock();
    this.#promoteRetries(now);
    const job = {
      id, flow, maxAttempts, attempts: 0, status: JOB_STATUS.QUEUED,
      createdAtMs: now, readyAtMs: now, startedAtMs: null, finishedAtMs: null,
    };
    this.#jobs.set(id, job);
    this.#makeReady(job);
    return { ...job };
  }

  claimNext() {
    const now = this.#clock();
    this.#promoteRetries(now);
    const entry = this.#ready.pop();
    if (!entry) return null;

    const { job, flow } = entry;
    this.#virtualTime += 1 / Number(this.#activeWeight);
    if (--flow.pending === 0) this.#activeWeight -= BigInt(flow.weight);
    if (!this.#ready.peek()) {
      this.#virtualTime = 0;
      this.#flows.clear();
    }
    job.status = JOB_STATUS.RUNNING;
    job.startedAtMs = now;
    job.attempts += 1;
    return { ...job };
  }

  complete(id) {
    const job = this.#requireRunning(id, 'complete');
    job.finishedAtMs = this.#clock();
    job.status = JOB_STATUS.COMPLETED;
    return { ...job };
  }

  fail(id) {
    const job = this.#requireRunning(id, 'fail');
    const now = this.#clock();
    if (job.attempts === job.maxAttempts) {
      job.status = JOB_STATUS.FAILED;
      job.finishedAtMs = now;
      this.#deadLetters.push(job);
    } else {
      const delay = Math.min(this.#maxDelayMs, this.#baseDelayMs * 2 ** (job.attempts - 1));
      let retryDelay = delay;
      if (this.#jitterState !== undefined) {
        this.#jitterState = (Math.imul(this.#jitterState, 1664525) + 1013904223) >>> 0;
        retryDelay = Math.max(1, Math.floor(delay * (0.5 + this.#jitterState / 2 ** 33)));
      }
      job.readyAtMs = now + retryDelay;
      job.startedAtMs = null;
      job.status = JOB_STATUS.QUEUED;
      this.#delayed.push({ job, sequence: this.#sequence++ });
    }
    return { ...job };
  }

  snapshot() {
    return Array.from(this.#jobs.values(), (job) => ({ ...job }));
  }

  deadLetters() {
    return this.#deadLetters.map((job) => ({ ...job }));
  }

  #makeReady(job) {
    let flow = this.#flows.get(job.flow);
    if (!flow) {
      flow = { weight: this.#weights.get(job.flow) ?? 1, pending: 0, start: 0, units: 0, finish: 0 };
      this.#flows.set(job.flow, flow);
    }
    if (flow.pending++ === 0) this.#activeWeight += BigInt(flow.weight);
    // Keep a common origin for consecutive finish tags to avoid cumulative rounding.
    if (this.#virtualTime > flow.finish) {
      flow.start = this.#virtualTime;
      flow.units = 0;
    }
    flow.finish = flow.start + ++flow.units / flow.weight;
    this.#ready.push({ job, flow, finish: flow.finish, sequence: this.#sequence++ });
  }

  #promoteRetries(now) {
    while (this.#delayed.peek()?.job.readyAtMs <= now) {
      this.#makeReady(this.#delayed.pop().job);
    }
  }

  #requireRunning(id, action) {
    const job = this.#jobs.get(id);
    if (!job) throw new Error(`Unknown job id: ${id}`);
    if (job.status !== JOB_STATUS.RUNNING) {
      throw new Error(`Cannot ${action} job ${id} from status ${job.status}`);
    }
    return job;
  }
}
