import { createHash } from "node:crypto";

// Opaque change detector for an open editor, never an authentication credential.
// No account ID, session ID or cookie is passed through the photo pack.
export function photoContext(userId: string, sessionId: string) {
  return createHash("sha256").update(JSON.stringify(["phone-import-v1", userId, sessionId])).digest("hex");
}
