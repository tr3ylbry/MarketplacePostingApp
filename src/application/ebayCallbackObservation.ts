// Fixed vocabulary only. The sink never receives a Request or a provider error.
export const UNBOUND_CALLBACK_EVENTS = [
  "accepted-route-entered", "declined-route-entered", "method-refused", "origin-refused",
  "parameters-refused", "routing-unavailable", "operator-state-refused", "session-missing",
  "session-unavailable", "session-verified", "decline-without-state", "provider-error",
  "state-invalid", "state-consumption-unconfirmed", "state-outside-window",
] as const;
export const BOUND_CALLBACK_EVENTS = [
  "state-consumed", "denied", "code-refused", "exchange-started", "exchange-returned", "exchange-failed",
  "grant-refused", "refresh-metadata-missing", "get-user-started", "get-user-verified", "get-user-failed",
  "seller-mismatch", "save-started", "saved", "save-unconfirmed",
] as const;

type UnboundEvent = typeof UNBOUND_CALLBACK_EVENTS[number];
type BoundEvent = typeof BOUND_CALLBACK_EVENTS[number];
type Consumed = { expiresAt?: string; sellerId: string | null; scopes: readonly string[] };

export interface EbayCallbackObservation {
  unbound(event: UnboundEvent): void;
  consumed(state: Consumed): void;
  bound(event: BoundEvent): void;
}

// Observation failures must never affect a callback or grant new authority.
export function observeUnbound(sink: EbayCallbackObservation | undefined, event: UnboundEvent) {
  try { sink?.unbound(event); } catch { /* best effort */ }
}
export function observeConsumed(sink: EbayCallbackObservation | undefined, state: Consumed) {
  try { sink?.consumed(state); } catch { /* best effort */ }
}
export function observeBound(sink: EbayCallbackObservation | undefined, event: BoundEvent) {
  try { sink?.bound(event); } catch { /* best effort */ }
}
