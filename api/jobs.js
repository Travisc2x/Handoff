'use strict';
const { getStore, makeJob, publicJob } = require('../lib/store');
const { validateJobInput } = require('../lib/validation');
const { json, methodGuard, parseBody, getQuery, handleError } = require('../lib/http');

module.exports = async (req, res) => {
  try {
    if (!methodGuard(req, res, ['GET', 'POST'])) return;
    const store = getStore();

    if (req.method === 'GET') {
      const q = getQuery(req);
      let jobs = Array.from(store.jobs.values());
      if (q.city) jobs = jobs.filter((j) => j.city.toLowerCase() === String(q.city).toLowerCase());
      if (q.status) jobs = jobs.filter((j) => j.status === q.status);
      // role=courier sees open offers; role=sender sees all (demo, no auth yet)
      if (q.role === 'courier') jobs = jobs.filter((j) => j.status === 'offered');
      if (q.demo != null) jobs = jobs.filter((j) => String(j.demo) === String(q.demo));
      jobs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return json(res, 200, { jobs: jobs.map(publicJob), count: jobs.length, demoMode: true });
    }

    const input = validateJobInput(await parseBody(req));
    // Idempotency: same key returns the original job, never a duplicate.
    if (input.idempotencyKey && store.idempotency.has(input.idempotencyKey)) {
      const existing = store.jobs.get(store.idempotency.get(input.idempotencyKey));
      return json(res, 200, { job: publicJob(existing), idempotentReplay: true, demoMode: true });
    }
    // Quote is computed server-side in makeJob; client totals are ignored.
    const { job, pickupPin, recipientPin } = makeJob(store, input, false);
    return json(res, 201, {
      job: publicJob(job),
      // Shown once at creation (demo). Only PIN hashes are stored.
      pickupPin, recipientPin, trackingToken: job.trackingToken,
      trackingPath: `/api/tracking?token=${job.trackingToken}`,
      demoMode: true,
    });
  } catch (err) { return handleError(res, err); }
};
