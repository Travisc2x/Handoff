'use strict';
const { quote, TIERS } = require('../lib/pricing');
const { json, methodGuard, parseBody, handleError } = require('../lib/http');

module.exports = async (req, res) => {
  try {
    if (req.method === 'GET') return json(res, 200, { tiers: TIERS, currency: 'usd', demoMode: true });
    if (!methodGuard(req, res, ['POST'])) return;
    const body = await parseBody(req);
    return json(res, 200, { quote: quote(body.miles, body.tipCents), currency: 'usd' });
  } catch (err) { return handleError(res, err); }
};
