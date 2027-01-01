import {test} from 'node:test';import assert from 'node:assert/strict';
import {validateFirstUseRoutes,acceptFirstUseChoice,decodeFirstUseChoice,recoveryRoutes} from '../scripts/vi-launch/lib/first-use-window.mjs';
const route={provider:'fixture',model:'synthetic',costNotice:'test only; no fee'};
const routes=(rs=[route],p=null)=>({schema:'vi-first-use-routes/1',routes:rs,preferredIndex:p});
const choice=(index=0,draft='你好')=>({schema:'vi-first-use-choice/1',index,draft});
test('zero routes and absent explicit preferred connection are valid, no implicit choice',()=>{
 assert.deepEqual(validateFirstUseRoutes(routes([],null)),routes([],null));
 assert.throws(()=>acceptFirstUseChoice(routes([],null),choice()));
 assert.equal(validateFirstUseRoutes(routes()).preferredIndex,null);
 assert.deepEqual(acceptFirstUseChoice(routes(),choice()),{provider:'fixture',model:'synthetic',draft:'你好'})
});
test('reject invalid route metadata, duplicate, credential shape and missing cost information',()=>{
 for(const rs of [[{provider:'fixture',model:'synthetic'}],[{...route,apiKey:'x'}],[{...route,costNotice:''}],[route,route]])assert.throws(()=>validateFirstUseRoutes(routes(rs)));
 assert.throws(()=>validateFirstUseRoutes(routes([],0)));assert.throws(()=>validateFirstUseRoutes(routes([route],1)))
});
test('only explicit choice; preauthorized route cannot be switched on pipe',()=>{
 const r=routes([route,{...route,model:'other'}],0);
 assert.throws(()=>acceptFirstUseChoice(r,choice(1)));
 for(const c of [choice(0,''),choice(0,'\0'),choice(0,'字'.repeat(3000)),{...choice(),name:'override'},choice(9)])assert.throws(()=>acceptFirstUseChoice(r,c));
 assert.deepEqual(acceptFirstUseChoice(r,choice()),{provider:'fixture',model:'synthetic',draft:'你好'})
});
test('output cancellation, malformed, errors, and oversize fail closed',()=>{
 const r=routes();assert.equal(decodeFirstUseChoice(r,'',{code:0,signal:null}),null);
 assert.throws(()=>decodeFirstUseChoice(r,JSON.stringify(choice()),{code:2,signal:null}));
 assert.throws(()=>decodeFirstUseChoice(r,JSON.stringify(choice())+'\n{}',{code:0,signal:null}));
 assert.throws(()=>decodeFirstUseChoice(r,'x'.repeat(50001),{code:0,signal:null}));
 assert.deepEqual(decodeFirstUseChoice(r,JSON.stringify(choice()),{code:0,signal:null}),{provider:'fixture',model:'synthetic',draft:'你好'})
});

test('recovery route fixed to original choice; blocked mode exposes no route',()=>{
 const r=routes([route,{...route,model:'second'}],null);
 const c=acceptFirstUseChoice(r,choice(1,'保留草稿'));
 const retry=recoveryRoutes(r,c,true),blocked=recoveryRoutes(r,c,false);
 assert.deepEqual(retry,{schema:'vi-first-use-routes/1',routes:[{...route,model:'second'}],preferredIndex:0});
 assert.deepEqual(blocked,routes([],null));
 assert.deepEqual(acceptFirstUseChoice(retry,choice(0,'保留草稿')),c);
 assert.throws(()=>acceptFirstUseChoice(blocked,choice()));
 assert.throws(()=>recoveryRoutes(r,{provider:'x',model:'other'},true));
});

test('login-first accepts an explicit route with exactly empty draft and rejects auto-send',()=>{const r=routes([{provider:'deepseek-account',model:'deepseek-flash',costNotice:'authorized separately'}]);assert.deepEqual(acceptFirstUseChoice(r,choice(0,''),true),{provider:'deepseek-account',model:'deepseek-flash',draft:''});assert.throws(()=>acceptFirstUseChoice(r,choice(0,'not allowed'),true));assert.throws(()=>acceptFirstUseChoice(r,choice(0,'')));assert.equal(decodeFirstUseChoice(r,'',{code:0,signal:null},true),null);});
