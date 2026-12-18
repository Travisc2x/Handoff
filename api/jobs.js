'use strict';
// GET/POST /api/jobs            -> list / create
// GET/PATCH /api/jobs?id=<id>   -> detail / actions (accept, PINs, dispute...)
// Legacy GET/PATCH /api/jobs/:id is rewritten here by vercel.json.
// Consolidated into one Serverless Function for the Vercel Hobby limit.
const { mergedQuery } = require('../lib/dispatch');
const list = require('../lib/handlers/jobs-list');
const detail = require('../lib/handlers/job-detail');

module.exports = async (req, res) => {
  const q = mergedQuery(req);
  req.query = q;
  return (q.id ? detail : list)(req, res);
};
