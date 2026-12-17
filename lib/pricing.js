'use strict';
// HandOff pricing — all money in integer cents. Tip goes 100% to courier.
const TIERS = [
  { cap: 3,  courierPayCents: 600,  handoffFeeCents: 299 },
  { cap: 5,  courierPayCents: 800,  handoffFeeCents: 299 },
  { cap: 8,  courierPayCents: 1100, handoffFeeCents: 349 },
  { cap: 10, courierPayCents: 1400, handoffFeeCents: 399 },
  { cap: 15, courierPayCents: 1900, handoffFeeCents: 499 },
  { cap: 20, courierPayCents: 2500, handoffFeeCents: 599 },
  { cap: 25, courierPayCents: 3100, handoffFeeCents: 699 },
  { cap: 30, courierPayCents: 3700, handoffFeeCents: 799 },
];

function quote(miles, tipCents) {
  const m = Number(miles);
  let tip = tipCents == null ? 0 : Number(tipCents);
  if (!Number.isFinite(m) || m <= 0) {
    const e = new Error('miles must be a positive number');
    e.code = 'INVALID_MILES'; e.status = 400; throw e;
  }
  if (!Number.isFinite(tip) || tip < 0) {
    const e = new Error('tipCents must be a non-negative number');
    e.code = 'INVALID_TIP'; e.status = 400; throw e;
  }
  tip = Math.round(tip);
  const tier = TIERS.find((t) => m <= t.cap);
  if (!tier) {
    // Over 30 miles: manual approval, no invented price.
    return {
      miles: m, tierCap: null, courierPayCents: null,
      handoffFeeCents: null, tipCents: tip, totalCents: null,
      approvalRequired: true,
    };
  }
  return {
    miles: m,
    tierCap: tier.cap,
    courierPayCents: tier.courierPayCents,
    handoffFeeCents: tier.handoffFeeCents,
    tipCents: tip,
    // courier base + fee + tip (tip 100% to courier, on top)
    totalCents: tier.courierPayCents + tier.handoffFeeCents + tip,
    courierTotalCents: tier.courierPayCents + tip,
    approvalRequired: false,
  };
}

module.exports = { TIERS, quote };
