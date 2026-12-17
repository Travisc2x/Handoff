'use strict';
// POST /api/payments/checkout — Stripe Checkout Session (hosted page).
// Card + Link payment method types; Apple Pay / Google Pay wallets surface
// inside Checkout on supported devices once enabled in the Stripe
// dashboard. Amounts are server-calculated from the job/quote, split into
// driver pay / HandOff fee / tip line items. Default flow authorizes at
// booking (manual capture) and captures after PIN + photo verified
// delivery via /api/payments/intent {action:'capture'}.
// Demo mode (no key): returns a labeled demo checkout, no charge.
const { getStore, id } = require('../../lib/store');
const { json, methodGuard, parseBody, handleError } = require('../../lib/http');
const stripe = require('../../lib/stripe');

module.exports = async (req, res) => {
  try {
    if (!methodGuard(req, res, ['POST'])) return;
    const body = await parseBody(req);
    const store = getStore();
    const { job, jobId, split, description } = stripe.resolveAmounts(store, body);
    const authorizeOnly = body.authorizeOnly !== false; // default: hold, capture on delivery
    const driverAccount = stripe.driverStripeAccount(store, body, job);
    const common = {
      demoMode: !stripe.isConfigured(),
      stripeConfigured: stripe.isConfigured(),
      stripeMode: stripe.stripeMode(),
      paymentOptions: stripe.PAYMENT_OPTIONS,
      split, authorizeOnly,
      driverPayout: driverAccount
        ? { destinationAccount: driverAccount, amountCents: split.driverAmountCents, applicationFeeCents: split.applicationFeeCents }
        : { destinationAccount: null, amountCents: split.driverAmountCents, applicationFeeCents: split.applicationFeeCents,
            note: 'Driver has no connected Stripe account yet; funds settle to HandOff and pay out after Connect onboarding.' },
    };

    if (!stripe.isConfigured()) {
      const checkout = { id: id('demo_checkout'), demo: true, amountCents: split.totalCents,
        currency: 'usd', jobId, url: null, status: 'demo_only_no_charge' };
      stripe.recordPayment(store, { id: checkout.id, sessionId: checkout.id, jobId,
        amountCents: split.totalCents, driverAmountCents: split.driverAmountCents,
        applicationFeeCents: split.applicationFeeCents, tipCents: split.tipCents,
        status: 'demo_only_no_charge', demo: true });
      return json(res, 201, Object.assign({}, common, { checkout, checkoutUrl: null,
        message: 'Demo checkout — Stripe is not configured and no charge was made. Add test keys per docs/PAYMENTS.md.' }));
    }

    const origin = stripe.baseUrl(req);
    const lineItems = [
      { quantity: 1, price_data: { currency: 'usd', unit_amount: split.courierPayCents,
        product_data: { name: `${description} — driver pay` } } },
      { quantity: 1, price_data: { currency: 'usd', unit_amount: split.handoffFeeCents,
        product_data: { name: 'HandOff fee' } } },
    ];
    if (split.tipCents > 0) {
      lineItems.push({ quantity: 1, price_data: { currency: 'usd', unit_amount: split.tipCents,
        product_data: { name: 'Tip (100% to driver)' } } });
    }
    const metadata = { jobId: jobId || '', miles: String(split.miles),
      driverAmountCents: String(split.driverAmountCents),
      applicationFeeCents: String(split.applicationFeeCents),
      tipCents: String(split.tipCents), source: 'handoff' };
    const paymentIntentData = { metadata, capture_method: authorizeOnly ? 'manual' : 'automatic',
      description };
    if (driverAccount) {
      paymentIntentData.application_fee_amount = split.applicationFeeCents;
      paymentIntentData.transfer_data = { destination: driverAccount };
    }
    const params = {
      mode: 'payment',
      payment_method_types: stripe.paymentMethodTypes(),
      line_items: lineItems,
      success_url: `${origin}/?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/?checkout=cancelled`,
      metadata,
      payment_intent_data: paymentIntentData,
      client_reference_id: jobId || undefined,
      customer_email: body.customerEmail || (job && job.senderEmail) || undefined,
    };
    const session = await stripe.stripeRequest('checkout/sessions', {
      params,
      idempotencyKey: body.idempotencyKey || (jobId ? `handoff_checkout_${jobId}_${split.totalCents}` : undefined),
    });
    stripe.recordPayment(store, { id: session.id, sessionId: session.id,
      paymentIntentId: session.payment_intent || null, jobId,
      amountCents: split.totalCents, driverAmountCents: split.driverAmountCents,
      applicationFeeCents: split.applicationFeeCents, tipCents: split.tipCents,
      status: 'checkout_created', demo: false });
    return json(res, 201, Object.assign({}, common, {
      checkout: { id: session.id, amountCents: split.totalCents, currency: 'usd',
        jobId, url: session.url, status: session.status },
      checkoutUrl: session.url, sessionId: session.id,
      message: authorizeOnly
        ? 'Checkout authorizes (holds) the total at booking; capture after verified delivery.'
        : 'Checkout charges at booking.',
    }));
  } catch (err) { return handleError(res, err); }
};
