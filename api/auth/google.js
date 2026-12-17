'use strict';
const crypto = require('crypto');
const { json, redirect, methodGuard, handleError } = require('../../lib/http');

// Google OAuth start. Env-only config; no secrets in code.
module.exports = async (req, res) => {
  try {
    if (!methodGuard(req, res, ['GET'])) return;
    const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI } = process.env;
    if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !GOOGLE_REDIRECT_URI) {
      return json(res, 200, { demoMode: true, googleConfigured: false,
        redirect: '/?auth=demo',
        message: 'Google sign-in is not configured; continuing in demo mode.' });
    }
    const params = new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      redirect_uri: GOOGLE_REDIRECT_URI,
      response_type: 'code',
      scope: 'openid email profile',
      state: crypto.randomBytes(16).toString('hex'),
      access_type: 'online', prompt: 'select_account',
    });
    return redirect(res, `https://accounts.google.com/o/oauth2/v2/auth?${params}`);
  } catch (err) { return handleError(res, err); }
};
