import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {parseAdoptionUIArgs,readRoutes,acceptChoice,decodeChoice} from '../scripts/vi-launch/lib/adoption-window.mjs';
test('only explicit routes, no credential fields; bad or duplicate choices rejected',()=>{
 const p=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'vi-ui-routes-')));const file=path.join(p,'routes.json');
 const routes=[{provider:'test',model:'synthetic'}];
 fs.writeFileSync(file,JSON.stringify({schema:'vi-adoption-routes/1',routes}));assert.deepEqual(readRoutes(file),routes);
 for(const r of [[...routes,...routes],[{...routes[0],apiKey:'synthetic-only'}],[{provider:'',model:'x'}]]){fs.writeFileSync(file,JSON.stringify({schema:'vi-adoption-routes/1',routes:r}));assert.throws(()=>readRoutes(file))}
 assert.deepEqual(parseAdoptionUIArgs(['--runtime','r','--parent','p','--routes','o']),{runtime:'r',parent:'p',routes:'o'});
 assert.throws(()=>parseAdoptionUIArgs(['--runtime','r','--parent','p','--routes','o','--routes','x']));
 assert.deepEqual(acceptChoice(routes,{schema:'vi-adoption-choice/1',index:0,name:''}),{...routes[0],displayName:'VI'});
 for(const bad of [{index:1,name:''},{index:0,name:'x\n'},{index:0,name:'x',provider:'other'},{index:0,name:'x'.repeat(65)}])assert.throws(()=>acceptChoice(routes,{schema:'vi-adoption-choice/1',...bad}));
 assert.equal(decodeChoice(routes,'',{code:0,signal:null}),null);
 assert.throws(()=>decodeChoice(routes,'',{code:2,signal:null}));
 assert.throws(()=>decodeChoice(routes,'{}\n{}',{code:0,signal:null}));
 assert.deepEqual(decodeChoice(routes,JSON.stringify({schema:'vi-adoption-choice/1',index:0,name:'测试'}),{code:0,signal:null}),{...routes[0],displayName:'测试'});
});
