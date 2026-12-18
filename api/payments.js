'use strict';
// /api/payments?action=checkout|intent|connect|refund|payouts|paypal
// Legacy /api/payments/<action> paths are rewritten here by vercel.json.
// Stripe webhook stays separate at /api/webhooks/stripe (raw body).
// Consolidated into one Serverless Function for the Vercel Hobby limit.
// Test mode only; live keys stay gated in lib/stripe.js.
const { dispatcher } = require('../lib/dispatch');

module.exports = dispatcher({
  checkout: require('../lib/handlers/payments-checkout'),
  intent: require('../lib/handlers/payments-intent'),
  connect: require('../lib/handlers/payments-connect'),
  refund: require('../lib/handlers/payments-refund'),
  payouts: require('../lib/handlers/payments-payouts'),
  paypal: require('../lib/handlers/payments-paypal'),
});
