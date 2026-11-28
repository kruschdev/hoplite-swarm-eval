import http from 'node:http';
import { PriorityTaskQueue } from './queue.js';
import { computeMetrics } from './metrics.js';

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

function tenantJobs(queue, tenantId) {
  return queue.snapshot({ tenantId }).filter((job) => job.tenantId === tenantId);
}

export function createQueueServer(queue = new PriorityTaskQueue()) {
  return http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/jobs') {
      if (url.searchParams.has('tenantId')) {
        const tenantId = url.searchParams.get('tenantId');
        if (!tenantId) {
          sendJson(res, 400, { ok: false, error: 'bad_request' });
          return;
        }
        sendJson(res, 200, { ok: true, jobs: tenantJobs(queue, tenantId) });
        return;
      }
      sendJson(res, 200, { ok: true, jobs: queue.snapshot() });
      return;
    }

    const tenantMetricsPath = url.pathname.match(/^\/api\/tenants\/([^/]+)\/metrics$/);
    if (req.method === 'GET' && tenantMetricsPath) {
      let tenantId;
      try {
        tenantId = decodeURIComponent(tenantMetricsPath[1]);
      } catch {
        sendJson(res, 400, { ok: false, error: 'bad_request' });
        return;
      }
      if (!tenantId) {
        sendJson(res, 400, { ok: false, error: 'bad_request' });
        return;
      }
      const metrics = computeMetrics(tenantJobs(queue, tenantId));
      sendJson(res, 200, { ok: true, tenantId, metrics });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/metrics') {
      sendJson(res, 200, { ok: true, metrics: computeMetrics(queue.snapshot()) });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/') {
      if (url.searchParams.has('tenantId') && !url.searchParams.get('tenantId')) {
        sendJson(res, 400, { ok: false, error: 'bad_request' });
        return;
      }
      const tenantId = url.searchParams.has('tenantId') ? url.searchParams.get('tenantId') : null;
      const jobs = tenantId === null ? queue.snapshot() : tenantJobs(queue, tenantId);
      const metrics = computeMetrics(jobs);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Task Queue Eval</title></head>
<body>
  <h1>Task Queue Dashboard</h1>
  ${tenantId === null ? '' : `<p>Tenant: ${escapeHtml(tenantId)}</p>`}
  <p>Total Jobs: ${metrics.total} | Failure Rate: ${(metrics.failureRate * 100).toFixed(1)}%</p>
  <pre>${JSON.stringify(metrics, null, 2)}</pre>
</body>
</html>`);
      return;
    }

    sendJson(res, 404, { ok: false, error: 'not_found' });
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
