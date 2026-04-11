# RaiseTell Trial Pipeline Dashboard
> Deploy guide — Netlify + Supabase + HubSpot

---

## Files in this repo

| File | Purpose |
|------|---------|
| `index.html` | The full dashboard app (React, single file) |
| `netlify.toml` | Netlify build + redirect + security header config |
| `schema.sql` | Supabase database schema, RLS policies, seed data |
| `README.md` | This file |

---

## Step 1 — Supabase Setup

1. Go to [supabase.com](https://supabase.com) → New Project
2. Name it `raisetell-pipeline`
3. Once provisioned, go to **SQL Editor → New Query**
4. Paste the entire contents of `schema.sql` and click **Run**
5. Go to **Project Settings → API** and copy:
   - **Project URL** → `https://xxxx.supabase.co`
   - **anon public key** → `eyJ...`

---

## Step 2 — HubSpot Private App Token

1. In HubSpot: **Settings → Integrations → Private Apps → Create a private app**
2. Give it a name like `RaiseTell Dashboard`
3. Scopes needed:
   - `crm.objects.contacts.read`
   - `crm.objects.contacts.write`
   - `crm.objects.deals.read`
   - `crm.objects.deals.write`
   - `automation.sequences.read`
   - `automation.sequences.write`
   - `timeline` (for activity logging)
4. Copy the token (`pat-na1-...`)
5. Note your **Portal ID** (top-right of any HubSpot page, or Settings → Account Info)

---

## Step 3 — Deploy to Netlify

### Option A — Netlify Drop (fastest, no Git required)
1. Go to [app.netlify.com/drop](https://app.netlify.com/drop)
2. Drag the entire folder (`index.html` + `netlify.toml`) onto the page
3. Done — you'll get a live URL in seconds

### Option B — GitHub + Auto-Deploy (recommended)
1. Push this folder to a new GitHub repo
2. Go to [app.netlify.com](https://app.netlify.com) → **Add new site → Import from Git**
3. Connect your GitHub repo
4. Build settings are auto-detected from `netlify.toml` (no build command needed)
5. Click **Deploy site**

---

## Step 4 — Set Environment Variables in Netlify

In Netlify: **Site Settings → Environment Variables → Add variable**

| Key | Value |
|-----|-------|
| `SUPABASE_URL` | `https://xxxx.supabase.co` |
| `SUPABASE_ANON_KEY` | `eyJ...` |
| `HS_PORTAL_ID` | `12345678` |
| `HS_PRIVATE_APP_TOKEN` | `pat-na1-...` |

After adding, go to **Deploys → Trigger deploy** to rebuild with the new vars.

---

## Step 5 — Connect Live Data in index.html

Once env vars are set, update `index.html` to wire up Supabase:

1. Add the Supabase JS client near the top of `<head>`:
```html
<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js"></script>
```

2. Replace the two config constants:
```js
// Replace these:
const SUPABASE_URL = "YOUR_SUPABASE_URL";
const SUPABASE_ANON_KEY = "YOUR_SUPABASE_ANON_KEY";

// With (after injecting via Netlify build plugin or edge function):
const SUPABASE_URL = window.__ENV__.SUPABASE_URL;
const SUPABASE_ANON_KEY = window.__ENV__.SUPABASE_ANON_KEY;
```

3. Replace the `SEED_PROSPECTS` array with a Supabase fetch:
```js
const { data: prospects } = await supabase
  .from('prospects')
  .select('*, notes(*), activity_log(*)')
  .eq('archived', false)
  .order('stage_date', { ascending: false });
```

---

## Supabase Tables Reference

| Table | Purpose |
|-------|---------|
| `prospects` | One row per org in the pipeline |
| `notes` | Notes attached to a prospect |
| `activity_log` | All events (stage changes, emails, HubSpot syncs) |
| `email_templates` | Stored templates with variable support |
| `pipeline_stages` | Stage labels and colors (editable from Settings tab) |
| `settings` | App-wide config (HubSpot token stored here optionally) |

### Useful views (pre-built in schema.sql)
- `pipeline_summary` — count per stage
- `active_trials` — stage-9 prospects with days remaining
- `conversion_by_rep` — win rate per rep

---

## HubSpot API Endpoints Used

| Action | Endpoint |
|--------|----------|
| Pull contacts | `GET /crm/v3/objects/contacts` |
| Push stage change | `PATCH /crm/v3/objects/deals/{id}` |
| Enroll in sequence | `POST /automation/v4/sequences/{id}/enrollments` |
| Log activity | `POST /crm/v3/timeline/events` |

All calls require the `Authorization: Bearer {HS_PRIVATE_APP_TOKEN}` header.

---

## Team Access

The app is currently open (no login wall). For 3-person internal use, the simplest protection is **Netlify Password Protection**:

1. **Site Settings → Access control → Site protection**
2. Enable **Password protection**
3. Set one shared password for the team

For full per-user auth, integrate Supabase Auth with the Google OAuth provider — ask for that upgrade when ready.

---

*RaiseTell Trial Pipeline Dashboard — Internal Use Only*
