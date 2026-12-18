# HandOff payments — Stripe setup

Everything payment related is wired code side: Stripe Checkout (card,
Apple Pay, Google Pay, Link), PaymentIntents with authorize then capture,
Stripe Connect Express driver payouts, refunds, payouts status, and a
signed webhook receiver. HandOff is separate from LeapX: use HandOff's own
Stripe account, keys, and webhook. Never reuse LeapX Stripe keys or data.

**Test mode first. No live charges** until the live approval gate at the
bottom is completed by Travis.

## How money flows

1. Customer books. Server prices the job from the flat tiers (client
   totals are ignored). Example 7.2 mi: driver pay $11.00 + HandOff fee
   $3.49 = $14.49 before tip.
2. Checkout authorizes (holds) the total at booking
   (`capture_method: manual`). Tip is its own line item, 100% to the driver.
3. After PIN + photo verified delivery, capture via
   `POST /api/payments/intent` `{action:"capture", paymentIntentId}`.
   Cancel instead to release the hold on a cancelled job.
4. If the driver finished Connect onboarding, the charge is a destination
   charge: `application_fee_amount` is exactly the HandOff fee and the
   driver receives courier pay + 100% of tip (the majority) into their
   connected account, then Stripe pays out to their bank on schedule.
5. Refunds (`POST /api/payments/refund`) reverse the transfer and refund
   the application fee proportionally.
6. The webhook is the source of truth for paid/authorized/refunded and
   Connect readiness. A browser redirect back from Checkout never marks
   a job paid by itself.

Without keys, every endpoint runs in labeled demo mode and no charge,
refund, or payout is made or claimed.

## Travis taps: connect test mode

1. **Stripe account for HandOff.** Sign in at stripe.com and create (or
   choose) the Stripe account that belongs to HandOff only. Keep the
   dashboard toggle in **Test mode** for everything below.
