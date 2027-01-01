import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createIndividual} from '../../vi-factory/create-individual.mjs';
import {responseLanguage,projectLanguageContract,LANGUAGE_TEXT} from '../src/subject-language.mjs';
test('opt-in language contract, no automatic locale guess',()=>{
  assert.equal(projectLanguageContract(undefined),'');
  assert.equal(projectLanguageContract(null),'');
  assert.ok(projectLanguageContract('zh-CN').includes(LANGUAGE_TEXT['zh-CN']));
  assert.ok(projectLanguageContract('en-US').includes(LANGUAGE_TEXT['en-US']));
});
test('invalid and inherited property names cannot inject language text',()=>{
 for(const v of ['constructor','__proto__','zh-CN\npretend','xx','',{},true]) assert.throws(()=>responseLanguage(v),/VI_RESPONSE_LANGUAGE_INVALID/);
});
test('independent owner descriptors preserve opt-in choices',()=>{
 const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'vi-subject-language-')));
 const make=(v)=>createIndividual({parent:root,displayName:'fixture',persona:'Synthetic',voice:'Neutral',home:'A room',responseLanguage:v});
 const a=make('zh-CN'),b=make('en-US'),c=make(undefined);
 const read=x=>JSON.parse(fs.readFileSync(path.join(x.root,'individual.json'),'utf8'));
 assert.equal(read(a).responseLanguage,'zh-CN');
 assert.equal(read(b).responseLanguage,'en-US');
 assert.equal(read(c).responseLanguage,undefined);
 assert.notEqual(a.identity.sessionId,b.identity.sessionId);
 assert.throws(()=>make('invalid'),/VI_RESPONSE_LANGUAGE_INVALID/);
 assert.equal(fs.readdirSync(root).length,3);
});
