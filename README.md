# hoplite-swarm-eval

Minimal, zero-dependency Node 22 ESM task-queue benchmark repository created to evaluate parallel cloud coding-agent swarms (cross-branch shared schema changes, coordinator-vs-child token attribution, stop behavior, and preview verification).

## Quick Start

```bash
npm test
npm start
```

The server listens on `0.0.0.0:3000` by default; set `PORT` to change it. The examples below assume `http://localhost:3000`.

## API Endpoints

All endpoints are `GET`. Any other method or path returns `404`.

| Method | Path | Description | Response |
| --- | --- | --- | --- |
| GET | `/health` | Liveness check | `200` `{"ok": true}` |
| GET | `/api/jobs` | List all jobs in the queue snapshot | `200` `{"ok": true, "jobs": [...]}` |
| GET | `/api/metrics` | Aggregate job metrics (counts, wait and duration stats, failure rate) | `200` `{"ok": true, "metrics": {...}}` |
| GET | `/` | HTML dashboard showing total jobs, failure rate, and raw metrics | `200` `text/html` |

Unknown routes return `404` with `{"ok": false, "error": "not_found"}`.

### Examples

```bash
# Health check
curl -s http://localhost:3000/health
# {"ok":true}

# List jobs
curl -s http://localhost:3000/api/jobs

# Get metrics
curl -s http://localhost:3000/api/metrics

# Open the HTML dashboard
curl -s http://localhost:3000/

# Unknown route returns 404
curl -s -i http://localhost:3000/does-not-exist
```
