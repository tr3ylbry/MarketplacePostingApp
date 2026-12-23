-- Keep the 0016 sequence, lock order, authorization and transition checks.
-- Enforce one binding per draft and reject case aliases under the seller lock.
CREATE OR REPLACE FUNCTION public.inventory_attempt_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE r public.ebay_inventory_resources; l public.listings; c public.ebay_connections; s public.sessions;
 authorization_at timestamptz; authorizing boolean; derived_sku text;
BEGIN
 IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'Consumed Inventory actions are retained'; END IF;
 SELECT * INTO r FROM public.ebay_inventory_resources WHERE id=NEW.resource_id AND owner_id=NEW.owner_id;
 IF r.id IS NOT NULL THEN PERFORM pg_advisory_xact_lock(hashtextextended('inventory:sandbox:' || r.seller_key,0)); END IF;
 SELECT * INTO r FROM public.ebay_inventory_resources WHERE id=NEW.resource_id AND owner_id=NEW.owner_id FOR UPDATE;
 IF r.id IS NULL THEN RAISE EXCEPTION 'Invalid Inventory context'; END IF;
 IF TG_OP='INSERT' THEN authorizing := true; ELSE authorizing := NEW.intent_at IS DISTINCT FROM OLD.intent_at; END IF;
 IF authorizing THEN
  -- The repository already owns these locks in listing -> connection -> seller
  -- -> resource -> attempt -> session order. Direct SQL must fail fast rather
  -- than wait for earlier locks while holding the attempt/resource in reverse.
  SELECT * INTO l FROM public.listings WHERE id=NEW.listing_id AND owner_id=NEW.owner_id FOR UPDATE NOWAIT;
  SELECT * INTO c FROM public.ebay_connections WHERE owner_id=NEW.owner_id FOR UPDATE NOWAIT;
  SELECT * INTO s FROM public.sessions WHERE user_id=NEW.owner_id AND public.inventory_session_hash(user_id,id)=NEW.session_hash FOR SHARE NOWAIT;
  derived_sku := 'mpa-ebay-' || left(encode(sha256(convert_to('ebay-sandbox-inventory-v1','UTF8') || decode('00','hex') ||
       convert_to(NEW.listing_id,'UTF8')),'hex'),32);
  -- Only the existing-item offer sequence can use a seller-selected SKU.
  IF NEW.offer_predecessors IS NULL AND r.sku<>derived_sku THEN
   RAISE EXCEPTION 'Invalid Inventory context';
  END IF;
  IF NEW.offer_predecessors IS NOT NULL THEN
   IF current_setting('transaction_isolation')<>'read committed' OR
      NEW.operation NOT IN ('initial-stage','inspect') OR NEW.offer_predecessors<0 OR r.historical_listing_id<>NEW.listing_id OR
      (r.sku<>derived_sku AND (r.sku COLLATE "C" !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$' OR
       lower(r.sku COLLATE "C") LIKE 'mpa-ebay-%')) OR
      EXISTS(SELECT 1 FROM public.ebay_inventory_resources other WHERE other.id<>r.id AND
       ((other.seller_key=r.seller_key AND lower(other.sku COLLATE "C")=lower(r.sku COLLATE "C")) OR
        (other.owner_id=NEW.owner_id AND other.historical_listing_id=NEW.listing_id))) OR
      l.status<>'draft' OR NOT ('ebay'=ANY(l.selected_platforms)) OR
      EXISTS(SELECT 1 FROM public.marketplace_listings m WHERE m.listing_id=l.id AND m.marketplace='ebay') OR
      c.lease_token IS NOT NULL OR c.lease_until IS NOT NULL OR cardinality(c.scopes)<>3 OR
      NOT (c.scopes @> ARRAY['https://api.ebay.com/oauth/api_scope',
        'https://api.ebay.com/oauth/api_scope/sell.account.readonly',
        'https://api.ebay.com/oauth/api_scope/sell.inventory']::text[]) OR
      (NEW.operation='initial-stage' AND (
        EXISTS(SELECT 1 FROM public.ebay_inventory_attempts t WHERE t.resource_id=r.id AND t.id<>NEW.id) OR
        EXISTS(SELECT 1 FROM public.ebay_inventory_evidence e WHERE e.resource_id=r.id))) OR
      (NEW.operation='inspect' AND NOT EXISTS(
        SELECT 1 FROM public.ebay_inventory_attempts t WHERE t.resource_id=r.id
          AND t.operation='initial-stage' AND t.offer_predecessors=NEW.offer_predecessors
          AND t.state='acknowledged' AND t.revision=2 AND t.intent_at IS NOT NULL)) OR
      (TG_OP='UPDATE' AND NEW.media_manifest_digest IS DISTINCT FROM
       encode(sha256(convert_to('existing-item-offer-v1:no-media','UTF8')),'hex')) OR
      NEW.offer_predecessors<>public.verified_offer_count(r.seller_key,NEW.owner_id,r.id,
        NEW.connection_id,NEW.connection_version,NEW.config_hash,NEW.grant_hash,NULL) THEN
    RAISE EXCEPTION 'Invalid offer sequence';
   END IF;
  END IF;
  -- Neither transaction_timestamp()/now() nor caller timestamps measure elapsed
  -- time after a lock wait. Sample once AFTER every potentially blocking lock.
  authorization_at := clock_timestamp();
  IF l.id IS NULL OR c.id IS NULL OR s.id IS NULL OR r.retired_at IS NOT NULL OR
   r.current_listing_id IS DISTINCT FROM NEW.listing_id OR r.current_connection_id IS DISTINCT FROM NEW.connection_id OR
   l.updated_at IS DISTINCT FROM NEW.listing_version OR c.id IS DISTINCT FROM NEW.connection_id OR
   c.version IS DISTINCT FROM NEW.connection_version OR c.config_hash IS DISTINCT FROM NEW.config_hash OR
   c.seller_id IS DISTINCT FROM r.seller_key OR c.environment<>'sandbox' OR c.status<>'connected' OR
   public.real_media_grant_version(c.scopes) IS DISTINCT FROM NEW.grant_hash OR
   (NEW.offer_predecessors IS NOT NULL AND (c.access_expires_at IS NULL OR c.access_expires_at<=authorization_at)) OR
   c.refresh_expires_at IS NULL OR c.refresh_expires_at<=authorization_at OR s.expires_at<=authorization_at THEN
   RAISE EXCEPTION 'Inventory authorization expired or changed';
  END IF;
 END IF;
 IF TG_OP = 'INSERT' THEN
  IF NEW.state<>'preparing' OR NEW.revision<>0 OR NEW.intent_at IS NOT NULL OR NEW.lease_until<=authorization_at OR
   NEW.lease_until>authorization_at+interval '60 seconds' THEN RAISE EXCEPTION 'Invalid Inventory claim'; END IF;
  IF NEW.operation<>'inspect' AND (r.hold<>'none' OR (NEW.offer_predecessors IS NULL AND EXISTS(SELECT 1 FROM public.ebay_inventory_resources x WHERE x.environment=r.environment AND x.seller_key=r.seller_key AND x.hold='seller'))) THEN
   RAISE EXCEPTION 'Inventory requires private review';
  END IF;
  NEW.created_at := authorization_at; NEW.updated_at := authorization_at;
 ELSE
  IF (to_jsonb(NEW)-ARRAY['revision','state','intent_at','payload_digest','media_manifest_digest','updated_at']) IS DISTINCT FROM
     (to_jsonb(OLD)-ARRAY['revision','state','intent_at','payload_digest','media_manifest_digest','updated_at']) OR
    NEW.revision<>OLD.revision+1 OR NEW.updated_at<OLD.updated_at THEN RAISE EXCEPTION 'Immutable Inventory binding or invalid revision'; END IF;
  IF OLD.intent_at IS NOT NULL AND ROW(NEW.intent_at,NEW.payload_digest,NEW.media_manifest_digest) IS DISTINCT FROM
    ROW(OLD.intent_at,OLD.payload_digest,OLD.media_manifest_digest) THEN RAISE EXCEPTION 'Inventory intent is immutable'; END IF;
  IF authorizing THEN
   IF OLD.state<>'preparing' OR NEW.state<>'fenced' OR NEW.operation='inspect' OR OLD.lease_until<=authorization_at OR r.hold<>'none' OR
     (NEW.offer_predecessors IS NULL AND EXISTS(SELECT 1 FROM public.ebay_inventory_resources x WHERE x.environment=r.environment AND x.seller_key=r.seller_key AND x.hold='seller')) THEN
    RAISE EXCEPTION 'Inventory intent context is stale';
   END IF;
   NEW.intent_at := authorization_at; NEW.updated_at := authorization_at;
  ELSIF NEW.state='fenced' AND OLD.state<>'fenced' THEN RAISE EXCEPTION 'Inventory intent is required'; END IF;
  IF NEW.state='retired' THEN
   authorization_at := clock_timestamp();
   IF OLD.state<>'preparing' OR OLD.intent_at IS NOT NULL OR OLD.lease_until>authorization_at THEN RAISE EXCEPTION 'Only expired unfenced claims may retire'; END IF;
   NEW.updated_at := authorization_at;
  END IF;
  IF OLD.state IN ('retired','conflict') AND NEW.state<>OLD.state THEN RAISE EXCEPTION 'Inventory uncertainty cannot reset'; END IF;
  IF NEW.state='preparing' THEN RAISE EXCEPTION 'Inventory actions cannot reset'; END IF;
  IF NEW.state IN ('acknowledged','conflict') AND pg_trigger_depth()<2 THEN RAISE EXCEPTION 'Inventory outcome requires append-only evidence'; END IF;
 END IF;
 IF NOT isfinite(NEW.created_at) OR NOT isfinite(NEW.updated_at) OR NOT isfinite(NEW.listing_version) OR NOT isfinite(NEW.lease_until) OR
   NEW.lease_until<=NEW.created_at OR (NEW.intent_at IS NOT NULL AND NOT isfinite(NEW.intent_at)) THEN RAISE EXCEPTION 'Invalid Inventory dates'; END IF;
 RETURN NEW;
END $$;
