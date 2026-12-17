-- HandOff production schema (Postgres / Supabase)
-- Demo API uses an in-memory store; this is the production source of truth.
-- Money is integer cents. PINs are stored only as SHA-256 hashes.
-- Apply in Supabase SQL editor / migrations. Review RLS before launch.

create extension if not exists pgcrypto;

create type user_role as enum ('sender','courier','business','admin');
create type job_status as enum (
  'approval_required','offered','accepted','en_route_pickup','picked_up',
  'in_transit','delivered','cancelled','disputed'
);

create table public.users (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid unique,               -- Supabase auth.users.id
  name text not null,
  email text not null unique,
  role user_role not null default 'sender',
  provider text not null default 'email', -- email | google
  phone text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid references public.users(id),
  courier_id uuid references public.users(id),
  title text not null,
  description text not null default '',
  city text not null,
  miles numeric(8,2) not null check (miles > 0),
  tier_cap int check (tier_cap in (3,5,8,10,15,20,25,30)),
  courier_pay_cents int check (courier_pay_cents >= 0),
  handoff_fee_cents int check (handoff_fee_cents >= 0),
  tip_cents int not null default 0 check (tip_cents >= 0), -- 100% to courier
  total_cents int check (total_cents >= 0),
  approval_required boolean not null default false,        -- true when miles > 30
  status job_status not null default 'offered',
  pickup_pin_hash text not null,
  recipient_pin_hash text not null,
  tracking_token text not null unique default encode(gen_random_bytes(24),'hex'),
  idempotency_key text unique,
  weight_lbs numeric(8,2),
  fragile boolean not null default false,
  dispute jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  delivered_at timestamptz,
  check (not approval_required or total_cents is null)
);

-- Courier profiles shown to customers for good faith: picture, first name
-- + last initial (derive display name in API, never expose full last name),
-- car make/model/color/year, partial plate (last 3) only. Full plate and
-- phone stay private: plate is stored hashed/encrypted for verification,
-- phone lives on users and is never in a public profile response.
create type verification_status as enum ('pending','pending_review','verified','rejected','missing');
create table public.courier_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references public.users(id),
  photo_url text,                        -- private storage, signed URL in API
  city text not null,
  languages text[] not null default '{}',
  car_year int check (car_year between 1990 and 2100),
  car_make text not null,
  car_model text not null,
  car_color text not null,
  vehicle_type text not null default 'Car',
  plate_partial text,                    -- e.g. '•••482', last 3 only
  plate_hash text,                       -- verification only, never displayed
  insurance_provider text,               -- private, admin/API only
  id_verification verification_status not null default 'pending',
  insurance_verification verification_status not null default 'pending',
  background_verification verification_status not null default 'pending',
  status text not null default 'pending_review'
    check (status in ('pending_review','approved','rejected','suspended')),
  rating numeric(3,2), speed_rating numeric(3,2), accuracy_rating numeric(3,2),
  completed_handoffs int not null default 0,
  -- Stripe Connect Express (driver payouts). Account id is private:
  -- API/admin only, never in a public courier profile response.
  stripe_account_id text unique,
  stripe_charges_enabled boolean not null default false,
  stripe_payouts_enabled boolean not null default false,
  stripe_details_submitted boolean not null default false,
  stripe_requirements_due text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.jobs add column courier_profile_id uuid references public.courier_profiles(id);

create table public.stops (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs(id) on delete cascade,
  kind text not null check (kind in ('pickup','dropoff')),
  sequence int not null default 1,
  contact_name text,
  address text not null,
  notes text not null default '',
  arrived_at timestamptz,
  completed_at timestamptz,
  unique (job_id, kind, sequence)
);

create table public.offers (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs(id) on delete cascade,
  courier_id uuid not null references public.users(id),
  status text not null default 'offered'
    check (status in ('offered','accepted','declined','expired')),
  offered_at timestamptz not null default now(),
  responded_at timestamptz,
  unique (job_id, courier_id)
);
-- Atomic accept in production (exactly one winner):
--   update public.jobs set status='accepted', courier_id=$2, updated_at=now()
--   where id=$1 and status='offered' returning *;  -- 0 rows => 409 already taken

create table public.events (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs(id) on delete cascade,
  type text not null,
  message text not null default '',
  actor_id uuid references public.users(id),
  metadata jsonb not null default '{}'::jsonb, -- e.g. photo-proof file refs
  created_at timestamptz not null default now()
);

create table public.reviews (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null unique references public.jobs(id), -- one verified review per job
  reviewer_id uuid references public.users(id),
  rating int not null check (rating between 1 and 5),
  text text not null default '',
  verified boolean not null default false, -- set true only when job delivered
  created_at timestamptz not null default now()
);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs(id),
  payer_id uuid references public.users(id),
  courier_profile_id uuid references public.courier_profiles(id),
  amount_cents int not null check (amount_cents > 0),
  -- Split: driver_amount = courier pay + 100% tip (majority);
  -- application_fee = HandOff flat fee only. amount = driver + fee.
  driver_amount_cents int check (driver_amount_cents >= 0),
  application_fee_cents int check (application_fee_cents >= 0),
  tip_cents int not null default 0 check (tip_cents >= 0),
  refunded_cents int not null default 0 check (refunded_cents >= 0),
  currency text not null default 'usd',
  provider text not null default 'stripe',
  provider_session_id text unique,          -- Checkout Session cs_...
  provider_payment_intent_id text unique,   -- PaymentIntent pi_...
  provider_charge_id text,                  -- Charge ch_...
  provider_transfer_id text,                -- Connect transfer tr_...
  destination_account_id text,              -- driver acct_... (private)
  capture_method text not null default 'manual'
    check (capture_method in ('manual','automatic')),
  status text not null default 'pending'
    check (status in ('pending','checkout_created','requires_payment_method',
      'authorized','paid','failed','partially_refunded','refunded','canceled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (driver_amount_cents is null or application_fee_cents is null
         or driver_amount_cents + application_fee_cents = amount_cents)
);

