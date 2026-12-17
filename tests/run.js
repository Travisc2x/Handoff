'use strict';
// Run: node tests/run.js   (no deps; mock req/res invoke handlers directly)
delete process.env.GOOGLE_CLIENT_ID; delete process.env.GOOGLE_CLIENT_SECRET;
delete process.env.GOOGLE_REDIRECT_URI; delete process.env.STRIPE_SECRET_KEY;

const assert = require('assert');
const { quote, TIERS } = require('../lib/pricing');
const quoteApi = require('../api/quote');
const jobsApi = require('../api/jobs');
const jobApi = require('../api/jobs/[id]');
const trackingApi = require('../api/tracking');
const reviewsApi = require('../api/reviews');
const waitlistApi = require('../api/waitlist');
const sessionApi = require('../api/auth/session');
const googleApi = require('../api/auth/google');
const checkoutApi = require('../api/payments/checkout');
const couriersApi = require('../api/couriers');

let passed = 0;
async function test(name, fn) {
  await fn(); passed++; console.log(`ok ${passed} - ${name}`);
}
async function call(handler, { method = 'GET', url = '/', query, body } = {}) {
  const req = { method, url, query: query || {}, body, headers: { host: 'localhost' } };
  const res = { statusCode: null, headers: {}, body: '',
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(b) { this.body = b || ''; } };
  await handler(req, res);
  let data = null;
  try { data = JSON.parse(res.body); } catch (_) {}
  return { status: res.statusCode, headers: res.headers, data, raw: res.body };
}

