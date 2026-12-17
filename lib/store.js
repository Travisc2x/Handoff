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

// Sample courier profiles: DEMO ONLY, no real drivers. Initials avatars,
// no fake photos, partial plate only, verification badges are demo samples
// until real ID / insurance / background checks run at launch.
const SAMPLE_COURIERS = [
  { id:'courier_sample_maya', fullName:'Maya Reyes', city:'Kansas City', languages:['English','Spanish'],
    rating:4.9, speedRating:4.9, accuracyRating:5.0, completedHandoffs:128,
    car:{year:2022,make:'Toyota',model:'Corolla',color:'Silver',type:'Sedan'}, platePartial:'•••482' },
  { id:'courier_sample_jordan', fullName:'Jordan Ellis', city:'Kansas City', languages:['English'],
    rating:4.8, speedRating:4.8, accuracyRating:4.9, completedHandoffs:86,
    car:{year:2021,make:'Honda',model:'CR-V',color:'Blue',type:'SUV'}, platePartial:'•••731' },
  { id:'courier_sample_priya', fullName:'Priya Nair', city:'Dallas', languages:['English','Hindi'],
    rating:5.0, speedRating:4.9, accuracyRating:5.0, completedHandoffs:154,
    car:{year:2023,make:'Hyundai',model:'Elantra',color:'White',type:'Sedan'}, platePartial:'•••209' },
  { id:'courier_sample_marcus', fullName:'Marcus Bell', city:'Atlanta', languages:['English'],
    rating:4.9, speedRating:5.0, accuracyRating:4.8, completedHandoffs:97,
    car:{year:2020,make:'Ford',model:'Escape',color:'Black',type:'SUV'}, platePartial:'•••664' },
];
function initialsOf(name){return String(name||'?').trim().split(/\s+/).map(p=>p[0]).slice(0,2).join('').toUpperCase();}
function displayNameOf(name){const p=String(name||'Courier').trim().split(/\s+/);return p[0]+(p[1]?` ${p[1][0]}.`:'');}
function makeCourierProfile(input, opts) {
  opts = opts || {};
  const plate = String(input.plate || input.platePartial || '').replace(/[^A-Za-z0-9]/g,'');
  return {
    id: input.id || id('courier'),
    fullName: input.fullName || input.name || 'Courier',
    displayName: displayNameOf(input.fullName || input.name),
    avatarInitials: initialsOf(input.fullName || input.name),
    photoUrl: null, // initials placeholder in demo; real photo upload at launch
    photoPlaceholder: true,
    city: input.city || '',
    languages: Array.isArray(input.languages) ? input.languages.slice(0,5) : [],
    rating: input.rating != null ? input.rating : null,
    speedRating: input.speedRating != null ? input.speedRating : null,
    accuracyRating: input.accuracyRating != null ? input.accuracyRating : null,
    completedHandoffs: input.completedHandoffs || 0,
    car: input.car || { year:input.carYear||null, make:input.carMake||'', model:input.carModel||'',
      color:input.carColor||'', type:input.vehicleType||input.vehicle||'Car' },
    // Partial plate ONLY (last 3). Full plate is never stored for display
    // and never returned by any public API.
    platePartial: plate ? `•••${plate.slice(-3).toUpperCase()}` : null,
    verification: {
      id: opts.verifiedDemo ? 'demo_sample' : 'pending',
      insurance: opts.verifiedDemo ? 'demo_sample' : (input.hasInsurance ? 'pending_review' : 'missing'),
      background: opts.verifiedDemo ? 'demo_sample' : 'pending',
      label: opts.verifiedDemo ? 'Demo sample badges — real checks at launch' : 'Verification pending — demo queue',
    },
    status: opts.status || 'pending_review',
    sample: !!opts.sample, demo: true,
    // Private onboarding fields: stored demo-only, stripped by publicCourier.
    phone: input.phone || null, insuranceProvider: input.insuranceProvider || null,
    // Stripe Connect Express account for driver payouts. Private: stripped
    // by publicCourier, never shown to customers.
    stripeAccountId: input.stripeAccountId || null,
    payoutsEnabled: !!input.payoutsEnabled, chargesEnabled: !!input.chargesEnabled,
    connectOnboardingComplete: !!input.connectOnboardingComplete,
    createdAt: now(),
  };
}
// Public courier view: picture placeholder, first name + last initial, car,
// partial plate, ratings. NEVER full plate, phone, or full last name.
function publicCourier(c) {
  if (!c) return null;
  const { fullName, phone, insuranceProvider, stripeAccountId, ...rest } = c;
  return rest;
}
function seedCouriers(store) {
  for (const c of SAMPLE_COURIERS) {
    const p = makeCourierProfile(c, { sample:true, verifiedDemo:true, status:'approved_demo' });
    store.couriers.set(p.id, p);
  }
}

function seed(store) {
  seedCouriers(store);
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
    courierId: null, courierName: null, courierProfile: null,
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
      couriers: new Map(), courierApplications: [],
      events: [], idempotency: new Map(), sessions: new Map(),
      payments: new Map(), stripeEvents: new Set(), connectAccounts: new Map(), payouts: [],
    };
    globalThis.__handoffStore = store;
    seed(store);
  }
  return globalThis.__handoffStore;
}

// Atomic in this single-process demo store: check-and-set with no await
// between, so a second accept always sees the taken state. Production
// equivalent is a conditional UPDATE ... WHERE status='offered' (schema.sql).
function acceptJob(store, jobId, courierId, courierName, courierInput) {
  const job = store.jobs.get(jobId);
  if (!job) return { error: 'NOT_FOUND' };
  if (job.status !== 'offered') return { error: 'ALREADY_TAKEN', job };
  job.status = 'accepted';
  job.courierId = courierId;
  // Assign the courier profile snapshot the customer sees: picture
  // placeholder, first name + last initial, car, partial plate.
  let profile = store.couriers.get(courierId);
  if (!profile && courierInput && (courierInput.car || courierInput.carMake)) {
    profile = makeCourierProfile(Object.assign({ id: courierId }, courierInput),
      { status:'pending_review' });
    store.couriers.set(profile.id, profile);
  }
  job.courierProfile = profile ? publicCourier(profile) : null;
  job.courierName = profile ? profile.displayName : (courierName || null);
  job.updatedAt = now();
  addEvent(store, jobId, 'accepted', 'Courier accepted the job');
  return { job };
}

// Public view: never expose PIN hashes, tracking token, or sender email.
function publicJob(job) {
  if (!job) return null;
  const { pickupPinHash, recipientPinHash, trackingToken, senderEmail,
    idempotencyKey, paymentIntentId, ...rest } = job;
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
    courier: job.courierProfile || null, // masked profile: partial plate only
    createdAt: job.createdAt, updatedAt: job.updatedAt, deliveredAt: job.deliveredAt,
    timeline: store.events.filter((e) => e.jobId === job.id)
      .map((e) => ({ type: e.type, message: e.message, createdAt: e.createdAt })),
  };
}

module.exports = { getStore, makeJob, acceptJob, addEvent, publicJob, maskedJob,
  makeCourierProfile, publicCourier, SAMPLE_COURIERS,
  hashPin, pinMatches, id, token, now };
