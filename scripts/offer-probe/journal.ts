import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "../../src/infrastructure/db/schema";
import { inventoryDigest } from "../../src/application/ebayInventoryPersistence";
import { assertVerificationJournal } from "../image-verification-context";
import type { Observation } from "./transport";
import type { Draft, Grant } from "./contract";

type Database = NodePgDatabase<typeof schema>;
type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type Actor = { ownerId: string; id: string; expiresAt: string };
export type Context = {
  database: string; githubPin: string; binding: string; listing: string; plan: Draft;
  expires: number; seller?: string; grant?: Grant; reference?: string;
};

// Dedicated, initially empty database only. CREATE SCHEMA intentionally fails
// on restart. No changes to public tables or to the application migration set.
export async function install(db: Database, name: string) {
  if (!/^mpa_offer_[a-f0-9]{24}$/.test(name) &&
      !(process.env.NODE_ENV === "test" && /^marketplace_inventory_[a-f0-9]{24}_test$/.test(name))) throw Error();
  await assertVerificationJournal(db, name);
  await db.transaction(async tx => {
    const data = await tx.execute(sql`SELECT EXISTS (SELECT 1 FROM users) OR EXISTS (SELECT 1 FROM listings)
      OR EXISTS (SELECT 1 FROM ebay_connections) OR EXISTS (SELECT 1 FROM ebay_inventory_resources)
      OR to_regnamespace('offer_test') IS NOT NULL AS occupied`);
    if (data.rows[0]?.occupied !== false) throw Error();
    await tx.execute(sql`
      CREATE SCHEMA offer_probe;
      CREATE TABLE offer_probe.draft (
        singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
        binding text NOT NULL, actor text NOT NULL, listing uuid NOT NULL,
        plan jsonb NOT NULL, started timestamptz NOT NULL DEFAULT clock_timestamp()
      );
      CREATE TABLE offer_probe.intent (
        slot smallint PRIMARY KEY CHECK(slot BETWEEN 1 AND 9),
        binding text NOT NULL, at timestamptz NOT NULL DEFAULT clock_timestamp()
      );
      CREATE TABLE offer_probe.outcome (
        slot smallint PRIMARY KEY REFERENCES offer_probe.intent,
        dispatch text NOT NULL CHECK(dispatch IN ('not-started','uncertain','sent')),
        status smallint CHECK(status BETWEEN 100 AND 599), settled boolean NOT NULL,
        accepted boolean NOT NULL, seller text, grant_hash text, expiry bigint,
        reference text CHECK(reference ~ '^[1-9][0-9]{0,31}$'),
        at timestamptz NOT NULL DEFAULT clock_timestamp(),
        CHECK(NOT accepted OR (dispatch='sent' AND settled AND status IS NOT NULL)),
        CHECK(seller IS NULL OR slot=2), CHECK(reference IS NULL OR slot=8),
        CHECK((grant_hash IS NULL AND expiry IS NULL) OR slot=1)
      );
      CREATE FUNCTION offer_probe.immutable() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'Immutable probe evidence'; END $$;
      CREATE TRIGGER frozen BEFORE UPDATE OR DELETE OR TRUNCATE ON offer_probe.draft
        FOR EACH STATEMENT EXECUTE FUNCTION offer_probe.immutable();
      CREATE TRIGGER frozen BEFORE UPDATE OR DELETE OR TRUNCATE ON offer_probe.intent
        FOR EACH STATEMENT EXECUTE FUNCTION offer_probe.immutable();
      CREATE TRIGGER frozen BEFORE UPDATE OR DELETE OR TRUNCATE ON offer_probe.outcome
        FOR EACH STATEMENT EXECUTE FUNCTION offer_probe.immutable();
    `);
  });
}

function sessionKey(actor: Actor) {
  return inventoryDigest(JSON.stringify([actor.ownerId, actor.id, actor.expiresAt]));
}

async function lockedOwner(tx: Tx, ctx: Context, actor: Actor) {
  const row = (await tx.execute(sql`
    SELECT a.account_id, s.expires_at FROM sessions s JOIN accounts a ON s.user_id=a.user_id
    WHERE s.id=${actor.id} AND s.user_id=${actor.ownerId} AND a.provider_id='github'
      AND s.expires_at=${actor.expiresAt}::timestamptz FOR SHARE OF s,a`)).rows;
  return row.length === 1 && typeof row[0].account_id === "string" &&
    inventoryDigest(row[0].account_id) === ctx.githubPin;
}

