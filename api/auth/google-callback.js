'use strict';
const { getStore, id, token, now } = require('../../lib/store');
const { json, error, methodGuard, getQuery, handleError } = require('../../lib/http');

// Google OAuth callback scaffolding. Secrets come from env and are never logged.
module.exports = async (req, res) => {
  try {
    if (!methodGuard(req, res, ['GET'])) return;
    const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI } = process.env;
    if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !GOOGLE_REDIRECT_URI) {
      return json(res, 200, { demoMode: true, googleConfigured: false, redirect: '/?auth=demo',
        message: 'Google sign-in is not configured; continuing in demo mode.' });
    }
    const { code } = getQuery(req);
    if (!code) return error(res, 400, 'MISSING_CODE', 'Authorization code is required');

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, client_id: GOOGLE_CLIENT_ID, client_secret: GOOGLE_CLIENT_SECRET,
        redirect_uri: GOOGLE_REDIRECT_URI, grant_type: 'authorization_code',
      }),
    });
    if (!tokenRes.ok) return error(res, 502, 'GOOGLE_EXCHANGE_FAILED', 'Google sign-in could not be completed');
    const tokens = await tokenRes.json();

    const profileRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });
    if (!profileRes.ok) return error(res, 502, 'GOOGLE_PROFILE_FAILED', 'Google profile could not be loaded');
    const profile = await profileRes.json();

    const store = getStore();
    let user = Array.from(store.users.values()).find((u) => u.email === profile.email);
    if (!user) {
      user = { id: id('usr'), name: profile.name || '', email: profile.email,
        role: 'sender', provider: 'google', demo: false, createdAt: now() };
      store.users.set(user.id, user);
    }
    const sessionToken = token();
    store.sessions.set(sessionToken, { userId: user.id, createdAt: now(), demo: false });
    return json(res, 200, { user, sessionToken, demoMode: false });
  } catch (err) { return handleError(res, err); }
};
