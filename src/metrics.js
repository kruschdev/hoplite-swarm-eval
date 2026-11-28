import { DEFAULT_TENANT_ID, JOB_STATUS, validateJobRecord } from './schema.js';

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, idx))];
}

export function computeMetrics(records) {
  if (!Array.isArray(records)) {
    throw new TypeError('records must be an array');
  }
  const statusCounts = {
    [JOB_STATUS.QUEUED]: 0,
    [JOB_STATUS.RUNNING]: 0,
    [JOB_STATUS.COMPLETED]: 0,
    [JOB_STATUS.FAILED]: 0,
    [JOB_STATUS.CANCELLED]: 0,
  };
  const waits = [];
  const durations = [];

  for (const record of records) {
    validateJobRecord(record);
    statusCounts[record.status] = (statusCounts[record.status] ?? 0) + 1;
    if (typeof record.startedAtMs === 'number') {
      waits.push(Math.max(0, record.startedAtMs - record.createdAtMs));
    }
    if (typeof record.startedAtMs === 'number' && typeof record.finishedAtMs === 'number') {
      durations.push(Math.max(0, record.finishedAtMs - record.startedAtMs));
    }
  }

  durations.sort((a, b) => a - b);
  const terminal = statusCounts[JOB_STATUS.COMPLETED] + statusCounts[JOB_STATUS.FAILED];

  return {
    total: records.length,
    statusCounts,
    avgWaitMs: waits.length ? waits.reduce((a, b) => a + b, 0) / waits.length : 0,
    p50DurationMs: percentile(durations, 50),
    p95DurationMs: percentile(durations, 95),
    failureRate: terminal > 0 ? statusCounts[JOB_STATUS.FAILED] / terminal : 0,
  };
}

export function computeTenantMetrics(records) {
  if (!Array.isArray(records)) {
    throw new TypeError('records must be an array');
  }

  const grouped = new Map();
  for (const record of records) {
    const tenantId = record?.tenantId ?? DEFAULT_TENANT_ID;
    const tenantRecords = grouped.get(tenantId) ?? [];
    tenantRecords.push(record);
    grouped.set(tenantId, tenantRecords);
  }

  return Object.fromEntries(
    [...grouped].map(([tenantId, tenantRecords]) => [tenantId, computeMetrics(tenantRecords)]),
  );
}
