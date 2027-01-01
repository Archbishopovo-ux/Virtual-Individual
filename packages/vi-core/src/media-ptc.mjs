import {createRequire} from 'node:module'
import {createHash} from 'node:crypto'
import {readFileSync,realpathSync} from 'node:fs'

// Same pinned alpha.1 implementation and scoped registration identity as M6.
export function pinnedRoot(tools,agent){
  const file=realpathSync(createRequire(process.env.VI_DSH_PACKAGE_JSON).resolve('@deepseek-ai/dsh-tool-registry-ptc'))
  if(createHash('sha256').update(readFileSync(file)).digest('hex')!=='a073cbf454814672acca052e0a209eed3a28cc59dda118354cf27201c4536776')
    throw Error('MEDIA_PTC_PIN')
  const {PtcToolRegistry}=createRequire(import.meta.url)(file)
  const root=tools.selectBaseRoot(agent)
  return root instanceof PtcToolRegistry?root:null
}
export function checkMediaStep(tools,agent,step){
  const root=pinnedRoot(tools,agent)
  if(!root||!step||step.agent!==agent||!root.declaredBy(step))throw Error('MEDIA_PTC_STEP')
  const direct=tools.getAll(agent).map(t=>t.name)
  const bindings=root.bindings(agent,step),name='VI_request_image'
  const found=bindings.filter(t=>t.name===name)
  if(!direct.includes('run_code')||direct.includes(name)||direct.includes('send_image')||
     bindings.some(t=>t.name==='send_image')||found.length!==1||found[0]!==tools.getRegistration(name,agent))
    throw Error('MEDIA_PTC_BINDINGS')
}
