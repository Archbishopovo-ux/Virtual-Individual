import {execFileSync,spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
const root=fs.realpathSync.native(fs.mkdtempSync(path.join(tmpdir(),'vi-r24-entry-')))
const file=n=>path.join(root,n)
const sha=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex')
const cliPackage=fs.realpathSync.native(process.argv[2]),node=process.execPath
const desktopExe=file('test-window.exe'),coreExe=file('core-dsh-adapter.exe')
execFileSync('rustc',['--edition=2021','test/connection-window.rs','-o',desktopExe])
fs.copyFileSync(process.argv[3],coreExe)
fs.mkdirSync(file('subjects'))
const runtime={schema:'vi-adoption-runtime/1',node,cliPackage,desktopExe,coreExe,sha256:{node:sha(node),desktopExe:sha(desktopExe),coreExe:sha(coreExe),cliManifest:sha(path.join(cliPackage,'package.json'))}}
fs.writeFileSync(file('runtime.json'),JSON.stringify(runtime))
fs.writeFileSync(file('routes.json'),JSON.stringify({schema:'vi-first-use-routes/1',preferredIndex:null,routes:[{provider:'deepseek-official',model:'deepseek-flash',costNotice:'Synthetic only'}]}))
const r=spawnSync(node,['--import',new URL('connection-child.mjs',import.meta.url).href,'scripts/vi-launch/launch-individual.mjs','--first-use','--parent',file('subjects'),'--routes',file('routes.json'),'--runtime',file('runtime.json')],{env:{...process.env,VI_TEST_TRACE:file('trace')},encoding:'utf8',timeout:120000})
assert.equal(fs.readdirSync(file('subjects')).length,1)
assert.ok(r.stdout.includes('VI_ADOPTED')&&!/VI_R24_KEEP|dummy-only/.test(r.stdout+r.stderr))
const trace=fs.existsSync(file('trace'))?fs.readFileSync(file('trace'),'utf8'):''
assert.ok(!trace.includes('blocked'))
if(process.platform==='win32'){
 assert.equal(r.status,0);assert.ok(trace.includes('models')&&r.stdout.includes('"seal":true')&&r.stdout.includes('"desktopGone":true'))
 console.log('PASS real launcher + dummy UI + Host + Core, seal')
}else{
 assert.ok(r.status!==0&&r.stderr.includes('VI_MEMORY_ADMISSION_REQUIRED')&&!trace)
 console.log('BLOCKED real --first-use: one root, Host create rejected, no provider request; production Windows lease required')
}
console.log('isolated evidence',root)
