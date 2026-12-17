'use strict';
const { getStore, publicJob, acceptJob, addEvent, pinMatches, id, now } = require('../../lib/store');
const { json, error, methodGuard, parseBody, getQuery, handleError } = require('../../lib/http');

const TRANSITIONS = {
  offered: ['cancelled'],
  accepted: ['en_route_pickup', 'cancelled'],
  en_route_pickup: ['cancelled'], // -> picked_up only via pickup PIN
  picked_up: ['in_transit'],
  in_transit: [], // -> delivered only via recipient PIN
  approval_required: ['cancelled'],
  disputed: [],
  delivered: [],
  cancelled: [],
};

module.exports = async (req, res) => {
  try {
    if (!methodGuard(req, res, ['GET', 'PATCH'])) return;
    const store = getStore();
    const jobId = getQuery(req).id;
    const job = store.jobs.get(jobId);
    if (!job) return error(res, 404, 'JOB_NOT_FOUND', 'Job not found');

    if (req.method === 'GET') {
      const timeline = store.events.filter((e) => e.jobId === job.id);
      return json(res, 200, { job: publicJob(job), timeline, demoMode: true });
    }

    const body = await parseBody(req);
    const action = body.action;

    switch (action) {
      case 'accept': {
        if (!body.courierId) return error(res, 400, 'COURIER_REQUIRED', 'courierId is required');
        const result = acceptJob(store, job.id, String(body.courierId), body.courierName, body.courier || body.courierProfile);
        if (result.error === 'ALREADY_TAKEN') {
          return error(res, 409, 'ALREADY_TAKEN', 'This job has already been accepted', { status: job.status });
        }
        return json(res, 200, { job: publicJob(job), courier: job.courierProfile, demoMode: true });
      }
      case 'verify-pickup-pin': {
        if (!['accepted', 'en_route_pickup'].includes(job.status)) {
          return error(res, 409, 'INVALID_STATE', `Cannot verify pickup PIN while job is ${job.status}`);
        }
        if (!pinMatches(job.id, body.pin, job.pickupPinHash)) {
          addEvent(store, job.id, 'pickup_pin_failed', 'Incorrect pickup PIN entered');
          return error(res, 403, 'INVALID_PIN', 'Incorrect pickup PIN');
        }
        job.status = 'picked_up'; job.updatedAt = now();
        addEvent(store, job.id, 'picked_up', 'Pickup PIN verified');
        return json(res, 200, { job: publicJob(job), demoMode: true });
      }
      case 'verify-delivery-pin': {
        if (!['picked_up', 'in_transit'].includes(job.status)) {
          return error(res, 409, 'INVALID_STATE', `Cannot verify delivery PIN while job is ${job.status}`);
        }
        if (!pinMatches(job.id, body.pin, job.recipientPinHash)) {
          addEvent(store, job.id, 'delivery_pin_failed', 'Incorrect recipient PIN entered');
          return error(res, 403, 'INVALID_PIN', 'Incorrect recipient PIN');
        }
        job.status = 'delivered'; job.deliveredAt = now(); job.updatedAt = now();
        addEvent(store, job.id, 'delivered', 'Recipient PIN verified — delivered');
        return json(res, 200, { job: publicJob(job), demoMode: true });
      }
      case 'photo-proof': {
        // Metadata only in demo; production uploads go to object storage.
        if (!body.fileName && !body.photoUrl) return error(res, 400, 'PROOF_REQUIRED', 'fileName or photoUrl is required');
        const proof = { id: id('proof'), fileName: body.fileName || null,
          photoUrl: body.photoUrl || null, note: body.note || '',
          stage: body.stage || job.status, createdAt: now(), demo: true };
        job.proof.push(proof); job.updatedAt = now();
        addEvent(store, job.id, 'photo_proof', 'Photo proof metadata recorded');
        return json(res, 201, { proof, job: publicJob(job), demoMode: true });
      }
      case 'status': {
        const next = body.status;
        const allowed = TRANSITIONS[job.status] || [];
        if (!allowed.includes(next)) {
          return error(res, 409, 'INVALID_TRANSITION',
            `Cannot move ${job.status} -> ${next}. Pickup/delivery require PIN verification.`,
            { allowed });
        }
        job.status = next; job.updatedAt = now();
        addEvent(store, job.id, next, `Status updated to ${next}`);
        return json(res, 200, { job: publicJob(job), demoMode: true });
      }
      case 'dispute': {
        if (job.dispute && job.dispute.status === 'open') return error(res, 409, 'DISPUTE_OPEN', 'A dispute is already open');
        job.dispute = { id: id('disp'), status: 'open', reason: String(body.reason || 'No reason given').slice(0, 1000),
          openedBy: body.openedBy || null, previousStatus: job.status, createdAt: now() };
        if (job.status !== 'delivered') job.status = 'disputed';
        job.updatedAt = now();
        addEvent(store, job.id, 'dispute_opened', 'Dispute opened');
        return json(res, 201, { dispute: job.dispute, job: publicJob(job), demoMode: true });
      }
      case 'change-request': {
        if (!body.message && !body.changes) return error(res, 400, 'CHANGE_REQUIRED', 'message or changes is required');
        const change = { id: id('chg'), status: 'pending', message: String(body.message || '').slice(0, 1000),
          changes: body.changes || null, requestedBy: body.requestedBy || null, createdAt: now() };
        job.changeRequests.push(change); job.updatedAt = now();
        addEvent(store, job.id, 'change_requested', 'Change requested (pending approval)');
        return json(res, 201, { changeRequest: change, job: publicJob(job), demoMode: true });
      }
      default:
        return error(res, 400, 'UNKNOWN_ACTION',
          'action must be accept, verify-pickup-pin, verify-delivery-pin, photo-proof, status, dispute, or change-request');
    }
  } catch (err) { return handleError(res, err); }
};