(async () => {
  await test('pricing: 7.2 miles = 1449 (1100 courier + 349 fee)', () => {
    const q = quote(7.2, 0);
    assert.strictEqual(q.tierCap, 8);
    assert.strictEqual(q.courierPayCents, 1100);
    assert.strictEqual(q.handoffFeeCents, 349);
    assert.strictEqual(q.totalCents, 1449);
  });
  await test('pricing: all tiers + tip 100% to courier', () => {
    const caps = [3, 5, 8, 10, 15, 20, 25, 30];
    const courier = [600, 800, 1100, 1400, 1900, 2500, 3100, 3700];
    const fees = [299, 299, 349, 399, 499, 599, 699, 799];
    assert.deepStrictEqual(TIERS.map((t) => t.cap), caps);
    caps.forEach((cap, i) => {
      const q = quote(cap, 250);
      assert.strictEqual(q.courierPayCents, courier[i]);
      assert.strictEqual(q.handoffFeeCents, fees[i]);
      assert.strictEqual(q.totalCents, courier[i] + fees[i] + 250);
      assert.strictEqual(q.courierTotalCents, courier[i] + 250);
    });
    assert.strictEqual(quote(3.01, 0).tierCap, 5); // boundary rolls up
  });
  await test('pricing: over 30 needs approval, totals null', () => {
    const q = quote(30.1, 500);
    assert.strictEqual(q.approvalRequired, true);
    assert.strictEqual(q.totalCents, null);
    assert.strictEqual(q.courierPayCents, null);
    assert.strictEqual(q.handoffFeeCents, null);
  });
  await test('api/quote POST', async () => {
    const r = await call(quoteApi, { method: 'POST', body: { miles: 7.2, tipCents: 0 } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.data.quote.totalCents, 1449);
  });

  let created;
  const jobBody = { title: 'Test envelope', city: 'Kansas City',
    pickupAddress: '123 Secret Pickup St', dropoffAddress: '456 Hidden Dropoff Ave',
    pickupName: 'Pat Pickup', recipientName: 'Rae Recipient',
    miles: 7.2, tipCents: 100, idempotencyKey: 'test-key-1', totalCents: 1 };
  await test('job create: server quote, PINs+token once, no hashes leaked', async () => {
    const r = await call(jobsApi, { method: 'POST', body: jobBody });
    assert.strictEqual(r.status, 201);
    created = r.data;
    assert.strictEqual(created.job.totalCents, 1549); // client totalCents:1 ignored
    assert.strictEqual(created.job.status, 'offered');
    assert.match(created.pickupPin, /^\d{6}$/);
    assert.match(created.recipientPin, /^\d{6}$/);
    assert.ok(created.trackingToken.length >= 32);
    assert.ok(!('pickupPinHash' in created.job) && !('trackingToken' in created.job));
  });
  await test('job create idempotent replay', async () => {
    const r = await call(jobsApi, { method: 'POST', body: jobBody });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.data.idempotentReplay, true);
    assert.strictEqual(r.data.job.id, created.job.id);
  });
  await test('jobs list filters + demo seeds labeled', async () => {
    const all = await call(jobsApi, { url: '/api/jobs' });
    assert.ok(all.data.jobs.some((j) => j.demo === true));
    const kc = await call(jobsApi, { url: '/api/jobs?city=Kansas%20City&role=courier' });
    assert.ok(kc.data.jobs.every((j) => j.city === 'Kansas City' && j.status === 'offered'));
  });
  await test('review before delivered rejected', async () => {
    const r = await call(reviewsApi, { method: 'POST', body: { jobId: created.job.id, rating: 5, text: 'early' } });
    assert.strictEqual(r.status, 409);
  });
  await test('atomic accept: first wins, second 409', async () => {
    const url = `/api/jobs/${created.job.id}`;
    const a = await call(jobApi, { method: 'PATCH', url, body: { action: 'accept', courierId: 'courier-1', courierName: 'Cam Courier' } });
    assert.strictEqual(a.status, 200);
    assert.strictEqual(a.data.job.status, 'accepted');
    const b = await call(jobApi, { method: 'PATCH', url, body: { action: 'accept', courierId: 'courier-2' } });
    assert.strictEqual(b.status, 409);
    assert.strictEqual(b.data.error.code, 'ALREADY_TAKEN');
  });
  await test('PINs: wrong rejected, right accepted (pickup then delivery)', async () => {
    const url = `/api/jobs/${created.job.id}`;
    const wrongPin = created.pickupPin === '000000' ? '111111' : '000000';
    let r = await call(jobApi, { method: 'PATCH', url, body: { action: 'verify-pickup-pin', pin: wrongPin } });
    assert.strictEqual(r.status, 403);
    r = await call(jobApi, { method: 'PATCH', url, body: { action: 'verify-pickup-pin', pin: created.pickupPin } });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.data.job.status, 'picked_up');
    r = await call(jobApi, { method: 'PATCH', url, body: { action: 'photo-proof', fileName: 'proof.jpg', note: 'at door' } });
    assert.strictEqual(r.status, 201);
    const wrongRecip = created.recipientPin === '000000' ? '111111' : '000000';
    r = await call(jobApi, { method: 'PATCH', url, body: { action: 'verify-delivery-pin', pin: wrongRecip } });
    assert.strictEqual(r.status, 403);
    r = await call(jobApi, { method: 'PATCH', url, body: { action: 'verify-delivery-pin', pin: created.recipientPin } });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.data.job.status, 'delivered');
    assert.ok(r.data.job.deliveredAt);
  });
  await test('review after delivered ok + listed verified; sample labeled', async () => {
    const r = await call(reviewsApi, { method: 'POST', body: { jobId: created.job.id, rating: 5, text: 'Fast', reviewerName: 'Rae' } });
    assert.strictEqual(r.status, 201);
    assert.strictEqual(r.data.review.verified, true);
    const list = await call(reviewsApi, {});
    assert.ok(list.data.reviews.some((x) => x.sample === true));
    assert.ok(list.data.reviews.some((x) => x.verified === true && x.jobId === created.job.id));
  });
  await test('tracking masked + PIN gated', async () => {
    const bad = await call(trackingApi, { url: `/api/tracking?token=${created.trackingToken}&pin=999999` });
    // 999999 could theoretically be a real PIN; only assert rejection if it is not
    if (created.pickupPin !== '999999' && created.recipientPin !== '999999') assert.strictEqual(bad.status, 404);
    const r = await call(trackingApi, { url: `/api/tracking?token=${created.trackingToken}&pin=${created.recipientPin}` });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.data.tracking.status, 'delivered');
    assert.ok(!JSON.stringify(r.data).includes('Secret Pickup'));
    assert.ok(!JSON.stringify(r.data).includes('Hidden Dropoff'));
    assert.strictEqual(r.data.tracking.recipientName, 'Rae R.');
  });
  await test('dispute + change-request on a fresh job', async () => {
    const c = await call(jobsApi, { method: 'POST', body: { ...jobBody, idempotencyKey: 'test-key-2' } });
    const url = `/api/jobs/${c.data.job.id}`;
    let r = await call(jobApi, { method: 'PATCH', url, body: { action: 'change-request', message: 'Move to 6pm' } });
    assert.strictEqual(r.status, 201);
    r = await call(jobApi, { method: 'PATCH', url, body: { action: 'dispute', reason: 'Wrong address' } });
    assert.strictEqual(r.status, 201); assert.strictEqual(r.data.job.status, 'disputed');
  });
  await test('waitlist join, dedupe, count without emails', async () => {
    let r = await call(waitlistApi, { method: 'POST', body: { email: 'a@example.com', name: 'A', city: 'Kansas City', role: 'courier' } });
    assert.strictEqual(r.status, 201);
    r = await call(waitlistApi, { method: 'POST', body: { email: 'a@example.com' } });
    assert.strictEqual(r.data.alreadyJoined, true);
    r = await call(waitlistApi, {});
    assert.strictEqual(r.data.count, 1);
    assert.ok(!JSON.stringify(r.data).includes('a@example.com'));
  });
  await test('auth config demo + demo session + google demo mode', async () => {
    let r = await call(sessionApi, {});
    assert.deepStrictEqual(r.data.config, { googleConfigured: false, stripeConfigured: false, demoMode: true });
    r = await call(sessionApi, { method: 'POST', body: { name: 'Test User', email: 't@example.com', role: 'sender', provider: 'demo' } });
    assert.strictEqual(r.status, 201); assert.ok(r.data.sessionToken); assert.strictEqual(r.data.demoMode, true);
    r = await call(googleApi, {});
    assert.strictEqual(r.status, 200); assert.strictEqual(r.data.demoMode, true);
    assert.strictEqual(r.data.redirect, '/?auth=demo');
  });
  await test('stripe demo checkout: server amount, no charge claimed', async () => {
    const r = await call(checkoutApi, { method: 'POST', body: { jobId: created.job.id, totalCents: 1 } });
    assert.strictEqual(r.status, 201);
    assert.strictEqual(r.data.demoMode, true);
    assert.strictEqual(r.data.checkout.amountCents, 1549);
    assert.strictEqual(r.data.checkout.status, 'demo_only_no_charge');
    const over = await call(checkoutApi, { method: 'POST', body: { miles: 40 } });
    assert.strictEqual(over.status, 422);
  });
  await test('validation + method guard', async () => {
    let r = await call(jobsApi, { method: 'POST', body: { title: 'x' } });
    assert.strictEqual(r.status, 400);
    r = await call(quoteApi, { method: 'DELETE' });
    assert.strictEqual(r.status, 405);
  });

  await test('courier profiles: sample list masked, car + partial plate, no phone/full plate', async () => {
    const r = await call(couriersApi, { url: '/api/couriers?city=Kansas%20City' });
    assert.strictEqual(r.status, 200);
    assert.ok(r.data.couriers.length >= 2);
    const maya = r.data.couriers[0];
    assert.strictEqual(maya.displayName, 'Maya R.');
    assert.strictEqual(maya.avatarInitials, 'MR');
    assert.strictEqual(maya.photoUrl, null); // initials placeholder, no fake photo
    assert.strictEqual(maya.car.make, 'Toyota'); assert.strictEqual(maya.car.color, 'Silver');
    assert.match(maya.platePartial, /^•••\d{3}$/);
    assert.strictEqual(maya.sample, true);
    assert.strictEqual(maya.verification.id, 'demo_sample');
    const raw = JSON.stringify(r.data);
    assert.ok(!raw.includes('Reyes') && !raw.includes('phone') && !raw.includes('fullName'));
  });
  await test('courier onboarding: pending queue, full plate/phone never echoed', async () => {
    const r = await call(couriersApi, { method: 'POST', body: {
      name: 'Test Driver', city: 'Kansas City', languages: 'English, Spanish',
      carYear: 2022, carMake: 'Kia', carModel: 'Forte', carColor: 'Red',
      plate: 'ABC1234', phone: '555-010-9999', hasInsurance: true, insuranceProvider: 'Demo Mutual' } });
    assert.strictEqual(r.status, 201);
    assert.strictEqual(r.data.courier.status, 'pending_review');
    assert.strictEqual(r.data.courier.displayName, 'Test D.');
    assert.strictEqual(r.data.courier.platePartial, '•••234');
    const raw = JSON.stringify(r.data);
    assert.ok(!raw.includes('ABC1234') && !raw.includes('555-010-9999') && !raw.includes('Demo Mutual'));
    const q = await call(couriersApi, { url: '/api/couriers?queue=1' });
    assert.ok(q.data.couriers.some((c) => c.id === r.data.courier.id));
    const bad = await call(couriersApi, { method: 'POST', body: { name: 'X' } });
    assert.strictEqual(bad.status, 400);
  });
  await test('accept assigns courier profile; tracking shows masked courier + car', async () => {
    const c = await call(jobsApi, { method: 'POST', body: { ...jobBody, idempotencyKey: 'test-key-courier' } });
    const url = `/api/jobs/${c.data.job.id}`;
    const a = await call(jobApi, { method: 'PATCH', url, body: { action: 'accept', courierId: 'courier_sample_maya' } });
    assert.strictEqual(a.status, 200);
    assert.strictEqual(a.data.courier.displayName, 'Maya R.');
    assert.strictEqual(a.data.job.courierProfile.car.model, 'Corolla');
    assert.strictEqual(a.data.job.courierProfile.platePartial, '•••482');
    const t = await call(trackingApi, { url: `/api/tracking?token=${c.data.trackingToken}&pin=${c.data.recipientPin}` });
    assert.strictEqual(t.status, 200);
    assert.strictEqual(t.data.tracking.courier.displayName, 'Maya R.');
    assert.strictEqual(t.data.tracking.courier.car.color, 'Silver');
    assert.ok(!JSON.stringify(t.data).includes('Reyes'));
  });

  console.log(`\nAll ${passed} tests passed.`);
})().catch((err) => { console.error('\nTEST FAILURE:', err); process.exit(1); });
