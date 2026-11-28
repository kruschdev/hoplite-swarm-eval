import { JOB_STATUS, createJobRecord, validateJobRecord } from './schema.js';

export class PriorityTaskQueue {
  #jobs = new Map();
  #order = [];

  enqueue(input) {
    const record = createJobRecord(input);
    if (this.#jobs.has(record.id)) {
      throw new Error(`Duplicate job id: ${record.id}`);
    }
    this.#jobs.set(record.id, record);
    this.#order.push(record.id);
    return this.#copyJob(record);
  }

  claimNext(nowMs = Date.now()) {
    let best = null;
    for (const id of this.#order) {
      const job = this.#jobs.get(id);
      if (!job || job.status !== JOB_STATUS.QUEUED) continue;
      if (!best || job.priority > best.priority) {
        best = job;
      }
    }
    if (!best) return null;
    best.status = JOB_STATUS.RUNNING;
    best.startedAtMs = nowMs;
    best.attempts += 1;
    validateJobRecord(best);
    return this.#copyJob(best);
  }

  complete(id, nowMs = Date.now()) {
    const job = this.#requireJob(id);
    if (job.status !== JOB_STATUS.RUNNING) {
      throw new Error(`Cannot complete job ${id} from status ${job.status}`);
    }
    job.status = JOB_STATUS.COMPLETED;
    job.finishedAtMs = nowMs;
    validateJobRecord(job);
    return this.#copyJob(job);
  }

  cancel(id, nowMs = Date.now()) {
    const job = this.#requireJob(id);
    if (job.status !== JOB_STATUS.QUEUED && job.status !== JOB_STATUS.RUNNING) {
      throw new Error(`Cannot cancel job ${id} from status ${job.status}`);
    }
    job.status = JOB_STATUS.CANCELLED;
    job.finishedAtMs = nowMs;
    validateJobRecord(job);
    return this.#copyJob(job);
  }

  fail(id, nowMs = Date.now()) {
    const job = this.#requireJob(id);
    if (job.status !== JOB_STATUS.RUNNING) {
      throw new Error(`Cannot fail job ${id} from status ${job.status}`);
    }
    if (job.attempts < job.maxAttempts) {
      job.status = JOB_STATUS.QUEUED;
      job.startedAtMs = null;
      job.finishedAtMs = null;
    } else {
      job.status = JOB_STATUS.FAILED;
      job.finishedAtMs = nowMs;
    }
    validateJobRecord(job);
    return this.#copyJob(job);
  }

  snapshot({ tenantId, tag } = {}) {
    return this.#order
      .map((id) => this.#jobs.get(id))
      .filter((job) => (tenantId === undefined || job.tenantId === tenantId)
        && (tag === undefined || job.tags.includes(tag)))
      .map((job) => this.#copyJob(job));
  }

  #copyJob(job) {
    return { ...job, tags: [...job.tags] };
  }

  #requireJob(id) {
    const job = this.#jobs.get(id);
    if (!job) throw new Error(`Unknown job id: ${id}`);
    return job;
  }
}