export function journal(db: Database, ctx: Context) {
  async function begin(actor: Actor) {
    await db.transaction(async tx => {
      if (!await lockedOwner(tx, ctx, actor)) throw Error();
      const result = await tx.execute(sql`INSERT INTO offer_probe.draft(binding,actor,listing,plan)
        SELECT ${ctx.binding}, ${sessionKey(actor)}, ${ctx.listing}, ${JSON.stringify(ctx.plan)}::jsonb
        WHERE current_database()=${ctx.database} AND clock_timestamp()<${actor.expiresAt}::timestamptz
        AND clock_timestamp()<to_timestamp(${ctx.expires}::double precision/1000)`);
      if (result.rowCount !== 1) throw Error();
    });
  }

  // Only the process that committed the immediately preceding slot can
  // continue. Recheck elapsed wall time after acquiring blocking locks.
  async function current(tx: Tx, actor: Actor, slot: number, settling: boolean) {
    const anchor = await tx.execute(sql`SELECT 1 FROM offer_probe.draft
      WHERE binding=${ctx.binding} AND actor=${sessionKey(actor)} AND listing=${ctx.listing}
        AND plan=${JSON.stringify(ctx.plan)}::jsonb FOR UPDATE`);
    if (anchor.rowCount !== 1 || !await lockedOwner(tx, ctx, actor)) return false;
    const rows = (await tx.execute(sql`
      SELECT i.slot, o.accepted, o.seller, o.grant_hash, o.expiry, o.reference
      FROM offer_probe.intent i LEFT JOIN offer_probe.outcome o USING(slot) ORDER BY i.slot`)).rows;
    const completed = slot - 1;
    if (rows.length !== completed + Number(settling) ||
        rows.some((r,i) => r.slot !== i+1 || r.accepted !== (i < completed ? true : null))) return false;
    if (completed >= 1 && (!ctx.grant || ctx.grant.grantHash !== rows[0].grant_hash || ctx.grant.expires !== Number(rows[0].expiry))) return false;
    if (completed >= 2 && (!ctx.seller || rows[1].seller !== ctx.seller)) return false;
    if (completed >= 8 && (!ctx.reference || rows[7].reference !== ctx.reference)) return false;
    const cutoff = Math.min(ctx.expires, Date.parse(actor.expiresAt),
      (ctx.grant?.expires ?? ctx.expires) - (slot === 6 && !settling ? 150000 : 0));
    const result = await tx.execute(sql`SELECT 1 FROM offer_probe.draft
      WHERE current_database()=${ctx.database} AND clock_timestamp()<to_timestamp(${cutoff}::double precision/1000)
      AND clock_timestamp()<started+interval '10 minutes'
      AND NOT EXISTS (SELECT 1 FROM ebay_connections)
      AND NOT EXISTS (SELECT 1 FROM offer_probe.intent WHERE slot=1 AND at+interval '120 seconds'<=clock_timestamp())`);
    return result.rowCount === 1;
  }

  async function reserve(actor: Actor, slot: number, requestHash: string) {
    await db.transaction(async tx => {
      if (!await current(tx,actor,slot,false)) throw Error();
      await tx.execute(sql`INSERT INTO offer_probe.intent(slot,binding) VALUES (${slot},${requestHash})`);
    });
  }

  async function settle(actor: Actor, slot: number, observation: Observation, valid: () => boolean) {
    return db.transaction(async tx => {
      const accepted = await current(tx,actor,slot,true) && valid();
      const { dispatch, status, settled } = observation;
      await tx.execute(sql`INSERT INTO offer_probe.outcome(slot,dispatch,status,settled,accepted,seller,grant_hash,expiry,reference)
        VALUES (${slot},${dispatch},${status},${settled},${accepted},
          ${slot === 2 ? ctx.seller ?? null : null},${slot === 1 ? ctx.grant?.grantHash ?? null : null},
          ${slot === 1 ? ctx.grant?.expires ?? null : null},${slot === 8 ? ctx.reference ?? null : null})`);
      return accepted;
    });
  }
  return { begin, reserve, settle };
}
