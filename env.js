/**
 * RaiseTell — Public ENV Injector
 * Serves non-secret config to the frontend at /api/env
 *
 * Safe to expose: Supabase URL + anon key (protected by RLS)
 * Never exposed: HubSpot token (stays in hubspot.js only)
 */
exports.handler = async () => {
  return {
    statusCode: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=3600",
    },
    body: JSON.stringify({
      SUPABASE_URL: process.env.SUPABASE_URL || "",
      SUPABASE_KEY: process.env.SUPABASE_KEY || "",
    }),
  };
};
