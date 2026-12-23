import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { ownerIdSchema } from "./owner";
import { observeBound, observeConsumed, observeUnbound, type EbayCallbackObservation } from "./ebayCallbackObservation";
import { EBAY_OAUTH_STATE_SECONDS, EBAY_DISCOVERY_SCOPES, hasOfferScopes, ebayScopesFor, sameEbayScopes, hasEbayReadinessScopes, validEbayScopes, EbayError, type EbayAuthorizationProfile, type EbayConfig, type EbayConnection, type EbayConnectionRepository, type EbayGateway, type EbayTokens, type TokenEnvelope } from "./ebayConnection";
interface Cipher { encrypt(value: string, aad: string): TokenEnvelope; decrypt(value: TokenEnvelope, aad: string): string }
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const stateValue = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const add = (date: Date, seconds: number) => new Date(date.getTime() + seconds * 1000).toISOString();
const aad = (row: EbayConnection, kind: "access" | "refresh", seller: string) => JSON.stringify(["ebay-oauth-v1", kind, row.ownerId, "sandbox", row.id, row.configHash, seller]);
// Server-only configuration. Never derive the expected pin from browser input.
export function offerConnectionPin(row: Pick<EbayConnection, "ownerId" | "id" | "sellerId" | "configHash">) {
  return hash(JSON.stringify(["existing-offers-v1", row.ownerId, row.id, row.sellerId, row.configHash]));
}

