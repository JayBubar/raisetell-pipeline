-- ============================================================
--  RaiseTell Trial Pipeline — Supabase Schema
--  Run this in: Supabase Dashboard → SQL Editor → New Query
-- ============================================================

-- ── Extensions ──────────────────────────────────────────────
create extension if not exists "uuid-ossp";


-- ── PROSPECTS ───────────────────────────────────────────────
create table if not exists prospects (
  id            uuid primary key default uuid_generate_v4(),

  -- Core identity
  org           text not null,
  contact       text not null,
  email         text,

  -- Pipeline state
  stage         integer not null default 1 check (stage between 1 and 11),
  segment       text    not null check (segment in ('declining','stable','growing')),
  rep           text    not null check (rep in ('Joel','Robert','KC')),

  -- Dates
  added_date    date    not null default current_date,
  stage_date    date    not null default current_date,
  trial_start   date,
  trial_end     date,

  -- HubSpot link
  hs_contact_id text,
  hs_deal_id    text,

  -- Soft delete
  archived      boolean not null default false,

  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

comment on table prospects is
  'One row per prospect/organization in the RaiseTell trial pipeline.';


-- ── NOTES ───────────────────────────────────────────────────
create table if not exists notes (
  id            uuid primary key default uuid_generate_v4(),
  prospect_id   uuid not null references prospects(id) on delete cascade,
  body          text not null,
  author        text,
  created_at    timestamptz not null default now()
);


-- ── ACTIVITY LOG ────────────────────────────────────────────
do $$ begin
  create type activity_type as enum (
    'added', 'stage', 'email', 'note', 'hs_sequence', 'hs_sync', 'trial'
  );
exception
  when duplicate_object then null;
end $$;

create table if not exists activity_log (
  id            uuid primary key default uuid_generate_v4(),
  prospect_id   uuid not null references prospects(id) on delete cascade,
  type          activity_type not null default 'note',
  text          text not null,
  meta          jsonb,             -- e.g. { "template_id": "t1", "subject": "..." }
  author        text,
  created_at    timestamptz not null default now()
);

comment on column activity_log.meta is
  'Flexible JSON payload — stores template ID, email subject, HS sequence ID, etc.';


-- ── EMAIL TEMPLATES ─────────────────────────────────────────
create table if not exists email_templates (
  id            uuid primary key default uuid_generate_v4(),
  name          text not null,
  segment       text not null default 'all'
                  check (segment in ('all','declining','stable','growing')),
  subject       text not null,
  body          text not null,
  sort_order    integer not null default 0,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);


-- ── PIPELINE STAGES (customizable labels) ───────────────────
create table if not exists pipeline_stages (
  id            integer primary key,   -- 1–11, matches app STAGES array
  label         text not null,
  color         text not null default '#8ba1b3',
  sort_order    integer not null default 0
);

insert into pipeline_stages (id, label, color, sort_order) values
  (1,  'Prospect Identified',       '#8ba1b3', 1),
  (2,  'Outreach Active',           '#d4a843', 2),
  (3,  'Offer Extended',            '#1D9E75', 3),
  (4,  'Extract Call Scheduled',    '#2dd4b8', 4),
  (5,  'Extract Call Complete',     '#1a7a5e', 5),
  (6,  'Data Received',             '#0d5c42', 6),
  (7,  'Analysis Delivered',        '#d4a843', 7),
  (8,  'Follow-Up / Discovery',     '#e8604c', 8),
  (9,  'Trial Active',              '#1D9E75', 9),
  (10, 'Converted',                 '#0d5c42', 10),
  (11, 'Disqualified / Lost',       '#8ba1b3', 11)
on conflict (id) do nothing;


-- ── SETTINGS ────────────────────────────────────────────────
create table if not exists settings (
  key           text primary key,
  value         text,
  updated_at    timestamptz not null default now()
);

insert into settings (key, value) values
  ('hs_portal_id',    ''),
  ('hs_token',        ''),
  ('app_version',     '1.0.0')
on conflict (key) do nothing;


-- ============================================================
--  INDEXES
-- ============================================================

create index if not exists prospects_stage_idx      on prospects(stage);
create index if not exists prospects_rep_idx        on prospects(rep);
create index if not exists prospects_segment_idx    on prospects(segment);
create index if not exists prospects_archived_idx   on prospects(archived);
create index if not exists activity_log_prospect_idx on activity_log(prospect_id);
create index if not exists notes_prospect_idx       on notes(prospect_id);


-- ============================================================
--  AUTO-UPDATE updated_at TRIGGER
-- ============================================================

create or replace function set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create or replace trigger prospects_updated_at
  before update on prospects
  for each row execute function set_updated_at();

create or replace trigger email_templates_updated_at
  before update on email_templates
  for each row execute function set_updated_at();


-- ============================================================
--  ROW LEVEL SECURITY
--  Locked down to authenticated users only.
--  For a 3-person team sharing one login, you can also
--  disable RLS and rely on the anon key being kept private.
-- ============================================================

alter table prospects        enable row level security;
alter table notes            enable row level security;
alter table activity_log     enable row level security;
alter table email_templates  enable row level security;
alter table pipeline_stages  enable row level security;
alter table settings         enable row level security;

-- Allow all operations for authenticated users
create policy "Authenticated full access — prospects"
  on prospects for all
  to authenticated
  using (true) with check (true);

create policy "Authenticated full access — notes"
  on notes for all
  to authenticated
  using (true) with check (true);

create policy "Authenticated full access — activity_log"
  on activity_log for all
  to authenticated
  using (true) with check (true);

create policy "Authenticated full access — email_templates"
  on email_templates for all
  to authenticated
  using (true) with check (true);

create policy "Authenticated full access — pipeline_stages"
  on pipeline_stages for all
  to authenticated
  using (true) with check (true);

create policy "Authenticated full access — settings"
  on settings for all
  to authenticated
  using (true) with check (true);

-- Public read for pipeline stages (so the app can load them
-- without a logged-in session if you choose open access)
create policy "Public read — pipeline_stages"
  on pipeline_stages for select
  to anon
  using (true);


-- ============================================================
--  SEED — DEFAULT EMAIL TEMPLATES
-- ============================================================

insert into email_templates (name, segment, subject, body, sort_order) values

('Initial Outreach — Declining', 'declining',
 '{{org_name}}: your donors may be quietly leaving',
 $body$Hi {{first_name}},

I noticed {{org_name}} is navigating some headwinds in donor retention. The challenge is real — and most development teams don't see it clearly until it's already cost them.

RaiseTell works exclusively from your existing Raiser's Edge NXT data to surface exactly which donors are at risk, who's primed to upgrade, and where your recapture opportunities are hiding.

No IT. No data exports. No canned demo.

Instead, I'd like to offer a 20-minute call with one of our subject matter experts. We'll walk you through how to securely extract a blinded version of your giving history — and produce a custom analysis of what your data is actually telling you. You review it on your own terms.

Would this week or next work for a short call?

{{rep_name}}
RaiseTell$body$,
 1),

('Initial Outreach — Stable', 'stable',
 '{{org_name}}: you''re steady — here''s how to grow',
 $body$Hi {{first_name}},

Stable is good. But with a platform like Raiser's Edge NXT, there are almost always upgrade opportunities, recapture wins, and new major gift prospects sitting dormant in your own data — they just haven't been identified yet.

RaiseTell surfaces all of it. 160+ pre-built analytics. No IT, no enrichment, no outside data. Just what your donors are already telling you.

I'd love to show you what your data looks like through RaiseTell's lens. We offer a custom analysis of your own blinded giving history — a real deliverable, not a slide deck.

20 minutes with one of our SMEs. We'll walk you through it.

Interested?

{{rep_name}}
RaiseTell$body$,
 2),

('Initial Outreach — Growing', 'growing',
 '{{org_name}}: let''s make sure this growth sticks',
 $body$Hi {{first_name}},

Growth in fundraising is hard-won — and keeping it is harder. The organizations that sustain momentum are the ones who know exactly which donors to call, when, and why.

RaiseTell gives your team daily, prioritized guidance sourced entirely from your Raiser's Edge NXT data. No guesswork. No spreadsheets. 48-hour activation.

I'd like to offer a custom analysis of your own blinded giving history — it's the best way to see what RaiseTell would actually show your team. No demo. No slide deck.

Just a 20-minute call to walk you through the extract, and we deliver the analysis back to you.

Worth 20 minutes?

{{rep_name}}
RaiseTell$body$,
 3),

('Offer Follow-Up', 'all',
 'Following up — custom analysis for {{org_name}}',
 $body$Hi {{first_name}},

Wanted to circle back on the offer to run a custom analysis of {{org_name}}'s donor giving history.

The process is simple:
• 20-minute call with one of our subject matter experts
• You extract a blinded version of your giving data (amounts, dates, anonymous ID — no names)
• We return a full custom analysis of what your data is telling you

You review it on your own terms. No commitment, no pressure.

Does this week work for a quick call?

{{rep_name}}
RaiseTell$body$,
 4),

('Analysis Delivery', 'all',
 'Your custom RaiseTell analysis is ready, {{first_name}}',
 $body$Hi {{first_name}},

Your custom analysis is attached. I'd love to walk you through the key findings — typically 30 minutes is enough to go deep on what matters most for {{org_name}} right now.

Would you have time this week or next?

{{rep_name}}
RaiseTell

P.S. I have a limited number of free trial slots that let you see these analytics live with your own data — happy to grab one for you if timing works.$body$,
 5)

on conflict do nothing;


-- ============================================================
--  HANDY VIEWS
-- ============================================================

-- Pipeline summary by stage
create or replace view pipeline_summary as
select
  ps.id          as stage_id,
  ps.label       as stage_label,
  ps.color,
  count(p.id)    as prospect_count
from pipeline_stages ps
left join prospects p
  on p.stage = ps.id and p.archived = false
group by ps.id, ps.label, ps.color, ps.sort_order
order by ps.sort_order;

-- Active trials with days remaining
create or replace view active_trials as
select
  p.id,
  p.org,
  p.contact,
  p.email,
  p.rep,
  p.segment,
  p.trial_start,
  p.trial_end,
  (p.trial_end - current_date) as days_remaining
from prospects p
where p.stage = 9
  and p.archived = false
order by p.trial_end asc nulls last;

-- Conversion rate by rep
create or replace view conversion_by_rep as
select
  rep,
  count(*) filter (where stage between 1 and 10)   as total,
  count(*) filter (where stage = 10)               as converted,
  count(*) filter (where stage = 11)               as lost,
  round(
    100.0 * count(*) filter (where stage = 10)
    / nullif(count(*) filter (where stage between 1 and 10), 0),
    1
  ) as conversion_rate_pct
from prospects
where archived = false
group by rep
order by rep;


-- ============================================================
--  DONE
--  Next steps:
--  1. Copy your Supabase Project URL + anon key into the
--     Settings tab of the dashboard (or Netlify env vars).
--  2. In index.html, replace the SUPABASE_URL / SUPABASE_ANON_KEY
--     constants with window.SUPABASE_URL etc., then inject
--     them via a Netlify edge function or build plugin.
--  3. Install the Supabase JS client:
--       <script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js"></script>
--     and replace the in-memory SEED_PROSPECTS array with
--     live Supabase queries.
-- ============================================================


-- ============================================================
--  PLAYBOOK COLUMNS — add to pipeline_stages table
--  Run this in Supabase SQL Editor if you already ran
--  the original schema.sql
-- ============================================================

alter table pipeline_stages
  add column if not exists countdown_days  integer not null default 0,
  add column if not exists task_title      text    not null default '',
  add column if not exists task_type       text    not null default 'CALL',
  add column if not exists template_id     text,
  add column if not exists resource_label  text    not null default '',
  add column if not exists resource_url    text    not null default '';

-- Seed default playbooks
update pipeline_stages set countdown_days=2,  task_title='Send initial outreach to {{org_name}}',    task_type='EMAIL', template_id='t1' where id=1;
update pipeline_stages set countdown_days=5,  task_title='Follow up with {{org_name}} — no response', task_type='EMAIL', template_id='t4' where id=2;
update pipeline_stages set countdown_days=4,  task_title='Follow up on offer — {{org_name}}',         task_type='CALL',  template_id='t4' where id=3;
update pipeline_stages set countdown_days=1,  task_title='Confirm extract call with {{org_name}}',    task_type='CALL',  resource_label='Extract Call Prep' where id=4;
update pipeline_stages set countdown_days=2,  task_title='Request data extract from {{org_name}}',    task_type='EMAIL', template_id='t4', resource_label='Data Extract Cheat Sheet' where id=5;
update pipeline_stages set countdown_days=3,  task_title='Deliver analysis to {{org_name}}',          task_type='EMAIL', template_id='t5' where id=6;
update pipeline_stages set countdown_days=4,  task_title='Follow up on analysis — {{org_name}}',      task_type='CALL',  template_id='t5' where id=7;
update pipeline_stages set countdown_days=5,  task_title='Push toward trial decision — {{org_name}}', task_type='CALL'  where id=8;
update pipeline_stages set countdown_days=7,  task_title='Trial check-in — {{org_name}}',             task_type='CALL',  template_id='t6', resource_label='Trial Tips Guide' where id=9;