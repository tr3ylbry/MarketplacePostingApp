ALTER TABLE "ebay_real_media_attempts" ADD COLUMN "authorization_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ebay_real_media_attempts" ADD CONSTRAINT "real_media_authorization_time" CHECK ("ebay_real_media_attempts"."authorization_until" IS NULL OR ("ebay_real_media_attempts"."operation" = 'normal' AND isfinite("ebay_real_media_attempts"."authorization_until")));
--> statement-breakpoint
-- No historical authorization is reconstructed. Capture-only keeps its own
-- unchanged guards. The following helpers authorize normal operations only.
CREATE FUNCTION public.normal_media_context(a public.ebay_real_media_attempts) RETURNS timestamptz
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE l public.listings; c public.ebay_connections; i public.listing_images; s public.sessions; at_time timestamptz;
BEGIN
 IF a.operation IS DISTINCT FROM 'normal' OR a.authorization_until IS NULL THEN RETURN NULL; END IF;
 -- A direct UPDATE already owns its attempt row. NOWAIT prevents reverse-order
 -- waiting; the repository takes these locks in this order before mutation.
 SELECT * INTO l FROM public.listings WHERE id=a.listing_id AND owner_id=a.owner_id FOR UPDATE NOWAIT;
 SELECT * INTO c FROM public.ebay_connections WHERE owner_id=a.owner_id FOR UPDATE NOWAIT;
 SELECT * INTO i FROM public.listing_images WHERE id=a.image_id AND listing_id=a.listing_id FOR UPDATE NOWAIT;
 SELECT * INTO s FROM public.sessions WHERE user_id=a.owner_id AND public.capture_session_hash(a.owner_id,id)=a.session_hash FOR SHARE NOWAIT;
 at_time:=clock_timestamp();
 IF NOT coalesce(
  a.environment='sandbox' AND isfinite(a.authorization_until) AND a.authorization_until>at_time AND
  l.id IS NOT NULL AND l.updated_at=a.listing_version AND
  i.id IS NOT NULL AND i.sort_order=a.image_order AND i.storage_provider='vercel-blob' AND i.content_type IN ('image/jpeg','image/png') AND
  public.real_media_source_version(i.id)=a.source_version AND (a.content_type IS NULL OR a.content_type=i.content_type) AND
  c.id=a.connection_id AND c.version=a.connection_version AND c.config_hash=a.config_hash AND c.seller_id=a.seller_key AND
  c.environment='sandbox' AND c.status='connected' AND c.access IS NOT NULL AND c.refresh IS NOT NULL AND
  c.access_expires_at>at_time AND c.refresh_expires_at>at_time AND
  a.authorization_until<=c.access_expires_at AND a.authorization_until<=c.refresh_expires_at AND
  cardinality(c.scopes)=2 AND c.scopes @> ARRAY['https://api.ebay.com/oauth/api_scope','https://api.ebay.com/oauth/api_scope/sell.inventory']::text[] AND
  public.real_media_grant_version(c.scopes)=a.grant_hash AND
  s.id IS NOT NULL AND s.expires_at>at_time AND a.authorization_until<=s.expires_at,false) THEN RETURN NULL; END IF;
 RETURN at_time;
