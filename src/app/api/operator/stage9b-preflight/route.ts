import { EBAY_DISCOVERY_SCOPES, sameEbayScopes } from "../../../../application/ebayConnection";
import { ebayConfig } from "../../../../infrastructure/ebay/config";
import { LOCAL_ORIGIN, localDatabase, openLocalDatabasePool, openLocalSessionReader } from "../../../../../scripts/local-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const path = "/api/operator/stage9b-preflight";
const loopback = "127.0.0.1";
const host = `${loopback}:3000`;
const loopbackPeers = new Set([loopback, "::ffff:127.0.0.1"]);
const headers = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; sandbox",
};

export function HEAD() { return new Response(null, { status: 405, headers: { ...headers, Allow: "GET" } }); }

function allowedNavigation(request: Request) {
  const h = request.headers;
  return request.method === "GET" && request.url === LOCAL_ORIGIN + path && h.get("host") === host && !h.has("forwarded") &&
    (!h.has("x-forwarded-host") || h.get("x-forwarded-host") === host) &&
    (!h.has("x-forwarded-proto") || h.get("x-forwarded-proto") === "https") &&
    (!h.has("x-forwarded-port") || h.get("x-forwarded-port") === "3000") &&
    (!h.has("x-forwarded-for") || loopbackPeers.has(h.get("x-forwarded-for")!)) &&
    (!h.has("origin") || h.get("origin") === LOCAL_ORIGIN) &&
    (h.get("sec-fetch-site") === "none" || h.get("sec-fetch-site") === "same-origin") &&
    h.get("sec-fetch-mode") === "navigate" && h.get("sec-fetch-dest") === "document" && h.get("sec-fetch-user") === "?1";
}

type ConnectionFlags = {
  intended_seller: boolean;
  scopes: string[] | null;
  enough_access: boolean;
  live_refresh: boolean;
};

export async function GET(request: Request) {
  const env = process.env, seller = env.STAGE9B_PREFLIGHT_SELLER_KEY;
  const unavailable = () => Response.json({ error: "unavailable" }, { status: 503, headers });
  const unauthenticated = () => Response.json({ signedSession: false }, { status: 401, headers });
  const notFound = () => new Response(null, { status: 404, headers });
  if (env.NODE_ENV !== "development" || env.STAGE9B_PREFLIGHT !== "1" || env.STAGE9B_PREFLIGHT_HTTPS_LAUNCH !== "1" || env.VERCEL || env.MARKETPLACE_TEST_BUILD ||
    env.LOCAL_IMAGE_OPERATOR_ID || env.BETTER_AUTH_URL !== LOCAL_ORIGIN || !seller || !/^[a-f0-9]{64}$/.test(seller) ||
    !allowedNavigation(request)) return notFound();
  try {
    if (localDatabase(env).hostname !== loopback) return notFound();
    const reader = openLocalSessionReader(env, true);
    const actor = await reader.sessionFromHeaders(request.headers).finally(() => reader.close());
    if (!actor) return unauthenticated();

    const configHash = ebayConfig(env).fingerprint;
    const pool = openLocalDatabasePool(env, "session", true);
    try {
      const db = await pool.connect();
      try {
        await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        const verified = await db.query("SHOW transaction_read_only");
        if (verified.rows[0]?.transaction_read_only !== "on") return unavailable();
        // Recheck the same authenticated session in the connection snapshot. Only
        // metadata/booleans cross the SQL boundary, never credential contents.
        const result = await db.query<ConnectionFlags>(`WITH active AS (
          SELECT user_id FROM public.sessions WHERE id=$1 AND user_id=$2 AND expires_at>statement_timestamp()
        ), eligible AS (
          SELECT c.scopes, c.access IS NOT NULL AND isfinite(c.access_expires_at)
            AND c.access_expires_at>=statement_timestamp()+interval '150 seconds' AS enough_access,
            c.refresh IS NOT NULL AND isfinite(c.refresh_expires_at)
            AND c.refresh_expires_at>statement_timestamp() AS live_refresh
          FROM public.ebay_connections c JOIN active a ON c.owner_id=a.user_id
          WHERE c.environment='sandbox' AND c.status='connected' AND c.seller_id=$3 AND c.config_hash=$4 AND c.connected_at IS NOT NULL
        ) SELECT e.scopes IS NOT NULL AS intended_seller, e.scopes,
            coalesce(e.enough_access,false) AS enough_access, coalesce(e.live_refresh,false) AS live_refresh
          FROM active LEFT JOIN eligible e ON true`, [actor.id, actor.ownerId, seller, configHash]);
        const row = result.rows[0];
        if (!row) return unauthenticated();
        const report = {
          signedSession: true,
          intendedSeller: row.intended_seller,
          exactGrant: row.scopes ? sameEbayScopes(row.scopes, EBAY_DISCOVERY_SCOPES) : null,
          accessAtLeast150Seconds: row.intended_seller ? row.enough_access : null,
          refreshLive: row.intended_seller ? row.live_refresh : null,
        };
        const eligible = report.intendedSeller && report.exactGrant && report.accessAtLeast150Seconds && report.refreshLive;
        return Response.json(report, { status: eligible ? 200 : 409, headers });
      } finally {
        try { await db.query("ROLLBACK"); } finally { db.release(true); }
      }
    } finally { await pool.end(); }
  } catch {
    return unavailable();
  }
}
