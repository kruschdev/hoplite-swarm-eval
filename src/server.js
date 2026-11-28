import http from 'node:http';
import { PriorityTaskQueue } from './queue.js';
import { computeMetrics, computeTenantMetrics } from './metrics.js';

export function createQueueServer(queue = new PriorityTaskQueue()) {
  return http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/jobs') {
      const options = url.searchParams.has('tenantId')
        ? { tenantId: url.searchParams.get('tenantId') }
        : undefined;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, jobs: queue.snapshot(options) }));
      return;
    }

    const tenantMetricsRoute = req.method === 'GET'
      ? url.pathname.match(/^\/api\/tenants\/([^/]+)\/metrics$/)
      : null;
    if (tenantMetricsRoute) {
      let tenantId;
      try {
        tenantId = decodeURIComponent(tenantMetricsRoute[1]);
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'invalid_tenant_id' }));
        return;
      }
      const allMetrics = computeTenantMetrics(queue.snapshot());
      const metrics = allMetrics[tenantId] ?? computeMetrics([]);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, tenantId, metrics }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/metrics') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, metrics: computeMetrics(queue.snapshot()) }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/') {
      const options = url.searchParams.has('tenantId')
        ? { tenantId: url.searchParams.get('tenantId') }
        : undefined;
      const jobs = queue.snapshot(options);
      const metrics = computeMetrics(jobs);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Task Queue Eval</title></head>
<body>
  <h1>Task Queue Dashboard</h1>
  <p>Total Jobs: ${metrics.total} | Failure Rate: ${(metrics.failureRate * 100).toFixed(1)}%</p>
  <pre>${JSON.stringify(metrics, null, 2)}</pre>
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
