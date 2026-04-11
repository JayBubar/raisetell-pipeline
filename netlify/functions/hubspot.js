/**
 * RaiseTell — HubSpot Proxy Function
 * Netlify serverless function at /api/hubspot/*
 *
 * Routes:
 *   GET  /api/hubspot/search-contacts?q=...   Search contacts by name/company/email
 *   POST /api/hubspot/create-task             Create a task linked to a contact
 *   POST /api/hubspot/log-activity            Log a note on a contact timeline
 *   PATCH /api/hubspot/deal/:id               Update a deal stage
 *
 * Env vars (Netlify → Site Settings → Environment Variables):
 *   HS_PRIVATE_APP_TOKEN = pat-na1-...
 *   HS_PORTAL_ID         = 12345678
 */

const HS = "https://api.hubapi.com";

exports.handler = async (event) => {
  const TOKEN = process.env.HS_PRIVATE_APP_TOKEN;

  const headers = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
  };

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers };
  }

  if (!TOKEN) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: "HS_PRIVATE_APP_TOKEN not configured in Netlify environment variables." }),
    };
  }

  const hs = { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` };
  const path = (event.path || "")
    .replace("/.netlify/functions/hubspot", "")
    .replace("/api/hubspot", "");
  const body = event.body ? JSON.parse(event.body) : {};

  try {

    /* ── GET /search-contacts?q=... ──────────────────────────
       Full-text search across firstname, lastname, email,
       and company using HubSpot's query parameter — works
       without Sales Hub Pro, no CONTAINS_TOKEN needed.
    ──────────────────────────────────────────────────────── */
    if (event.httpMethod === "GET" && path === "/search-contacts") {
      const q = ((event.queryStringParameters || {}).q || "").trim();
      if (!q) return { statusCode: 200, headers, body: JSON.stringify([]) };

      // Strategy: run two searches in parallel —
      // 1. Full-text query (searches name, email, company)
      // 2. Company name contains (catches org-name searches)
      const [fullTextRes, companyRes] = await Promise.all([
        fetch(`${HS}/crm/v3/objects/contacts/search`, {
          method: "POST",
          headers: hs,
          body: JSON.stringify({
            query: q,
            properties: ["firstname", "lastname", "email", "company"],
            limit: 8,
          }),
        }),
        fetch(`${HS}/crm/v3/objects/contacts/search`, {
          method: "POST",
          headers: hs,
          body: JSON.stringify({
            filterGroups: [{
              filters: [{ propertyName: "company", operator: "CONTAINS_TOKEN", value: q }]
            }],
            properties: ["firstname", "lastname", "email", "company"],
            limit: 8,
          }),
        }),
      ]);

      const [ftData, coData] = await Promise.all([fullTextRes.json(), companyRes.json()]);

      // Merge and deduplicate by contact ID
      const seen = new Set();
      const all = [...(ftData.results || []), ...(coData.results || [])];
      const contacts = all
        .filter(c => { if (seen.has(c.id)) return false; seen.add(c.id); return true; })
        .slice(0, 10)
        .map(c => ({
          id: c.id,
          name: `${c.properties.firstname || ""} ${c.properties.lastname || ""}`.trim(),
          email: c.properties.email || "",
          company: c.properties.company || "",
        }));

      return { statusCode: 200, headers, body: JSON.stringify(contacts) };
    }

    /* ── POST /create-task ───────────────────────────────────
       Create a HubSpot task linked to a contact.
       Email template body is embedded in task notes so the
       rep has everything needed inside HubSpot.

       body: { contactEmail, title, dueDate, assignedRep, notes, orgName }
    ──────────────────────────────────────────────────────── */
    if (event.httpMethod === "POST" && path === "/create-task") {
      const { contactEmail, title, dueDate, assignedRep, notes, orgName } = body;

      // 1. Look up contact ID by email
      let contactId = null;
      if (contactEmail) {
        const res = await fetch(`${HS}/crm/v3/objects/contacts/search`, {
          method: "POST",
          headers: hs,
          body: JSON.stringify({
            filterGroups: [{ filters: [{ propertyName: "email", operator: "EQ", value: contactEmail }] }],
            properties: ["email"],
          }),
        });
        const data = await res.json();
        contactId = data.results?.[0]?.id || null;
      }

      // 2. Look up HubSpot owner by rep first name
      let ownerId = null;
      if (assignedRep) {
        const res = await fetch(`${HS}/crm/v3/owners/?limit=100`, { headers: hs });
        const data = await res.json();
        const owner = (data.results || []).find(o =>
          (o.firstName || "").toLowerCase() === assignedRep.toLowerCase() ||
          `${o.firstName} ${o.lastName}`.toLowerCase().includes(assignedRep.toLowerCase())
        );
        if (owner) ownerId = owner.id;
      }

      // 3. Build due date timestamp (default: tomorrow 9am)
      const dueDateMs = dueDate
        ? new Date(dueDate + "T09:00:00").getTime()
        : Date.now() + 86400000;

      // 4. Create task
      const taskPayload = {
        properties: {
          hs_task_subject: title || `Follow up — ${orgName || contactEmail}`,
          hs_task_body: notes || "",
          hs_task_type: "CALL",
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
        method: "POST",
        headers: hs,
        body: JSON.stringify(taskPayload),
      });
      const taskData = await taskRes.json();

      if (!taskRes.ok) {
        console.error("[hubspot] create-task error:", JSON.stringify(taskData));
        return {
          statusCode: taskRes.status,
          headers,
          body: JSON.stringify({ error: taskData.message || "Task creation failed" }),
        };
      }

      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({
          success: true,
          taskId: taskData.id,
          contactFound: !!contactId,
          ownerAssigned: !!ownerId,
        }),
      };
    }

    /* ── POST /log-activity ──────────────────────────────────
       Log a note on a HubSpot contact's timeline.
       body: { contactEmail, note }
    ──────────────────────────────────────────────────────── */
    if (event.httpMethod === "POST" && path === "/log-activity") {
      const { contactEmail, note } = body;
      if (!contactEmail) return { statusCode: 400, headers, body: JSON.stringify({ error: "contactEmail required" }) };

      const searchRes = await fetch(`${HS}/crm/v3/objects/contacts/search`, {
        method: "POST", headers: hs,
        body: JSON.stringify({
          filterGroups: [{ filters: [{ propertyName: "email", operator: "EQ", value: contactEmail }] }],
          properties: ["email"],
        }),
      });
      const searchData = await searchRes.json();
      const contactId = searchData.results?.[0]?.id;
      if (!contactId) return { statusCode: 404, headers, body: JSON.stringify({ error: `No contact found for ${contactEmail}` }) };

      const logRes = await fetch(`${HS}/crm/v3/objects/notes`, {
        method: "POST", headers: hs,
        body: JSON.stringify({
          properties: {
            hs_note_body: `[RaiseTell Pipeline] ${note}`,
            hs_timestamp: new Date().toISOString(),
          },
          associations: [{
            to: { id: contactId },
            types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 202 }],
          }],
        }),
      });
      const logData = await logRes.json();
      return { statusCode: logRes.ok ? 200 : logRes.status, headers, body: JSON.stringify(logData) };
    }

    /* ── PATCH /deal/:dealId ─────────────────────────────────
       Push pipeline stage change to a HubSpot deal.
       body: { stage }
    ──────────────────────────────────────────────────────── */
    if (event.httpMethod === "PATCH" && path.startsWith("/deal/")) {
      const dealId = path.replace("/deal/", "");
      const res = await fetch(`${HS}/crm/v3/objects/deals/${dealId}`, {
        method: "PATCH", headers: hs,
        body: JSON.stringify({ properties: { dealstage: body.stage } }),
      });
      const data = await res.json();
      return { statusCode: res.ok ? 200 : res.status, headers, body: JSON.stringify(data) };
    }

    return { statusCode: 404, headers, body: JSON.stringify({ error: `Unknown route: ${event.httpMethod} ${path}` }) };

  } catch (err) {
    console.error("[hubspot function]", err);
    return { statusCode: 500, headers, body: JSON.stringify({ error: err.message }) };
  }
};