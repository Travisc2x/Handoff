'use strict';
// /api/auth?action=session         (legacy /api/auth/session)
// /api/auth?action=google          (legacy /api/auth/google)
// /api/auth?action=google-callback (legacy /api/auth/google-callback)
// Legacy paths are rewritten here by vercel.json, so the Google OAuth
// redirect URI /api/auth/google-callback keeps working unchanged.
// Consolidated into one Serverless Function for the Vercel Hobby limit.
const { dispatcher } = require('../lib/dispatch');

module.exports = dispatcher({
  session: require('../lib/handlers/auth-session'),
  google: require('../lib/handlers/auth-google'),
  'google-callback': require('../lib/handlers/auth-google-callback'),
}, 'session');
