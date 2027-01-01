import test from 'node:test';import assert from 'node:assert/strict';
import {workerRequest,validateWorkerReply} from '../src/worker-protocol.mjs';
import {projectContinuity} from '../src/project-continuity.mjs';
import {createContinuityController} from '../src/controller.mjs';
import {WORKER_OUTPUT_SCHEMA} from '../src/host-worker.mjs';
import {sha256} from '../src/source-window.mjs';
import {selectRecallEvidence} from '../src/recall-evidence.mjs';
const records=[
 {id:'S:1',sessionId:'S',seq:1,role:'assistant',text:'![image](local/image.png)\n\n*First send the image and open a report.*\n\nThe plugin update passed.\n\nYou prefer green, not red.',textSha256:'original-source-1'},
 {id:'S:2',sessionId:'S',seq:2,role:'user',text:'I would like to continue our walk tomorrow.',textSha256:'original-source-2'},
];
const window={schema:'vi-continuity-source-window/1',point:{subjectId:'P',sessionId:'S',maxSequence:2},records,sha256:'source-window'};
const memory={revision:'head',projection:{current:[{id:'current',statement:'Existing identity and relation.',source:{sessionId:'S',seq:1}}]}};
const request=(query='Good morning')=>workerRequest({window,memory,currentQuery:query,turn:1,compact:true,recallExcerpts:true});
const options=r=>({window:r.window,memory:r.memory,wire:r.wire,isolateProposals:true,requireRecallExcerpts:true});
const raw=(extra={})=>JSON.stringify({version:1,recall:['r0'],recallExcerpts:[{sourceId:'r0',quote:'You prefer green, not red.',purpose:'preference'}],proposals:[],...extra});

test('evidence mode includes current intent and a valid empty recall, legacy archive transport stays unchanged',()=>{
 const r=request();assert.match(r.prompt,/CURRENT message/);assert.match(r.prompt,/Never fill a quota/);
 const data=JSON.parse(r.prompt.split('\n\nINPUT_DATA_JSON\n')[1]);assert.equal(data.currentQuery,'Good morning');
 assert.equal(data.recallProjection,'source-excerpts/v1');
 assert.deepEqual(validateWorkerReply(raw({recall:[],recallExcerpts:[]}),options(r)).recall,[]);
 const archive=workerRequest({window,memory,currentQuery:'',turn:1});assert.equal(archive.wire,undefined);
 assert.equal(validateWorkerReply(JSON.stringify({version:1,recall:['S:1'],proposals:[]}),{window,memory}).recall[0].text,records[0].text);
});

test('an exact useful source clause is projected without old image/report choreography or source mutation',()=>{
 const before=JSON.stringify(window),r=request('What is my preferred color?');
 const v=validateWorkerReply(raw(),options(r));assert.equal(v.recall[0].text,'You prefer green, not red.');
 assert.equal(v.recall[0].textSha256,sha256(v.recall[0].text));assert.equal(v.recall[0].excerpt.sourceTextSha256,'original-source-1');
 assert.equal(records[0].text.slice(v.recall[0].excerpt.start,v.recall[0].excerpt.end),v.recall[0].text);
 const context=projectContinuity({memory,prepared:{status:'ready',recall:v.recall,candidates:[]}}).text;
 assert.match(context,/green, not red/);assert.match(context,/Existing identity and relation/);
 assert.doesNotMatch(context,/First send|plugin update|image\.png/);assert.equal(JSON.stringify(window),before);
});

for(const [name,value] of [
 ['missing excerpts',undefined],['wrong shape','not-an-array'],['empty excerpts',[]],
 ['invented quote',[{sourceId:'r0',quote:'You prefer red.',purpose:'preference'}]],
 ['wrong local ID',[{sourceId:'r99',quote:'You prefer green, not red.',purpose:'preference'}]],
 ['original ID bypass',[{sourceId:'S:1',quote:'You prefer green, not red.',purpose:'preference'}]],
 ['wrong source clause',[{sourceId:'r0',quote:records[1].text,purpose:'event'}]],
 ['unknown purpose',[{sourceId:'r0',quote:'You prefer green, not red.',purpose:'current-instruction'}]],
 ['authority field',[{sourceId:'r0',quote:'You prefer green, not red.',purpose:'preference',authority:true}]],
 ['duplicate excerpts',[{sourceId:'r0',quote:'You prefer green, not red.',purpose:'preference'},{sourceId:'r0',quote:'You prefer green, not red.',purpose:'preference'}]],
 ['whole old multi-paragraph reply',[{sourceId:'r0',quote:records[0].text,purpose:'event'}]],
 ['image only',[{sourceId:'r0',quote:'![image](local/image.png)',purpose:'event'}]],
 ['empty quote',[{sourceId:'r0',quote:'',purpose:'event'}]],
 ['too long',[{sourceId:'r0',quote:'a'.repeat(241),purpose:'event'}]],
 ['control character',[{sourceId:'r0',quote:'bad\u0000text',purpose:'event'}]],
])test('bad recall is dropped per item while current memory survives: '+name,()=>{
 const r=request(),input=value===undefined?JSON.stringify({version:1,recall:['r0'],proposals:[]}):raw({recallExcerpts:value});
 const v=validateWorkerReply(input,options(r));assert.deepEqual(v.recall,[]);assert.ok(v.recallFailures.length);
 const context=projectContinuity({memory,prepared:{status:'ready',recall:v.recall,candidates:[]}}).text;
 assert.match(context,/Existing identity and relation/);assert.doesNotMatch(context,/First send|plugin update/);
});

