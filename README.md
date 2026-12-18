# HandOff

HandOff is a location based courier service for sending, picking up,
returning, and exchanging items, launching city by city. Customers book a
courier for a pickup and drop off, pay flat pricing by distance, and confirm
each handoff with a PIN and photo proof, with live tracking while the courier
moves.

HandOff is a separate project from LeapX. It shares no LeapX code, data,
accounts, pricing, or branding, and nothing in this repository should be
deployed into a LeapX property.

> **Current status: private demo.** Booking, dispatch, tracking, sign in, and
> payments are simulated or run in provider test mode only. No live charges,
> no real courier dispatch, and no retail partnership claims. See
> [Demo vs production](#demo-vs-production) and
> [`docs/LAUNCH_CHECKLIST.md`](docs/LAUNCH_CHECKLIST.md) before any public
> launch.

## What it does

- **Book a job** in four flows: Send, Pick Up, Return, and Exchange.
- **Flat distance pricing** with the courier pay and HandOff fee shown
  separately before booking (see [Pricing](#pricing-exact-tiers)).
- **PIN verified handoffs**: pickup and delivery only complete when the
  correct PIN is entered.
- **Photo proof** at pickup and drop off.
- **Live tracking** of the courier while a job is in progress.
- **Courier profiles for good faith**: picture, first name + last initial,
  rating, and the car they are driving (make/model/color, partial plate)
  shown in booking, My HandOffs, tracking, and the courier dashboard.
  Demo sample couriers are labeled; no real drivers yet.
- **Reviews** after a completed job, and a **waitlist** for cities that have
  not launched yet.
- **City by city launch**: service is offered per city as courier supply,
  licensing, and store eligibility are confirmed there. It is not Kansas City
  only.

## Project structure

```text
handoff-vercel-site/
├── index.html            # Whole front end in one file (HTML, CSS, JS inline)
├── api/                  # 8 Vercel Serverless Functions (Hobby limit is 12)
│   ├── quote.js          # GET/POST /api/quote
│   ├── jobs.js           # /api/jobs list/create + ?id= detail/actions
│   ├── couriers.js       # Courier profiles (picture, name, car) + onboarding
│   ├── tracking.js       # GET/POST /api/tracking
│   ├── community.js      # ?action=reviews | waitlist
│   ├── auth.js           # ?action=session | google | google-callback
│   ├── payments.js       # ?action=checkout|intent|connect|refund|payouts
│   └── webhooks/stripe.js # Signed Stripe webhook receiver (raw body)
├── lib/                  # Shared helpers + handlers/ (dispatched by api/)
├── tests/
│   └── run.js            # Test runner: node tests/run.js
├── docs/
│   ├── API.md            # Endpoint reference
│   └── LAUNCH_CHECKLIST.md
├── vercel.json           # Clean URLs and basic security headers
├── package.json          # Scripts only, no dependencies
├── .env.example          # Placeholder env vars, no real secrets
└── .gitignore
```

The front end has no external dependencies: no CDNs, web fonts, map tiles, or
third party scripts are loaded by `index.html`. The API runs as Vercel
serverless functions under `api/`, with shared logic in `lib/`. There are no
npm dependencies; `package.json` only defines scripts.

## Local development

### Full stack (front end + API): Vercel CLI

This is the way to exercise the `/api/*` routes locally.

```sh
cp .env.example .env.local   # then fill in your own test values
npx vercel dev               # or: npm run dev
```

`vercel dev` serves `index.html` and the serverless functions in `api/`
together and loads variables from `.env.local`. The first run may ask you to
link the folder to a Vercel project; link it to the HandOff project, never to
a LeapX project.

### Static fallback (front end only)

To preview just the page, with no API, serve the folder with any static
server:

```sh
python3 -m http.server 8792 --directory .
# then open http://localhost:8792
```

Or simply open `index.html` in a browser. In static mode the demo flows run
client side only: quotes, booking, tracking, and sign in are simulated in the
browser and nothing is sent to a server.

### Tests

```sh
node tests/run.js   # or: npm test
```

## Pricing (exact tiers)

Pricing is flat by trip distance. Mile caps are inclusive: a trip falls in
the first tier whose cap is greater than or equal to the trip distance.
Total = courier pay + HandOff fee. Tips are optional and go 100% to the
courier.

| Distance (mi)   | Courier pay | HandOff fee | Total before tip |
| --------------- | ----------: | ----------: | ---------------: |
| Up to 3         |       $6.00 |       $2.99 |            $8.99 |
| Over 3 to 5     |       $8.00 |       $2.99 |           $10.99 |
| Over 5 to 8     |      $11.00 |       $3.49 |           $14.49 |
| Over 8 to 10    |      $14.00 |       $3.99 |           $17.99 |
| Over 10 to 15   |      $19.00 |       $4.99 |           $23.99 |
| Over 15 to 20   |      $25.00 |       $5.99 |           $30.99 |
| Over 20 to 25   |      $31.00 |       $6.99 |           $37.99 |
| Over 25 to 30   |      $37.00 |       $7.99 |           $44.99 |

Example: a 7.2 mi trip is $11.00 courier pay + $3.49 HandOff fee = **$14.49**
before tip.

Trips over 30 mi are not auto priced; they show that approval is needed
before booking.

## Demo vs production

| Area        | Demo (current)                                              | Production (not yet)                                        |
| ----------- | ----------------------------------------------------------- | ----------------------------------------------------------- |
| Booking     | Simulated in the browser / demo API data                    | Real jobs stored in Supabase, real dispatch                 |
| Sign in     | Demo sign in only                                           | Google OAuth with real credentials, server side sessions    |
| Payments    | Simulated, or Stripe **test mode** keys only                | Stripe live mode with Connect payouts to couriers           |
| Tracking    | Simulated courier movement                                  | Real courier GPS                                            |
| Addresses   | Typed in, not validated                                     | Maps/routing provider validation, distance, and ETA         |
| SMS         | Not sent                                                    | Real PIN and status texts via an SMS provider               |
| Couriers    | None dispatched                                             | Vetted couriers: identity, insurance, background checks     |
| Cities      | Sample cities, waitlist interest only                       | Launched city by city after licensing and store checks      |

Rules that hold until launch sign off:

- Stripe test mode first (`sk_test_...`). Live keys are refused in code
  unless `HANDOFF_ALLOW_LIVE_PAYMENTS=true` after Travis approves live
  payments (see `docs/PAYMENTS.md`). HandOff uses its own Stripe account;
  never reuse LeapX keys.
- Never claim a retail partnership, a launched city, or real courier supply
  that has not been confirmed.
- Demo data must stay clearly labeled as demo wherever it is shown.

## Environment variables

Copy `.env.example` to `.env.local` for local work, and set the same names in
the Vercel project settings for deployments. `.env.example` contains
placeholders only; never commit real values. `.env*` files (except
`.env.example`) are gitignored.

| Variable                    | Purpose                                                                 |
| --------------------------- | ----------------------------------------------------------------------- |
| `GOOGLE_CLIENT_ID`          | Google OAuth client ID for sign in                                      |
| `GOOGLE_CLIENT_SECRET`      | Google OAuth client secret (server only)                                |
| `GOOGLE_REDIRECT_URI`       | OAuth callback URL, must match the Google console exactly               |
| `STRIPE_SECRET_KEY`         | Stripe secret key, **test mode first** (`sk_test_...`), server only       |
| `STRIPE_PUBLISHABLE_KEY`    | Stripe publishable key (`pk_test_...`), safe for browser                 |
| `STRIPE_WEBHOOK_SECRET`     | Signing secret for `POST /api/webhooks/stripe` (`whsec_...`)             |
| `STRIPE_PAYMENT_METHOD_TYPES` | Checkout methods, default `card,link` (wallets surface via card)       |
| `STRIPE_CONNECT_COUNTRY`    | Driver Connect Express country, default `US`                             |
| `HANDOFF_ALLOW_LIVE_PAYMENTS` | Live gate: live keys refused unless exactly `true` (Travis approval)   |
| `SUPABASE_URL`              | Supabase project URL                                                    |
| `SUPABASE_ANON_KEY`         | Supabase anon/public key (row level security still applies)             |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service role key (server only, bypasses RLS, never expose)     |
| `GOOGLE_MAPS_API_KEY`       | Maps provider key for address validation and geocoding                  |
| `ROUTING_API_KEY`           | Routing provider key for distance and ETA (may be the same provider)    |
| `ROUTING_PROVIDER`          | Which routing provider the key belongs to, e.g. `google`                |
| `SMS_PROVIDER`              | Which SMS provider to use, e.g. `twilio`                                |
| `SMS_API_KEY`               | SMS provider API key or account SID                                     |
| `SMS_API_SECRET`            | SMS provider auth token/secret (server only)                            |
| `SMS_FROM_NUMBER`           | Sending number for PIN and status texts                                 |
| `HANDOFF_BASE_URL`          | Public base URL used for Stripe checkout return links                   |

Server only secrets (`GOOGLE_CLIENT_SECRET`, `STRIPE_SECRET_KEY`,
`STRIPE_WEBHOOK_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `SMS_API_SECRET`) must
never be sent to the browser, prefixed for client exposure, or committed.

## API

Endpoint reference: [`docs/API.md`](docs/API.md). Routes are consolidated
into 8 Serverless Functions for the Vercel Hobby 12-function limit; legacy
paths below still work via `vercel.json` rewrites to the canonical
`?action=` routes. In short:

- `GET/POST /api/quote` — pricing tiers, and price a trip by distance.
- `GET/POST /api/jobs`, `GET/PATCH /api/jobs/:id` — create and manage jobs
  (accept, verify PINs, photo proof, status, dispute).
- `GET /api/tracking` — courier position and ETA for a job.
- `GET/POST /api/reviews`, `/api/waitlist` — reviews and city waitlist.
- `/api/auth/session`, `/api/auth/google`, `/api/auth/google-callback` —
  session and Google sign in.
- `POST /api/payments/checkout` — Stripe Checkout (card, Apple Pay, Google
  Pay, Link), authorize at booking, capture after verified delivery.
- `POST /api/payments/intent` — PaymentIntent create/confirm/capture/cancel.
- `POST /api/payments/connect` — Connect Express driver payout onboarding.
- `POST /api/payments/refund`, `GET/POST /api/payments/payouts`.
- `POST /api/webhooks/stripe` — signed, idempotent webhook receiver.
  Full setup: [`docs/PAYMENTS.md`](docs/PAYMENTS.md).

## Deploy

Source repository: **`Travisc2x/Handoff`** on GitHub.
Vercel project: **`handoff-dusky-nu`**.

1. Push to `Travisc2x/Handoff`. The repository root is this folder; there is
   no build step and no output directory to configure (framework preset
   "Other", no build command).
2. In Vercel, the `handoff-dusky-nu` project imports that repository. Confirm
   the linked repository and project names before deploying, so HandOff never
   lands on a LeapX project or domain.
3. Set every variable from `.env.example` in the Vercel project settings
   (Production and Preview as appropriate), using test mode Stripe keys while
   the site is a demo. Redeploy after changing variables; existing
   deployments do not pick up new values.
4. Preview first: open a pull request or push a branch and check the Vercel
   preview deployment, including the `/api/*` routes.
5. Production deploys only on explicit approval:

   ```sh
   npx vercel          # preview deployment
   npx vercel --prod   # production, only on explicit approval
   ```

6. After deploying, verify the live page shows the demo labeling, run
   `node tests/run.js`, and smoke test quote, job creation, and checkout in
   Stripe test mode before sharing the link.

Before any public launch, work through
[`docs/LAUNCH_CHECKLIST.md`](docs/LAUNCH_CHECKLIST.md): real auth replacing
the demo sign in, Supabase schema and row level security review, Stripe
Connect, SMS, maps/routing, domain, courier insurance/background/licensing,
store eligibility, and privacy/terms.
