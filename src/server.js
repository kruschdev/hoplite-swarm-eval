import http from 'node:http';
import { PriorityTaskQueue } from './queue.js';
import { computeMetrics } from './metrics.js';

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatMs(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

function renderDashboardHtml(jobs, metrics) {
  const counts = metrics.statusCounts ?? {
    queued: 0,
    running: 0,
    completed: 0,
    failed: 0,
  };
  const failurePct = `${(metrics.failureRate * 100).toFixed(1)}%`;
  const initialUpdated = new Date().toISOString();

  const rowsHtml = jobs.length
    ? jobs
        .map((job) => {
          const waitMs =
            typeof job.startedAtMs === 'number'
              ? Math.max(0, job.startedAtMs - job.createdAtMs)
              : null;
          const durationMs =
            typeof job.startedAtMs === 'number' && typeof job.finishedAtMs === 'number'
              ? Math.max(0, job.finishedAtMs - job.startedAtMs)
              : null;
          const status = escapeHtml(job.status);
          return `<tr data-status="${status}">
            <td class="mono job-id">${escapeHtml(job.id)}</td>
            <td><span class="status-badge status-${status}">${status}</span></td>
            <td><span class="priority-pill">P${escapeHtml(job.priority)}</span></td>
            <td class="mono">${escapeHtml(job.attempts)} / ${escapeHtml(job.maxAttempts)}</td>
            <td class="mono">${formatMs(waitMs)}</td>
            <td class="mono">${formatMs(durationMs)}</td>
          </tr>`;
        })
        .join('\n')
    : `<tr><td colspan="6" class="empty-row">No jobs in queue</td></tr>`;

  return `<!doctype html>
<html lang="en" class="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Task Queue Eval — Dashboard</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #090d16;
      --bg-elevated: #111827;
      --bg-card: #151e31;
      --bg-hover: #1c2841;
      --border: #24324d;
      --text: #f3f6fc;
      --text-muted: #93a4c3;
      --accent: #38bdf8;
      --queued: #f59e0b;
      --running: #38bdf8;
      --completed: #10b981;
      --failed: #f43f5e;
      --shadow: 0 12px 32px -8px rgba(0, 0, 0, 0.55);
    }
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }
    body {
      background: radial-gradient(circle at top right, #16223b 0%, var(--bg) 55%);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
      line-height: 1.5;
      min-height: 100vh;
      padding: 1.5rem;
    }
    .mono {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
    .container {
      max-width: 1200px;
      margin: 0 auto;
      display: flex;
      flex-direction: column;
      gap: 1.25rem;
    }
    .header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 1rem;
      background: rgba(21, 30, 49, 0.85);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 1.25rem 1.5rem;
      box-shadow: var(--shadow);
      backdrop-filter: blur(8px);
    }
    .title-group h1 {
      font-size: 1.45rem;
      font-weight: 700;
      letter-spacing: -0.02em;
      display: flex;
      align-items: center;
      gap: 0.65rem;
    }
    .subtitle {
      color: var(--text-muted);
      font-size: 0.875rem;
      margin-top: 0.2rem;
    }
    .controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.75rem;
    }
    .live-indicator {
      display: inline-flex;
      align-items: center;
      gap: 0.45rem;
      padding: 0.35rem 0.75rem;
      border-radius: 999px;
      font-size: 0.8rem;
      font-weight: 600;
      background: rgba(16, 185, 129, 0.14);
      color: #34d399;
      border: 1px solid rgba(16, 185, 129, 0.35);
    }
    .live-indicator.is-error {
      background: rgba(244, 63, 94, 0.16);
      color: #fb7185;
      border-color: rgba(244, 63, 94, 0.4);
    }
    .live-indicator.is-paused {
      background: rgba(147, 164, 195, 0.14);
      color: var(--text-muted);
      border-color: rgba(147, 164, 195, 0.3);
    }
    .pulse-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: currentColor;
      box-shadow: 0 0 8px currentColor;
    }
    .last-updated {
      color: var(--text-muted);
      font-size: 0.82rem;
    }
    .btn, .select {
      background: var(--bg-elevated);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 0.4rem 0.75rem;
      font-size: 0.82rem;
      font-weight: 500;
      cursor: pointer;
      transition: background 0.15s, border-color 0.15s;
    }
    .btn:hover, .select:hover {
      background: var(--bg-hover);
      border-color: var(--accent);
    }
    .error-banner {
      display: none;
      align-items: center;
      justify-content: space-between;
      gap: 1rem;
      background: rgba(244, 63, 94, 0.14);
      border: 1px solid rgba(244, 63, 94, 0.45);
      color: #fecdd3;
      padding: 0.85rem 1.15rem;
      border-radius: 12px;
      font-size: 0.875rem;
    }
    .error-banner.visible {
      display: flex;
    }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
      gap: 1rem;
    }
    .card {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 1.15rem 1.25rem;
      box-shadow: var(--shadow);
    }
    .kpi-label {
      color: var(--text-muted);
      font-size: 0.78rem;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      font-weight: 600;
    }
    .kpi-value {
      font-size: 1.65rem;
      font-weight: 700;
      margin-top: 0.35rem;
      letter-spacing: -0.02em;
      white-space: nowrap;
    }
    .kpi-sub {
      color: var(--text-muted);
      font-size: 0.8rem;
      margin-top: 0.3rem;
    }
    .status-strip {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 0.75rem;
    }
    .status-tile {
      background: var(--bg-elevated);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 0.85rem 1rem;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .status-tile-label {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      font-size: 0.85rem;
      color: var(--text-muted);
      font-weight: 500;
    }
    .status-dot {
      width: 9px;
      height: 9px;
      border-radius: 50%;
    }
    .dot-queued { background: var(--queued); }
    .dot-running { background: var(--running); }
    .dot-completed { background: var(--completed); }
    .dot-failed { background: var(--failed); }
    .status-tile-count {
      font-size: 1.25rem;
      font-weight: 700;
    }
    .main-grid {
      display: grid;
      grid-template-columns: 2fr 1fr;
      gap: 1.25rem;
      align-items: start;
    }
    .section-header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 0.75rem;
      margin-bottom: 1rem;
    }
    .section-title {
      font-size: 1.02rem;
      font-weight: 600;
    }
    .filter-group {
      display: flex;
      flex-wrap: wrap;
      gap: 0.4rem;
    }
    .filter-btn {
      background: var(--bg-elevated);
      color: var(--text-muted);
      border: 1px solid var(--border);
      border-radius: 999px;
      padding: 0.25rem 0.65rem;
      font-size: 0.76rem;
      font-weight: 600;
      cursor: pointer;
    }
    .filter-btn.active {
      background: rgba(56, 189, 248, 0.16);
      color: var(--accent);
      border-color: rgba(56, 189, 248, 0.45);
    }
    .table-wrap {
      overflow-x: auto;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.875rem;
    }
    th, td {
      text-align: left;
      padding: 0.75rem 0.85rem;
      border-bottom: 1px solid var(--border);
    }
    th {
      color: var(--text-muted);
      font-size: 0.75rem;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      font-weight: 600;
    }
    tbody tr:hover {
      background: rgba(28, 40, 65, 0.55);
    }
    .job-id {
      font-weight: 600;
      color: #e2e8f0;
    }
    .status-badge {
      display: inline-block;
      padding: 0.18rem 0.55rem;
      border-radius: 999px;
      font-size: 0.74rem;
      font-weight: 600;
      text-transform: capitalize;
    }
    .status-queued {
      background: rgba(245, 158, 11, 0.15);
      color: #fbbf24;
      border: 1px solid rgba(245, 158, 11, 0.35);
    }
    .status-running {
      background: rgba(56, 189, 248, 0.15);
      color: #38bdf8;
      border: 1px solid rgba(56, 189, 248, 0.35);
    }
    .status-completed {
      background: rgba(16, 185, 129, 0.15);
      color: #34d399;
      border: 1px solid rgba(16, 185, 129, 0.35);
    }
    .status-failed {
      background: rgba(244, 63, 94, 0.15);
      color: #fb7185;
      border: 1px solid rgba(244, 63, 94, 0.35);
    }
    .priority-pill {
      display: inline-block;
      background: var(--bg-elevated);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 0.12rem 0.45rem;
      font-size: 0.76rem;
      font-weight: 600;
      color: var(--accent);
    }
    .empty-row {
      text-align: center;
      color: var(--text-muted);
      padding: 1.5rem;
    }
    pre {
      background: var(--bg-elevated);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 0.9rem;
      font-size: 0.78rem;
      color: #cbd5e1;
      overflow-x: auto;
      line-height: 1.45;
    }
    @media (max-width: 900px) {
      .main-grid {
        grid-template-columns: 1fr;
      }
      .status-strip {
        grid-template-columns: repeat(2, 1fr);
      }
    }
    @media (max-width: 520px) {
      body {
        padding: 0.85rem;
      }
      .status-strip {
        grid-template-columns: 1fr;
      }
    }
  </style>
</head>
<body>
  <div class="container">
    <header class="header">
      <div class="title-group">
        <h1>Task Queue Dashboard</h1>
        <p class="subtitle" id="summary-line">Total Jobs: ${metrics.total} | Failure Rate: ${failurePct}</p>
      </div>
      <div class="controls">
        <span class="live-indicator" id="live-status" aria-live="polite">
          <span class="pulse-dot"></span>
          <span id="live-status-text">Live</span>
        </span>
        <span class="last-updated mono" id="last-updated" data-timestamp="${initialUpdated}">
          Last updated: just now
        </span>
        <label for="poll-interval" class="subtitle" style="margin:0;">Poll:</label>
        <select id="poll-interval" class="select" aria-label="Auto-refresh interval">
          <option value="2000" selected>2s</option>
          <option value="5000">5s</option>
          <option value="10000">10s</option>
          <option value="0">Paused</option>
        </select>
        <button type="button" class="btn" id="refresh-btn">Refresh Now</button>
      </div>
    </header>

    <div class="error-banner" id="error-banner" role="alert">
      <span id="error-message">Unable to reach API endpoints. Showing last known snapshot.</span>
      <button type="button" class="btn" id="retry-btn">Retry</button>
    </div>

    <section class="kpi-grid" aria-label="Key queue metrics">
      <div class="card">
        <div class="kpi-label">Total Jobs</div>
        <div class="kpi-value mono" id="metric-total">${metrics.total}</div>
        <div class="kpi-sub">All tracked queue records</div>
      </div>
      <div class="card">
        <div class="kpi-label">Failure Rate</div>
        <div class="kpi-value mono" id="metric-failure-rate">${failurePct}</div>
        <div class="kpi-sub">Terminal failed / terminal total</div>
      </div>
      <div class="card">
        <div class="kpi-label">Avg Queue Wait</div>
        <div class="kpi-value mono" id="metric-avg-wait">${formatMs(metrics.avgWaitMs)}</div>
        <div class="kpi-sub">Enqueue to claim latency</div>
      </div>
      <div class="card">
        <div class="kpi-label">Execution Duration (p50 / p95)</div>
        <div class="kpi-value mono" id="metric-duration">${formatMs(metrics.p50DurationMs)} / ${formatMs(metrics.p95DurationMs)}</div>
        <div class="kpi-sub">Completed &amp; failed runs</div>
      </div>
    </section>

    <section class="status-strip" aria-label="Status counts">
      <div class="status-tile">
        <span class="status-tile-label"><span class="status-dot dot-queued"></span>Queued</span>
        <span class="status-tile-count mono" id="count-queued">${counts.queued ?? 0}</span>
      </div>
      <div class="status-tile">
        <span class="status-tile-label"><span class="status-dot dot-running"></span>Running</span>
        <span class="status-tile-count mono" id="count-running">${counts.running ?? 0}</span>
      </div>
      <div class="status-tile">
        <span class="status-tile-label"><span class="status-dot dot-completed"></span>Completed</span>
        <span class="status-tile-count mono" id="count-completed">${counts.completed ?? 0}</span>
      </div>
      <div class="status-tile">
        <span class="status-tile-label"><span class="status-dot dot-failed"></span>Failed</span>
        <span class="status-tile-count mono" id="count-failed">${counts.failed ?? 0}</span>
      </div>
    </section>

    <div class="main-grid">
      <section class="card" aria-label="Jobs queue table">
        <div class="section-header">
          <h2 class="section-title">Queue Jobs (<span id="jobs-count">${jobs.length}</span>)</h2>
          <div class="filter-group" id="status-filters">
            <button type="button" class="filter-btn active" data-filter="all">All</button>
            <button type="button" class="filter-btn" data-filter="queued">Queued</button>
            <button type="button" class="filter-btn" data-filter="running">Running</button>
            <button type="button" class="filter-btn" data-filter="completed">Completed</button>
            <button type="button" class="filter-btn" data-filter="failed">Failed</button>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Job ID</th>
                <th>Status</th>
                <th>Priority</th>
                <th>Attempts</th>
                <th>Wait</th>
                <th>Duration</th>
              </tr>
            </thead>
            <tbody id="jobs-tbody">
              ${rowsHtml}
            </tbody>
          </table>
        </div>
      </section>

      <aside class="card" aria-label="Raw telemetry payload">
        <div class="section-header">
          <h2 class="section-title">Live Metrics Payload</h2>
          <span class="subtitle mono">GET /api/metrics</span>
        </div>
        <pre id="metrics-json">${escapeHtml(JSON.stringify(metrics, null, 2))}</pre>
      </aside>
    </div>
  </div>

  <script>
    (() => {
      let currentFilter = 'all';
      let latestJobs = ${JSON.stringify(jobs)};
      let pollTimer = null;

      const summaryLine = document.getElementById('summary-line');
      const liveStatus = document.getElementById('live-status');
      const liveStatusText = document.getElementById('live-status-text');
      const lastUpdatedEl = document.getElementById('last-updated');
      const pollIntervalSelect = document.getElementById('poll-interval');
      const refreshBtn = document.getElementById('refresh-btn');
      const retryBtn = document.getElementById('retry-btn');
      const errorBanner = document.getElementById('error-banner');
      const errorMessage = document.getElementById('error-message');
      const jobsTbody = document.getElementById('jobs-tbody');
      const jobsCount = document.getElementById('jobs-count');
      const metricsJson = document.getElementById('metrics-json');

      function escapeHtml(val) {
        return String(val ?? '')
          .replaceAll('&', '&amp;')
          .replaceAll('<', '&lt;')
          .replaceAll('>', '&gt;')
          .replaceAll('"', '&quot;')
          .replaceAll("'", '&#39;');
      }

      function formatMs(ms) {
        if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—';
        if (ms < 1000) return Math.round(ms) + ' ms';
        return (ms / 1000).toFixed(2) + ' s';
      }

      function renderJobs(jobs) {
        const filtered = currentFilter === 'all'
          ? jobs
          : jobs.filter((job) => job.status === currentFilter);
        jobsCount.textContent = String(filtered.length);

        if (!filtered.length) {
          jobsTbody.innerHTML = '<tr><td colspan="6" class="empty-row">No matching jobs</td></tr>';
          return;
        }

        jobsTbody.innerHTML = filtered.map((job) => {
          const waitMs = typeof job.startedAtMs === 'number'
            ? Math.max(0, job.startedAtMs - job.createdAtMs)
            : null;
          const durationMs = typeof job.startedAtMs === 'number' && typeof job.finishedAtMs === 'number'
            ? Math.max(0, job.finishedAtMs - job.startedAtMs)
            : null;
          const status = escapeHtml(job.status);
          return '<tr data-status="' + status + '">' +
            '<td class="mono job-id">' + escapeHtml(job.id) + '</td>' +
            '<td><span class="status-badge status-' + status + '">' + status + '</span></td>' +
            '<td><span class="priority-pill">P' + escapeHtml(job.priority) + '</span></td>' +
            '<td class="mono">' + escapeHtml(job.attempts) + ' / ' + escapeHtml(job.maxAttempts) + '</td>' +
            '<td class="mono">' + formatMs(waitMs) + '</td>' +
            '<td class="mono">' + formatMs(durationMs) + '</td>' +
          '</tr>';
        }).join('');
      }

      function renderMetrics(metrics) {
        const failurePct = (metrics.failureRate * 100).toFixed(1) + '%';
        summaryLine.textContent = 'Total Jobs: ' + metrics.total + ' | Failure Rate: ' + failurePct;
        document.getElementById('metric-total').textContent = String(metrics.total);
        document.getElementById('metric-failure-rate').textContent = failurePct;
        document.getElementById('metric-avg-wait').textContent = formatMs(metrics.avgWaitMs);
        document.getElementById('metric-duration').textContent =
          formatMs(metrics.p50DurationMs) + ' / ' + formatMs(metrics.p95DurationMs);

        const counts = metrics.statusCounts || {};
        document.getElementById('count-queued').textContent = String(counts.queued ?? 0);
        document.getElementById('count-running').textContent = String(counts.running ?? 0);
        document.getElementById('count-completed').textContent = String(counts.completed ?? 0);
        document.getElementById('count-failed').textContent = String(counts.failed ?? 0);
        metricsJson.textContent = JSON.stringify(metrics, null, 2);
      }

      function setErrorState(errText) {
        errorBanner.classList.add('visible');
        errorMessage.textContent = errText;
        liveStatus.classList.remove('is-paused');
        liveStatus.classList.add('is-error');
        liveStatusText.textContent = 'Sync Error';
      }

      function clearErrorState() {
        errorBanner.classList.remove('visible');
        liveStatus.classList.remove('is-error');
        const intervalMs = Number(pollIntervalSelect.value);
        if (intervalMs === 0) {
          liveStatus.classList.add('is-paused');
          liveStatusText.textContent = 'Paused';
        } else {
          liveStatus.classList.remove('is-paused');
          liveStatusText.textContent = 'Live';
        }
      }

      async function pollDashboard() {
        try {
          const [metricsRes, jobsRes] = await Promise.all([
            fetch('/api/metrics', { headers: { accept: 'application/json' }, cache: 'no-store' }),
            fetch('/api/jobs', { headers: { accept: 'application/json' }, cache: 'no-store' }),
          ]);
          if (!metricsRes.ok || !jobsRes.ok) {
            throw new Error('API responded with HTTP ' + metricsRes.status + ' / ' + jobsRes.status);
          }
          const [metricsPayload, jobsPayload] = await Promise.all([
            metricsRes.json(),
            jobsRes.json(),
          ]);
          if (!metricsPayload.ok || !jobsPayload.ok) {
            throw new Error(metricsPayload.error || jobsPayload.error || 'Malformed API response');
          }

          latestJobs = Array.isArray(jobsPayload.jobs) ? jobsPayload.jobs : [];
          renderMetrics(metricsPayload.metrics);
          renderJobs(latestJobs);

          const now = new Date();
          lastUpdatedEl.dataset.timestamp = now.toISOString();
          lastUpdatedEl.textContent = 'Last updated: ' + now.toLocaleTimeString();
          clearErrorState();
        } catch (err) {
          setErrorState('Auto-refresh failed: ' + (err && err.message ? err.message : 'Network error'));
        }
      }

      function schedulePolling() {
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
        const intervalMs = Number(pollIntervalSelect.value);
        if (intervalMs > 0) {
          liveStatus.classList.remove('is-paused');
          if (!liveStatus.classList.contains('is-error')) {
            liveStatusText.textContent = 'Live';
          }
          pollTimer = setInterval(pollDashboard, intervalMs);
        } else {
          liveStatus.classList.add('is-paused');
          liveStatusText.textContent = 'Paused';
        }
      }

      document.getElementById('status-filters').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-filter]');
        if (!btn) return;
        currentFilter = btn.dataset.filter;
        for (const el of document.querySelectorAll('.filter-btn')) {
          el.classList.toggle('active', el === btn);
        }
        renderJobs(latestJobs);
      });

      pollIntervalSelect.addEventListener('change', schedulePolling);
      refreshBtn.addEventListener('click', pollDashboard);
      retryBtn.addEventListener('click', pollDashboard);

      schedulePolling();
      pollDashboard();
    })();
  </script>
</body>
</html>`;
}

export function createQueueServer(queue = new PriorityTaskQueue()) {
  return http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/jobs') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, jobs: queue.snapshot() }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/metrics') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, metrics: computeMetrics(queue.snapshot()) }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/') {
      const jobs = queue.snapshot();
      const metrics = computeMetrics(jobs);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(renderDashboardHtml(jobs, metrics));
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'not_found' }));
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const queue = new PriorityTaskQueue();
  queue.enqueue({ id: 'seed-1', priority: 8, createdAtMs: Date.now() - 5000 });
  const claimed = queue.claimNext(Date.now() - 3000);
  if (claimed) queue.complete(claimed.id, Date.now() - 1000);
  queue.enqueue({ id: 'seed-2', priority: 5, createdAtMs: Date.now() - 2000 });

  const port = Number(process.env.PORT ?? 3000);
  const server = createQueueServer(queue);
  server.listen(port, '0.0.0.0', () => {
    console.log(`hoplite-swarm-eval listening on http://0.0.0.0:${port}`);
  });
}
