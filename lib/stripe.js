'use strict';
// HandOff Stripe client — SERVER ONLY. Never import from the browser,
// never expose STRIPE_SECRET_KEY, never reuse LeapX keys/accounts here.
// No SDK dependency: Stripe REST API over fetch with form encoding.
// Test mode first. A live key is refused unless Travis explicitly sets
// HANDOFF_ALLOW_LIVE_PAYMENTS=true after the live approval gate
// (docs/PAYMENTS.md). Missing/placeholder key => demo mode, no charge.
const crypto = require('crypto');
const { quote } = require('./pricing');

const API_BASE = 'https://api.stripe.com/v1';

function secretKey() {
  const k = process.env.STRIPE_SECRET_KEY || '';
  if (!k || /replace|placeholder|your[-_]/i.test(k)) return null;
  if (!/^(sk|rk)_(test|live)_/.test(k)) return null;
  return k;
}
function publishableKey() {
  const k = process.env.STRIPE_PUBLISHABLE_KEY || '';
  return /^pk_(test|live)_/.test(k) && !/replace|placeholder/i.test(k) ? k : null;
}
function stripeMode() {
  const k = secretKey();
  if (!k) return 'demo';
  return k.includes('_live_') ? 'live' : 'test';
}
function isConfigured() { return !!secretKey(); }
function liveAllowed() { return process.env.HANDOFF_ALLOW_LIVE_PAYMENTS === 'true'; }

// Throws 503 before any network call if a live key is present without the
// explicit live approval flag. This is the no-live-charges gate.
function assertPaymentsAllowed() {
  if (stripeMode() === 'live' && !liveAllowed()) {
    const e = new Error('Live Stripe key present but live payments are not approved. Use a test key (sk_test_...) or complete the live approval gate in docs/PAYMENTS.md.');
    e.code = 'LIVE_PAYMENTS_NOT_APPROVED'; e.status = 503; throw e;
  }
}

function flatten(params, prefix, out) {
  out = out || new URLSearchParams();
  for (const [key, value] of Object.entries(params || {})) {
    if (value == null) continue;
    const name = prefix ? `${prefix}[${key}]` : key;
    if (Array.isArray(value)) {
      value.forEach((v, i) => {
        if (v != null && typeof v === 'object') flatten(v, `${name}[${i}]`, out);
        else if (v != null) out.append(`${name}[${i}]`, String(v));
      });
    } else if (typeof value === 'object') flatten(value, name, out);
    else out.append(name, String(value));
  }
  return out;
}

