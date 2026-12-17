'use strict';

function fail(details) {
  const e = new Error('Validation failed');
  e.status = 400; e.code = 'VALIDATION_FAILED'; e.details = details;
  return e;
}
const isEmail = (v) => typeof v === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());
const str = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.trim().length <= (max || 500);

function validateJobInput(b) {
  const d = [];
  b = b || {};
  if (!str(b.title, 160)) d.push('title is required (max 160 chars)');
  if (!str(b.city, 100)) d.push('city is required');
  if (!str(b.pickupAddress, 300)) d.push('pickupAddress is required');
  if (!str(b.dropoffAddress, 300)) d.push('dropoffAddress is required');
  const miles = Number(b.miles);
  if (!Number.isFinite(miles) || miles <= 0 || miles > 1000) d.push('miles must be a positive number');
  if (b.tipCents != null && (!Number.isFinite(Number(b.tipCents)) || Number(b.tipCents) < 0 || Number(b.tipCents) > 100000)) d.push('tipCents must be 0-100000');
  if (b.senderEmail != null && b.senderEmail !== '' && !isEmail(b.senderEmail)) d.push('senderEmail must be a valid email');
  if (b.weightLbs != null && (!Number.isFinite(Number(b.weightLbs)) || Number(b.weightLbs) < 0)) d.push('weightLbs must be non-negative');
  if (d.length) throw fail(d);
  return {
    title: b.title.trim(), description: str(b.description, 2000) ? b.description.trim() : '',
    city: b.city.trim(), pickupAddress: b.pickupAddress.trim(), dropoffAddress: b.dropoffAddress.trim(),
    pickupName: str(b.pickupName, 120) ? b.pickupName.trim() : '',
    recipientName: str(b.recipientName, 120) ? b.recipientName.trim() : '',
    senderName: str(b.senderName, 120) ? b.senderName.trim() : '',
    senderEmail: isEmail(b.senderEmail || '') ? b.senderEmail.trim().toLowerCase() : '',
    miles, tipCents: b.tipCents == null ? 0 : Math.round(Number(b.tipCents)),
    weightLbs: b.weightLbs == null ? null : Number(b.weightLbs),
    fragile: !!b.fragile,
    idempotencyKey: str(b.idempotencyKey, 200) ? b.idempotencyKey.trim() : null,
  };
}

function validateReviewInput(b) {
  const d = []; b = b || {};
  if (!str(b.jobId, 100)) d.push('jobId is required');
  const rating = Number(b.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) d.push('rating must be an integer 1-5');
  if (b.text != null && !str(b.text, 1000) && b.text !== '') d.push('text max 1000 chars');
  if (d.length) throw fail(d);
  return { jobId: b.jobId.trim(), rating, text: (b.text || '').trim(),
    reviewerName: str(b.reviewerName, 120) ? b.reviewerName.trim() : 'Verified customer' };
}

function validateWaitlistInput(b) {
  const d = []; b = b || {};
  if (!isEmail(b.email || '')) d.push('a valid email is required');
  if (b.role != null && !['sender', 'courier', 'business', 'other'].includes(b.role)) d.push('role must be sender, courier, business, or other');
  if (d.length) throw fail(d);
  return { email: b.email.trim().toLowerCase(),
    name: str(b.name, 120) ? b.name.trim() : '',
    city: str(b.city, 100) ? b.city.trim() : '',
    role: b.role || 'sender' };
}

function validateSessionInput(b) {
  const d = []; b = b || {};
  if (!str(b.name, 120)) d.push('name is required');
  if (!isEmail(b.email || '')) d.push('a valid email is required');
  if (b.role != null && !['sender', 'courier', 'business', 'admin'].includes(b.role)) d.push('role must be sender, courier, business, or admin');
  if (d.length) throw fail(d);
  return { name: b.name.trim(), email: b.email.trim().toLowerCase(),
    role: b.role || 'sender', provider: str(b.provider, 40) ? b.provider.trim() : 'demo' };
}

module.exports = { validateJobInput, validateReviewInput, validateWaitlistInput, validateSessionInput, isEmail };
