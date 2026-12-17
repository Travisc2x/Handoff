# HandOff — Vercel-ready static site

Private demo website for HandOff, a location-based courier service that
launches city by city (not Kansas City only). Simulated booking and
payments only: no live charges, no real courier dispatch, no LeapX data,
and no retail partnership claims.

## Files

- `index.html` — the whole site in one file (HTML, CSS, JS inline).
  No external dependencies: no CDNs, fonts, map tiles, or scripts.
- `vercel.json` — clean URLs and basic security headers.

## Pricing (exact tiers)

Inclusive mile caps 3/5/8/10/15/20/25/30 mi.
Courier pay $6/$8/$11/$14/$19/$25/$31/$37.
HandOff fee $2.99/$2.99/$3.49/$3.99/$4.99/$5.99/$6.99/$7.99.
Total = courier pay + HandOff fee. Tips optional, 100% to the courier.
Example: 7.2 mi = $11.00 + $3.49 = $14.49 before tip.
Over 30 mi shows approval needed.

## Preview locally

Open `index.html` in a browser, or serve the folder:

```sh
python3 -m http.server 8792 --directory .
```

## Deploy to Vercel (when Travis approves)

Option A, Vercel CLI from this folder:

```sh
npx vercel          # preview deployment
npx vercel --prod   # production, only on explicit approval
```

Option B, Vercel dashboard: New Project, import the repository that
contains this folder, framework preset "Other", no build command,
output directory = this folder.

Before any public launch: real address validation and routing, real
SMS, Stripe Connect test keys and webhooks, authenticated role
assignment (no self-assigned admin), courier identity/insurance/
background checks, licensing review per city, photo retention rules,
and store-by-store third-party pickup/return eligibility.
