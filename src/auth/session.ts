import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { photoContext } from "./photoContext";
import { getAuth } from "./server";
import { ownerIdSchema } from "../application/owner";

export async function requireUser(options?: { photoContext: true }) {
  const requestHeaders = await headers();
  const session = await (async () => {
    try { return await getAuth().api.getSession({ headers: requestHeaders }); }
    catch { throw new Error("Authentication is temporarily unavailable."); }
  })();
  if (!session || !ownerIdSchema.safeParse(session.user.id).success) redirect("/sign-in");
  const user = { id: session.user.id, name: session.user.name };
  if (!options?.photoContext) return user;
  if (!session.session?.id || session.session.userId !== user.id) redirect("/sign-in");
  return { ...user, photoContext: photoContext(user.id, session.session.id) };
}
