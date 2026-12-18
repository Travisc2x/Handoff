'use strict';
// Consolidated routing for the Vercel Hobby 12 Serverless Function limit.
// One api/*.js file dispatches to several lib/handlers/* modules by
// ?action= (canonical) or by legacy path suffix (e.g. /api/payments/checkout,
// preserved externally by vercel.json rewrites). Handler logic is unchanged.
const { error } = require('./http');

function mergedQuery(req) {
  const q = {};
  try {
    const u = new URL(req.url || '/', 'http://localhost');
    u.searchParams.forEach((v, k) => { q[k] = v; });
    const parts = u.pathname.split('/').filter(Boolean);
    // /api/jobs/<id> legacy detail path
    if (parts[0] === 'api' && parts[1] === 'jobs' && parts[2] && !q.id) {
      q.id = decodeURIComponent(parts[2]);
    }
    // Legacy suffix, e.g. /api/payments/checkout, /api/auth/google-callback,
    // /api/reviews, /api/waitlist (last segment names the action).
    if (!q.action && parts[0] === 'api' && parts.length >= 2) {
      q.__pathAction = parts[parts.length - 1];
    }
  } catch (_) { /* fall through to req.query */ }
  if (req.query && typeof req.query === 'object') Object.assign(q, req.query);
  return q;
}

// routes: { actionName: handler }. defaultAction used when none is given.
function dispatcher(routes, defaultAction) {
  return async (req, res) => {
    const q = mergedQuery(req);
    const action = q.action || q.__pathAction || defaultAction;
    // Routing action is ours, not the handler's: e.g. GET
    // /api/payments?action=connect must still mean Connect "status" to the
    // handler, whose own action lives in the POST body. Strip it.
    delete q.action; delete q.__pathAction;
    req.routeAction = action;
    req.query = q; // sub-handlers read merged params via getQuery()
    const handler = routes[action];
    if (!handler) {
      return error(res, 404, 'UNKNOWN_ACTION',
        `Unknown action "${action || ''}". Use one of: ${Object.keys(routes).join(', ')}.`);
    }
    return handler(req, res);
  };
}

module.exports = { dispatcher, mergedQuery };
