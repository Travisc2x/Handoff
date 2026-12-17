'use strict';

function json(res, status, obj) {
  const body = JSON.stringify(obj);
  res.statusCode = status;
  if (typeof res.setHeader === 'function') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
  }
  res.end(body);
  return res;
}

function error(res, status, code, message, extra) {
  return json(res, status, Object.assign({ error: { code, message } }, extra || {}));
}

function redirect(res, location) {
  res.statusCode = 302;
  if (typeof res.setHeader === 'function') res.setHeader('Location', location);
  res.end('');
  return res;
}

// Returns true if method allowed; otherwise sends 405 and returns false.
function methodGuard(req, res, allowed) {
  if (allowed.includes(req.method)) return true;
  if (typeof res.setHeader === 'function') res.setHeader('Allow', allowed.join(', '));
  error(res, 405, 'METHOD_NOT_ALLOWED', `Method ${req.method} not allowed. Use ${allowed.join(' or ')}.`);
  return false;
}

function getQuery(req) {
  if (req.query && typeof req.query === 'object' && Object.keys(req.query).length) return req.query;
  try {
    const u = new URL(req.url || '/', 'http://localhost');
    const q = {};
    u.searchParams.forEach((v, k) => { q[k] = v; });
    // Dynamic route param from path, e.g. /api/jobs/<id>
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts[0] === 'api' && parts[1] === 'jobs' && parts[2] && !q.id) q.id = decodeURIComponent(parts[2]);
    return q;
  } catch (_) { return {}; }
}

// Parse JSON body from Vercel (req.body may be object/string) or raw stream (mock/local).
async function parseBody(req) {
  if (req.body != null) {
    if (typeof req.body === 'object') return req.body;
    if (typeof req.body === 'string') {
      if (!req.body.trim()) return {};
      try { return JSON.parse(req.body); } catch (_) {
        const e = new Error('Request body must be valid JSON'); e.status = 400; e.code = 'INVALID_JSON'; throw e;
      }
    }
  }
  if (typeof req.on !== 'function') return {};
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks.map((c) => (Buffer.isBuffer(c) ? c : Buffer.from(String(c))))).toString('utf8');
  if (!raw.trim()) return {};
  try { return JSON.parse(raw); } catch (_) {
    const e = new Error('Request body must be valid JSON'); e.status = 400; e.code = 'INVALID_JSON'; throw e;
  }
}

function handleError(res, err) {
  const status = err && err.status ? err.status : 500;
  const code = err && err.code ? err.code : 'INTERNAL_ERROR';
  const message = status >= 500 ? 'Internal server error' : (err.message || 'Request failed');
  if (status >= 500) console.error('[handoff]', err && err.message);
  return error(res, status, code, message, err && err.details ? { details: err.details } : undefined);
}

// Raw body bytes for webhook signature verification. Vercel handlers that
// need this must export config = { api: { bodyParser: false } }.
async function readRawBody(req) {
  if (req.rawBody != null) return Buffer.isBuffer(req.rawBody) ? req.rawBody : Buffer.from(String(req.rawBody));
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return Buffer.from(req.body);
  if (req.body != null && typeof req.body === 'object') return Buffer.from(JSON.stringify(req.body));
  if (typeof req.on !== 'function') return Buffer.alloc(0);
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks.map((c) => (Buffer.isBuffer(c) ? c : Buffer.from(String(c)))));
}

module.exports = { json, error, redirect, methodGuard, getQuery, parseBody, readRawBody, handleError };
