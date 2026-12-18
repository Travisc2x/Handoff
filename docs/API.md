# HandOff API

Serverless API routes for HandOff, served by Vercel from `api/`. HandOff is
separate from LeapX; these endpoints share nothing with LeapX.

**Status: demo.** Until the launch checklist is complete, responses may come
from simulated/demo data, sign in may be the demo flow, and payments run in
Stripe **test mode** only. No live charges and no real courier dispatch.

## Conventions

- Base path: `/api`. All request and response bodies are JSON.
- Authenticated routes use the session established by `/api/auth/google`
  (server side session cookie). Role checks (customer, courier, admin) are
  enforced server side on every route; the client never assigns its own role.
- Money in the API is integer cents, e.g. `totalCents: 1449` is $14.49.
  Pricing tiers are exact and flat by distance; see the README pricing table.
- Errors return a non 2xx status with a JSON body:

  ```json
  { "error": "human readable message" }
  ```

  Common statuses: `400` invalid input, `401` not signed in, `403` wrong
  role or not your job, `404` not found, `409` job state does not allow the
  action (for example accepting a job that is already taken).

## Consolidated routing (Hobby function limit)

Vercel Hobby allows 12 Serverless Functions per deployment, so `api/` holds
exactly 8 entrypoints and handler logic lives in `lib/handlers/`:

| Function | Canonical route | Legacy paths (rewritten in `vercel.json`) |
| --- | --- | --- |
| `api/quote.js` | `/api/quote` | — |
| `api/jobs.js` | `/api/jobs`, `/api/jobs?id=<id>` | `/api/jobs/:id` |
| `api/couriers.js` | `/api/couriers` | — |
| `api/tracking.js` | `/api/tracking` | — |
| `api/community.js` | `/api/community?action=reviews\|waitlist` | `/api/reviews`, `/api/waitlist` |
| `api/auth.js` | `/api/auth?action=session\|google\|google-callback` | `/api/auth/session`, `/api/auth/google`, `/api/auth/google-callback` |
| `api/payments.js` | `/api/payments?action=checkout\|intent\|connect\|refund\|payouts` | `/api/payments/checkout`, `intent`, `connect`, `refund`, `payouts` |
| `api/webhooks/stripe.js` | `/api/webhooks/stripe` | — (separate: raw-body signature check) |

The routing `action` query param is stripped before the handler runs, so a
handler's own body `action` (for example Connect `onboard`/`status` or
PaymentIntent `create`/`capture`) keeps its original meaning. Unknown
actions return `404 UNKNOWN_ACTION`. Endpoint headings below use the legacy
paths; behavior, methods, and response shapes are unchanged.

## Endpoints

### Quote

#### `GET /api/quote`

Return the exact pricing tiers (`tiers`, `currency: "usd"`).

#### `POST /api/quote`

Price a trip by distance before booking.

Request:

```json
{ "miles": 7.2, "tipCents": 300 }
```

`tipCents` is optional and goes 100% to the courier.

Response `200`:

```json
{
  "quote": {
    "miles": 7.2,
    "tierCap": 8,
    "courierPayCents": 1100,
    "handoffFeeCents": 349,
    "tipCents": 300,
    "totalCents": 1749,
    "courierTotalCents": 1400,
    "approvalRequired": false
  },
  "currency": "usd"
}
```

Mile caps are inclusive (3/5/8/10/15/20/25/30 mi; courier pay
$6/$8/$11/$14/$19/$25/$31/$37; HandOff fee
$2.99/$2.99/$3.49/$3.99/$4.99/$5.99/$6.99/$7.99; total is courier pay plus
HandOff fee, plus any tip). Trips over 30 mi return
`"approvalRequired": true` and no auto price; they need approval before
booking.

### Jobs

#### `GET /api/jobs`

List jobs visible to the signed in user: a customer sees their own jobs, a
courier sees jobs available to accept plus their assigned jobs, an admin sees
all. Optional query filters such as `?status=` may narrow the list.

Response `200`:

```json
{ "jobs": [ { "id": "job_123", "type": "send", "status": "open" } ] }
```

