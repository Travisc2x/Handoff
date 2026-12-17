'use strict';
const { getStore, addEvent, id, now } = require('../lib/store');
const { validateReviewInput } = require('../lib/validation');
const { json, error, methodGuard, parseBody, handleError } = require('../lib/http');

module.exports = async (req, res) => {
  try {
    if (!methodGuard(req, res, ['GET', 'POST'])) return;
    const store = getStore();
    if (req.method === 'GET') {
      // Sample reviews stay labeled; real ones are verified + delivered only.
      const reviews = store.reviews.filter((r) => r.sample || (r.verified && r.jobId));
      return json(res, 200, { reviews, count: reviews.length, demoMode: true });
    }
    const input = validateReviewInput(await parseBody(req));
    const job = store.jobs.get(input.jobId);
    if (!job) return error(res, 404, 'JOB_NOT_FOUND', 'Job not found');
    if (job.status !== 'delivered') {
      return error(res, 409, 'JOB_NOT_DELIVERED', 'Reviews are only accepted after delivery');
    }
    if (store.reviews.some((r) => r.jobId === job.id && r.verified)) {
      return error(res, 409, 'ALREADY_REVIEWED', 'This job already has a verified review');
    }
    const review = { id: id('rev'), jobId: job.id, rating: input.rating, text: input.text,
      reviewerName: input.reviewerName, verified: true, sample: false, demo: job.demo, createdAt: now() };
    store.reviews.push(review);
    addEvent(store, job.id, 'reviewed', 'Verified review posted');
    return json(res, 201, { review, demoMode: true });
  } catch (err) { return handleError(res, err); }
};
