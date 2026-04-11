/**
 * RaiseTell — Daily Task Scheduler
 * Netlify scheduled function — runs every morning at 8am ET
 *
 * Schedule config is in netlify.toml:
 *   [functions."scheduler"]
 *   schedule = "0 13 * * *"   (8am ET = 13:00 UTC)
 *
 * What it does:
 * 1. Loads all active prospects from Supabase
 * 2. Loads all stage playbooks from pipeline_stages
 * 3. For each prospect where daysInStage >= countdown:
 *    - Checks if a task was already created today (via activity_log)
 *    - If not → creates a HubSpot task assigned to the prospect's rep
 *    - Logs the task creation to activity_log
 *
 * Env vars required:
 *   SUPABASE_URL, SUPABASE_KEY (service role key recommended for server-side)
 *   HS_PRIVATE_APP_TOKEN
 */

const HS = "https://api.hubapi.com";

const OWNER_MAP = {
  "Jay":  "42201307",
  "Joel": "37070753",
  "Kurt": "37167281",
};

exports.handler = async () => {
  const SUPA_URL  = process.env.SUPABASE_URL;
  const SUPA_KEY  = process.env.SUPABASE_KEY;
  const HS_TOKEN  = process.env.HS_PRIVATE_APP_TOKEN;

  if (!SUPA_URL || !SUPA_KEY || !HS_TOKEN) {
    console.error("[scheduler] Missing env vars");
    return { statusCode: 500, body: "Missing env vars" };
  }

  const supaHeaders = {
    "Content-Type": "application/json",
    "apikey": SUPA_KEY,
    "Authorization": `Bearer ${SUPA_KEY}`,
  };
  const hsHeaders = {
    "Content-Type": "application/json",
    "Authorization": `Bearer ${HS_TOKEN}`,
  };

  try {
    // 1. Load active prospects (stages 1–9)
    const prospRes = await fetch(
      `${SUPA_URL}/rest/v1/prospects?archived=eq.false&stage=lte.9&select=*`,
      { headers: supaHeaders }
    );
    const prospects = await prospRes.json();
    console.log(`[scheduler] Checking ${prospects.length} active prospects`);

    // 2. Load playbooks
    const pbRes = await fetch(
      `${SUPA_URL}/rest/v1/pipeline_stages?select=*`,
      { headers: supaHeaders }
    );
    const playbooks = await pbRes.json();
    const pbMap = {};
    playbooks.forEach(pb => { pbMap[pb.id] = pb; });

    const today = new Date().toISOString().split("T")[0];
    let tasksCreated = 0;

    for (const prospect of prospects) {
      const pb = pbMap[prospect.stage];
      if (!pb || !pb.countdown_days || pb.countdown_days === 0) continue;

      // Check days in stage
      const stageDate = new Date(prospect.stage_date);
      const daysInStage = Math.floor((Date.now() - stageDate.getTime()) / 86400000);
      if (daysInStage < pb.countdown_days) continue;

      // Check if task already created today
      const logRes = await fetch(
        `${SUPA_URL}/rest/v1/activity_log?prospect_id=eq.${prospect.id}&type=eq.hs&created_at=gte.${today}T00:00:00&select=id`,
        { headers: supaHeaders }
      );
      const existingLogs = await logRes.json();
      if (existingLogs.length > 0) {
        console.log(`[scheduler] Skipping ${prospect.org} — task already created today`);
        continue;
      }

      // Build task title
      const taskTitle = (pb.task_title || `Follow up with ${prospect.org}`)
        .replace("{{org_name}}", prospect.org)
        .replace("{{rep_name}}", prospect.rep || "");

      // Look up contact ID
      let contactId = null;
      if (prospect.email) {
        const searchRes = await fetch(`${HS}/crm/v3/objects/contacts/search`, {
          method: "POST", headers: hsHeaders,
          body: JSON.stringify({
            filterGroups: [{ filters: [{ propertyName: "email", operator: "EQ", value: prospect.email }] }],
            properties: ["email"],
          }),
        });
        const searchData = await searchRes.json();
        contactId = searchData.results?.[0]?.id || null;
      }

      const ownerId = OWNER_MAP[prospect.rep] || null;
      const dueDateMs = Date.now() + 86400000; // tomorrow

      // Create HubSpot task
      const taskPayload = {
        properties: {
          hs_task_subject: taskTitle,
          hs_task_body: `[RaiseTell Auto-Task] ${prospect.org} has been in stage "${pb.label||""}" for ${daysInStage} days.`,
          hs_task_type: pb.task_type || "CALL",
          hs_task_status: "NOT_STARTED",
          hs_timestamp: String(dueDateMs),
          ...(ownerId ? { hubspot_owner_id: ownerId } : {}),
        },
        ...(contactId ? {
          associations: [{
            to: { id: contactId },
            types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 204 }],
          }],
        } : {}),
      };

      const taskRes = await fetch(`${HS}/crm/v3/objects/tasks`, {
        method: "POST", headers: hsHeaders,
        body: JSON.stringify(taskPayload),
      });

      if (taskRes.ok) {
        tasksCreated++;
        // Log to activity
        await fetch(`${SUPA_URL}/rest/v1/activity_log`, {
          method: "POST",
          headers: { ...supaHeaders, "Prefer": "return=minimal" },
          body: JSON.stringify({
            prospect_id: prospect.id,
            type: "hs",
            text: `Auto-task created: ${taskTitle}`,
            meta: JSON.stringify({ auto: true, daysInStage, countdown: pb.countdown_days }),
          }),
        });
        console.log(`[scheduler] Task created for ${prospect.org} (${prospect.rep})`);
      } else {
        const err = await taskRes.json();
        console.error(`[scheduler] Task failed for ${prospect.org}:`, err.message);
      }
    }

    console.log(`[scheduler] Done — ${tasksCreated} tasks created`);
    return { statusCode: 200, body: `${tasksCreated} tasks created` };

  } catch (err) {
    console.error("[scheduler] Error:", err);
    return { statusCode: 500, body: err.message };
  }
};