export function createEbayConnectionService(repo: EbayConnectionRepository, gateway: EbayGateway, cipher: Cipher, config: EbayConfig, clock = () => new Date(), offerPin?: string) {
  function approved(owner: string, row: EbayConnection | null) {
    return !!row && config.origin === "https://127.0.0.1:3000" && row.ownerId === owner &&
      row.environment === "sandbox" && row.status === "connected" && row.configHash === config.fingerprint &&
      !!row.access && !!row.refresh && !row.leaseToken && !row.leaseUntil && validEbayScopes(row.scopes) &&
      !!row.sellerId && /^[a-f0-9]{64}$/.test(row.sellerId) && offerPin === offerConnectionPin(row);
  }
  const scopes = (tokens: EbayTokens, expected: readonly string[]) => {
    const granted = tokens.scopes ?? [...expected];
    if ((!validEbayScopes(expected) && !hasOfferScopes(expected)) || !sameEbayScopes(granted, expected)) throw new EbayError("scopes");
    return [...granted];
  };
  const status = async (owner: string) => {
    ownerIdSchema.parse(owner); const row = await repo.connection(owner); const now = clock().toISOString();
    const state = !row || row.status === "disconnected" ? "not-connected" : row.configHash !== config.fingerprint ? "reconnect" : row.status !== "connected" ? row.status : !row.refreshExpiresAt || row.refreshExpiresAt <= now ? "reconnect" : !row.accessExpiresAt || row.accessExpiresAt <= now ? "expired" : "connected";
    return { environment: "sandbox" as const, state, sellerLabel: state === "not-connected" ? null : row?.sellerLabel ?? null, scopes: row?.scopes ?? [], connectedAt: row?.connectedAt ?? null,
      offerApprovalAvailable: approved(owner, row),
      offerAuthorized: !!row && hasOfferScopes(row.scopes),
      mediaAuthorized: !!row && sameEbayScopes(row.scopes, EBAY_DISCOVERY_SCOPES),
      readinessAuthorized: !!row && ["connected", "expired"].includes(state) && hasEbayReadinessScopes(row.scopes) };
  };
  // Server-only token context binds a readiness read to the exact row/refresh CAS.
  const context = (token: string, row: EbayConnection) => ({ token, connectionId: row.id, version: row.version, sellerId: row.sellerId! });
  async function accessContext(owner: string, profile: EbayAuthorizationProfile = "identity") {
    if (profile !== "identity" && profile !== "readiness") throw new EbayError("scopes"); // Discovery never uses implicit refresh.
    ownerIdSchema.parse(owner); const row = await repo.connection(owner), now = clock();
    if (!row || row.ownerId !== owner || row.environment !== "sandbox" || row.status !== "connected" || row.configHash !== config.fingerprint || !row.sellerId || !row.access || !row.refresh || !row.refreshExpiresAt || row.refreshExpiresAt <= now.toISOString()) throw new EbayError("auth");
    if (!validEbayScopes(row.scopes)) throw new EbayError("scopes");
    if (sameEbayScopes(row.scopes, EBAY_DISCOVERY_SCOPES)) throw new EbayError("permissions"); // No normal discovery-token use or hidden refresh.
    if (!ebayScopesFor(profile).every(s => row.scopes.includes(s))) throw new EbayError("permissions");
    if (row.accessExpiresAt && row.accessExpiresAt > add(now, 60)) {
      try { return context(cipher.decrypt(row.access, aad(row, "access", row.sellerId)), row); }
      catch { await repo.invalidate(owner, row.version, "reconnect"); throw new EbayError("auth"); }
    }
    const lease = randomUUID(); await repo.claim(owner, row.version, lease, now.toISOString(), add(now, 90));
    try {
      // Refresh cannot expand permissions; omission retains the recorded grant.
      const tokens = await gateway.refresh(cipher.decrypt(row.refresh, aad(row, "refresh", row.sellerId))), granted = scopes(tokens, row.scopes);
      const identity = await gateway.identity(tokens.accessToken);
      if (identity.source !== "trading-get-user" || identity.sellerId !== row.sellerId) throw new EbayError("identity");
      const done = clock();
      const updated = await repo.finish(owner, row.version, lease, { sellerId: row.sellerId, sellerLabel: identity.label,
        access: cipher.encrypt(tokens.accessToken, aad(row, "access", row.sellerId)),
        refresh: tokens.refreshToken ? cipher.encrypt(tokens.refreshToken, aad(row, "refresh", row.sellerId)) : row.refresh,
        accessExpiresAt: add(now, tokens.expiresIn), refreshExpiresAt: tokens.refreshToken && tokens.refreshExpiresIn ? add(now, tokens.refreshExpiresIn) : row.refreshExpiresAt, scopes: granted }, done.toISOString());
      return context(tokens.accessToken, updated);
    } catch (error) {
      // Preserve the existing lease/version fence after uncertain refresh outcomes.
      await repo.invalidate(owner, row.version, error instanceof EbayError && error.code === "identity" ? "identity-unverified" : "reconnect", lease); throw error;
    }
  }
  return {
    status, accessContext,
    async begin(owner: string, sessionId: string, profile?: EbayAuthorizationProfile, onMediaStateCommitted?: (expiresAt: string) => void) {
      ownerIdSchema.parse(owner); if (!sessionId) throw new EbayError("state");
      if (profile !== undefined && profile !== "identity" && profile !== "readiness" && profile !== "media-discovery" && profile !== "existing-offers") throw new EbayError("scopes");
      const existing = await repo.connection(owner);
      const offers = profile === "existing-offers";
      if (offers && !approved(owner, existing)) throw new EbayError("conflict");
      if (existing && hasOfferScopes(existing.scopes)) throw new EbayError("scopes");
      const requested = [...ebayScopesFor(profile ?? (existing && hasEbayReadinessScopes(existing.scopes) ? "readiness" : "identity"))];
      const state = randomBytes(32).toString("base64url"), now = clock();
      const expiresAt = add(now, EBAY_OAUTH_STATE_SECONDS);
      await repo.begin(owner, hash(sessionId), config.fingerprint, hash(state), now.toISOString(), expiresAt, requested,
        offers ? existing?.version : undefined);
      if (profile === "media-discovery") {
        // A local observer may arm only after the begin transaction returns.
        try { onMediaStateCommitted?.(expiresAt); } catch { /* best effort */ }
      }
      const url = new URL("https://auth.sandbox.ebay.com/oauth2/authorize");
      url.search = new URLSearchParams({ client_id: config.clientId, response_type: "code", redirect_uri: config.ruName, scope: requested.join(" "), state }).toString();
      return url.toString();
    },
    async complete(owner: string, sessionId: string, rawState: unknown, code: unknown, denied = false,
      observation?: EbayCallbackObservation, onStateConsumed?: () => void) {
      ownerIdSchema.parse(owner);
      if (!sessionId || !stateValue.safeParse(rawState).success) {
        observeUnbound(observation, "state-invalid");
        throw new EbayError("state");
      }
      let row;
      try { row = await repo.consume(owner, hash(sessionId), config.fingerprint, hash(rawState as string), clock().toISOString()); }
      catch (error) { observeUnbound(observation, "state-consumption-unconfirmed"); throw error; }
      // This request owns completion only after the consume transaction is acknowledged.
      onStateConsumed?.();
      if (observation) observeConsumed(observation, { expiresAt: row.stateExpiresAt, sellerId: row.sellerId, scopes: row.requestedScopes });
      if (denied) {
        observeBound(observation, "denied");
        return "denied" as const;
      }
      if (!z.string().min(1).max(16000).refine(s => !/[\r\n\0]/.test(s)).safeParse(code).success) {
        observeBound(observation, "code-refused");
        throw new EbayError("state");
      }
      if (hasOfferScopes(row.requestedScopes) && !approved(owner, row)) throw new EbayError("conflict");
      const issuedAt = clock();
      observeBound(observation, "exchange-started");
      let tokens;
      try { tokens = await gateway.exchange(code as string); }
      catch (error) { observeBound(observation, "exchange-failed"); throw error; }
      observeBound(observation, "exchange-returned");
      let granted;
      try { granted = scopes(tokens, row.requestedScopes); }
      catch (error) { observeBound(observation, "grant-refused"); throw error; }
      if (!tokens.refreshToken || !tokens.refreshExpiresIn) {
        observeBound(observation, "refresh-metadata-missing");
        throw new EbayError("auth");
      }
      let identity;
      observeBound(observation, "get-user-started");
      try { identity = await gateway.identity(tokens.accessToken); }
      catch {
        observeBound(observation, "get-user-failed");
        // Failed reauthorization must not destroy an existing verified connection.
        if (row.status !== "connected" || !row.access || !row.refresh) await repo.invalidate(owner, row.version, "identity-unverified");
        throw new EbayError("identity");
      }
      if (identity.source !== "trading-get-user" || !/^[a-f0-9]{64}$/.test(identity.sellerId) || !identity.label || (row.sellerId && row.sellerId !== identity.sellerId)) {
        observeBound(observation, "seller-mismatch");
        throw new EbayError("identity");
      }
      observeBound(observation, "get-user-verified");
      const now = clock();
      observeBound(observation, "save-started");
      try {
        await repo.connect(owner, row.version, { sellerId: identity.sellerId, sellerLabel: identity.label,
          access: cipher.encrypt(tokens.accessToken, aad(row, "access", identity.sellerId)), refresh: cipher.encrypt(tokens.refreshToken, aad(row, "refresh", identity.sellerId)),
          accessExpiresAt: add(issuedAt, tokens.expiresIn), refreshExpiresAt: add(issuedAt, tokens.refreshExpiresIn), scopes: granted }, now.toISOString());
      } catch (error) { observeBound(observation, "save-unconfirmed"); throw error; }
      observeBound(observation, "saved");
      return "connected" as const;
    },
    async accessToken(owner: string): Promise<string> { return (await accessContext(owner)).token; },
    async disconnect(owner: string) { ownerIdSchema.parse(owner); await repo.disconnect(owner); },
  };
}