EXCEPTION WHEN lock_not_available THEN RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.normal_media_authorize(p_id text,p_owner text,p_hash text,p_revision integer,p_stage text) RETURNS timestamptz
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE a public.ebay_real_media_attempts; at_time timestamptz;
BEGIN
 SELECT * INTO a FROM public.ebay_real_media_attempts WHERE id=p_id AND owner_id=p_owner;
 IF a.id IS NULL OR a.operation IS DISTINCT FROM 'normal' OR a.claim_hash IS DISTINCT FROM p_hash OR a.revision IS DISTINCT FROM p_revision OR
  p_stage IS NULL OR p_stage NOT IN ('claim','intent','send','acknowledge','association','status') THEN RETURN NULL; END IF;
 IF public.normal_media_context(a) IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO a FROM public.ebay_real_media_attempts WHERE id=p_id AND owner_id=p_owner FOR UPDATE NOWAIT;
 PERFORM 1 FROM public.ebay_real_media_associations WHERE image_id=a.image_id FOR UPDATE NOWAIT;
 PERFORM 1 FROM public.ebay_real_media_receipts WHERE attempt_id=a.id ORDER BY id FOR SHARE NOWAIT;
 -- All possible row/evidence waits precede this second current-context sample.
 at_time:=public.normal_media_context(a);
 IF at_time IS NULL OR a.claim_hash IS DISTINCT FROM p_hash OR a.revision IS DISTINCT FROM p_revision OR
  a.state IN ('not-sent','residual') OR a.reason IN ('changed','expired','conflict') THEN RETURN NULL; END IF;
 IF p_stage IN ('claim','intent','send') AND (a.lease_until IS NULL OR a.lease_until<=at_time OR
   (p_stage='claim' AND a.state<>'preparing') OR (p_stage IN ('intent','send') AND (a.state<>'unknown' OR a.post_intent_at IS NULL))) THEN RETURN NULL; END IF;
 IF p_stage='acknowledge' AND a.state NOT IN ('unknown','confirmed') THEN RETURN NULL; END IF;
 IF p_stage IN ('association','status') THEN
  IF a.state<>'confirmed' OR a.post_intent_at IS NULL OR NOT EXISTS
   (SELECT 1 FROM public.ebay_real_media_receipts WHERE attempt_id=a.id AND level='complete' AND response_status=201 AND expires_at>at_time+interval '60 seconds') OR
   EXISTS(SELECT 1 FROM public.ebay_real_media_receipts WHERE attempt_id=a.id AND level='conflict') OR
   EXISTS(SELECT 1 FROM public.ebay_real_media_receipts WHERE attempt_id=a.id HAVING
    count(DISTINCT resource_id)>1 OR count(DISTINCT location)>1 OR count(DISTINCT image_url)>1 OR count(DISTINCT maximum_url)>1 OR count(DISTINCT expires_at)>1 OR count(DISTINCT response_status)>1)
   THEN RETURN NULL; END IF;
 END IF;
 RETURN at_time;
EXCEPTION WHEN lock_not_available THEN RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.normal_media_attempt_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE at_time timestamptz; access_time timestamptz; refresh_time timestamptz; session_time timestamptz;
BEGIN
 IF TG_OP='DELETE' THEN
  IF OLD.operation='normal' THEN RAISE EXCEPTION 'Consumed media actions are retained'; END IF;
  RETURN OLD;
 END IF;
 IF NEW.operation<>'normal' THEN RETURN NEW; END IF;
 IF TG_OP='INSERT' THEN
  SELECT access_expires_at,refresh_expires_at INTO access_time,refresh_time FROM public.ebay_connections WHERE owner_id=NEW.owner_id;
  SELECT expires_at INTO session_time FROM public.sessions WHERE user_id=NEW.owner_id AND public.capture_session_hash(NEW.owner_id,id)=NEW.session_hash;
  at_time:=clock_timestamp();
  IF NEW.state<>'preparing' OR NEW.post_intent_at IS NOT NULL OR NEW.authorization_until IS NULL OR NOT isfinite(NEW.authorization_until) OR NEW.lease_until IS NULL THEN
   RAISE EXCEPTION 'Normal media authorization required'; END IF;
  NEW.authorization_until:=least(NEW.authorization_until,date_trunc('milliseconds',at_time)+interval '30 seconds',NEW.lease_until,access_time,refresh_time,session_time);
  NEW.lease_until:=least(NEW.lease_until,at_time+interval '60 seconds',NEW.authorization_until);
  NEW.authorization_until:=least(NEW.authorization_until,NEW.lease_until);
  NEW.created_at:=at_time;NEW.updated_at:=at_time;
  at_time:=public.normal_media_context(NEW);
  IF at_time IS NULL THEN RAISE EXCEPTION 'Normal media claim expired or changed'; END IF;
  UPDATE public.listing_images SET provider_retain_until=greatest(provider_retain_until,at_time+interval '6 minutes') WHERE id=NEW.image_id;
 ELSE
  IF NEW.authorization_until IS DISTINCT FROM OLD.authorization_until OR NEW.operation IS DISTINCT FROM OLD.operation OR
   (to_jsonb(NEW)-ARRAY['state','revision','lease_until','updated_at','reason','source_digest','derivative_digest','content_type','encoded_size','width','height','post_intent_at']) IS DISTINCT FROM
   (to_jsonb(OLD)-ARRAY['state','revision','lease_until','updated_at','reason','source_digest','derivative_digest','content_type','encoded_size','width','height','post_intent_at']) THEN
   RAISE EXCEPTION 'Consumed normal media binding is immutable'; END IF;
  IF NEW.lease_until IS DISTINCT FROM OLD.lease_until AND NEW.lease_until IS NOT NULL THEN RAISE EXCEPTION 'Normal media lease cannot be renewed or replaced'; END IF;
  IF (OLD.state='not-sent' AND NEW.state<>'not-sent') OR
   (OLD.state='residual' AND (NEW.state NOT IN ('residual','unknown') OR (NEW.state='unknown' AND (NEW.reason IS NULL OR NEW.reason NOT IN ('changed','expired','conflict'))))) OR
   (OLD.reason IN ('changed','expired','conflict') AND (NEW.state='confirmed' OR NEW.reason IS NULL OR NEW.reason NOT IN ('changed','expired','conflict'))) THEN RAISE EXCEPTION 'Retired normal media cannot reactivate'; END IF;
  IF OLD.post_intent_at IS NULL AND NEW.post_intent_at IS NOT NULL THEN
   at_time:=public.normal_media_authorize(OLD.id,OLD.owner_id,OLD.claim_hash,OLD.revision,'claim');
   IF at_time IS NULL THEN RAISE EXCEPTION 'Normal media intent expired or changed'; END IF;
   NEW.post_intent_at:=at_time;
  END IF;
  NEW.updated_at:=clock_timestamp();
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER normal_media_attempt_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ebay_real_media_attempts FOR EACH ROW EXECUTE FUNCTION public.normal_media_attempt_guard();
--> statement-breakpoint
-- Keep capture behavior, but permit SQL-owned normal update timestamps rather
-- than allowing caller clocks to participate in authorization.
CREATE OR REPLACE FUNCTION public.real_media_immutable_attempt() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_OP='TRUNCATE' THEN RAISE EXCEPTION 'Media evidence is immutable'; END IF;
 IF TG_OP='DELETE' THEN
  IF OLD.operation='normal' OR OLD.post_intent_at IS NOT NULL THEN RAISE EXCEPTION 'Media evidence is immutable'; END IF;
  RETURN OLD;
 END IF;
 IF NEW.revision<>OLD.revision+1 OR (OLD.operation<>'normal' AND NEW.updated_at<OLD.updated_at) THEN RAISE EXCEPTION 'Invalid media revision'; END IF;
 IF OLD.post_intent_at IS NOT NULL AND
  (to_jsonb(NEW)-ARRAY['state','revision','lease_until','updated_at','reason']) IS DISTINCT FROM
  (to_jsonb(OLD)-ARRAY['state','revision','lease_until','updated_at','reason']) THEN RAISE EXCEPTION 'Media evidence is immutable'; END IF;
 IF NEW.state IN ('confirmed','residual') AND NOT EXISTS(SELECT 1 FROM public.ebay_real_media_receipts WHERE attempt_id=NEW.id AND level='complete') THEN RAISE EXCEPTION 'Complete media state requires a receipt'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
