'use strict';
// Run: node tests/run.js   (no deps; mock req/res invoke handlers directly)
delete process.env.GOOGLE_CLIENT_ID; delete process.env.GOOGLE_CLIENT_SECRET;
delete process.env.GOOGLE_REDIRECT_URI; delete process.env.STRIPE_SECRET_KEY;
delete process.env.STRIPE_PUBLISHABLE_KEY; delete process.env.STRIPE_WEBHOOK_SECRET;
delete process.env.HANDOFF_ALLOW_LIVE_PAYMENTS;

const assert = require('assert');
const { quote, TIERS } = require('../lib/pricing');
const quoteApi = require('../api/quote');
const jobsApi = require('../api/jobs');
const jobApi = require('../lib/handlers/job-detail');
const trackingApi = require('../api/tracking');
const reviewsApi = require('../lib/handlers/reviews');
const waitlistApi = require('../lib/handlers/waitlist');
const sessionApi = require('../lib/handlers/auth-session');
const googleApi = require('../lib/handlers/auth-google');
const checkoutApi = require('../lib/handlers/payments-checkout');
const couriersApi = require('../api/couriers');
const intentApi = require('../lib/handlers/payments-intent');
const connectApi = require('../lib/handlers/payments-connect');
const refundApi = require('../lib/handlers/payments-refund');
const payoutsApi = require('../lib/handlers/payments-payouts');
const stripeWebhookApi = require('../api/webhooks/stripe');
const stripeLib = require('../lib/stripe');
// Consolidated Serverless Function entrypoints (Vercel Hobby limit: 12)
const apiAuth = require('../api/auth');
const apiPayments = require('../api/payments');
const apiCommunity = require('../api/community');
const fs = require('fs'); const path = require('path');

