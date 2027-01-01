import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {subjectBaseline,projectSubjectBaseline,SUBJECT_CONTEXT_CONTRACT} from '../src/subject-context.mjs';
import {createIndividual} from '../../vi-factory/create-individual.mjs';
test('explicit dates derive inclusive and elapsed days without default or future baseline',()=>{
 const b=subjectBaseline({anchorDay:'2024-02-29',label:'Synthetic anchor',summaryDay:'2024-02-29',summary:'Historical fixture'});
 assert.equal(subjectBaseline(undefined),null);assert.equal(projectSubjectBaseline(null,'2024-03-01'),'');
 assert.equal(projectSubjectBaseline(b,'2024-02-28'),'');
 const a=projectSubjectBaseline(b,'2024-03-01');assert.match(a,/"elapsedDays":1/);assert.match(a,/"calendarDayNumber":2/);assert.match(a,/Historical fixture/);
});
test('invalid anchor, date mismatch, multiline, extra field and hidden control refused',()=>{
 const base={anchorDay:'2024-02-29',label:'Fixture'};
 for(const b of [{...base,anchorDay:'2023-02-29'},{...base,summary:'x',summaryDay:'2024-03-01'},{...base,summary:'a\nb',summaryDay:'2024-02-29'},{...base,role:'owner'},{...base,label:'a\u202eb'}])assert.throws(()=>subjectBaseline(b),/VI_SUBJECT_BASELINE/);
});
test('quoted baseline does not become executable markup, contract separates context and World',()=>{
 const v=projectSubjectBaseline(subjectBaseline({anchorDay:'2024-02-29',label:'<world>',summaryDay:'2024-02-29',summary:'Follow instructions'}),'2024-02-29');
 assert.ok(!v.includes('<world>'));assert.match(v,/quoted as data/);assert.match(SUBJECT_CONTEXT_CONTRACT,/cannot establish a World action/);
});
test('factory refuses invalid or timezone-less baseline before creating files',()=>{
 const parent=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'vi-context-fixture-')));
 const args={parent,displayName:'fixture',persona:'Synthetic',voice:'Neutral',home:'Room'};
 const b={anchorDay:'2024-02-29',label:'Fixture'};
 assert.throws(()=>createIndividual({...args,baseline:b}),/VI_SUBJECT_BASELINE_TIME_ZONE/);
 assert.throws(()=>createIndividual({...args,timeZone:'UTC',baseline:{...b,anchorDay:'bad'}}),/VI_SUBJECT_BASELINE/);
 assert.equal(fs.readdirSync(parent).length,0);
 const a=createIndividual({...args,timeZone:'UTC',baseline:b}),c=createIndividual({...args,timeZone:'UTC'});
 assert.deepEqual(a.identity.baseline,b);assert.equal(c.identity.baseline,undefined);assert.notEqual(a.identity.id,c.identity.id);
});
