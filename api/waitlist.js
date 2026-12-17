'use strict';
const { getStore, id, now } = require('../lib/store');
const { validateWaitlistInput } = require('../lib/validation');
const { json, methodGuard, parseBody, handleError } = require('../lib/http');

module.exports = async (req, res) => {
  try {
    if (!methodGuard(req, res, ['GET', 'POST'])) return;
    const store = getStore();
    if (req.method === 'GET') {
      const byRole = {}; const byCity = {};
      for (const w of store.waitlist) {
        byRole[w.role] = (byRole[w.role] || 0) + 1;
        if (w.city) byCity[w.city] = (byCity[w.city] || 0) + 1;
      }
      // Counts only — never expose waitlist emails.
      return json(res, 200, { count: store.waitlist.length, byRole, byCity, demoMode: true });
    }
    const input = validateWaitlistInput(await parseBody(req));
    const existing = store.waitlist.find((w) => w.email === input.email);
    if (existing) return json(res, 200, { ok: true, alreadyJoined: true, count: store.waitlist.length, demoMode: true });
    store.waitlist.push(Object.assign({ id: id('wait'), createdAt: now() }, input));
    return json(res, 201, { ok: true, alreadyJoined: false, count: store.waitlist.length, demoMode: true });
  } catch (err) { return handleError(res, err); }
};
