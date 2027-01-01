// Existing bound launch remains the only normal runtime entry. --adopt creates a
// new independent local root from explicit choices and an application-owned runtime manifest.
import fs from 'node:fs';import path from 'node:path';
import {openIndividual} from './lib/individual-launcher.mjs';
import {adoptIndividual,parseAdoptionArgs,readAdoptionRuntime} from './lib/adopt-individual.mjs';
import {adoptFromWindow,parseAdoptionUIArgs} from './lib/adoption-window.mjs';
import {adoptFromFirstUse} from './lib/first-use-window.mjs';
let file=process.argv[2],prepare=false,initialDraft='',recover=null,preconnectAccountConsent=false,loginGate=null;
if(file==='--first-use'){
 const a=await adoptFromFirstUse(parseAdoptionUIArgs(process.argv.slice(3)));
 if(a===null){console.log('VI_ADOPTION_CANCELLED');prepare=true}
 else{file=a.configFile;initialDraft=a.initialDraft;recover=a.recover;preconnectAccountConsent=a.preconnectAccountConsent===true;loginGate=a.gate??null;console.log('VI_ADOPTED',JSON.stringify({root:a.root,subjectId:a.identity.id,launchConfig:file}))}
}else if(file==='--adopt-ui'){
 const a=await adoptFromWindow(parseAdoptionUIArgs(process.argv.slice(3)));
 if(a===null){console.log('VI_ADOPTION_CANCELLED');prepare=true}
 else{file=a.configFile;console.log('VI_ADOPTED',JSON.stringify({root:a.root,subjectId:a.identity.id,launchConfig:file}))}
}else if(file==='--adopt'){
 const {options:o,prepareOnly}=parseAdoptionArgs(process.argv.slice(3));const a=adoptIndividual({runtime:readAdoptionRuntime(o.runtime),parent:o.parent,provider:o.provider,model:o.model,reasoningEffort:o.reasoning,memoryProvider:o['memory-provider'],memoryModel:o['memory-model'],memoryReasoning:o['memory-reasoning'],displayName:o.name,responseLanguage:o.language,timeZone:o.timezone});
 file=a.configFile;console.log('VI_ADOPTED',JSON.stringify({root:a.root,subjectId:a.identity.id,launchConfig:file}));prepare=prepareOnly;
}else if(process.argv.length!==3)throw Error('VI_LAUNCH_CONFIG_REQUIRED');
if(!prepare){
let cfg,session;try{if(!file||!path.isAbsolute(file))throw Error('VI_LAUNCH_CONFIG_REQUIRED');
const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>65536||fs.realpathSync.native(file)!==file)throw Error('VI_LAUNCH_CONFIG_INVALID');
cfg=JSON.parse(fs.readFileSync(file,'utf8'));if(cfg.schema!=='vi-individual-launch-config/1'||path.dirname(file)!==cfg.root)throw Error('VI_LAUNCH_CONFIG_SCOPE');
session=await openIndividual(cfg)}catch(e){if(recover){await recover(initialDraft,false);throw Error(e?.message==='VI_MEMORY_ADMISSION_REQUIRED'?'VI_MEMORY_ADMISSION_REQUIRED':'VI_FIRST_USE_HOST_FAILED')}throw e}
if(session.role==='reopened'){if(recover)await recover(initialDraft,false);console.log('VI_REOPENED');process.exitCode=0}
else if(session.role==='busy'){if(recover)await recover(initialDraft,false);console.log('VI_START_OR_SHUTDOWN_IN_PROGRESS');process.exitCode=2}
else if(session.role==='primary'){const result=await session.startDesktop(initialDraft,recover,preconnectAccountConsent,loginGate);console.log('VI_CLEAN_EXIT',JSON.stringify(result));}
}
