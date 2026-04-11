/**
 * RaiseTell — HubSpot Proxy Function
 * Netlify serverless function at /api/hubspot/*
 *
 * Keeps HS_PRIVATE_APP_TOKEN server-side only.
 * Set these in Netlify → Site Settings → Environment Variables:
 *   HS_PRIVATE_APP_TOKEN = pat-na1-...
 *   HS_PORTAL_ID         = 12345678
 */

const HS_BASE = "https://api.hubapi.com";

exports.handler = async (event) => {
  const TOKEN = process.env.HS_PRIVATE_APP_TOKEN;
  const PORTAL = process.env.HS_PORTAL_ID;

  const headers = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
  };

  // CORS preflight
  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers };
  }

  if (!TOKEN) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: "HS_PRIVATE_APP_TOKEN not set in Netlify environment variables." }),
    };
  }

  const hsHeaders = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${TOKEN}`,
  };

  const path = event.path.replace("/.netlify/functions/hubspot", "").replace("/api/hubspot", "");
  const body = event.body ? JSON.parse(event.body) : {};

  try {

    /* ── GET /contacts ─────────────────────────────────────
       Pull all HubSpot contacts into the dashboard for
       the "Import from HubSpot" feature.
    ──────────────────────────────────────────────────────── */
    if (event.httpMethod === "GET" && path === "/contacts") {
      const res = await fetch(
        `${HS_BASE}/crm/v3/objects/contacts?limit=100&properties=firstname,lastname,email,company`,
        { headers: hsHeaders }
      );
      const data = await res.json();
      const contacts = (data.results || []).map((c) => ({
        id: c.id,
        name: `${c.properties.firstname || ""} ${c.properties.lastname || ""}`.trim(),
        email: c.properties.email || "",
        company: c.properties.company || "",
      }));
      return { statusCode: 200, headers, body: JSON.stringify(contacts) };
    }

    /* ── POST /enroll-sequence ─────────────────────────────
       Enroll a contact in a HubSpot sequence by email.
       body: { contactEmail, sequenceId }
    ──────────────────────────────────────────────────────── */
    if (event.httpMethod === "POST" && path === "/enroll-sequence") {
      const { contactEmail, sequenceId } = body;

      // First: look up contact ID by email
      const searchRes = await fetch(`${HS_BASE}/crm/v3/objects/contacts/search`, {
        method: "POST",
        headers: hsHeaders,
        body: JSON.stringify({
          filterGroups: [{ filters: [{ propertyName: "email", operator: "EQ", value: contactEmail }] }],
          properties: ["email", "firstname"],
        }),
      });
      const searchData = await searchRes.json();
      const contactId = searchData.results?.[0]?.id;

      if (!contactId) {
        return { statusCode: 404, headers, body: JSON.stringify({ error: `No HubSpot contact found for ${contactEmail}` }) };
      }

      // Enroll in sequence
      const enrollRes = await fetch(`${HS_BASE}/automation/v4/sequences/${sequenceId}/enrollments`, {
        method: "POST",
        headers: hsHeaders,
        body: JSON.stringify({ contactId }),
      });
      const enrollData = await enrollRes.json();
      return { statusCode: enrollRes.ok ? 200 : enrollRes.status, headers, body: JSON.stringify(enrollData) };
    }

    /* ── PATCH /deal/:dealId ───────────────────────────────
       Push pipeline stage change back to HubSpot deal.
       body: { stage }
    ──────────────────────────────────────────────────────── */
    if (event.httpMethod === "PATCH" && path.startsWith("/deal/")) {
      const dealId = path.replace("/deal/", "");
      const res = await fetch(`${HS_BASE}/crm/v3/objects/deals/${dealId}`, {
        method: "PATCH",
        headers: hsHeaders,
        body: JSON.stringify({ properties: { dealstage: body.stage } }),
      });
      const data = await res.json();
      return { statusCode: res.ok ? 200 : res.status, headers, body: JSON.stringify(data) };
    }

    /* ── POST /log-activity ────────────────────────────────
       Log a note/activity on a HubSpot contact timeline.
       body: { contactEmail, note }
    ──────────────────────────────────────────────────────── */
    if (event.httpMethod === "POST" && path === "/log-activity") {
      const { contactEmail, note } = body;

      // Look up contact ID
      const searchRes = await fetch(`${HS_BASE}/crm/v3/objects/contacts/search`, {
        method: "POST",
        headers: hsHeaders,
        body: JSON.stringify({
          filterGroups: [{ filters: [{ propertyName: "email", operator: "EQ", value: contactEmail }] }],
          properties: ["email"],
        }),
      });
      const searchData = await searchRes.json();
      const contactId = searchData.results?.[0]?.id;
      if (!contactId) {
        return { statusCode: 404, headers, body: JSON.stringify({ error: `No contact for ${contactEmail}` }) };
      }

      // Create timeline event / note
      const logRes = await fetch(`${HS_BASE}/crm/v3/objects/notes`, {
        method: "POST",
        headers: hsHeaders,
        body: JSON.stringify({
          properties: {
            hs_note_body: `[RaiseTell Pipeline] ${note}`,
            hs_timestamp: new Date().toISOString(),
          },
          associations: [
            { to: { id: contactId }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 202 }] },
          ],
        }),
      });
      const logData = await logRes.json();
      return { statusCode: logRes.ok ? 200 : logRes.status, headers, body: JSON.stringify(logData) };
    }

    return { statusCode: 404, headers, body: JSON.stringify({ error: `Unknown route: ${event.httpMethod} ${path}` }) };

  } catch (err) {
    console.error("[hubspot function]", err);
    return { statusCode: 500, headers, body: JSON.stringify({ error: err.message }) };
  }
};