let passed = 0;
async function test(name, fn) {
  await fn(); passed++; console.log(`ok ${passed} - ${name}`);
}
async function call(handler, { method = 'GET', url = '/', query, body, headers, rawBody } = {}) {
  const req = { method, url, query: query || {}, body, rawBody,
    headers: Object.assign({ host: 'localhost' }, headers || {}) };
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
    assert.deepStrictEqual(r.data.config, { googleConfigured: false, stripeConfigured: false,
      stripeMode: 'demo', stripePublishableKey: null, demoMode: true });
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
    // split: driver majority (1100 pay + 100 tip), HandOff fee only
    assert.strictEqual(r.data.split.driverAmountCents, 1200);
    assert.strictEqual(r.data.split.applicationFeeCents, 349);
    assert.ok(r.data.split.driverAmountCents > r.data.split.applicationFeeCents);
    assert.deepStrictEqual(r.data.paymentOptions.map((o) => o.id),
      ['card', 'apple_pay', 'google_pay', 'link']);
    assert.strictEqual(r.data.authorizeOnly, true);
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

  await test('payments split: every tier driver majority, tip 100% driver', () => {
    for (const cap of [3, 5, 8, 10, 15, 20, 25, 30]) {
      const split = stripeLib.splitFromQuote(quote(cap, 300));
      assert.strictEqual(split.driverAmountCents + split.applicationFeeCents, split.totalCents);
      assert.ok(split.driverAmountCents > split.applicationFeeCents, `tier ${cap}`);
      assert.strictEqual(split.driverAmountCents - 300, quote(cap, 0).courierPayCents);
    }
    const s72 = stripeLib.splitFromQuote(quote(7.2, 0));
    assert.strictEqual(s72.totalCents, 1449);
    assert.strictEqual(s72.driverAmountCents, 1100);
    assert.strictEqual(s72.applicationFeeCents, 349);
  });
  await test('stripe form flatten + live key gate + placeholder = demo', () => {
    const form = stripeLib.flatten({ a: { b: 1 }, items: [{ x: 'y' }], skip: null });
    assert.strictEqual(form.get('a[b]'), '1');
    assert.strictEqual(form.get('items[0][x]'), 'y');
    assert.strictEqual(form.get('skip'), null);
    assert.strictEqual(stripeLib.stripeMode(), 'demo');
    process.env.STRIPE_SECRET_KEY = 'sk_live_notrealfortest';
    try {
      assert.strictEqual(stripeLib.stripeMode(), 'live');
      assert.throws(() => stripeLib.assertPaymentsAllowed(),
        (e) => e.code === 'LIVE_PAYMENTS_NOT_APPROVED');
    } finally { delete process.env.STRIPE_SECRET_KEY; }
    process.env.STRIPE_SECRET_KEY = 'sk_test_replace_with_your_key';
    try { assert.strictEqual(stripeLib.isConfigured(), false); }
    finally { delete process.env.STRIPE_SECRET_KEY; }
  });
  let demoPi;
  await test('intent demo lifecycle: create/confirm/capture + cancel path', async () => {
    let r = await call(intentApi, { method: 'POST', body: { action: 'create', miles: 7.2, tipCents: 500, totalCents: 1 } });
    assert.strictEqual(r.status, 201); assert.strictEqual(r.data.demoMode, true);
    demoPi = r.data.paymentIntent;
    assert.strictEqual(demoPi.amountCents, 1949); // client total ignored
    assert.strictEqual(demoPi.split.driverAmountCents, 1600);
    r = await call(intentApi, { method: 'POST', body: { action: 'confirm', paymentIntentId: demoPi.id } });
    assert.strictEqual(r.data.paymentIntent.status, 'requires_capture');
    r = await call(intentApi, { method: 'POST', body: { action: 'capture', paymentIntentId: demoPi.id } });
    assert.strictEqual(r.data.paymentIntent.status, 'succeeded');
    const c = await call(intentApi, { method: 'POST', body: { action: 'create', miles: 2 } });
    const x = await call(intentApi, { method: 'POST',
      body: { action: 'cancel', paymentIntentId: c.data.paymentIntent.id } });
    assert.strictEqual(x.data.paymentIntent.status, 'canceled');
    const bad = await call(intentApi, { method: 'POST', body: { action: 'capture' } });
    assert.strictEqual(bad.status, 400);
  });
  await test('connect demo onboard + status, account id never public', async () => {
    let r = await call(connectApi, { method: 'POST',
      body: { action: 'onboard', courierId: 'courier_sample_maya', email: 'maya@example.com' } });
    assert.strictEqual(r.status, 201); assert.strictEqual(r.data.demoMode, true);
    assert.strictEqual(r.data.onboardingUrl, null);
    assert.strictEqual(r.data.connect.payoutReady, false);
    r = await call(connectApi, { url: '/api/payments/connect?courierId=courier_sample_maya' });
    assert.strictEqual(r.status, 200); assert.ok(r.data.connect.accountId);
    const list = await call(couriersApi, { url: '/api/couriers?city=Kansas%20City' });
    assert.ok(!JSON.stringify(list.data).includes('stripeAccountId'));
    assert.ok(!JSON.stringify(list.data).includes(r.data.connect.accountId));
  });
  await test('refund demo partial + exceeds rejected; payouts demo', async () => {
    let r = await call(refundApi, { method: 'POST',
      body: { paymentIntentId: demoPi.id, amountCents: 449 } });
    assert.strictEqual(r.status, 201); assert.strictEqual(r.data.refund.amountCents, 449);
    assert.strictEqual(r.data.refund.status, 'demo_only_no_charge');
    r = await call(refundApi, { method: 'POST',
      body: { paymentIntentId: demoPi.id, amountCents: 999999 } });
    assert.strictEqual(r.status, 422);
    r = await call(payoutsApi, { url: '/api/payments/payouts?courierId=courier_sample_maya' });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.data.balance.availableCents, 0);
    r = await call(payoutsApi, { method: 'POST',
      body: { courierId: 'courier_sample_maya', amountCents: 1600 } });
    assert.strictEqual(r.status, 201); assert.strictEqual(r.data.payout.amountCents, 1600);
  });
  await test('webhook: bad signature rejected, good applied once, replay duplicate', async () => {
    const secret = 'whsec_UNITTESTONLY';
    process.env.STRIPE_WEBHOOK_SECRET = secret;
    try {
      const event = { id: 'evt_test_1', type: 'payment_intent.succeeded',
        data: { object: { id: demoPi.id, amount: 1949, latest_charge: 'ch_test_1',
          metadata: { jobId: '' } } } };
      const raw = JSON.stringify(event);
      let r = await call(stripeWebhookApi, { method: 'POST', rawBody: raw,
        headers: { 'stripe-signature': 't=1,v1=deadbeef' } });
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.data.error.code, 'INVALID_SIGNATURE');
      const sig = stripeLib.signWebhookForTest(raw, secret);
      assert.strictEqual(stripeLib.verifyWebhookSignature(raw, sig, secret), true);
      assert.strictEqual(stripeLib.verifyWebhookSignature(raw + 'x', sig, secret), false);
      r = await call(stripeWebhookApi, { method: 'POST', rawBody: raw,
        headers: { 'stripe-signature': sig } });
      assert.strictEqual(r.status, 200); assert.strictEqual(r.data.handled, true);
      r = await call(stripeWebhookApi, { method: 'POST', rawBody: raw,
        headers: { 'stripe-signature': sig } });
      assert.strictEqual(r.status, 200); assert.strictEqual(r.data.duplicate, true);
      const acct = { id: 'evt_test_2', type: 'account.updated',
        data: { object: { id: 'acct_test_driver', charges_enabled: true,
          payouts_enabled: true, details_submitted: true,
          requirements: { currently_due: [] },
          metadata: { courierId: 'courier_sample_jordan' } } } };
      const raw2 = JSON.stringify(acct);
      r = await call(stripeWebhookApi, { method: 'POST', rawBody: raw2,
        headers: { 'stripe-signature': stripeLib.signWebhookForTest(raw2, secret) } });
      assert.strictEqual(r.status, 200);
      const st = await call(connectApi, { url: '/api/payments/connect?courierId=courier_sample_jordan' });
      assert.strictEqual(st.data.connect.payoutReady, true);
    } finally { delete process.env.STRIPE_WEBHOOK_SECRET; }
    const unconfigured = await call(stripeWebhookApi, { method: 'POST', rawBody: '{}',
      headers: { 'stripe-signature': 't=1,v1=x' } });
    assert.strictEqual(unconfigured.status, 503);
  });


  await test('consolidation: 8 Serverless Functions, under Hobby 12 limit', () => {
    const files = [];
    (function walk(dir) {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p); else if (e.name.endsWith('.js')) files.push(p);
      }
    })(path.join(__dirname, '..', 'api'));
    assert.ok(files.length <= 12, `too many functions: ${files.length}`);
    assert.strictEqual(files.length, 8, files.sort().join(', '));
  });
  await test('consolidation: canonical ?action= dispatch (auth/payments/community/jobs)', async () => {
    let r = await call(apiAuth, { url: '/api/auth?action=session' });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.data.config.demoMode, true);
    r = await call(apiAuth, { url: '/api/auth?action=google' });
    assert.strictEqual(r.data.demoMode, true);
    r = await call(apiPayments, { method: 'POST', url: '/api/payments?action=checkout',
      body: { miles: 7.2, tipCents: 300 } });
    assert.strictEqual(r.status, 201);
    assert.strictEqual(r.data.checkout.amountCents, 1749); // 1449 + 300 tip
    assert.strictEqual(r.data.split.driverAmountCents, 1400);
    assert.strictEqual(r.data.split.applicationFeeCents, 349);
    r = await call(apiPayments, { url: '/api/payments?action=connect&courierId=courier_sample_maya' });
    assert.strictEqual(r.status, 200); assert.ok(r.data.connect.accountId);
    r = await call(apiPayments, { url: '/api/payments?action=payouts&courierId=courier_sample_maya' });
    assert.strictEqual(r.status, 200);
    r = await call(apiCommunity, { url: '/api/community?action=waitlist' });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.data.count, 1);
    r = await call(apiCommunity, { url: '/api/community?action=reviews' });
    assert.strictEqual(r.status, 200);
    assert.ok(r.data.reviews.some((x) => x.sample === true));
    r = await call(jobsApi, { url: `/api/jobs?id=${created.job.id}` });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.data.job.id, created.job.id);
    r = await call(apiPayments, { method: 'POST', url: '/api/payments?action=nope', body: {} });
    assert.strictEqual(r.status, 404); assert.strictEqual(r.data.error.code, 'UNKNOWN_ACTION');
  });
  await test('consolidation: legacy paths still dispatch + rewrites preserved', async () => {
    let r = await call(apiPayments, { method: 'POST', url: '/api/payments/checkout',
      body: { miles: 7.2, tipCents: 0 } });
    assert.strictEqual(r.data.checkout.amountCents, 1449);
    r = await call(apiAuth, { url: '/api/auth/google-callback' });
    assert.strictEqual(r.data.demoMode, true);
    r = await call(apiCommunity, { url: '/api/reviews' });
    assert.strictEqual(r.status, 200);
    r = await call(jobsApi, { url: `/api/jobs/${created.job.id}` });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.data.job.id, created.job.id);
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'));
    const sources = cfg.rewrites.map((x) => x.source);
    for (const s of ['/api/jobs/:id', '/api/reviews', '/api/waitlist',
      '/api/auth/session', '/api/auth/google', '/api/auth/google-callback',
      '/api/payments/checkout', '/api/payments/intent', '/api/payments/connect',
      '/api/payments/refund', '/api/payments/payouts']) {
      assert.ok(sources.includes(s), `missing rewrite ${s}`);
    }
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    for (const s of ['/api/auth?action=session', '/api/payments?action=checkout',
      '/api/payments?action=connect', '/api/community?action=waitlist',
      '/api/jobs?id=', 'Become a user', 'Become a Driver']) {
      assert.ok(html.includes(s), `front end missing ${s}`);
    }
    for (const s of ['"/api/auth/session"', '"/api/payments/checkout"',
      '"/api/payments/connect"', '"/api/waitlist"', '"/api/jobs/"']) {
      assert.ok(!html.includes(s), `front end still calls legacy ${s}`);
    }
  });


  await test('paypal backend retained harmless, UI removed: demo create/status/capture, split, 8 functions', async () => {
    let r = await call(apiPayments, { method: 'POST', url: '/api/payments?action=paypal',
      body: { miles: 7.2, tipCents: 300 } });
    assert.strictEqual(r.status, 201);
    assert.strictEqual(r.data.provider, 'paypal');
    assert.strictEqual(r.data.demoMode, true);
    assert.strictEqual(r.data.checkout.amountCents, 1749);
    assert.strictEqual(r.data.checkout.status, 'demo_only_no_charge');
    assert.strictEqual(r.data.split.driverAmountCents, 1400);
    assert.strictEqual(r.data.split.applicationFeeCents, 349);
    r = await call(apiPayments, { url: '/api/payments?action=paypal' });
    assert.strictEqual(r.data.paypalConfigured, false);
    r = await call(apiPayments, { method: 'POST', url: '/api/payments?action=paypal',
      body: { action: 'capture', authorizationId: 'demo_auth' } });
    assert.strictEqual(r.data.status, 'demo_only_no_charge');
    r = await call(apiPayments, { method: 'POST', url: '/api/payments/paypal',
      body: { miles: 7.2, tipCents: 0 } });
    assert.strictEqual(r.data.checkout.amountCents, 1449);
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    assert.ok(!html.includes('data-pay-method="paypal"'));
    assert.ok(!html.includes('/api/payments?action=paypal')); assert.ok(!/PayPal/i.test(html));
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'));
    assert.ok(cfg.rewrites.some((x) => x.source === '/api/payments/paypal'));
  });

  await test('smart automated chat, tracking/routing knowledge, store contacts, no PayPal UI', async () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    for (const s of ['id="chatLaunch"', 'id="chatPanel"', 'HandOff automated chat',
      '>Track package</button>', '>Get price</button>', '>Store contacts</button>', '>Talk to support</button>',
      'Where is my package?', 'Returns and exchanges', 'traviscarson98@gmail.com',
      'Do not enter card details or share your PIN here', 'chat-typing', 'chat-suggest',
      'scoreIntent', 'synonyms', 'bestAnswer', 'follow-up questions',
      'tracking token', 'private expiring tracking link', 'recipient PIN in that Tracking section only',
      'Searching driver:', 'Driver assigned:', 'Heading to pickup:', 'Waiting for item:', 'Picked up:', 'Heading to drop-off:', 'Delivered:', 'Failed:',
      'road miles, not straight-line distance', 'multiple stops', 'Pickup awareness and ETA',
      'Now vs scheduled', 'courier accepts', 'partial plate', 'pickup PIN', 'photo proof',
      'package is late', 'Failed or refused delivery recovery', 'Address, stop, time, or item changes need approval',
      'package size', 'declared value', 'prohibited/restricted guidance', 'store eligibility',
      'does not assume a retail partnership', 'Up to 30 mi: $37.00 + $7.99 = $44.99',
      '7.2 miles is $14.49 before tip', '100% of every tip goes to the courier',
      'authorized as a hold', 'capture after delivery', 'Refunds and holds',
      'Stripe Connect payout setup', 'Payout timing depends', 'waitlist',
      'Continue with Google', 'real Google authentication is not connected yet',
      'labeled demo samples', 'Disputes and problems', 'fully automated',
      'no real couriers are dispatched', 'Stripe live checkout is connected',
      'id="store-contacts"', 'Official Walmart help', 'Official Target help',
      'Official Amazon help', 'check your receipt']) {
      assert.ok(html.includes(s), `smart chat/store contacts missing ${s}`);
    }
    assert.ok(!/PayPal/i.test(html), 'PayPal must stay removed from UI');
  });
  await test('pickup awareness ETA logic: stages, windows, traffic, stops, scheduled, 7.2mi example', async () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    for (const s of ['HandOff ETA engine start', 'Searching driver', 'Driver assigned', 'Heading to pickup',
      'Arriving soon', 'Arrived at pickup', 'Waiting for item', 'Picked up', 'Heading to drop-off', 'Delivered',
      'Pickup awareness estimate', 'Driver gets item', 'Drop-off ETA window', 'Distance remaining about',
      'Last updated', 'notifications timeline', 'etaPanel(j,"my")', 'etaPanel(job,"tracking")', 'etaPanel(j,"courier")',
      'etaPanel(Object.assign({},d,{status:"open"}),"booking")', 'id="extraStops"', 'id="scheduledAt"',
      'live GPS at launch', 'no real couriers dispatched yet', 'when will driver get my item']) {
      assert.ok(html.includes(s), `ETA UI missing ${s}`);
    }
    assert.ok(!/PayPal/i.test(html), 'PayPal must stay removed from UI');
    const m = html.match(/\/\* HandOff ETA engine start[\s\S]*?\/\* HandOff ETA engine end \*\//);
    assert.ok(m, 'ETA engine extractable');
    const sandbox = {};
    new Function('window', 'globalThis', m[0] + '; return window.HandOffETA;')(sandbox, sandbox);
    const ETA = sandbox.HandOffETA;
    assert.deepStrictEqual(ETA.STAGES, ['Searching driver','Driver assigned','Heading to pickup','Arriving soon','Arrived at pickup','Waiting for item','Picked up','Heading to drop-off','Arriving soon','Delivered']);
    assert.strictEqual(ETA.speedForMiles(7.2), 22);
    assert.strictEqual(ETA.trafficRate(17), 0.22);
    assert.strictEqual(ETA.trafficRate(12), 0.10);
    assert.strictEqual(ETA.prepMinutes('Pick up', 'Large / bulky'), 9);
    const noon = new Date('2026-12-18T12:00:00');
    const e = ETA.estimate({ miles: 7.2, mode: 'Send', hour: 12, now: noon, createdAt: noon, status: 'open' });
    assert.strictEqual(e.stage, 'Searching driver');
    assert.strictEqual(e.pickupMinutes, 9);
    assert.strictEqual(e.pickupWindow.spreadMinutes, 3);
    assert.strictEqual(e.totalMinutes, 37);
    assert.strictEqual(e.dropoffWindow.spreadMinutes, 7);
    assert.strictEqual(e.driverPickupMiles, 1.6);
    assert.strictEqual(e.prepMinutes, 3);
    assert.strictEqual(e.events.length, 10);
    assert.ok(e.pickupAt < e.pickedUpAt && e.pickedUpAt < e.dropoffAt);
    assert.ok(e.distanceRemainingMiles > 0 && e.lastUpdated);
    const rushStops = ETA.estimate({ miles: 7.2, mode: 'Pick up', hour: 17, extraStops: 1, now: noon, createdAt: noon, status: 'accepted' });
    assert.ok(rushStops.totalMinutes > e.totalMinutes, 'rush traffic + store wait + stop lengthens ETA');
    assert.strictEqual(rushStops.stopMinutes, 6);
    const scheduledAt = new Date('2026-12-18T15:00:00');
    const sched = ETA.estimate({ miles: 7.2, mode: 'Send', when: 'Schedule for later', scheduledAt, hour: 15, now: noon, createdAt: noon });
    assert.strictEqual(sched.scheduled, true);
    assert.strictEqual(new Date(sched.pickupAt).getHours(), 15);
    const heading = ETA.estimate({ miles: 7.2, mode: 'Send', hour: 12, status: 'accepted', createdAt: noon, now: new Date(noon.getTime() + 6 * 60000) });
    assert.strictEqual(heading.stage, 'Heading to pickup');
    const waiting = ETA.estimate({ miles: 7.2, mode: 'Send', hour: 12, status: 'accepted', createdAt: noon, now: new Date(noon.getTime() + 11 * 60000) });
    assert.strictEqual(waiting.stage, 'Waiting for item');
    const delivered = ETA.estimate({ miles: 7.2, mode: 'Send', hour: 12, status: 'delivered', createdAt: noon, now: noon });
    assert.strictEqual(delivered.stage, 'Delivered');
    assert.strictEqual(delivered.distanceRemainingMiles, 0);
  });

  console.log(`\nAll ${passed} tests passed.`);
})().catch((err) => { console.error('\nTEST FAILURE:', err); process.exit(1); });
