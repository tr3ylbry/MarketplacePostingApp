import { isIPv4 } from "node:net";
import { isAbsolute } from "node:path";

export function privateIPv4(ip: string) {
  return isIPv4(ip) && /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip);
}

// Configuration, never a client parameter, chooses a single local interface.
// A test build may bind only to the local machine.
export function captureSettings(env: NodeJS.ProcessEnv) {
  const ip = env.LISTING_STUDIO_PHONE_IP;
  const directory = env.LISTING_STUDIO_PHONE_TLS;
  if (!ip || !directory || !isAbsolute(directory) || env.VERCEL || env.LOCAL_IMAGE_OPERATOR_ID ||
      env.STAGE9B_PREFLIGHT || !env.BETTER_AUTH_URL) return null;
  if (env.MARKETPLACE_TEST_BUILD ? ip !== "127.0.0.1" : !privateIPv4(ip)) return null;
  try {
    const url = new URL(env.BETTER_AUTH_URL);
    if (!["http:", "https:"].includes(url.protocol) || !["localhost", "127.0.0.1"].includes(url.hostname) ||
        env.BETTER_AUTH_URL !== url.origin) return null;
    return { ip, directory, origin: url.origin };
  } catch { return null; }
}

export type CaptureSettings = NonNullable<ReturnType<typeof captureSettings>>;
