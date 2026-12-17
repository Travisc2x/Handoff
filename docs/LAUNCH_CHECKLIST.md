# HandOff Launch Checklist

HandOff is a private demo today: simulated booking and payments, demo sign
in, no real couriers dispatched. Nothing below is done until it is checked
off with evidence (a working test, a screenshot, or a provider dashboard
state), not on a claim alone.

HandOff is separate from LeapX. Do not reuse LeapX accounts, keys, domains,
data, or branding for any item here.

Items marked **Travis tap** need Travis personally: creating accounts,
entering credentials, approving terms, or making a business/legal call. Keys
and secrets go straight into `.env.local` and the Vercel project settings,
never into chat, email, or this repository.

## 1. Accounts and credentials (Travis taps)

- [ ] **Travis tap: Google OAuth credentials.** Create a Google Cloud project
      for HandOff, configure the OAuth consent screen (app name HandOff,
      support email, privacy/terms URLs once they exist), and create a Web
      application OAuth client.
- [ ] **Travis tap: Google redirect URI.** Add the exact callback as an
      authorized redirect URI, for production and for local/preview as
      needed, e.g. `https://<domain>/api/auth/google-callback` and
      `http://localhost:3000/api/auth/google-callback`. Set
      `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI`
      in Vercel and `.env.local`. The redirect URI must match the console
      character for character.
- [ ] **Travis tap: Supabase project.** Create a dedicated HandOff Supabase
      project (not a LeapX project). Set `SUPABASE_URL`,
      `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` in Vercel and
      `.env.local`.
- [ ] **Travis tap: Stripe test keys.** Create/confirm the HandOff Stripe
      account and put **test mode** keys in Vercel and `.env.local`:
      `STRIPE_SECRET_KEY` (`sk_test_...`) and `STRIPE_WEBHOOK_SECRET` for
      the webhook endpoint. Live keys only at final launch sign off.
- [ ] **Travis tap: Stripe Connect.** Enable Connect, choose the account type
      for courier payouts, complete platform profile and identity
      verification, and confirm payout timing, fees, and tax reporting
      (1099) handling before any courier is paid.
- [ ] **Travis tap: SMS provider.** Open the SMS account (e.g. Twilio), buy a
      sending number, complete any required sender registration (A2P 10DLC
      for US numbers), and set `SMS_PROVIDER`, `SMS_API_KEY`,
      `SMS_API_SECRET`, and `SMS_FROM_NUMBER`.
- [ ] **Travis tap: maps/routing key.** Create the maps/routing provider
      account, restrict the key to the HandOff domains/IPs and only the APIs
      used (geocoding, distance/routing), set billing alerts, and set
      `GOOGLE_MAPS_API_KEY`, `ROUTING_PROVIDER`, and `ROUTING_API_KEY`.
- [ ] **Travis tap: domain.** Register/confirm the HandOff domain, attach it
      to the Vercel project `handoff-dusky-nu`, verify DNS and HTTPS, and
      update the Google redirect URI and Stripe webhook URL to the real
      domain.

## 2. Data and security

- [ ] **Run the Supabase schema** in the HandOff project (tables for users,
      jobs, tracking events, reviews, waitlist) and confirm the API works
      against it end to end in test mode.
- [ ] **RLS review.** Row level security enabled on every table, policies
      reviewed per role (customer, courier, admin): users see only their own
      jobs, couriers see only jobs they can accept or are assigned, PINs and
      photo URLs are never readable by other users. Test with real anon and
      authenticated keys, not just the service role key.
- [ ] **Real auth replacing demo.** Demo sign in removed or hard disabled in
      production; Google OAuth is the sign in path; sessions are server side
      and expire; role assignment (customer/courier/admin) happens server
      side only, with no self assigned admin or courier role.
- [ ] Secrets audit: no real key in the repository, `.env*` gitignored except
      `.env.example`, server only secrets never sent to the browser, keys
      rotated if any were ever shared.
