'use strict';
// In-memory DEMO store. Production persistence is supabase/schema.sql.
// Data lives on globalThis so warm serverless invocations share it; it
// resets on cold start and is never a source of truth for real money.
const crypto = require('crypto');
const { quote } = require('./pricing');

const id = (prefix) => `${prefix}_${crypto.randomBytes(9).toString('hex')}`;
const token = () => crypto.randomBytes(24).toString('hex');
const newPin = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');
const hashPin = (jobId, pin) => crypto.createHash('sha256').update(`${jobId}:${String(pin)}`).digest('hex');
function pinMatches(jobId, pin, expectedHash) {
  if (!pin || !expectedHash) return false;
  const a = Buffer.from(hashPin(jobId, pin));
  const b = Buffer.from(expectedHash);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const now = () => new Date().toISOString();

function seed(store) {
  const demos = [
    { title: 'Demo: sealed document envelope', city: 'Kansas City', miles: 2.4, tipCents: 300, status: 'offered' },
    { title: 'Demo: small bakery box (fragile)', city: 'Kansas City', miles: 7.2, tipCents: 500, status: 'offered', fragile: true },
    { title: 'Demo: laptop return to office', city: 'Overland Park', miles: 12.6, tipCents: 0, status: 'offered' },
  ];
  for (const d of demos) {
    const { job } = makeJob(store, Object.assign({
      description: 'Seeded demo job — not a real delivery.',
      pickupAddress: 'Demo pickup address (hidden)', dropoffAddress: 'Demo dropoff address (hidden)',
      pickupName: 'Demo Sender', recipientName: 'Demo Recipient', senderName: 'Demo Sender',
      senderEmail: '', weightLbs: 2, idempotencyKey: null,
    }, d), true);
    job.status = d.status;
  }
  store.reviews.push({
    id: id('rev'), jobId: null, rating: 5, demo: true, sample: true, verified: false,
    reviewerName: 'Sample review', text: 'Sample only — verified reviews appear after a delivered job.',
    createdAt: now(),
  });
}

function makeJob(store, input, demo) {
  const q = quote(input.miles, input.tipCents);
  const jobId = id('job');
  const pickupPin = newPin();
  const recipientPin = newPin();
  const job = {
    id: jobId, demo: !!demo,
    title: input.title, description: input.description || '',
    city: input.city, pickupAddress: input.pickupAddress, dropoffAddress: input.dropoffAddress,
    pickupName: input.pickupName || '', recipientName: input.recipientName || '',
    senderName: input.senderName || '', senderEmail: input.senderEmail || '',
    weightLbs: input.weightLbs != null ? input.weightLbs : null, fragile: !!input.fragile,
    miles: q.miles, tierCap: q.tierCap, courierPayCents: q.courierPayCents,
    handoffFeeCents: q.handoffFeeCents, tipCents: q.tipCents, totalCents: q.totalCents,
    approvalRequired: q.approvalRequired,
    status: q.approvalRequired ? 'approval_required' : 'offered',
    courierId: null, courierName: null,
    trackingToken: token(),
    pickupPinHash: hashPin(jobId, pickupPin),
    recipientPinHash: hashPin(jobId, recipientPin),
    idempotencyKey: input.idempotencyKey || null,
    proof: [], dispute: null, changeRequests: [],
    createdAt: now(), updatedAt: now(), deliveredAt: null,
  };
  store.jobs.set(jobId, job);
  if (job.idempotencyKey) store.idempotency.set(job.idempotencyKey, jobId);
  addEvent(store, jobId, 'created', demo ? 'Demo job seeded' : 'Job created');
  // Plain PINs returned to creator exactly once; only hashes are stored.
  return { job, pickupPin, recipientPin };
}

function addEvent(store, jobId, type, message) {
  const ev = { id: id('evt'), jobId, type, message: message || type, createdAt: now() };
  store.events.push(ev);
  return ev;
}

function getStore() {
  if (!globalThis.__handoffStore) {
    const store = {
      jobs: new Map(), reviews: [], waitlist: [], users: new Map(),
      events: [], idempotency: new Map(), sessions: new Map(),
    };
    globalThis.__handoffStore = store;
    seed(store);
  }
  return globalThis.__handoffStore;
}

// Atomic in this single-process demo store: check-and-set with no await
// between, so a second accept always sees the taken state. Production
// equivalent is a conditional UPDATE ... WHERE status='offered' (schema.sql).
function acceptJob(store, jobId, courierId, courierName) {
  const job = store.jobs.get(jobId);
  if (!job) return { error: 'NOT_FOUND' };
  if (job.status !== 'offered') return { error: 'ALREADY_TAKEN', job };
  job.status = 'accepted';
  job.courierId = courierId;
  job.courierName = courierName || null;
  job.updatedAt = now();
  addEvent(store, jobId, 'accepted', 'Courier accepted the job');
  return { job };
}

// Public view: never expose PIN hashes, tracking token, or sender email.
function publicJob(job) {
  if (!job) return null;
  const { pickupPinHash, recipientPinHash, trackingToken, senderEmail,
    idempotencyKey, ...rest } = job;
  return rest;
}

function maskName(name) {
  if (!name) return null;
  const parts = String(name).trim().split(/\s+/);
  return parts[0] + (parts[1] ? ` ${parts[1][0]}.` : '');
}

// Guest tracking view: masked names, no street addresses / email / PIN data.
function maskedJob(store, job) {
  return {
    id: job.id, demo: job.demo, title: job.title, city: job.city,
    status: job.status, miles: job.miles, tierCap: job.tierCap,
    totalCents: job.totalCents, approvalRequired: job.approvalRequired,
    pickupArea: job.city, dropoffArea: job.city,
    pickupName: maskName(job.pickupName), recipientName: maskName(job.recipientName),
    courierName: maskName(job.courierName),
    createdAt: job.createdAt, updatedAt: job.updatedAt, deliveredAt: job.deliveredAt,
    timeline: store.events.filter((e) => e.jobId === job.id)
      .map((e) => ({ type: e.type, message: e.message, createdAt: e.createdAt })),
  };
}

module.exports = { getStore, makeJob, acceptJob, addEvent, publicJob, maskedJob,
  hashPin, pinMatches, id, token, now };
