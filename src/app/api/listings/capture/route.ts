import { and, eq, gt, sql } from "drizzle-orm";
import { z } from "zod";
import { ownerIdSchema } from "../../../../application/owner";
import { photoContext } from "../../../../auth/photoContext";
import { getAuth } from "../../../../auth/server";
import { getDatabase } from "../../../../infrastructure/db/client";
import { sessions } from "../../../../infrastructure/db/authSchema";
import { listenForPhotos } from "../../../../infrastructure/capture/receiver";
import { captureSettings } from "../../../../infrastructure/capture/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const route = "/api/listings/capture";
const headers = {
  "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
};
const command = z.union([
  z.strictObject({ action: z.enum(["status", "start", "stop"]) }),
  z.strictObject({ action: z.enum(["open", "save", "remove"]), id: z.uuid() }),
]);
type Owner = { userId: string; sessionId: string };
type Inbox = Awaited<ReturnType<typeof listenForPhotos>>["inbox"];
// One local Node process, one inbox, no cookies or credentials in the queue.
type State = { current?: Owner & { inbox: Inbox }; starting?: boolean };
const scope = globalThis as typeof globalThis & { listingStudioCapture?: State };
const state = scope.listingStudioCapture ??= {};
const empty = { active: false, paired: false, items: [] };
const refusal = (status: number) => new Response(null, { status, headers });

async function live({ userId, sessionId }: Owner) {
  const until = Date.now() + 5000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const query = getDatabase().select({ id: sessions.id }).from(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId), gt(sessions.expiresAt, sql`clock_timestamp()`)))
      .limit(1);
    const rows = await Promise.race([
      query,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Session check timed out.")), 5000);
      }),
    ]);
    if (Date.now() >= until) throw new Error("Session check timed out.");
    return rows.length === 1;
  } finally { clearTimeout(timer); }
}

function sameOrigin(request: Request, origin: string) {
  const h = request.headers;
  const url = new URL(origin);
  const forwarded = h.get("x-forwarded-for");
  return request.method === "POST" && request.url === origin + route && h.get("origin") === origin &&
    h.get("host") === url.host && h.get("sec-fetch-site") === "same-origin" && !h.has("forwarded") &&
    (!forwarded || ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(forwarded)) &&
    (!h.has("x-forwarded-host") || h.get("x-forwarded-host") === url.host) &&
    (!h.has("x-forwarded-proto") || h.get("x-forwarded-proto") === url.protocol.slice(0, -1)) &&
    (!h.has("x-forwarded-port") || h.get("x-forwarded-port") === (url.port || (url.protocol === "https:" ? "443" : "80")));
}

export async function POST(request: Request) {
  const config = captureSettings(process.env);
  if (!config) return refusal(404);
  if (!sameOrigin(request, config.origin)) return refusal(403);
  const size = Number(request.headers.get("content-length"));
  if (request.headers.get("content-type") !== "application/json" || !Number.isSafeInteger(size) ||
      size < 1 || size > 256 || request.headers.has("transfer-encoding")) return refusal(400);
  try {
    const input = command.safeParse(await request.json().catch(() => null));
    if (!input.success) return refusal(400);
    const session = await getAuth().api.getSession({ headers: request.headers, query: { disableRefresh: true } });
    if (!session || !ownerIdSchema.safeParse(session.user.id).success || session.user.id !== session.session.userId) return refusal(401);
    const owner = { userId: session.user.id, sessionId: session.session.id };
    const cmd = input.data;
    if (state.current?.inbox.empty()) state.current = undefined;
    const previous = state.current;
    if (previous && (previous.userId !== owner.userId || previous.sessionId !== owner.sessionId)) {
      if (cmd.action === "status") return Response.json(empty, { headers });
      if (cmd.action !== "start") return refusal(404);
      if (await live(previous) || state.current !== previous) return refusal(409);
      previous.inbox.dispose();
      state.current = undefined;
    }
    if (cmd.action === "start") {
      if (state.starting || state.current) return refusal(409);
      state.starting = true;
      try {
        const { qr, inbox } = await listenForPhotos(config, () => live(owner));
        if (!await live(owner).catch(() => false) || request.signal.aborted || inbox.empty()) {
          inbox.dispose();
          return refusal(401);
        }
        state.current = { ...owner, inbox };
        return Response.json({ ...inbox.visit(), qr }, { headers });
      } finally { state.starting = false; }
    }
    const inbox = state.current?.inbox;
    if (!inbox) return cmd.action === "status" ? Response.json(empty, { headers }) : refusal(410);
    if (cmd.action === "open" || cmd.action === "save") {
      const bytes = inbox.open(cmd.id, cmd.action);
      if (!bytes) return refusal(404);
      const result = new Response(bytes, { headers: { ...headers, "Content-Type": "application/octet-stream" } });
      if (cmd.action === "open") result.headers.set("X-Photo-Context", photoContext(owner.userId, owner.sessionId));
      return result;
    }
    if (cmd.action === "remove") inbox.remove(cmd.id);
    if (cmd.action === "stop") inbox.stop();
    return Response.json(inbox.visit(), { headers });
  } catch {
    return refusal(503);
  }
}
