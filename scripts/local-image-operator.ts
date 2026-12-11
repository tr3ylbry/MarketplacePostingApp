import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { config as loadEnvironment } from "dotenv";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq } from "drizzle-orm";
import * as schema from "../src/infrastructure/db/schema";
import { openLocalDatabasePool,localDatabase,LOCAL_ORIGIN } from "./local-session";
import { assertVerificationJournal } from "./image-verification-context";
import { assertLocalOperatorSource,assertLocalOperatorLaunchEnvironment,localOperatorContext } from "./local-image-operator-source";
import { DrizzleLocalImageOperatorRepository } from "../src/infrastructure/repositories/drizzleLocalImageOperatorRepository";
import { ebayConfig } from "../src/infrastructure/ebay/config";
import { PHOTO_RECIPE } from "../src/infrastructure/storage/photoDerivative/transformPhoto";
import { IMAGE_COMPARISON_RECIPE } from "../src/infrastructure/storage/diagnosticImageDecode";
import { CONSENT_ONLY_MODE, CONSENT_ONLY_RECIPES } from "../src/application/localImageOperator";
import { canArmBrowserReauthorization } from "../src/infrastructure/ebay/callbackDiagnostic";

// No cookie or owner ID argument. Trusted setup derives one existing connected
// Sandbox seller privately; the browser must subsequently authenticate its owner.
async function main() {
  const {values}=parseArgs({options:{"reviewed-head":{type:"string"},"reviewed-tree":{type:"string"},
    "approve-four-requests":{type:"boolean"},"approve-reauthorization-only":{type:"boolean"}}});
  const consentOnly=values["approve-reauthorization-only"]===true;
  if(consentOnly===(values["approve-four-requests"]===true)||!values["reviewed-head"]||!values["reviewed-tree"])throw Error();
  const root=fileURLToPath(new URL("../",import.meta.url));
  // Verify source before any private configuration read or database construction.
  const binding={id:"",head:values["reviewed-head"],tree:values["reviewed-tree"],root};
  assertLocalOperatorSource(binding);
  assertLocalOperatorLaunchEnvironment(process.env);
  loadEnvironment({path:".env.local",quiet:true});loadEnvironment({path:".env.https.local",quiet:true});
  if(consentOnly&&process.env.BETTER_AUTH_URL!==LOCAL_ORIGIN)throw Error();
  // Stable, pre-approved ID for this one run. Re-launching with the same ID can
  // never create a new authorization allowance, even after an uncertain exit.
  binding.id=consentOnly?(process.env.STAGE9B_REAUTHORIZATION_ACTIVATION_ID??""):randomUUID();
  const env:NodeJS.ProcessEnv={...process.env,NODE_ENV:"development",BETTER_AUTH_URL:LOCAL_ORIGIN,VERCEL_BLOB_RETRIES:"0",
    LOCAL_IMAGE_OPERATOR_ID:binding.id,LOCAL_IMAGE_OPERATOR_HEAD:binding.head,LOCAL_IMAGE_OPERATOR_TREE:binding.tree,LOCAL_IMAGE_OPERATOR_ROOT:root,
    LOCAL_IMAGE_OPERATOR_MODE:consentOnly?CONSENT_ONLY_MODE:"image-diagnostic"};
  assertLocalOperatorLaunchEnvironment(env);
  if(process.versions.node.split(".")[0]!=="24"||!localOperatorContext(env))throw Error();
  if(consentOnly&&!canArmBrowserReauthorization(env))throw Error();
  const url=localDatabase(env),pool=openLocalDatabasePool(env,"execution",true);
  pool.on("error",()=>{});
  try {
    const db=drizzle(pool,{schema});
    await assertVerificationJournal(db,decodeURIComponent(url.pathname.slice(1)),root);
    const c=schema.ebayConnections;
    const rows=await db.select({ownerId:c.ownerId,id:c.id,version:c.version,environment:c.environment,sellerId:c.sellerId,configHash:c.configHash})
      .from(c).where(and(eq(c.status,"connected"),consentOnly?and(eq(c.environment,"sandbox"),
        eq(c.sellerId,env.STAGE9B_PREFLIGHT_SELLER_KEY!)):undefined)).limit(2);
    if(rows.length!==1||rows[0].environment!=="sandbox"||!rows[0].sellerId)throw Error();
    const row=rows[0],config=ebayConfig(env);
    if(row.configHash!==config.fingerprint)throw Error();
    await new DrizzleLocalImageOperatorRepository(db).arm({id:binding.id,ownerId:row.ownerId,reviewedHead:binding.head,reviewedTree:binding.tree,
      configHash:config.fingerprint,sellerKey:row.sellerId!,connectionId:row.id,initialConnectionVersion:row.version,
      ...(consentOnly?CONSENT_ONLY_RECIPES:{derivativeRecipe:PHOTO_RECIPE,comparisonRecipe:IMAGE_COMPARISON_RECIPE}),
      expiresAt:new Date(Date.now()+2*60*60*1000).toISOString()});
  } finally {await pool.end();}
  console.log(JSON.stringify({armed:true,requests:consentOnly?2:4,expiresInMinutes:120,associated:false}));
  const child=spawn(process.execPath,["scripts/dev-https.mjs"],{cwd:root,stdio:"inherit",env});
  for(const signal of ["SIGINT","SIGTERM"] as const)process.on(signal,()=>child.kill(signal));
  await new Promise<void>((resolve,reject)=>{child.once("error",reject);child.once("exit",code=>{process.exitCode=code??1;resolve();});});
}
main().catch(()=>{console.error(JSON.stringify({armed:false,stopped:true,reason:"local-prerequisite"}));process.exitCode=1;});
