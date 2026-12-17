'use strict';
const { getStore, id } = require('../../lib/store');
const { quote } = require('../../lib/pricing');
const { json, error, methodGuard, parseBody, handleError } = require('../../lib/http');

// Checkout amount always comes from the server quote / stored job.
// Any client-sent total is ignored. Without STRIPE_SECRET_KEY this is a
// demo checkout object only — no charge is made or claimed.
module.exports = async (req, res) => {
  try {
    if (!methodGuard(req, res, ['POST'])) return;
    const body = await parseBody(req);
    const store = getStore();
    let amountCents; let jobId = null; let description = 'HandOff delivery';

    if (body.jobId) {
      const job = store.jobs.get(body.jobId);
      if (!job) return error(res, 404, 'JOB_NOT_FOUND', 'Job not found');
      if (job.approvalRequired || job.totalCents == null) {
        return error(res, 422, 'APPROVAL_REQUIRED', 'Jobs over 30 miles need approval before payment');
      }
      amountCents = job.totalCents; jobId = job.id; description = `HandOff: ${job.title}`.slice(0, 120);
    } else {
      const q = quote(body.miles, body.tipCents);
      if (q.approvalRequired) {
        return error(res, 422, 'APPROVAL_REQUIRED', 'Jobs over 30 miles need approval before payment', { quote: q });
      }
      amountCents = q.totalCents;
    }

    if (!process.env.STRIPE_SECRET_KEY) {
      return json(res, 201, { demoMode: true, stripeConfigured: false,
        checkout: { id: id('demo_checkout'), demo: true, amountCents, currency: 'usd',
          jobId, url: null, status: 'demo_only_no_charge' },
        message: 'Demo checkout — Stripe is not configured and no charge was made.' });
    }

    const origin = process.env.HANDOFF_BASE_URL || `https://${req.headers && req.headers.host ? req.headers.host : 'localhost'}`;
    const form = new URLSearchParams({
      mode: 'payment',
      success_url: `${origin}/?checkout=success`,
      cancel_url: `${origin}/?checkout=cancelled`,
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': 'usd',
      'line_items[0][price_data][unit_amount]': String(amountCents),
      'line_items[0][price_data][product_data][name]': description,
    });
    if (jobId) form.set('metadata[jobId]', jobId);
    const stripeRes = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
        'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
    });
    const session = await stripeRes.json().catch(() => ({}));
    if (!stripeRes.ok) return error(res, 502, 'STRIPE_ERROR', 'Checkout could not be created');
    return json(res, 201, { demoMode: false, stripeConfigured: true,
      checkout: { id: session.id, amountCents, currency: 'usd', jobId, url: session.url, status: session.status } });
  } catch (err) { return handleError(res, err); }
};
