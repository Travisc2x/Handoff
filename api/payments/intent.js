'use strict';
// POST /api/payments/intent — PaymentIntent lifecycle for in-app payment
// (Stripe.js / Payment Element) and the authorize -> capture flow.
//   {action:'create', jobId|miles+tipCents, courierId?, stripeAccountId?}
//   {action:'confirm'|'capture'|'cancel', paymentIntentId, amountToCapture?}
// Create defaults to manual capture: authorize at booking, capture after
// PIN + photo verified delivery, cancel to release the hold. Destination
// charge when the driver is Connect-onboarded: application fee is exactly
// the HandOff fee, driver receives courier pay + 100% of tip.
// Demo mode simulates statuses, no charge.
const { getStore, id } = require('../../lib/store');
const { json, error, methodGuard, parseBody, handleError } = require('../../lib/http');
const stripe = require('../../lib/stripe');

function publicIntent(pi, split, jobId) {
  return { id: pi.id, status: pi.status, amountCents: pi.amount,
    amountCapturableCents: pi.amount_capturable != null ? pi.amount_capturable : null,
    amountReceivedCents: pi.amount_received != null ? pi.amount_received : null,
    currency: pi.currency || 'usd', captureMethod: pi.capture_method || 'manual',
    clientSecret: pi.client_secret || null, jobId: jobId || null, split: split || null };
}

module.exports = async (req, res) => {
  try {
    if (!methodGuard(req, res, ['POST'])) return;
    const body = await parseBody(req);
    const store = getStore();
    const action = body.action || 'create';
    const demo = !stripe.isConfigured();

    if (action === 'create') {
      const { job, jobId, split, description } = stripe.resolveAmounts(store, body);
      const driverAccount = stripe.driverStripeAccount(store, body, job);
      if (demo) {
        const pi = { id: id('demo_pi'), status: 'requires_payment_method',
          amount: split.totalCents, amount_capturable: 0, amount_received: 0,
          currency: 'usd', capture_method: 'manual', client_secret: null };
        stripe.recordPayment(store, { id: pi.id, paymentIntentId: pi.id, jobId,
          amountCents: split.totalCents, driverAmountCents: split.driverAmountCents,
          applicationFeeCents: split.applicationFeeCents, tipCents: split.tipCents,
          status: pi.status, demo: true });
        return json(res, 201, { demoMode: true, stripeConfigured: false, stripeMode: 'demo',
          paymentIntent: publicIntent(pi, split, jobId),
          paymentOptions: stripe.PAYMENT_OPTIONS,
          publishableKey: stripe.publishableKey(),
          message: 'Demo PaymentIntent — no charge. Add Stripe test keys per docs/PAYMENTS.md.' });
      }
      const params = {
        amount: split.totalCents, currency: 'usd', description,
        capture_method: body.authorizeOnly === false ? 'automatic' : 'manual',
        automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
        metadata: { jobId: jobId || '', driverAmountCents: String(split.driverAmountCents),
          applicationFeeCents: String(split.applicationFeeCents),
          tipCents: String(split.tipCents), source: 'handoff' },
        receipt_email: body.customerEmail || (job && job.senderEmail) || undefined,
      };
      if (driverAccount) {
        params.application_fee_amount = split.applicationFeeCents;
        params.transfer_data = { destination: driverAccount };
      }
      const pi = await stripe.stripeRequest('payment_intents', { params,
        idempotencyKey: body.idempotencyKey || (jobId ? `handoff_pi_${jobId}_${split.totalCents}` : undefined) });
      stripe.recordPayment(store, { id: pi.id, paymentIntentId: pi.id, jobId,
        amountCents: split.totalCents, driverAmountCents: split.driverAmountCents,
        applicationFeeCents: split.applicationFeeCents, tipCents: split.tipCents,
        status: pi.status, demo: false });
      return json(res, 201, { demoMode: false, stripeConfigured: true,
        stripeMode: stripe.stripeMode(), paymentIntent: publicIntent(pi, split, jobId),
        paymentOptions: stripe.PAYMENT_OPTIONS, publishableKey: stripe.publishableKey() });
    }

    if (!['confirm', 'capture', 'cancel'].includes(action)) {
      return error(res, 400, 'INVALID_ACTION', 'action must be create, confirm, capture, or cancel');
    }
    const piId = body.paymentIntentId;
    if (!piId) return error(res, 400, 'MISSING_PAYMENT_INTENT', 'paymentIntentId is required');

    if (demo) {
      const rec = store.payments && store.payments.get(piId);
      if (!rec) return error(res, 404, 'PAYMENT_NOT_FOUND', 'Demo payment not found');
      rec.status = action === 'confirm' ? 'requires_capture'
        : action === 'capture' ? 'succeeded' : 'canceled';
      stripe.recordPayment(store, rec);
      return json(res, 200, { demoMode: true, stripeConfigured: false,
        paymentIntent: { id: piId, status: rec.status, amountCents: rec.amountCents,
          currency: 'usd', jobId: rec.jobId || null },
        message: `Demo ${action} simulated — no money moved.` });
    }
    const params = {};
    if (action === 'capture' && body.amountToCapture != null) {
      params.amount_to_capture = Math.round(Number(body.amountToCapture));
    }
    if (action === 'cancel' && body.cancellationReason) params.cancellation_reason = body.cancellationReason;
    const pi = await stripe.stripeRequest(`payment_intents/${encodeURIComponent(piId)}/${action}`,
      { params, idempotencyKey: body.idempotencyKey || `handoff_${action}_${piId}` });
    const rec = store.payments && store.payments.get(piId);
    stripe.recordPayment(store, Object.assign({}, rec || {}, { id: pi.id,
      paymentIntentId: pi.id, status: pi.status, amountCents: pi.amount }));
    return json(res, 200, { demoMode: false, stripeConfigured: true,
      stripeMode: stripe.stripeMode(), paymentIntent: publicIntent(pi, null, rec && rec.jobId) });
  } catch (err) { return handleError(res, err); }
};
