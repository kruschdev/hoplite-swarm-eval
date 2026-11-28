import http from 'node:http';
import { PriorityTaskQueue } from './queue.js';
import { computeMetrics } from './metrics.js';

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
      const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
      const statuses = [...new Set(jobs.map((j) => j.status))];
      const priorityClass = (p) => (p >= 8 ? 'high' : p >= 4 ? 'medium' : 'low');
      const buttons = ['all', ...statuses]
        .map((s) => `<button type="button" data-filter="${esc(s)}"${s === 'all' ? ' class="active"' : ''}>${esc(s)}</button>`)
        .join(' ');
      const rows = jobs
        .map((j) => `<tr data-status="${esc(j.status)}"><td>${esc(j.id)}</td><td>${esc(j.status)}</td><td><span class="badge ${priorityClass(j.priority)}">P${esc(j.priority)}</span></td></tr>`)
        .join('\n');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Task Queue Eval</title>
<style>
  button.active { font-weight: bold; }
  .badge { padding: 2px 8px; border-radius: 10px; color: #fff; font-size: 0.85em; }
  .badge.high { background: #c62828; }
  .badge.medium { background: #ef6c00; }
  .badge.low { background: #2e7d32; }
</style></head>
<body>
  <h1>Task Queue Dashboard</h1>
  <p>Total Jobs: ${metrics.total} | Failure Rate: ${(metrics.failureRate * 100).toFixed(1)}%</p>
  <div id="filters">${buttons}</div>
  <table>
    <thead><tr><th>ID</th><th>Status</th><th>Priority</th></tr></thead>
    <tbody>
${rows}
    </tbody>
  </table>
  <pre>${JSON.stringify(metrics, null, 2)}</pre>
  <script>
    document.getElementById('filters').addEventListener('click', (e) => {
      const f = e.target.dataset.filter;
      if (!f) return;
      document.querySelectorAll('#filters button').forEach((b) => b.classList.toggle('active', b === e.target));
      document.querySelectorAll('tbody tr').forEach((r) => {
        r.hidden = f !== 'all' && r.dataset.status !== f;
      });
    });
  </script>
</body>
</html>`);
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
