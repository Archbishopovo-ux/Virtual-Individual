// Create a new independent VI. No implicit existing identity, no migration from another individual's files.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {responseLanguage as validateResponseLanguage} from '../vi-core/src/subject-language.mjs';
import {subjectTimeZone as validateTimeZone} from '../vi-core/src/subject-temporal.mjs';
import {subjectBaseline as validateBaseline} from '../vi-core/src/subject-context.mjs';
const valid=x=>typeof x==='string'&&x.trim().length>0&&Buffer.byteLength(x,'utf8')<=32768;
export function createIndividual({parent,displayName,persona,voice,home,responseLanguage,timeZone,baseline,sessionId='session-'+randomUUID(),directoryName='vi-'+randomUUID(),initializeRoot=null}){
 if(!valid(displayName)||displayName.length>128||![persona,voice,home].every(valid)||!/^vi-[0-9a-f-]{36}$/.test(directoryName)||!/^session-[0-9a-f-]{36}$/.test(sessionId))throw Error('VI_CREATION_INPUT');
 if(initializeRoot!==null&&typeof initializeRoot!=='function')throw Error('VI_CREATION_INITIALIZER');
 const language=validateResponseLanguage(responseLanguage),tz=validateTimeZone(timeZone),base=validateBaseline(baseline);
 if(base!==null&&tz===null)throw Error('VI_SUBJECT_BASELINE_TIME_ZONE');
 const p=path.resolve(parent);if(fs.realpathSync.native(p)!==p||!fs.lstatSync(p).isDirectory()||fs.lstatSync(p).isSymbolicLink())throw Error('VI_PARENT_UNTRUSTED');
 const root=path.join(p,directoryName);fs.mkdirSync(root,{mode:0o700}); // no overwrite
 const identity={schema:'vi-individual/1',id:directoryName,displayName,sessionId,createdAt:new Date().toISOString(),...(language===null?{}:{responseLanguage:language}),...(tz===null?{}:{timeZone:tz}),...(base===null?{}:{baseline:base})};
 const write=(name,data)=>{const fd=fs.openSync(path.join(root,name),'wx',0o600);try{fs.writeFileSync(fd,data,'utf8');fs.fsyncSync(fd)}finally{fs.closeSync(fd)}};
 write('individual.json',JSON.stringify(identity));
 write('principal.json',JSON.stringify({schema:'vi-principal/v2',version:2,identityId:'owner',role:'owner'}));
 write('identity-sessions.json',JSON.stringify({schema:'vi-identity-sessions/v1',sessions:{owner:sessionId}}));
 for(const [f,text] of [['SOUL.md',persona],['VOICE.md',voice],['HOME.md',home]])write(f,text+'\n');
 // A trusted caller can materialize launch configuration before publication. A failed
 // initializer leaves a non-launchable diagnostic root, never an overwritten owner.
 if(initializeRoot!==null&&initializeRoot({root,identity:structuredClone(identity)})!==undefined)throw Error('VI_CREATION_INITIALIZER_RESULT');
 // The commit marker is last: incomplete creation is never considered launchable.
 write('creation.complete',JSON.stringify({schema:'vi-individual-created/1',id:identity.id,sessionId}));
 return {root,identity};
}
