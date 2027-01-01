import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const entry=fileURLToPath(new URL('../scripts/vi-launch/start-local.mjs',import.meta.url));
const sdk=process.env.VI_LOCAL_TEST_SDK,build=process.env.VI_LOCAL_TEST_BUILD;
const skip=process.platform!=='win32'||!sdk||!build;
const parent=()=>fs.mkdtempSync(path.join(os.tmpdir(),'vi-local-preview-test-'));
const run=(root,extra=[])=>spawnSync(process.execPath,[entry,'--data-root',root,'--build-dir',build,'--sdk-package',sdk,...extra],{encoding:'utf8',windowsHide:true,timeout:30000});
const hash=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const prepared=(folder)=>{const root=path.join(folder,'data'),r=run(root,['--prepare-only']);assert.equal(r.status,0,r.stderr);return root};
test('fresh prepare creates only the pinned runtime, route and empty subjects; second prepare is idempotent',{skip},()=>{
 const root=prepared(parent());const marker=path.join(root,'preview-owner.json'),runtime=path.join(root,'runtime.json');const before=[hash(marker),hash(runtime)];const j=JSON.parse(fs.readFileSync(runtime,'utf8'));assert.equal(j.schema,'vi-adoption-runtime/1');assert.equal(j.providerPlugin,undefined);assert.equal(hash(j.coreExe),j.sha256.coreExe);assert.equal(hash(j.desktopExe),j.sha256.desktopExe);assert.equal(fs.readdirSync(path.join(root,'subjects')).length,0);assert.equal(run(root,['--prepare-only']).status,0);assert.deepEqual([hash(marker),hash(runtime)],before);
});
test('unowned data directory is rejected without changing its content',{skip},()=>{
 const root=parent(),sentinel=path.join(root,'do-not-touch.txt');fs.writeFileSync(sentinel,'fixture');const r=run(root,['--prepare-only']);assert.notEqual(r.status,0);assert.match(r.stderr,/VI_LOCAL_DATA_ROOT_NOT_THIS_PREVIEW/);assert.deepEqual(fs.readdirSync(root),['do-not-touch.txt']);assert.equal(fs.readFileSync(sentinel,'utf8'),'fixture');
});
test('modified connection route cannot be silently overwritten',{skip},()=>{
 const root=prepared(parent()),route=path.join(root,'routes.json');fs.writeFileSync(route,'{"synthetic":"tampered"}');const before=hash(route);const r=run(root,['--prepare-only']);assert.notEqual(r.status,0);assert.match(r.stderr,/VI_LOCAL_ROUTE_CHANGED/);assert.equal(hash(route),before);
});
test('modified executable fails the existing runtime pin, no automatic repair',{skip},()=>{
 const root=prepared(parent()),p=path.join(root,'bin','core-dsh-adapter.exe');fs.appendFileSync(p,Buffer.from([0]));const before=hash(p);const r=run(root,['--prepare-only']);assert.notEqual(r.status,0);assert.match(r.stderr,/VI_ADOPT_RUNTIME_PIN/);assert.equal(hash(p),before);
});
test('invalid chosen individual is rejected before any actual launch',{skip},()=>{
 const root=prepared(parent());const r=run(root,['--individual','..']);assert.notEqual(r.status,0);assert.match(r.stderr,/VI_LOCAL_SELECT_INDIVIDUAL/);assert.equal(fs.readdirSync(path.join(root,'subjects')).length,0);
});

test('changed runtime manifest cannot be silently accepted even without changing binaries',{skip},()=>{
 const root=prepared(parent()),p=path.join(root,'runtime.json'),j=JSON.parse(fs.readFileSync(p,'utf8'));fs.writeFileSync(p,JSON.stringify(j));const before=hash(p);const r=run(root,['--prepare-only']);assert.notEqual(r.status,0);assert.match(r.stderr,/VI_LOCAL_RUNTIME_CHANGED/);assert.equal(hash(p),before);
});
test('external desktop path rejected even if copied hash and manifest commitment are made consistent',{skip},()=>{
 const root=prepared(parent()),p=path.join(root,'runtime.json'),j=JSON.parse(fs.readFileSync(p,'utf8')),m=path.join(root,'preview-owner.json'),mark=JSON.parse(fs.readFileSync(m,'utf8'));const external=path.join(parent(),'desktop-external.exe');fs.copyFileSync(j.desktopExe,external);j.desktopExe=external;fs.writeFileSync(p,JSON.stringify(j));mark.runtimeSha256=hash(p);fs.writeFileSync(m,JSON.stringify(mark));const r=run(root,['--prepare-only']);assert.notEqual(r.status,0);assert.match(r.stderr,/VI_LOCAL_RUNTIME_SCOPE/);
});

import {adoptIndividual} from '../scripts/vi-launch/lib/adopt-individual.mjs';
test('normal reopen rejects out-of-runtime subject config before child launch',{skip},()=>{
 const root=prepared(parent()),rt=JSON.parse(fs.readFileSync(path.join(root,'runtime.json'),'utf8'));
 const a=adoptIndividual({runtime:rt,parent:path.join(root,'subjects'),provider:'deepseek-official',model:'deepseek-flash'});
 const cfg=JSON.parse(fs.readFileSync(a.configFile,'utf8'));const outside=path.join(parent(),'core-outside.exe');fs.copyFileSync(rt.coreExe,outside);cfg.coreExe=outside;fs.writeFileSync(a.configFile,JSON.stringify(cfg));
 const before=hash(a.configFile);const r=run(root);assert.notEqual(r.status,0);assert.match(r.stderr,/VI_LOCAL_SUBJECT_CONFIG_SCOPE/);assert.equal(hash(a.configFile),before);assert.equal(fs.existsSync(path.join(a.root,'launch-runs')),false);
});