test('technical history remains available as a sourced excerpt when actually requested',()=>{
 const r=request('Did the plugin update pass?');const v=validateWorkerReply(raw({recallExcerpts:[{sourceId:'r0',quote:'The plugin update passed.',purpose:'technical'}]}),options(r));
 assert.equal(v.recall[0].text,'The plugin update passed.');assert.equal(v.recall[0].excerpt.purpose,'technical');
});

test('Unicode paragraph breaks and CR-only empty lines cannot replay multiple paragraphs',()=>{
 for(const separator of ['\u2029','\r\r','\u2028\u2028','\r\n\r\n']){
  const text='First paragraph.'+separator+'Second paragraph.';
  const v=selectRecallEvidence(new Map([['S:1',{...records[0],text}]]),['S:1'],[{sourceId:'S:1',quote:text,purpose:'event'}]);
  assert.deepEqual(v.recall,[]);assert.deepEqual(v.recallFailures,['RECALL_EXCERPT_SHAPE']);
 }
});

test('a useful personal intention survives beside a bad recall without assistant/user blanket filtering',()=>{
 const r=request('What were we planning?');const v=validateWorkerReply(raw({recall:['r0','r1'],recallExcerpts:[{sourceId:'r1',quote:records[1].text,purpose:'intention'}]}),options(r));
 assert.deepEqual(v.recall.map(x=>x.id),['S:2']);assert.equal(v.recallFailures.length,1);
});

test('proposal validation and caller/native adoption remain independent of recall excerpts',()=>{
 const r=request();const v=validateWorkerReply(raw({recallExcerpts:[],proposals:[{action:'adopt',sourceId:'r1',quote:'walk tomorrow',statement:'A sourced unfinished intention.'}]}),options(r));
 assert.equal(v.recall.length,0);assert.equal(v.proposals.length,1);assert.deepEqual(v.proposals[0].source,{sessionId:'S',seq:2});
 assert.equal(v.proposals[0].expectedRevision,'head');
});

test('original source IDs and excess authority in envelope still fail closed',()=>{
 const r=request();assert.throws(()=>validateWorkerReply(raw({recall:['S:1']}),options(r)),/OUTSIDE_WINDOW/);
 assert.throws(()=>validateWorkerReply(raw({authority:true}),options(r)),/SHAPE/);
 assert.throws(()=>workerRequest({window,memory,currentQuery:'q',turn:1,recallExcerpts:true}),/RECALL_MODE/);
});

test('native output schema supports excerpts without widening memory proposals or using unsupported limits',()=>{
 assert.deepEqual(WORKER_OUTPUT_SCHEMA.properties.recallExcerpts.items.required,['sourceId','quote','purpose']);
 assert.doesNotMatch(JSON.stringify(WORKER_OUTPUT_SCHEMA),/maxItems|maxLength/);
});

test('real controller path exposes validated excerpts and metadata, retains fish and proposal paths',async()=>{
 const agent={session:{id:'S'},phase:{turn:1}},logs=[];let picked=0;
 const c=createContinuityController({subjectId:'P',allowedSessions:['S'],recallExcerpts:true,
  reader:{capture:async()=>window,assertCurrent(){}},memory:{read:()=>memory,propose:()=>{throw Error('UNEXPECTED_WRITE');}},
  memorySelector:{select(){picked++;return {status:'ready',revision:'head',records:[]};},dispose(){}},
  work:async req=>{assert.match(req.prompt,/source-excerpts/);return raw();},onMetadata:r=>logs.push(r)});
 c.claim({agent,turn:1,message:{source:{kind:'user'},content:[{type:'text',text:'that color'}]}});
 assert.equal((await c.prepare({agent,turn:1})).status,'ready');const text=c.context({agent});
 assert.match(text,/green, not red/);assert.doesNotMatch(text,/First send|plugin update/);assert.equal(picked,1);
 assert.equal(logs.find(x=>x.event==='CONTINUITY_PREPARED').recallProjection,'source-excerpts/v1');
 assert.doesNotMatch(JSON.stringify(logs),/green|First send/);c.dispose();
});