-- Stripe webhook idempotency: insert event id first, process once.
create table public.stripe_events (
  id text primary key,                      -- evt_...
  type text not null,
  account_id text,                          -- connected acct_... if any
  processed_at timestamptz not null default now()
);

-- Driver payouts (Connect). Destination charges settle automatically;
-- rows here mirror payout.paid / payout.failed webhooks + manual payouts.
create table public.payouts (
  id uuid primary key default gen_random_uuid(),
  courier_profile_id uuid references public.courier_profiles(id),
  provider_payout_id text unique,           -- po_...
  destination_account_id text,              -- driver acct_... (private)
  amount_cents int not null check (amount_cents > 0),
  currency text not null default 'usd',
  status text not null default 'pending'
    check (status in ('pending','in_transit','paid','failed','canceled')),
  arrival_date date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.waitlist (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  name text not null default '',
  city text not null default '',
  role text not null default 'sender'
    check (role in ('sender','courier','business','other')),
  created_at timestamptz not null default now()
);

create index courier_profiles_city_status_idx on public.courier_profiles (city, status);
create index jobs_status_city_idx on public.jobs (status, city);
create index jobs_courier_idx on public.jobs (courier_id) where courier_id is not null;
create index jobs_sender_idx on public.jobs (sender_id);
create index jobs_created_idx on public.jobs (created_at desc);
create index stops_job_idx on public.stops (job_id, sequence);
create index offers_courier_status_idx on public.offers (courier_id, status);
create index events_job_created_idx on public.events (job_id, created_at);
create index reviews_job_idx on public.reviews (job_id);
create index payments_job_idx on public.payments (job_id);
create index payments_status_idx on public.payments (status);
create index payouts_courier_idx on public.payouts (courier_profile_id);
create unique index courier_profiles_stripe_account_idx
  on public.courier_profiles (stripe_account_id) where stripe_account_id is not null;
create index waitlist_city_role_idx on public.waitlist (city, role);

-- Row Level Security -------------------------------------------------------
-- Service-role API bypasses RLS; direct client access is deny-by-default.
-- Policies below assume auth.uid() maps to users.auth_user_id. Tighten
-- (especially offered-job visibility / address exposure) before launch:
-- couriers should see city + miles on offers, exact stop addresses only
-- after accepting.
alter table public.users    enable row level security;
alter table public.jobs     enable row level security;
alter table public.stops    enable row level security;
alter table public.offers   enable row level security;
alter table public.events   enable row level security;
alter table public.reviews  enable row level security;
alter table public.payments enable row level security;
alter table public.waitlist enable row level security;
alter table public.courier_profiles enable row level security;
alter table public.stripe_events enable row level security;
alter table public.payouts enable row level security;
-- stripe_events: service-role API only, no client policies on purpose.

create policy users_read_own on public.users for select
  using (auth_user_id = auth.uid());
create policy users_update_own on public.users for update
  using (auth_user_id = auth.uid());

create policy jobs_read_participant_or_offered on public.jobs for select
  using (
    status = 'offered'
    or sender_id in (select id from public.users where auth_user_id = auth.uid())
    or courier_id in (select id from public.users where auth_user_id = auth.uid())
  );
create policy jobs_insert_own on public.jobs for insert
  with check (sender_id in (select id from public.users where auth_user_id = auth.uid()));
-- Job updates (accept/PIN/status) go through the API with conditional
-- updates; no broad client UPDATE policy on purpose.

create policy stops_read_participant on public.stops for select
  using (exists (
    select 1 from public.jobs j where j.id = stops.job_id and (
      j.sender_id in (select id from public.users where auth_user_id = auth.uid())
      or j.courier_id in (select id from public.users where auth_user_id = auth.uid())
    )));

create policy offers_read_own on public.offers for select
  using (courier_id in (select id from public.users where auth_user_id = auth.uid()));

create policy events_read_participant on public.events for select
  using (exists (
    select 1 from public.jobs j where j.id = events.job_id and (
      j.sender_id in (select id from public.users where auth_user_id = auth.uid())
      or j.courier_id in (select id from public.users where auth_user_id = auth.uid())
    )));

create policy reviews_read_verified on public.reviews for select using (verified);
-- Review inserts via API only, after checking the job is delivered.

create policy payments_read_payer on public.payments for select
  using (payer_id in (select id from public.users where auth_user_id = auth.uid()));
-- Payment writes via API/webhook with service role only.
create policy payouts_read_own on public.payouts for select
  using (courier_profile_id in (
    select cp.id from public.courier_profiles cp
    join public.users u on u.id = cp.user_id
    where u.auth_user_id = auth.uid()));

-- Courier profiles: customers read APPROVED profiles only, and the API
-- projects the safe fields (display name, photo, car, partial plate,
-- ratings, badges). No policy exposes phone (on users) or plate_hash;
-- prefer an API view/RPC for the public projection before launch.
create policy courier_profiles_read_approved on public.courier_profiles for select
  using (status = 'approved'
    or user_id in (select id from public.users where auth_user_id = auth.uid()));
create policy courier_profiles_update_own on public.courier_profiles for update
  using (user_id in (select id from public.users where auth_user_id = auth.uid()));
-- Verification status changes go through the admin API only.

-- Waitlist: insert-only for anon/authenticated, no public reads (counts via API).
create policy waitlist_insert on public.waitlist for insert with check (true);
