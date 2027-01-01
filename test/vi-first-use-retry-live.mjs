import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import {adoptIndividual} from '../scripts/vi-launch/lib/adopt-individual.mjs';import {openIndividual} from '../scripts/vi-launch/lib/individual-launcher.mjs';
const [runtimeFile,stub,output,mode="retry"]=process.argv.slice(2),runtime=JSON.parse(fs.readFileSync(runtimeFile,'utf8'));assert.equal(runtime.providerPlugin.config.sdkPackageJson.endsWith('package.json'),true);
runtime.desktopExe=fs.realpathSync.native(stub);runtime.sha256.desktopExe=createHash('sha256').update(fs.readFileSync(stub)).digest('hex');
assert.ok(/vi-recovery-stub\.exe$/.test(runtime.desktopExe));const parent=fs.realpathSync.native(fs.mkdtempSync(path.join(output,'individuals-')));
const a=adoptIndividual({runtime,parent,provider:'vi-privacy',model:'privacy-fixture'});let session;const records=[];
try{
 const cfg=JSON.parse(fs.readFileSync(a.configFile,'utf8'));session=await openIndividual(cfg);assert.equal(session.generation,1);
 const p=await session.client.readPage({sessionId:session.sessionId,throughSeq:0,maxMessages:20});console.log('page keys='+Object.keys(p).sort().join(','));
 const run=session.run;const sid=session.sessionId;const seal=await session.startDesktop('VI_R23_KEEP',async(draft,allowed)=>{assert.equal(draft,'VI_R23_KEEP');assert.equal(allowed,true);records.push({draftPreserved:true,explicitRetry:true});return mode==='cancel'?null:'VI_R23_KEEP_EDIT'});session=null;
 assert.equal(records.length,1);assert.equal(fs.readdirSync(parent).length,1);assert.equal(seal.sessionId,sid);assert.equal(seal.generation,1);assert.equal(seal.seal,true);
 const receipt1=JSON.parse(fs.readFileSync(path.join(run,'desktop-startup-receipt.json'),'utf8'));const second=path.join(run,'desktop-startup-receipt-attempt-2.json');const receipt2=fs.existsSync(second)?JSON.parse(fs.readFileSync(second,'utf8')):null;
 assert.equal(receipt1.ready,false);assert.equal(receipt1.code,2);if(mode==='cancel'){assert.equal(receipt2,null);assert.equal(seal.firstUseCancelled,true)}else{assert.equal(receipt2.ready,true);assert.equal(receipt2.code,0)}
 const trace=fs.readFileSync(path.join(run,'provider-trace.jsonl'),'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);assert.equal(trace.filter(x=>x.event==='intercepted'||x.event==='blocked-external').length,0);
 assert.equal(fs.readFileSync(path.join(a.root,'synthetic-startup-attempt'),'utf8'),mode==='cancel'?'first':'second');
 assert.ok(!fs.readFileSync(a.configFile,'utf8').includes('VI_R23_KEEP'));
 const proof={schema:'vi-r23-first-use-retry/1',actualWindowsHostCore:true,desktop:'synthetic process NOT native UI',generation:1,mode,roots:1,retryCallbacks:records,receipt1,receipt2,zeroActualProviderCalls:true,zeroInterceptedRequests:true,seal:seal.seal,hostPortClosed:seal.hostPortClosed,corePortClosed:seal.corePortClosed};fs.writeFileSync(path.join(output,'retry-proof.json'),JSON.stringify(proof,null,2));console.log(JSON.stringify(proof));
}catch(e){fs.writeFileSync(path.join(output,'retry-failure.json'),JSON.stringify({error:e.message,records},null,2));throw e}finally{if(session)try{await session.abortOwned()}catch{}}
