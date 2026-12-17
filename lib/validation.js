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

function validateCourierInput(b) {
  const d = []; b = b || {};
  if (!str(b.name, 120) && !str(b.fullName, 120)) d.push('name is required');
  if (!str(b.city, 100)) d.push('city is required');
  const car = b.car || {};
  const make = b.carMake || car.make, model = b.carModel || car.model, color = b.carColor || car.color;
  if (!str(make, 60)) d.push('car make is required');
  if (!str(model, 60)) d.push('car model is required');
  if (!str(color, 40)) d.push('car color is required');
  const year = Number(b.carYear || car.year);
  if (year && (!Number.isInteger(year) || year < 1990 || year > 2100)) d.push('car year looks wrong');
  if (b.plate != null && String(b.plate).replace(/[^A-Za-z0-9]/g,'').length < 3) d.push('plate is required (shown to customers as last 3 only)');
  if (d.length) throw fail(d);
  return {
    fullName: (b.fullName || b.name).trim(), city: b.city.trim(),
    languages: Array.isArray(b.languages) ? b.languages.filter(x=>str(x,40)).map(x=>x.trim()).slice(0,5)
      : (str(b.languages,200) ? b.languages.split(',').map(x=>x.trim()).filter(Boolean).slice(0,5) : []),
    car: { year: year || null, make: make.trim(), model: model.trim(), color: color.trim(),
      type: str(b.vehicleType||b.vehicle||car.type,40) ? (b.vehicleType||b.vehicle||car.type).trim() : 'Car' },
    plate: b.plate || null, phone: str(b.phone,40) ? b.phone.trim() : null,
    hasInsurance: !!b.hasInsurance,
    insuranceProvider: str(b.insuranceProvider,120) ? b.insuranceProvider.trim() : null,
  };
}

module.exports = { validateJobInput, validateReviewInput, validateWaitlistInput, validateSessionInput, validateCourierInput, isEmail };
