'use strict';
// POST /api/payments/refund — full or partial refund.
// {paymentIntentId|chargeId|jobId, amountCents?, reason?}
// Destination charges: reverse_transfer + refund_application_fee so the
// driver transfer and HandOff fee unwind proportionally. An authorized
// (uncaptured) hold should be canceled via intent cancel instead.
// Demo mode simulates, no money moves.
const { getStore, id } = require('../../lib/store');
const { json, error, methodGuard, parseBody, handleError } = require('../../lib/http');
const stripe = require('../../lib/stripe');

module.exports = async (req, res) => {
  try {
    if (!methodGuard(req, res, ['POST'])) return;
    const body = await parseBody(req);
    const store = getStore();
    let rec = null;
    if (body.paymentIntentId && store.payments) rec = store.payments.get(body.paymentIntentId);
    if (!rec && body.jobId && store.payments) {
      rec = Array.from(store.payments.values()).reverse().find((p) => p.jobId === body.jobId);
    }
    const paymentIntentId = body.paymentIntentId || (rec && rec.paymentIntentId);
    const chargeId = body.chargeId || (rec && rec.chargeId);
    if (!paymentIntentId && !chargeId && !rec) {
      return error(res, 400, 'MISSING_PAYMENT', 'paymentIntentId, chargeId, or a paid jobId is required');
    }
    const maxCents = rec ? rec.amountCents : null;
    let amountCents = body.amountCents != null ? Math.round(Number(body.amountCents)) : maxCents;
    if (amountCents != null && (!Number.isFinite(amountCents) || amountCents <= 0)) {
      return error(res, 400, 'INVALID_AMOUNT', 'amountCents must be positive');
    }
    if (maxCents != null && amountCents > maxCents) {
      return error(res, 422, 'REFUND_EXCEEDS_PAYMENT', 'Refund cannot exceed the original payment');
    }
    const reason = ['duplicate', 'fraudulent', 'requested_by_customer'].includes(body.reason)
      ? body.reason : 'requested_by_customer';

    if (!stripe.isConfigured()) {
      const refund = { id: id('demo_refund'), demo: true, status: 'demo_only_no_charge',
        amountCents, currency: 'usd', paymentIntentId: paymentIntentId || null,
        jobId: body.jobId || (rec && rec.jobId) || null, reason };
      if (rec) stripe.recordPayment(store, Object.assign({}, rec,
        { status: amountCents != null && amountCents < rec.amountCents ? 'partially_refunded' : 'refunded',
          refundedCents: (rec.refundedCents || 0) + (amountCents || 0) }));
      return json(res, 201, { demoMode: true, stripeConfigured: false, refund,
        message: 'Demo refund simulated — no money moved.' });
    }
    const params = { reason, reverse_transfer: true, refund_application_fee: true,
      metadata: { jobId: body.jobId || (rec && rec.jobId) || '', source: 'handoff' } };
    if (paymentIntentId) params.payment_intent = paymentIntentId; else params.charge = chargeId;
    if (amountCents != null) params.amount = amountCents;
    const refund = await stripe.stripeRequest('refunds', { params,
      idempotencyKey: body.idempotencyKey ||
        `handoff_refund_${paymentIntentId || chargeId}_${amountCents || 'full'}` });
    if (rec) stripe.recordPayment(store, Object.assign({}, rec,
      { status: refund.amount < rec.amountCents ? 'partially_refunded' : 'refunded',
        refundedCents: (rec.refundedCents || 0) + refund.amount }));
    return json(res, 201, { demoMode: false, stripeConfigured: true,
      stripeMode: stripe.stripeMode(),
      refund: { id: refund.id, status: refund.status, amountCents: refund.amount,
        currency: refund.currency, paymentIntentId: refund.payment_intent || paymentIntentId || null,
        jobId: body.jobId || (rec && rec.jobId) || null, reason: refund.reason } });
  } catch (err) { return handleError(res, err); }
};
