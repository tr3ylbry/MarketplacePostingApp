// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

it("blocks actual Node networking, resolver configuration, SDK loading, child launch and private configuration in a clean child",()=>{
 const home=mkdtempSync(join(tmpdir(),"photo-offline-test-"));
 const source=`import {createRequire} from 'node:module';const require=createRequire(import.meta.url);const {installPhotoBenchmarkGuards}=await import(${JSON.stringify(pathToFileURL(resolve('scripts/ordinary-photo-offline.mjs')).href)});const g=installPhotoBenchmarkGuards();let blocked=0;const checks=[()=>require('node:net').connect(1,'127.0.0.1'),()=>require('node:http').get('http://127.0.0.1/'),()=>require('node:https').get('https://invalid.test/'),()=>require('node:tls').connect(1),()=>require('node:dgram').createSocket('udp4'),()=>require('node:dns').getServers(),()=>fetch('https://invalid.test/'),()=>require('node:fs').readFileSync('/synthetic/.env.local'),()=>require('node:child_process').spawnSync('must-not-run')];for(const check of checks){try{check();}catch{blocked++;}}for(const name of ['@vercel/blob','pg','dotenv']){try{await import(name);}catch{blocked++;}}const violations=g.count();g.close();console.log(JSON.stringify({blocked,violations}));`;
 try{const output=execFileSync(process.execPath,["--input-type=module","-e",source],{env:{PATH:"/usr/local/bin:/usr/bin:/bin",HOME:home,NODE_ENV:"test"},encoding:"utf8",timeout:10000});expect(JSON.parse(output)).toEqual({blocked:12,violations:12});}
 finally{rmSync(home,{recursive:true,force:true});}
});
it.each([{args:[]},{args:["--input","private.jpg"]},{args:["--threshold","8"]},{args:["--output","unused","--retry"]}])("refuses unsupported CLI flags before any benchmark: $args",({args})=>{
 const home=mkdtempSync(join(tmpdir(),"photo-flags-test-"));
 try{const r=spawnSync(process.execPath,["--conditions=react-server","--import","tsx","scripts/ordinary-photo-benchmark.ts",...args],{env:{PATH:"/usr/local/bin:/usr/bin:/bin",HOME:home,NODE_ENV:"test"},encoding:"utf8",timeout:10000});expect(r.status).toBe(2);expect(r.stdout).toBe("");expect(r.stderr).toContain("Use --output NEW_GENERATED_REPORT_DIRECTORY");}
 finally{rmSync(home,{recursive:true,force:true});}
});
