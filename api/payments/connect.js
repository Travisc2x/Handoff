'use strict';
// Stripe Connect Express for drivers (Become a Driver payouts).
//   POST {action:'onboard', courierId, email?, country?} -> onboarding URL
//   POST {action:'status', courierId|accountId} / GET ?courierId=|accountId=
// Creates an Express account (card_payments + transfers) if needed, then a
// hosted account link where the driver enters identity + bank details on
// Stripe — HandOff never collects bank details. Payout readiness comes
// from charges_enabled / payouts_enabled / details_submitted, kept fresh
// by the account.updated webhook. Demo mode simulates all of it.
const { getStore, id } = require('../../lib/store');
const { json, error, methodGuard, parseBody, getQuery, handleError } = require('../../lib/http');
const stripe = require('../../lib/stripe');

function readiness(account) {
  return {
    accountId: account.id,
    chargesEnabled: !!account.charges_enabled,
    payoutsEnabled: !!account.payouts_enabled,
    detailsSubmitted: !!account.details_submitted,
    requirementsDue: (account.requirements && account.requirements.currently_due) || [],
    payoutReady: !!(account.charges_enabled && account.payouts_enabled),
  };
}
function saveAccount(store, courierId, account) {
  const r = readiness(account);
  if (courierId) {
    store.connectAccounts.set(courierId, Object.assign({ courierId }, r));
    const profile = store.couriers.get(courierId);
    if (profile) {
      profile.stripeAccountId = r.accountId;
      profile.payoutsEnabled = r.payoutsEnabled;
      profile.chargesEnabled = r.chargesEnabled;
      profile.connectOnboardingComplete = r.detailsSubmitted;
    }
  }
  return r;
}

module.exports = async (req, res) => {
  try {
    if (!methodGuard(req, res, ['GET', 'POST'])) return;
    const store = getStore();
    const body = req.method === 'POST' ? await parseBody(req) : getQuery(req);
    const action = body.action || (req.method === 'GET' ? 'status' : 'onboard');
    const courierId = body.courierId || null;
    let accountId = /^acct_/.test(body.accountId || '') ? body.accountId
      : stripe.driverStripeAccount(store, body, null);

    if (!stripe.isConfigured()) {
      if (action === 'status') {
        const rec = courierId && store.connectAccounts.get(courierId);
        return json(res, 200, { demoMode: true, stripeConfigured: false,
          connect: rec || { accountId: accountId || null, chargesEnabled: false,
            payoutsEnabled: false, detailsSubmitted: false, requirementsDue: [],
            payoutReady: false },
          message: 'Demo Connect status — Stripe not configured, no real account.' });
      }
      accountId = accountId || id('acct_demo');
      const demoAccount = { id: accountId, charges_enabled: false, payouts_enabled: false,
        details_submitted: false, requirements: { currently_due: ['external_account', 'individual.verification.document'] } };
      const r = saveAccount(store, courierId, demoAccount);
      return json(res, 201, { demoMode: true, stripeConfigured: false, connect: r,
        onboardingUrl: null,
        message: 'Demo Connect onboarding — add Stripe test keys and enable Connect to get a real hosted onboarding link. No bank details collected here.' });
    }

    if (action === 'status') {
      if (!accountId) return error(res, 404, 'CONNECT_ACCOUNT_NOT_FOUND', 'No connected account for this driver yet');
      const account = await stripe.stripeRequest(`accounts/${encodeURIComponent(accountId)}`, { method: 'GET' });
      return json(res, 200, { demoMode: false, stripeConfigured: true,
        stripeMode: stripe.stripeMode(), connect: saveAccount(store, courierId, account) });
    }
    if (action !== 'onboard') return error(res, 400, 'INVALID_ACTION', 'action must be onboard or status');

    if (!accountId) {
      const account = await stripe.stripeRequest('accounts', {
        params: {
          type: 'express',
          country: body.country || process.env.STRIPE_CONNECT_COUNTRY || 'US',
          email: body.email || undefined,
          business_type: 'individual',
          capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
          business_profile: { product_description: 'HandOff courier delivery driver' },
          metadata: { courierId: courierId || '', source: 'handoff' },
        },
        idempotencyKey: courierId ? `handoff_connect_${courierId}` : undefined,
      });
      accountId = account.id;
      saveAccount(store, courierId, account);
    }
    const origin = stripe.baseUrl(req);
    const link = await stripe.stripeRequest('account_links', {
      params: {
        account: accountId, type: 'account_onboarding',
        refresh_url: `${origin}/?connect=refresh#courier`,
        return_url: `${origin}/?connect=return#courier`,
      },
    });
    const account = await stripe.stripeRequest(`accounts/${encodeURIComponent(accountId)}`, { method: 'GET' });
    return json(res, 201, { demoMode: false, stripeConfigured: true,
      stripeMode: stripe.stripeMode(), connect: saveAccount(store, courierId, account),
      onboardingUrl: link.url,
      message: 'Send the driver to onboardingUrl to finish identity + bank setup on Stripe.' });
  } catch (err) { return handleError(res, err); }
};
module.exports.readiness = readiness;
module.exports.saveAccount = saveAccount;
