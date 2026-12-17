'use strict';
const { getStore, maskedJob, pinMatches } = require('../lib/store');
const { json, error, methodGuard, getQuery, parseBody, handleError } = require('../lib/http');

// Guest tracking: requires tracking token AND a valid pickup/recipient PIN.
module.exports = async (req, res) => {
  try {
    if (!methodGuard(req, res, ['GET','POST'])) return;
    const q = req.method==='POST' ? await parseBody(req) : getQuery(req);
    if (!q.token || !q.pin) return error(res, 400, 'MISSING_CREDENTIALS', 'token and pin are required');
    const store = getStore();
    const job = Array.from(store.jobs.values()).find((j) => j.trackingToken === q.token);
    // Same response for bad token and bad PIN — do not leak which failed.
    if (!job || !(pinMatches(job.id, q.pin, job.pickupPinHash) || pinMatches(job.id, q.pin, job.recipientPinHash))) {
      return error(res, 404, 'NOT_FOUND', 'Tracking link or PIN not recognized');
    }
    return json(res, 200, { tracking: maskedJob(store, job), demoMode: true });
  } catch (err) { return handleError(res, err); }
};