#### `POST /api/jobs`

Create a job. Requires sign in as a customer.

Request:

```json
{
  "type": "send",
  "pickupAddress": "1200 Main St",
  "dropoffAddress": "4500 Oak Ave",
  "distanceMiles": 7.2,
  "itemDescription": "Sealed box, fragile",
  "tip": 3.00
}
```

`type` is one of `send`, `pickup`, `return`, `exchange`. The server reprices
the trip from the pricing tiers; client supplied prices are never trusted.
Pickup and delivery PINs are generated server side and are never returned to
the courier.

Response `201`: the created job, including `id`, `status`, and the priced
`courierPayCents`, `handoffFeeCents`, `tipCents`, and `totalCents`.

#### `GET /api/jobs/:id`

Fetch one job the signed in user is allowed to see (the customer who booked
it, the assigned courier, an eligible courier for an open job, or an admin).
PIN values are only ever shown to the customer who owns the job.

#### `PATCH /api/jobs/:id`

Perform an action on a job. The `action` field selects the transition;
invalid transitions for the job's current status return `409`, and actions by
the wrong role or user return `403`.

| `action`        | Who      | Meaning                                                                 |
| --------------- | -------- | ----------------------------------------------------------------------- |
| `accept`        | Courier  | Accept an open job (`courierId` required, `courierName` optional)       |
| `verify-pickup-pin`   | Courier | Confirm pickup with the pickup PIN (`pin`); moves job to `picked_up` |
| `verify-delivery-pin` | Courier | Confirm delivery with the recipient PIN (`pin`); moves job to `delivered` |
| `photo-proof`   | Courier  | Attach photo proof metadata (`fileName` or `photoUrl`, optional `stage`, `note`) |
| `status`        | Courier/admin | Advance job status along allowed transitions (e.g. `en_route_pickup`, `in_transit`, `cancelled`); pickup/delivery only via PIN |
| `dispute`       | Customer/courier | Open a dispute on the job with a `reason`                       |
| `change-request` | Customer | Request a change (`message` or `changes`); stays pending approval      |

Examples:

```json
{ "action": "accept", "courierId": "courier_123" }
{ "action": "verify-pickup-pin", "pin": "4821" }
{ "action": "photo-proof", "stage": "delivery", "photoUrl": "https://..." }
{ "action": "status", "status": "in_transit" }
{ "action": "dispute", "reason": "Item arrived damaged" }
{ "action": "change-request", "message": "Please use the side door" }
```

A wrong PIN is rejected and does not advance the job. Response `200`: the
updated job.

### Tracking

#### `GET /api/tracking?token=<trackingToken>&pin=<pin>`

Guest tracking for a job. Both the job's tracking token and a valid pickup
or recipient PIN are required; a bad token and a bad PIN return the same
`404` so neither is leaked. Returns the masked job view (`tracking`) with
status and timeline. In the demo the courier movement is simulated; real GPS
position and ETA arrive with the production tracking build.

### Reviews

#### `GET /api/reviews`

List public reviews, newest first. Optional `?courierId=` or `?jobId=`
filters. Demo sample reviews must stay labeled as demo until real completed
jobs produce real reviews.

#### `POST /api/reviews`

Leave a review for a completed job. Requires sign in as the customer who
booked the job; one review per job.

```json
{ "jobId": "job_123", "rating": 5, "comment": "Fast and careful." }
```

`rating` is an integer from 1 to 5. Response `201`: the created review.

### Waitlist

#### `POST /api/waitlist`

Join the waitlist for a city that has not launched yet.

```json
{ "email": "person@example.com", "city": "Phoenix", "role": "customer" }
```

`role` is `customer` or `courier`. Response `201` on signup; joining twice
with the same email and city does not create a duplicate.

#### `GET /api/waitlist`

Admin only: list waitlist signups, optionally filtered with `?city=`.
Returns `403` for non admin users.

### Auth

#### `GET /api/auth/session`

Return auth/payment configuration state (no secrets):

```json
{ "config": { "googleConfigured": false, "stripeConfigured": false, "stripeMode": "demo", "stripePublishableKey": null, "demoMode": true } }
```

