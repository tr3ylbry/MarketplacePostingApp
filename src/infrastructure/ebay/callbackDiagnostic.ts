import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { localDatabase, LOCAL_ORIGIN } from "../../../scripts/local-session";
import { EBAY_DISCOVERY_SCOPES, EBAY_OAUTH_STATE_SECONDS, sameEbayScopes } from "../../application/ebayConnection";
import { BOUND_CALLBACK_EVENTS, UNBOUND_CALLBACK_EVENTS, type EbayCallbackObservation } from "../../application/ebayCallbackObservation";
import { CONSENT_ONLY_MODE } from "../../application/localImageOperator";

const armName = "armed.json";
const duration = EBAY_OAUTH_STATE_SECONDS * 1000;
const maxArmBytes = 128;
// Do not accept inputs from requests. Both the manual consent tool and the
// fixed loopback listener get this location from their private environment.
function approval(env: NodeJS.ProcessEnv, browser: boolean) {
  const path = env.STAGE9B_CALLBACK_DIAGNOSTIC_DIR, seller = env.STAGE9B_PREFLIGHT_SELLER_KEY;
  if (!path || !seller || !/^[a-f0-9]{64}$/.test(seller) || env.VERCEL || env.MARKETPLACE_TEST_BUILD ||
      (env.LOCAL_IMAGE_OPERATOR_ID && (env.LOCAL_IMAGE_OPERATOR_MODE !== CONSENT_ONLY_MODE ||
        env.STAGE9B_REAUTHORIZATION_ACTIVATION_ID !== env.LOCAL_IMAGE_OPERATOR_ID)) ||
      env.BETTER_AUTH_URL !== LOCAL_ORIGIN || env.EBAY_ENVIRONMENT !== "sandbox" ||
      (browser ? env.NODE_ENV !== "development" || env.STAGE9B_PREFLIGHT_HTTPS_LAUNCH !== "1"
        : env.NODE_ENV && env.NODE_ENV !== "development")) return;
  if (!isAbsolute(path) || realpathSync(path) !== path || localDatabase(env).hostname !== "127.0.0.1") return;
  const dir = lstatSync(path);
  const owner = process.getuid?.();
  if (owner === undefined || !dir.isDirectory() || dir.uid !== owner || (dir.mode & 0o077)) return;
  return { path, seller, owner, dev: dir.dev, ino: dir.ino };
}

export function canArmBrowserReauthorization(env: NodeJS.ProcessEnv) {
  try {
    const target=env.LOCAL_IMAGE_OPERATOR_ID&&env.LOCAL_IMAGE_OPERATOR_MODE===CONSENT_ONLY_MODE&&approval(env,false);
    return !!target&&readdirSync(target.path).length===0;
  } catch { return false; }
}

function live(expiresAt: number, at: number) {
  return Number.isSafeInteger(expiresAt) && Number.isSafeInteger(at) && at >= expiresAt - duration && at < expiresAt;
}

function once(target: NonNullable<ReturnType<typeof approval>>, name: string, fact: object) {
  try {
    const current = lstatSync(target.path);
    if (!current.isDirectory() || current.uid !== target.owner || (current.mode & 0o077) ||
      current.dev !== target.dev || current.ino !== target.ino || realpathSync(target.path) !== target.path) return false;
    writeFileSync(join(target.path, name), JSON.stringify(fact) + "\n", { mode: 0o600, flag: "wx" });
    return true;
  } catch { return false; }
}

function readExpiry(target: NonNullable<ReturnType<typeof approval>>) {
  const fd = openSync(join(target.path, armName), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== target.owner || (stat.mode & 0o077) || stat.size < 1 || stat.size > maxArmBytes) return NaN;
    const data = Buffer.alloc(maxArmBytes + 1);
    const size = readSync(fd, data);
    if (size !== stat.size) return NaN;
    // Read only the timestamp envelope. No state/session hash or correlation
    // identifier is written to or read from any diagnostic file.
    const value: unknown = JSON.parse(data.subarray(0, size).toString("utf8"));
    if (!value || typeof value !== "object" || Object.keys(value).length !== 1 || !("expiresAt" in value) ||
      typeof value.expiresAt !== "number") return NaN;
    return value.expiresAt;
  } finally { closeSync(fd); }
}

/** Called only after the existing media-discovery state creation commits. */
export function armEbayCallbackDiagnostic(env: NodeJS.ProcessEnv, seller: string, expiry: string, now = Date.now) {
  try {
    const at = now(), expiresAt = Date.parse(expiry), target = approval(env, false);
    if (!target || target.seller !== seller || !live(expiresAt, at)) return false;
    if(env.LOCAL_IMAGE_OPERATOR_ID&&readdirSync(target.path).length!==0)return false;
    return once(target, armName, { expiresAt });
  } catch { return false; }
}

/** Observation only. The first verified matching consumption owns a single
 * timeline. Earlier arrivals/refusals are evidence of route activity, not
 * evidence that the initiating browser or state reached that phase. */
export function openEbayCallbackObservation(env = process.env, now = Date.now): EbayCallbackObservation | undefined {
  try {
    const target = approval(env, true);
    if (!target) return;
    const expiresAt = readExpiry(target);
    if (!live(expiresAt, now())) return;
    let claimed = false;
    const event = (group: "unbound" | "bound", phase: string) => {
      const at = now();
      if (!live(expiresAt, at)) return false;
      return once(target, `${group}-${phase}.json`, { at: new Date(at).toISOString(), phase });
    };
    return {
      unbound(phase) {
        if (UNBOUND_CALLBACK_EVENTS.includes(phase)) event("unbound", phase);
      },
      consumed(state) {
        if (state.sellerId !== target.seller || !sameEbayScopes(state.scopes, EBAY_DISCOVERY_SCOPES) ||
            Date.parse(state.expiresAt ?? "") !== expiresAt) {
          event("unbound", "state-outside-window");
          return;
        }
        // Exclusive create also prevents a fresh process or a concurrent
        // request from recording another successful state-backed timeline.
        claimed = event("bound", "state-consumed");
      },
      bound(phase) {
        if (claimed && phase !== "state-consumed" && BOUND_CALLBACK_EVENTS.includes(phase)) event("bound", phase);
      },
    };
  } catch { return undefined; }
}
