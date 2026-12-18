'use strict';
// POST /api/payments?action=paypal — separate PayPal option alongside Stripe.
// body.action: create (default) | authorize | capture | refund | webhook | status
// Amounts server-calculated via stripe.resolveAmounts split; driver majority,
// HandOff flat fee, tip 100% driver. Demo mode if PayPal env missing: no charge.
// Note: PayPal settles to HandOff's PayPal account; driver payout remains
// Stripe Connect / manual until PayPal Payouts is enabled for HandOff.
const { getStore, id } = require('../store');
const { json, methodGuard, parseBody, handleError } = require('../http');
const stripe = require('../stripe');
const paypal = require('../paypal');

module.exports = async (req, res) => {
  try {
    if (!methodGuard(req, res, ['GET', 'POST'])) return;
    const body = req.method === 'POST' ? await parseBody(req) : {};
    const action = body.action || 'create';
    const store = getStore();
    const common = { provider: 'paypal', demoMode: !paypal.isConfigured(),
      paypalConfigured: paypal.isConfigured(), paypalEnv: paypal.paypalEnv() };

    if (action === 'status' || req.method === 'GET') {
      return json(res, 200, Object.assign({}, common, {
        message: paypal.isConfigured() ? `PayPal ${paypal.paypalEnv()} connected.` :
          'Demo mode: PayPal is not connected yet, nothing is charged. Add sandbox credentials per docs/PAYMENTS.md.' }));
    }

    if (action === 'webhook') {
      const event = body.event || body;
      if (!paypal.isConfigured()) return json(res, 200, Object.assign({}, common,
        { received: true, demo: true, message: 'Demo webhook accepted, no state changed.' }));
      const ok = await paypal.verifyWebhook(req.headers, event);
      if (!ok) return json(res, 400, { error: { code: 'BAD_SIGNATURE', message: 'PayPal webhook verification failed' } });
      if (!store.paypalEvents) store.paypalEvents = new Set();
      if (event.id && store.paypalEvents.has(event.id)) return json(res, 200, { received: true, duplicate: true });
      if (event.id) store.paypalEvents.add(event.id);
      return json(res, 200, { received: true, eventType: event.event_type || null });
    }

    if (action === 'create') {
      const { jobId, split, description } = stripe.resolveAmounts(store, body);
      const base = Object.assign({}, common, { split, authorizeOnly: true,
        driverPayout: { amountCents: split.driverAmountCents, applicationFeeCents: split.applicationFeeCents,
          note: 'PayPal settles to HandOff; driver paid courier pay + 100% tip via Stripe Connect/manual payout.' } });
      if (!paypal.isConfigured()) {
        const checkout = { id: id('demo_paypal_order'), demo: true, amountCents: split.totalCents,
          currency: 'usd', jobId, url: null, status: 'demo_only_no_charge' };
        stripe.recordPayment(store, { id: checkout.id, provider: 'paypal', jobId,
          amountCents: split.totalCents, driverAmountCents: split.driverAmountCents,
          applicationFeeCents: split.applicationFeeCents, tipCents: split.tipCents,
          status: 'demo_only_no_charge', demo: true });
        return json(res, 201, Object.assign({}, base, { checkout, checkoutUrl: null,
          message: 'Demo PayPal checkout — PayPal is not configured and no charge was made.' }));
      }
      const origin = stripe.baseUrl(req);
      const order = await paypal.paypalRequest('/v2/checkout/orders', {
        requestId: body.idempotencyKey || (jobId ? `handoff_paypal_${jobId}_${split.totalCents}` : undefined),
        body: {
          intent: 'AUTHORIZE',
          purchase_units: [{ reference_id: jobId || 'handoff', description,
            custom_id: jobId || '',
            amount: { currency_code: 'USD', value: paypal.money(split.totalCents),
              breakdown: { item_total: { currency_code: 'USD', value: paypal.money(split.totalCents) } } },
            items: [
              { name: 'Driver pay', quantity: '1', unit_amount: { currency_code: 'USD', value: paypal.money(split.courierPayCents) } },
              { name: 'HandOff fee', quantity: '1', unit_amount: { currency_code: 'USD', value: paypal.money(split.handoffFeeCents) } },
              ...(split.tipCents > 0 ? [{ name: 'Tip (100% to driver)', quantity: '1',
                unit_amount: { currency_code: 'USD', value: paypal.money(split.tipCents) } }] : []),
            ] }],
          application_context: { brand_name: 'HandOff', user_action: 'PAY_NOW',
            return_url: `${origin}/?checkout=paypal_success`, cancel_url: `${origin}/?checkout=cancelled` },
        } });
      const approve = (order.links || []).find((l) => l.rel === 'approve' || l.rel === 'payer-action');
      stripe.recordPayment(store, { id: order.id, provider: 'paypal', jobId,
        amountCents: split.totalCents, driverAmountCents: split.driverAmountCents,
        applicationFeeCents: split.applicationFeeCents, tipCents: split.tipCents,
        status: 'paypal_order_created', demo: false });
      return json(res, 201, Object.assign({}, base, {
        checkout: { id: order.id, amountCents: split.totalCents, currency: 'usd', jobId,
          url: approve ? approve.href : null, status: order.status },
        checkoutUrl: approve ? approve.href : null, orderId: order.id,
        message: 'PayPal order authorizes at booking; capture after PIN + photo verified delivery.' }));
    }

    // authorize / capture / refund need configured PayPal (demo: labeled no-op)
    if (!paypal.isConfigured()) {
      return json(res, 200, Object.assign({}, common, { demo: true, status: 'demo_only_no_charge',
        message: `Demo PayPal ${action}: PayPal is not configured, nothing was charged, captured, or refunded.` }));
    }
    if (action === 'authorize') {
      if (!body.orderId) { const e = new Error('orderId required'); e.status = 400; e.code = 'VALIDATION'; throw e; }
      const data = await paypal.paypalRequest(`/v2/checkout/orders/${encodeURIComponent(body.orderId)}/authorize`, { body: {} });
      const auth = data.purchase_units && data.purchase_units[0] && data.purchase_units[0].payments &&
        data.purchase_units[0].payments.authorizations && data.purchase_units[0].payments.authorizations[0];
      return json(res, 200, Object.assign({}, common, { orderId: body.orderId,
        authorizationId: auth ? auth.id : null, status: data.status }));
    }
    if (action === 'capture') {
      if (!body.authorizationId) { const e = new Error('authorizationId required'); e.status = 400; e.code = 'VALIDATION'; throw e; }
      const data = await paypal.paypalRequest(
        `/v2/payments/authorizations/${encodeURIComponent(body.authorizationId)}/capture`,
        { body: body.amountCents ? { amount: { currency_code: 'USD', value: paypal.money(body.amountCents) }, final_capture: true } : { final_capture: true } });
      return json(res, 200, Object.assign({}, common, { captureId: data.id, status: data.status }));
    }
    if (action === 'refund') {
      if (!body.captureId) { const e = new Error('captureId required'); e.status = 400; e.code = 'VALIDATION'; throw e; }
      const data = await paypal.paypalRequest(
        `/v2/payments/captures/${encodeURIComponent(body.captureId)}/refund`,
        { body: body.amountCents ? { amount: { currency_code: 'USD', value: paypal.money(body.amountCents) } } : {} });
      return json(res, 200, Object.assign({}, common, { refundId: data.id, status: data.status }));
    }
    const e = new Error(`Unknown PayPal action: ${action}`); e.status = 400; e.code = 'VALIDATION'; throw e;
  } catch (err) { return handleError(res, err); }
};