- [ ] Photo proof rules: where pickup/drop off photos are stored, who can
      view them, retention period, and deletion on request.
- [ ] Location privacy: courier GPS collected only during an active job,
      customer addresses shown to a courier only as needed for the job, and
      tracking links expire after completion.

## 3. Payments

Code side is connected (Checkout card/Apple Pay/Google Pay/Link,
authorize then capture, Connect Express payouts, refunds, signed
webhooks; see `docs/PAYMENTS.md`). Remaining is Travis taps + testing:

- [ ] Travis taps in `docs/PAYMENTS.md`: HandOff Stripe account, enable
      Connect + payment methods, test keys and webhook secret into Vercel.
- [ ] Full checkout tested in Stripe test mode: quote, checkout, webhook
      confirmation, job marked paid, refund path, and dispute path.
- [ ] Courier payout tested through Connect in test mode, including the
      exact pricing tiers (courier pay + HandOff fee = total, tips 100% to
      the courier).
- [ ] Failed payment, cancelled job, and no show rules defined and tested
      (who is charged, who is refunded, what the courier earns).
- [ ] Live mode switch is a separate, explicit approval: live keys, live
      webhook secret, Connect live onboarding, and
      `HANDOFF_ALLOW_LIVE_PAYMENTS=true` (code refuses live keys without
      it), after sections 1, 2, 4, and 5 are complete.

## 4. Courier operations and compliance

- [ ] **Courier insurance** confirmed for the service model (goods in
      transit, liability, auto/non owned auto as applicable) with coverage
      limits and claims process documented.
- [ ] **Background checks** and identity verification process chosen and run
      for every courier before their first job, with recheck cadence.
- [ ] **Licensing review per city/state** before launching there: courier/
      delivery licensing, business licenses, sales tax treatment of delivery
      fees, and worker classification (contractor vs employee) reviewed with
      counsel.
- [ ] Courier agreement, pay terms, deactivation policy, and support/escalation
      path written and approved.
- [ ] Prohibited items list (what HandOff will not carry) published and
      enforced in booking.

## 5. Stores and partnerships

- [ ] **Store eligibility** confirmed store by store before any pickup or
      return flow names a retailer: does the store allow third party pickup,
      what ID/receipt/order proof is required, return windows and conditions,
      and who bears loss if a return is refused.
- [ ] No retail partnership is claimed publicly until that store has agreed
      in writing. Demo copy stays labeled demo.

## 6. Legal and public pages

- [ ] **Privacy policy** published at a stable URL (also linked in the Google
      consent screen): data collected, location and photo handling, SMS,
      retention, deletion, and contact.
- [ ] **Terms of service** published: pricing, cancellation/refunds, liability
      limits, prohibited items, dispute process, and city availability.
- [ ] SMS consent language in booking, with STOP/HELP handling tested.
- [ ] Accessibility and mobile check of the booking flow on real devices.

## 7. Launch sequence

- [ ] `node tests/run.js` passes.
- [ ] Preview deployment on Vercel project `handoff-dusky-nu` from
      `Travisc2x/Handoff` verified: page, quote, job flow, PIN/photo steps,
      tracking, reviews, waitlist, Google sign in, Stripe test checkout.
- [ ] Demo labeling removed only for flows that are actually live; anything
      still simulated stays labeled.
- [ ] First city launch criteria met for that city only (couriers vetted and
      insured, licensing cleared, store eligibility confirmed), waitlist
      cities stay waitlist.
- [ ] Support inbox/phone staffed, incident path defined (lost item, failed
      handoff, payment dispute).
- [ ] **Travis final approval** to deploy production and, separately, to
      switch Stripe to live mode.

- [ ] Courier profile photos are real, consented headshots in private
      storage; public profile shows first name + last initial, car
      make/model/color, and partial plate only. Full plate and phone are
      never public. ID, insurance, and background badges show only after
      the real checks pass, with recheck cadence.
