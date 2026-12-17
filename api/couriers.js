'use strict';
const { getStore, makeCourierProfile, publicCourier } = require('../lib/store');
const { validateCourierInput } = require('../lib/validation');
const { json, error, methodGuard, parseBody, getQuery, handleError } = require('../lib/http');

// Courier profiles for good faith: picture placeholder, first name + last
// initial, car make/model/color, partial plate. Sample couriers are demo
// only; no real drivers, full plates, or phone numbers are ever returned.
module.exports = async (req, res) => {
  try {
    if (!methodGuard(req, res, ['GET', 'POST', 'PATCH'])) return;
    const store = getStore();

    if (req.method === 'GET') {
      const q = getQuery(req);
      if (q.id) {
        const c = store.couriers.get(q.id);
        if (!c) return error(res, 404, 'COURIER_NOT_FOUND', 'Courier profile not found');
        return json(res, 200, { courier: publicCourier(c), demoMode: true });
      }
      let list = Array.from(store.couriers.values());
      if (q.city) list = list.filter((c) => c.city.toLowerCase() === String(q.city).toLowerCase());
      if (q.queue) list = list.filter((c) => c.status === 'pending_review');
      else list = list.filter((c) => c.status === 'approved_demo');
      return json(res, 200, { couriers: list.map(publicCourier), count: list.length,
        sample: true, demoMode: true,
        note: 'Demo sample courier profiles. No real drivers yet; verification badges are samples until real checks run at launch.' });
    }

    if (req.method === 'POST') {
      // Courier onboarding: profile goes to the admin verification queue.
      const input = validateCourierInput(await parseBody(req));
      const profile = makeCourierProfile(input, { status: 'pending_review' });
      store.couriers.set(profile.id, profile);
      store.courierApplications.push(profile.id);
      return json(res, 201, { courier: publicCourier(profile), status: 'pending_review',
        demoMode: true,
        note: 'Demo application. Profile is pending ID, insurance, and background verification. Customers will see picture, first name + last initial, car, and partial plate only.' });
    }

    // PATCH: admin verification queue demo action.
    const body = await parseBody(req);
    const c = store.couriers.get(body.courierId || body.id);
    if (!c) return error(res, 404, 'COURIER_NOT_FOUND', 'Courier profile not found');
    if (body.action === 'approve-demo') {
      c.status = 'approved_demo';
      c.verification = { id:'demo_sample', insurance:'demo_sample', background:'demo_sample',
        label:'Demo sample badges — real checks at launch' };
    } else if (body.action === 'reject-demo') {
      c.status = 'rejected_demo';
    } else {
      return error(res, 400, 'UNKNOWN_ACTION', 'action must be approve-demo or reject-demo');
    }
    return json(res, 200, { courier: publicCourier(c), demoMode: true });
  } catch (err) { return handleError(res, err); }
};
