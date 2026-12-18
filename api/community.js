'use strict';
// GET/POST /api/community?action=reviews   (legacy /api/reviews rewritten here)
// GET/POST /api/community?action=waitlist  (legacy /api/waitlist rewritten here)
// Consolidated into one Serverless Function for the Vercel Hobby limit.
const { dispatcher } = require('../lib/dispatch');

module.exports = dispatcher({
  reviews: require('../lib/handlers/reviews'),
  waitlist: require('../lib/handlers/waitlist'),
});
