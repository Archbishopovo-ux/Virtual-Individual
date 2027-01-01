// Test-only. Inject transport isolation only into the official CLI child.
import cp from 'node:child_process'
import {syncBuiltinESMExports} from 'node:module'
const spawn=cp.spawn
cp.spawn=function(exe,args,opts){
 if(opts.env?.DSH_HOME&&args.includes('--host')){
  opts.env.TRACE=process.env.VI_TEST_TRACE
  args=['--import',new URL('connection-intercept.mjs',import.meta.url).href,...args]
 }
 return spawn.call(this,exe,args,opts)
}
syncBuiltinESMExports()
