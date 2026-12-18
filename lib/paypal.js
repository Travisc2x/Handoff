'use strict';
// HandOff PayPal client — SERVER ONLY, separate payment option alongside
// Stripe. Never reuse LeapX PayPal credentials. Sandbox first; live
// (PAYPAL_ENV=live) refused unless HANDOFF_ALLOW_LIVE_PAYMENTS=true.
// Missing/placeholder credentials => demo mode, no charge.
function creds() {
  const id = process.env.PAYPAL_CLIENT_ID || '';
  const secret = process.env.PAYPAL_CLIENT_SECRET || '';
  if (!id || !secret || /replace|placeholder|your[-_]/i.test(id + secret)) return null;
  return { id, secret };
}
function paypalEnv() { return process.env.PAYPAL_ENV === 'live' ? 'live' : 'sandbox'; }
function isConfigured() { return !!creds(); }
function apiBase() { return paypalEnv() === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com'; }
function assertAllowed() {
  if (paypalEnv() === 'live' && process.env.HANDOFF_ALLOW_LIVE_PAYMENTS !== 'true') {
    const e = new Error('PayPal live mode is not approved. Use sandbox or complete the live gate in docs/PAYMENTS.md.');
    e.code = 'LIVE_PAYMENTS_NOT_APPROVED'; e.status = 503; throw e;
  }
}
const money = (cents) => (cents / 100).toFixed(2);
async function accessToken(fetchImpl) {
  assertAllowed();
  const c = creds();
  if (!c) { const e = new Error('PayPal is not configured (demo mode)'); e.code = 'PAYPAL_NOT_CONFIGURED'; e.status = 503; throw e; }
  const res = await (fetchImpl || globalThis.fetch)(`${apiBase()}/v1/oauth2/token`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(`${c.id}:${c.secret}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) { const e = new Error('PayPal authentication failed'); e.code = 'PAYPAL_ERROR'; e.status = 502; throw e; }
  return data.access_token;
}
async function paypalRequest(path, opts) {
  opts = opts || {};
  const token = await accessToken(opts.fetchImpl);
  const res = await (opts.fetchImpl || globalThis.fetch)(`${apiBase()}${path}`, {
    method: opts.method || 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
      ...(opts.requestId ? { 'PayPal-Request-Id': opts.requestId } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error((data && data.message) || 'PayPal request failed'); e.code = 'PAYPAL_ERROR'; e.status = 502; throw e; }
  return data;
}
// Verify webhook via PayPal verify-webhook-signature API (needs PAYPAL_WEBHOOK_ID).
async function verifyWebhook(headers, event, fetchImpl) {
  const webhookId = process.env.PAYPAL_WEBHOOK_ID || '';
  if (!webhookId || /replace|placeholder/i.test(webhookId) || !isConfigured()) return false;
  const h = {}; for (const k of Object.keys(headers || {})) h[k.toLowerCase()] = headers[k];
  try {
    const data = await paypalRequest('/v1/notifications/verify-webhook-signature', { fetchImpl, body: {
      auth_algo: h['paypal-auth-algo'], cert_url: h['paypal-cert-url'],
      transmission_id: h['paypal-transmission-id'], transmission_sig: h['paypal-transmission-sig'],
      transmission_time: h['paypal-transmission-time'], webhook_id: webhookId, webhook_event: event,
    } });
    return data.verification_status === 'SUCCESS';
  } catch (_) { return false; }
}
module.exports = { creds, paypalEnv, isConfigured, apiBase, assertAllowed, money, accessToken, paypalRequest, verifyWebhook };