-- AFTER STATEMENT runs after row/index and immediate FK work. A late positive
-- raises here and rolls back the entire statement, including any insert/fence.
CREATE FUNCTION public.normal_media_attempts_final() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE a public.ebay_real_media_attempts; stage text;
BEGIN
 FOR a IN SELECT * FROM changed_attempts WHERE operation='normal' LOOP
  stage:=NULL;
  IF TG_OP='INSERT' THEN stage:='claim';
  ELSIF a.state='confirmed' THEN stage:='association';
  ELSIF a.post_intent_at IS NOT NULL AND EXISTS(SELECT 1 FROM previous_attempts p WHERE p.id=a.id AND p.post_intent_at IS NULL) THEN stage:='intent'; END IF;
  IF stage IS NOT NULL AND public.normal_media_authorize(a.id,a.owner_id,a.claim_hash,a.revision,stage) IS NULL THEN RAISE EXCEPTION 'Normal media authorization expired after statement waits'; END IF;
 END LOOP;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER normal_media_attempt_insert_final AFTER INSERT ON public.ebay_real_media_attempts REFERENCING NEW TABLE AS changed_attempts FOR EACH STATEMENT EXECUTE FUNCTION public.normal_media_attempts_final();
--> statement-breakpoint
CREATE TRIGGER normal_media_attempt_update_final AFTER UPDATE ON public.ebay_real_media_attempts REFERENCING OLD TABLE AS previous_attempts NEW TABLE AS changed_attempts FOR EACH STATEMENT EXECUTE FUNCTION public.normal_media_attempts_final();
--> statement-breakpoint
CREATE FUNCTION public.normal_media_receipt_lock() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE a public.ebay_real_media_attempts;
BEGIN
 SELECT * INTO a FROM public.ebay_real_media_attempts WHERE id=NEW.attempt_id FOR UPDATE NOWAIT;
 IF a.operation='normal' THEN
  PERFORM 1 FROM public.ebay_real_media_associations WHERE image_id=a.image_id FOR UPDATE NOWAIT;
  NEW.created_at:=clock_timestamp();
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER normal_media_receipt_lock BEFORE INSERT ON public.ebay_real_media_receipts FOR EACH ROW EXECUTE FUNCTION public.normal_media_receipt_lock();
--> statement-breakpoint
CREATE FUNCTION public.normal_media_receipts_final() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE attempt text;
BEGIN
 FOR attempt IN SELECT DISTINCT n.attempt_id FROM changed_receipts n JOIN public.ebay_real_media_attempts a ON a.id=n.attempt_id WHERE a.operation='normal' LOOP
  -- Evidence is retained even when late. A conflict or expired ceiling may
  -- remove a projection, never create one or rewrite the attempt's facts.
  IF EXISTS(SELECT 1 FROM public.ebay_real_media_attempts a WHERE a.id=attempt AND public.normal_media_authorize(a.id,a.owner_id,a.claim_hash,a.revision,'acknowledge') IS NULL) OR
   EXISTS(SELECT 1 FROM public.ebay_real_media_receipts WHERE attempt_id=attempt AND level='conflict') OR
   EXISTS(SELECT 1 FROM public.ebay_real_media_receipts WHERE attempt_id=attempt HAVING count(DISTINCT resource_id)>1 OR count(DISTINCT location)>1 OR count(DISTINCT image_url)>1 OR count(DISTINCT maximum_url)>1 OR count(DISTINCT expires_at)>1 OR count(DISTINCT response_status)>1)
   THEN DELETE FROM public.ebay_real_media_associations WHERE attempt_id=attempt; END IF;
 END LOOP;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER normal_media_receipts_final AFTER INSERT ON public.ebay_real_media_receipts REFERENCING NEW TABLE AS changed_receipts FOR EACH STATEMENT EXECUTE FUNCTION public.normal_media_receipts_final();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.real_media_current_association() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE a public.ebay_real_media_attempts; at_time timestamptz;
