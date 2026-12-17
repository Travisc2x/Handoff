'use strict';
// Driver payouts status + manual payout (Stripe Connect).
//   GET  ?courierId=|accountId=  -> balance + recent payouts for the driver
//   POST {courierId|accountId, amountCents} -> create payout to their bank
// Normal flow needs no manual payout: destination charges settle to the
// driver's connected account and Stripe pays out on the account schedule.
// This endpoint is for status checks and admin-triggered payouts.
// Demo mode simulates, no money moves.
const { getStore, id } = require('../../lib/store');
const { json, error, methodGuard, parseBody, getQuery, handleError } = require('../../lib/http');
const stripe = require('../../lib/stripe');

module.exports = async (req, res) => {
  try {
    if (!methodGuard(req, res, ['GET', 'POST'])) return;
    const store = getStore();
    const body = req.method === 'POST' ? await parseBody(req) : getQuery(req);
    const accountId = /^acct_/.test(body.accountId || '') ? body.accountId
      : stripe.driverStripeAccount(store, body, null);

    if (!stripe.isConfigured()) {
      if (req.method === 'GET') {
        return json(res, 200, { demoMode: true, stripeConfigured: false,
          accountId: accountId || null,
          balance: { availableCents: 0, pendingCents: 0, currency: 'usd', demo: true },
          payouts: (store.payouts || []).filter((p) => !accountId || p.accountId === accountId),
          message: 'Demo payout status — Stripe not configured, no real balance.' });
      }
      const amountCents = Math.round(Number(body.amountCents));
      if (!Number.isFinite(amountCents) || amountCents <= 0) {
        return error(res, 400, 'INVALID_AMOUNT', 'amountCents must be positive');
      }
      const payout = { id: id('demo_payout'), demo: true, accountId: accountId || null,
        courierId: body.courierId || null, amountCents, currency: 'usd',
        status: 'demo_only_no_charge', arrivalDate: null };
      store.payouts.push(payout);
      return json(res, 201, { demoMode: true, stripeConfigured: false, payout,
        message: 'Demo payout simulated — no money moved.' });
    }

    if (!accountId) {
      return error(res, 404, 'CONNECT_ACCOUNT_NOT_FOUND',
        'Driver has no connected Stripe account yet. Run Connect onboarding first.');
    }
    if (req.method === 'GET') {
      const [balance, payouts] = await Promise.all([
        stripe.stripeRequest('balance', { method: 'GET', stripeAccount: accountId }),
        stripe.stripeRequest('payouts', { method: 'GET', stripeAccount: accountId,
          params: { limit: Math.min(Number(body.limit) || 10, 50) } }),
      ]);
      const sum = (arr) => (arr || []).filter((b) => b.currency === 'usd')
        .reduce((n, b) => n + b.amount, 0);
      return json(res, 200, { demoMode: false, stripeConfigured: true,
        stripeMode: stripe.stripeMode(), accountId,
        balance: { availableCents: sum(balance.available), pendingCents: sum(balance.pending), currency: 'usd' },
        payouts: (payouts.data || []).map((p) => ({ id: p.id, amountCents: p.amount,
          currency: p.currency, status: p.status, arrivalDate: p.arrival_date })) });
    }
    const amountCents = Math.round(Number(body.amountCents));
    if (!Number.isFinite(amountCents) || amountCents <= 0) {
      return error(res, 400, 'INVALID_AMOUNT', 'amountCents must be positive');
    }
    const payout = await stripe.stripeRequest('payouts', {
      stripeAccount: accountId,
      params: { amount: amountCents, currency: 'usd',
        metadata: { courierId: body.courierId || '', source: 'handoff' } },
      idempotencyKey: body.idempotencyKey || `handoff_payout_${accountId}_${amountCents}_${Date.now()}`,
    });
    return json(res, 201, { demoMode: false, stripeConfigured: true,
      stripeMode: stripe.stripeMode(),
      payout: { id: payout.id, accountId, amountCents: payout.amount,
        currency: payout.currency, status: payout.status, arrivalDate: payout.arrival_date } });
  } catch (err) { return handleError(res, err); }
};