// stripeRequest('checkout/sessions', { params, idempotencyKey, stripeAccount })
// Returns parsed JSON. Throws {status:502, code:'STRIPE_ERROR'} on failure
// without leaking Stripe internals or keys to the client.
async function stripeRequest(path, opts) {
  opts = opts || {};
  assertPaymentsAllowed();
  const key = secretKey();
  if (!key) {
    const e = new Error('Stripe is not configured (demo mode)');
    e.code = 'STRIPE_NOT_CONFIGURED'; e.status = 503; throw e;
  }
  const method = opts.method || 'POST';
  let url = `${API_BASE}/${path.replace(/^\//, '')}`;
  const headers = { Authorization: `Bearer ${key}` };
  let body;
  if (method === 'GET') {
    const qs = flatten(opts.params).toString();
    if (qs) url += `?${qs}`;
  } else {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = flatten(opts.params);
    headers['Idempotency-Key'] = opts.idempotencyKey ||
      `handoff_${crypto.createHash('sha256').update(`${path}:${body.toString()}`).digest('hex').slice(0, 40)}`;
  }
  if (opts.stripeAccount) headers['Stripe-Account'] = opts.stripeAccount;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const res = await fetchImpl(url, { method, headers, body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error((data.error && data.error.message) || 'Stripe request failed');
    e.code = 'STRIPE_ERROR'; e.status = 502;
    e.stripeCode = data.error && data.error.code;
    throw e;
  }
  return data;
}

// ---- Amounts: always server-calculated, client totals ignored. ----------
// Split: driver gets courier pay + 100% of tip (majority); HandOff keeps
// only its flat fee as the Stripe application fee on destination charges.
function splitFromQuote(q) {
  return {
    miles: q.miles, tierCap: q.tierCap,
    courierPayCents: q.courierPayCents,
    handoffFeeCents: q.handoffFeeCents,
    tipCents: q.tipCents,
    driverAmountCents: q.courierPayCents + q.tipCents,
    applicationFeeCents: q.handoffFeeCents,
    totalCents: q.totalCents,
    currency: 'usd',
    approvalRequired: false,
  };
}

// Resolve amounts from a stored job (preferred) or a fresh server quote.
// Throws 404 JOB_NOT_FOUND / 422 APPROVAL_REQUIRED like the old checkout.
function resolveAmounts(store, body) {
  body = body || {};
  if (body.jobId) {
    const job = store.jobs.get(body.jobId);
    if (!job) { const e = new Error('Job not found'); e.code = 'JOB_NOT_FOUND'; e.status = 404; throw e; }
    if (job.approvalRequired || job.totalCents == null) {
      const e = new Error('Jobs over 30 miles need approval before payment');
      e.code = 'APPROVAL_REQUIRED'; e.status = 422; throw e;
    }
    const split = splitFromQuote(quote(job.miles, job.tipCents));
    // Stored job numbers win if they ever differ from a requote.
    split.courierPayCents = job.courierPayCents;
    split.handoffFeeCents = job.handoffFeeCents;
    split.tipCents = job.tipCents || 0;
    split.driverAmountCents = job.courierPayCents + split.tipCents;
    split.applicationFeeCents = job.handoffFeeCents;
    split.totalCents = job.totalCents;
    return { job, jobId: job.id, split, description: `HandOff: ${job.title}`.slice(0, 120) };
  }
  const q = quote(body.miles, body.tipCents);
  if (q.approvalRequired) {
    const e = new Error('Jobs over 30 miles need approval before payment');
    e.code = 'APPROVAL_REQUIRED'; e.status = 422; e.details = { quote: q }; throw e;
  }
  return { job: null, jobId: null, split: splitFromQuote(q), description: 'HandOff delivery' };
}

// Driver's connected account: explicit id wins, else look up the courier
// profile on the job / by courierId. Returns null until Connect onboarded.
function driverStripeAccount(store, body, job) {
  if (body && /^acct_/.test(body.stripeAccountId || '')) return body.stripeAccountId;
  const courierId = (body && body.courierId) || (job && job.courierId);
  const profile = courierId && store.couriers ? store.couriers.get(courierId) : null;
  if (profile && /^acct_/.test(profile.stripeAccountId || '')) return profile.stripeAccountId;
  const rec = courierId && store.connectAccounts ? store.connectAccounts.get(courierId) : null;
  return rec && /^acct_/.test(rec.accountId || '') ? rec.accountId : null;
}

function baseUrl(req) {
  if (process.env.HANDOFF_BASE_URL) return process.env.HANDOFF_BASE_URL.replace(/\/$/, '');
  const host = req && req.headers && req.headers.host;
  return host ? `https://${host}` : 'http://localhost:8792';
}

// Payment methods offered. Card in Checkout automatically surfaces Apple
// Pay / Google Pay wallets where the customer device + Stripe settings
// enable them; Link is its own type. Override via env, comma separated.
function paymentMethodTypes() {
  const raw = process.env.STRIPE_PAYMENT_METHOD_TYPES || 'card,link';
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}
const PAYMENT_OPTIONS = [
  { id: 'card', label: 'Card', note: 'Visa, Mastercard, Amex, Discover via Stripe Checkout' },
  { id: 'apple_pay', label: 'Apple Pay', note: 'Shown in Stripe Checkout on supported Apple devices when enabled in Stripe' },
  { id: 'google_pay', label: 'Google Pay', note: 'Shown in Stripe Checkout on supported devices when enabled in Stripe' },
  { id: 'link', label: 'Link', note: 'Stripe Link one-click checkout where enabled' },
];

// Record/update a payment in the demo store (production: payments table).
function recordPayment(store, rec) {
  if (!store.payments) store.payments = new Map();
  const key = rec.paymentIntentId || rec.sessionId || rec.id;
  const existing = store.payments.get(key) || {};
  const merged = Object.assign({}, existing, rec, { updatedAt: new Date().toISOString() });
  if (!merged.createdAt) merged.createdAt = merged.updatedAt;
  store.payments.set(key, merged);
  if (merged.jobId && store.jobs.get(merged.jobId)) {
    const job = store.jobs.get(merged.jobId);
    job.paymentStatus = merged.status;
    if (merged.paymentIntentId) job.paymentIntentId = merged.paymentIntentId;
  }
  return merged;
}

// ---- Webhook signature (Stripe t=...,v1=... HMAC-SHA256) ----------------
function verifyWebhookSignature(rawBody, signatureHeader, secret, toleranceSec) {
  if (!secret || !signatureHeader || rawBody == null) return false;
  const parts = {};
  for (const piece of String(signatureHeader).split(',')) {
    const idx = piece.indexOf('=');
    if (idx > 0) parts[piece.slice(0, idx).trim()] = piece.slice(idx + 1).trim();
  }
  const timestamp = Number(parts.t);
  if (!timestamp || !parts.v1) return false;
  const tolerance = toleranceSec == null ? 300 : toleranceSec;
  if (tolerance > 0 && Math.abs(Date.now() / 1000 - timestamp) > tolerance) return false;
  const payload = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody);
  const expected = crypto.createHmac('sha256', secret)
    .update(`${timestamp}.${payload}`).digest('hex');
  const a = Buffer.from(expected); const b = Buffer.from(parts.v1);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function signWebhookForTest(rawBody, secret, timestampSec) {
  const t = timestampSec || Math.floor(Date.now() / 1000);
  const v1 = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return `t=${t},v1=${v1}`;
}

module.exports = {
  API_BASE, secretKey, publishableKey, stripeMode, isConfigured, liveAllowed,
  assertPaymentsAllowed, flatten, stripeRequest, splitFromQuote,
  resolveAmounts, driverStripeAccount, baseUrl, paymentMethodTypes,
  PAYMENT_OPTIONS, recordPayment, verifyWebhookSignature, signWebhookForTest,
};