2. **Enable Connect.** Dashboard → Connect → get started. HandOff uses
   Express accounts for drivers (identity + bank details collected on
   Stripe's hosted pages, never on HandOff). Accept the Connect terms.
3. **Enable payment methods.** Dashboard → Settings → Payments:
   turn on Cards, Apple Pay, Google Pay, and Link. Wallets then appear
   inside Stripe Checkout on supported devices automatically.
4. **Copy test keys.** Dashboard → Developers → API keys (test mode):
   publishable key `pk_test_...` and secret key `sk_test_...`.
5. **Put keys in Vercel.** Vercel → HandOff project → Settings →
   Environment Variables (Production + Preview), then redeploy:
   - `STRIPE_SECRET_KEY` = `sk_test_...` (server only)
   - `STRIPE_PUBLISHABLE_KEY` = `pk_test_...`
   - `HANDOFF_BASE_URL` = the site URL, e.g. `https://handoff-dusky-nu.vercel.app`
   - `HANDOFF_ALLOW_LIVE_PAYMENTS` = `false`
   Never paste keys into chat, code, or git.
6. **Webhook endpoint.** Dashboard → Developers → Webhooks → Add endpoint:
   URL `https://handoff-dusky-nu.vercel.app/api/webhooks/stripe`
   (swap in the real domain later). Select events:
   `checkout.session.completed`, `payment_intent.succeeded`,
   `payment_intent.amount_capturable_updated`, `payment_intent.canceled`,
   `payment_intent.payment_failed`, `charge.refunded`, `account.updated`,
   `payout.paid`, `payout.failed`. For Connect events, also enable
   "Listen to events on Connected accounts" if the dashboard offers it.
   Copy the signing secret `whsec_...` into Vercel as
   `STRIPE_WEBHOOK_SECRET`, then redeploy.
7. **Test the flow.** Book a HandOff on the site; Checkout should open.
   Pay with test card `4242 4242 4242 4242`, any future date, any CVC.
   Confirm: hold authorized, webhook delivered (Stripe dashboard shows
   200), capture works, refund works. Test a declined card
   `4000 0000 0000 0002` too.
8. **Test driver payouts.** Become a Driver → Set up driver payouts.
   Finish Express onboarding with Stripe's test data, confirm payout
   readiness flips true, book + capture a job assigned to that driver,
   and check the transfer + balance in the Connect dashboard.

## API reference

- `POST /api/payments/checkout` `{jobId}` or `{miles, tipCents}`,
  `authorizeOnly` defaults true. Returns `checkoutUrl` to redirect to,
  the server split, and payment options. Demo mode returns
  `demo_only_no_charge` with no URL.
- `POST /api/payments/intent` `{action:"create", jobId}` for in-app
  Payment Element flows (returns `clientSecret` + publishable key);
  `{action:"confirm"|"capture"|"cancel", paymentIntentId}`.
- `POST /api/payments/connect` `{action:"onboard", courierId, email}`
  returns the hosted `onboardingUrl`; `{action:"status", courierId}`
  (or GET) returns charges/payouts readiness.
- `POST /api/payments/refund` `{paymentIntentId|jobId, amountCents?}`.
- `GET /api/payments/payouts?courierId=` balance + recent payouts;
  `POST` `{courierId, amountCents}` manual payout.
- `POST /api/webhooks/stripe` signed events only; bad signature = 400,
  replayed event id = `{duplicate:true}`.

All amounts are integer cents, server calculated. Idempotency keys are
sent on every Stripe write. Secrets live only in Vercel env vars.

## Live approval gate (do not skip)

Live payments stay blocked in code: a live secret key is refused unless
`HANDOFF_ALLOW_LIVE_PAYMENTS=true`. Before Travis flips that:

- [ ] Test mode flow verified end to end (authorize, capture, refund,
      Connect onboarding, payout, webhook 200s).
- [ ] Real auth + database (Supabase schema applied) replacing demo store.
- [ ] Business details, tax, insurance, licensing, privacy/terms ready.
- [ ] Stripe live account activated for HandOff, Connect live enabled,
      Apple Pay domain verified if using wallets on a custom domain.
- [ ] Live keys + live webhook secret entered in Vercel by Travis,
      `HANDOFF_ALLOW_LIVE_PAYMENTS=true`, redeploy, one small real
      transaction tested and refunded.

## PayPal — separate payment option alongside Stripe

Customers can choose PayPal instead of Stripe card/Apple Pay/Google Pay/Link
at booking. Same server-calculated split (driver majority, HandOff flat fee,
tip 100% driver), same authorize-at-booking, capture-after-verified-delivery
flow via PayPal Orders API v2 (`intent: AUTHORIZE`). PayPal settles to
HandOff's PayPal account; driver payout stays Stripe Connect/manual until
PayPal Payouts is enabled. Demo mode with no credentials: no charge.

Travis taps (personal accounts only, HandOff separate from LeapX):
1. Sign in at paypal.com with Travis personal account; create/upgrade a
   PayPal Business account for HandOff only if needed. Never LeapX.
2. developer.paypal.com → Apps & Credentials → Sandbox → create app
   "HandOff", copy sandbox Client ID + Secret.
3. Vercel → lxusa/handoff → Environment Variables (all environments):
   `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_ENV=sandbox`.
   Never in chat/code/git, never in LeapX/Commonplan projects.
4. PayPal developer dashboard → Webhooks → add
   `https://handoff-dusky-nu.vercel.app/api/payments?action=paypal`
   (events: PAYMENT.CAPTURE.COMPLETED, PAYMENT.CAPTURE.REFUNDED,
   CHECKOUT.ORDER.APPROVED), copy Webhook ID into `PAYPAL_WEBHOOK_ID`.
5. Redeploy, book with PayPal selected, pay with a PayPal sandbox buyer,
   verify authorize → capture → refund. Live only after the live gate:
   `PAYPAL_ENV=live` + live credentials + `HANDOFF_ALLOW_LIVE_PAYMENTS=true`
   on Travis approval. Live is refused in code without that flag.

API: `POST /api/payments?action=paypal` `{action:"create", jobId|miles+tipCents}`,
`{action:"authorize", orderId}`, `{action:"capture", authorizationId}`,
`{action:"refund", captureId, amountCents?}`, `{action:"webhook", event}`,
GET/`{action:"status"}`. Legacy `/api/payments/paypal` rewrites here.
Still 8 Serverless Functions total.
