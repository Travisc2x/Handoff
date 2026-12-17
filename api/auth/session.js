'use strict';
const { getStore, id, token, now } = require('../../lib/store');
const { validateSessionInput } = require('../../lib/validation');
const { json, methodGuard, parseBody, handleError } = require('../../lib/http');

function config() {
  const googleConfigured = !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REDIRECT_URI);
  const stripeConfigured = !!process.env.STRIPE_SECRET_KEY;
  return { googleConfigured, stripeConfigured, demoMode: !googleConfigured };
}

module.exports = async (req, res) => {
  try {
    if (!methodGuard(req, res, ['GET', 'POST'])) return;
    if (req.method === 'GET') return json(res, 200, { config: config() });
    const input = validateSessionInput(await parseBody(req));
    const store = getStore();
    let user = Array.from(store.users.values()).find((u) => u.email === input.email);
    if (!user) {
      user = { id: id('usr'), name: input.name, email: input.email, role: input.role,
        provider: input.provider, demo: true, createdAt: now() };
      store.users.set(user.id, user);
    }
    const sessionToken = token();
    store.sessions.set(sessionToken, { userId: user.id, createdAt: now(), demo: true });
    return json(res, 201, { user, sessionToken, demoMode: true, config: config(),
      note: 'Demo session — not production authentication.' });
  } catch (err) { return handleError(res, err); }
};
module.exports.config = config;