#### `POST /api/auth/session`

Demo sign in only, while the demo flow is enabled: creates a demo user and
session from `name`, `email`, and `role`, and returns `user`,
`sessionToken`, and `demoMode: true`. This is not production authentication;
it must be removed or hard disabled in production and replaced by real
Google auth with server side role assignment (see
`docs/LAUNCH_CHECKLIST.md`).

#### `GET /api/auth/google`

Start Google sign in: redirects the browser to Google's OAuth consent screen
using `GOOGLE_CLIENT_ID` and `GOOGLE_REDIRECT_URI`.

#### `GET /api/auth/google-callback`

Google OAuth callback. Exchanges the authorization code server side using
`GOOGLE_CLIENT_SECRET`, creates or loads the user, establishes the server
side session, and redirects back into the app. The redirect URI registered
in the Google console must match `GOOGLE_REDIRECT_URI` exactly.

### Payments

#### `POST /api/payments/checkout`

Stripe Checkout session, test mode first. Card + Link types; Apple Pay /
Google Pay wallets surface in Checkout where enabled in Stripe. Amount is
server priced from the job (or `miles` + `tipCents`), split into driver
pay / HandOff fee / tip line items. Authorizes at booking by default
(`authorizeOnly: true`, manual capture); capture after verified delivery.
Destination charge to the driver's Connect account when onboarded, with
the HandOff fee as application fee. No keys = labeled demo, no charge.
Full setup and live gate: `docs/PAYMENTS.md`.

```json
{ "jobId": "job_123", "paymentMethod": "card", "authorizeOnly": true }
```

Response `201`: `checkoutUrl` to redirect to, `sessionId`, server `split`
(driver majority, tip 100% to driver), `paymentOptions`, `stripeMode`.

#### `POST /api/payments/intent`

PaymentIntent lifecycle: `{action:"create", jobId}` (manual capture,
returns `clientSecret`), `{action:"confirm"|"capture"|"cancel",
paymentIntentId}`.

#### `POST /api/payments/connect`

Connect Express driver payouts: `{action:"onboard", courierId, email}`
returns hosted `onboardingUrl`; `{action:"status", courierId}` or GET
returns charges/payouts readiness. Bank details are collected by Stripe,
never HandOff.

#### `POST /api/payments/refund`

`{paymentIntentId|jobId, amountCents?}` full/partial refund; reverses the
driver transfer and application fee proportionally.

#### `GET/POST /api/payments/payouts`

GET balance + recent payouts for a driver; POST manual payout
`{courierId, amountCents}`. Normal payouts settle automatically via
destination charges.

#### `POST /api/webhooks/stripe`

Signed Stripe events only (`STRIPE_WEBHOOK_SECRET`): checkout completed,
PaymentIntent authorized/succeeded/canceled/failed, charge refunded,
Connect `account.updated`, payout paid/failed. Bad signature 400;
replayed event id returns `{duplicate:true}`. This webhook, not the
browser redirect, marks jobs paid.

## Courier profiles

`GET /api/couriers?city=Kansas%20City` lists demo sample courier profiles
for good faith: initials avatar placeholder (no fake photos), first name +
last initial, rating / speed / accuracy, completed HandOffs, car
year/make/model/color, partial plate (last 3 only), city, languages, and
ID/insurance/background badges labeled demo sample until real checks run.
`GET /api/couriers?id=` returns one profile. Full plate, phone, insurance
provider, and full last name are never returned.

`POST /api/couriers` is courier onboarding (name, city, car
make/model/color/year, plate, insurance, languages, phone). The profile
enters `pending_review`; `GET /api/couriers?queue=1` is the admin
verification queue demo and `PATCH /api/couriers` with
`{action:"approve-demo"|"reject-demo", courierId}` acts on it.

Accepting a job (`PATCH /api/jobs/:id`, `action:"accept"`, `courierId` of a
known profile, or an inline `courier` car profile) assigns that courier
profile snapshot to the job. The customer sees who is arriving, with car
details, in My HandOffs and in masked tracking (`tracking.courier`), next
to PIN and photo proof.
