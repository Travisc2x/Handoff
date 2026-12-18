'use strict';
// POST /api/webhooks/stripe — Stripe webhook receiver.
// Signature verified against STRIPE_WEBHOOK_SECRET (raw body, HMAC).
// Bad/missing signature => 400, nothing processed. Events are idempotent:
// a replayed event id returns {duplicate:true} without re-applying.
// Handled: checkout.session.completed, payment_intent.succeeded,
// payment_intent.amount_capturable_updated (authorized),
// payment_intent.canceled, payment_intent.payment_failed, charge.refunded,
// account.updated (Connect readiness), payout.paid, payout.failed.
// A browser redirect back from Checkout never marks a job paid — only
// this webhook (or a server-side retrieve) does.
const { getStore, addEvent } = require('../../lib/store');
const { json, error, methodGuard, readRawBody, handleError } = require('../../lib/http');
const stripe = require('../../lib/stripe');
const { saveAccount } = require('../../lib/handlers/payments-connect');

function findPayment(store, obj) {
  if (!store.payments) return null;
  const keys = [obj && obj.id, obj && obj.payment_intent].filter(Boolean);
  for (const k of keys) if (store.payments.has(k)) return store.payments.get(k);
  const jobId = obj && obj.metadata && obj.metadata.jobId;
  if (jobId) {
    return Array.from(store.payments.values()).reverse().find((p) => p.jobId === jobId) || null;
  }
  return null;
}

function applyEvent(store, event) {
  const obj = (event.data && event.data.object) || {};
  const jobId = (obj.metadata && obj.metadata.jobId) || null;
  const rec = findPayment(store, obj);
  const base = Object.assign({}, rec || {}, {
    jobId: (rec && rec.jobId) || jobId || null, demo: false,
  });
  switch (event.type) {
    case 'checkout.session.completed':
      stripe.recordPayment(store, Object.assign(base, {
        id: obj.id, sessionId: obj.id,
        paymentIntentId: obj.payment_intent || base.paymentIntentId || null,
        amountCents: obj.amount_total != null ? obj.amount_total : base.amountCents,
        status: obj.payment_status === 'paid' ? 'paid' : 'authorized',
      }));
      break;
    case 'payment_intent.amount_capturable_updated':
      stripe.recordPayment(store, Object.assign(base, { id: obj.id,
        paymentIntentId: obj.id, amountCents: obj.amount, status: 'authorized' }));
      break;
    case 'payment_intent.succeeded':
      stripe.recordPayment(store, Object.assign(base, { id: obj.id,
        paymentIntentId: obj.id, amountCents: obj.amount,
        chargeId: obj.latest_charge || base.chargeId || null, status: 'paid' }));
      break;
    case 'payment_intent.canceled':
      stripe.recordPayment(store, Object.assign(base, { id: obj.id,
        paymentIntentId: obj.id, status: 'canceled' }));
      break;
    case 'payment_intent.payment_failed':
      stripe.recordPayment(store, Object.assign(base, { id: obj.id,
        paymentIntentId: obj.id, status: 'failed' }));
      break;
    case 'charge.refunded':
      stripe.recordPayment(store, Object.assign(base, {
        id: base.paymentIntentId || obj.payment_intent || obj.id,
        paymentIntentId: obj.payment_intent || base.paymentIntentId || null,
        chargeId: obj.id,
        refundedCents: obj.amount_refunded != null ? obj.amount_refunded : base.refundedCents,
        status: obj.amount_refunded >= obj.amount ? 'refunded' : 'partially_refunded',
      }));
      break;
    case 'account.updated': {
      const courierId = (obj.metadata && obj.metadata.courierId) || null;
      saveAccount(store, courierId, obj);
      break;
    }
    case 'payout.paid':
    case 'payout.failed': {
      const payout = { id: obj.id, amountCents: obj.amount, currency: obj.currency,
        status: event.type === 'payout.paid' ? 'paid' : 'failed',
        accountId: event.account || null, arrivalDate: obj.arrival_date || null };
      const i = store.payouts.findIndex((p) => p.id === obj.id);
      if (i >= 0) store.payouts[i] = Object.assign({}, store.payouts[i], payout);
      else store.payouts.push(payout);
      break;
    }
    default:
      return { handled: false };
  }
  if (base.jobId && store.jobs.get(base.jobId)) {
    addEvent(store, base.jobId, 'payment', `Stripe ${event.type}`);
  }
  return { handled: true };
}

async function handler(req, res) {
  try {
    if (!methodGuard(req, res, ['POST'])) return;
    const secret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!secret || /replace|placeholder/i.test(secret)) {
      return error(res, 503, 'WEBHOOK_NOT_CONFIGURED',
        'STRIPE_WEBHOOK_SECRET is not set; webhook events are not accepted. See docs/PAYMENTS.md.');
    }
    const raw = await readRawBody(req);
    const signature = req.headers && (req.headers['stripe-signature'] || req.headers['Stripe-Signature']);
    if (!stripe.verifyWebhookSignature(raw, signature, secret)) {
      return error(res, 400, 'INVALID_SIGNATURE', 'Webhook signature verification failed');
    }
    let event;
    try { event = JSON.parse(raw.toString('utf8')); }
    catch (_) { return error(res, 400, 'INVALID_JSON', 'Webhook body must be JSON'); }
    if (!event.id || !event.type) return error(res, 400, 'INVALID_EVENT', 'Event id and type are required');

    const store = getStore();
    if (!store.stripeEvents) store.stripeEvents = new Set();
    if (store.stripeEvents.has(event.id)) {
      return json(res, 200, { received: true, duplicate: true, type: event.type });
    }
    const { handled } = applyEvent(store, event);
    store.stripeEvents.add(event.id);
    return json(res, 200, { received: true, duplicate: false, handled, type: event.type });
  } catch (err) { return handleError(res, err); }
}
// Raw body required for signature verification on Vercel.
handler.config = { api: { bodyParser: false } };
module.exports = handler;
module.exports.applyEvent = applyEvent;