BEGIN
 SELECT * INTO a FROM public.ebay_real_media_attempts WHERE id=NEW.attempt_id AND owner_id=NEW.owner_id;
 at_time:=public.normal_media_authorize(a.id,a.owner_id,a.claim_hash,a.revision,'association');
 IF at_time IS NULL OR NOT EXISTS(
  SELECT 1 FROM public.ebay_real_media_receipts r WHERE r.id=NEW.receipt_id AND r.attempt_id=a.id AND
  NEW.owner_id=a.owner_id AND NEW.listing_id=a.listing_id AND NEW.image_id=a.image_id AND NEW.connection_id=a.connection_id AND
  r.level='complete' AND r.response_status=201 AND r.expires_at>at_time+interval '60 seconds') THEN RAISE EXCEPTION 'Media association is stale or unverified'; END IF;
 NEW.created_at:=at_time;RETURN NEW;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.normal_media_associations_final() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE s public.ebay_real_media_associations; a public.ebay_real_media_attempts;
BEGIN
 FOR s IN SELECT * FROM changed_associations LOOP
  SELECT * INTO a FROM public.ebay_real_media_attempts WHERE id=s.attempt_id AND owner_id=s.owner_id;
  IF public.normal_media_authorize(a.id,a.owner_id,a.claim_hash,a.revision,'association') IS NULL OR
   NOT EXISTS(SELECT 1 FROM public.ebay_real_media_receipts r WHERE r.id=s.receipt_id AND r.attempt_id=a.id AND r.level='complete' AND r.response_status=201 AND r.expires_at>clock_timestamp()+interval '60 seconds') OR
   s.listing_id IS DISTINCT FROM a.listing_id OR s.image_id IS DISTINCT FROM a.image_id OR s.connection_id IS DISTINCT FROM a.connection_id THEN RAISE EXCEPTION 'Media association expired after statement waits'; END IF;
 END LOOP;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER normal_media_association_insert_final AFTER INSERT ON public.ebay_real_media_associations REFERENCING NEW TABLE AS changed_associations FOR EACH STATEMENT EXECUTE FUNCTION public.normal_media_associations_final();
--> statement-breakpoint
CREATE TRIGGER normal_media_association_update_final AFTER UPDATE ON public.ebay_real_media_associations REFERENCING NEW TABLE AS changed_associations FOR EACH STATEMENT EXECUTE FUNCTION public.normal_media_associations_final();
