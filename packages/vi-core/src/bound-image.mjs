// Trusted Host configuration supplies explicit roots and content pins.
// Neither tool arguments nor legacy links are filesystem paths.
import {lstatSync,realpathSync,constants} from 'node:fs'
import {open} from 'node:fs/promises'
import {isAbsolute,resolve,join} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
const requireOk=v=>{if(!v)throw Error('VI_MEDIA_DENIED')}
const safe=/^[A-Za-z0-9][A-Za-z0-9_-]{0,62}\.png$/
const slots=new Map()
export function openCatalog(config,attachments){
  const {sessionId,principalDigest,roots,items}=config
  requireOk(typeof sessionId==='string'&&sessionId&&/^[a-f0-9]{64}$/.test(principalDigest))
  requireOk(Array.isArray(items)&&items.length<=4096)
  const files=new Map()
  const limit=attachments.imageLimits.maxImageBytes
  requireOk(Number.isSafeInteger(limit)&&limit>0&&attachments.imageLimits.mediaTypes.includes('image/png'))
  for(const {file,root,sha256,legacy} of items){
    requireOk(typeof file==='string'&&safe.test(file)&&!files.has(file)&&/^[a-f0-9]{64}$/.test(sha256))
    requireOk(Object.hasOwn(roots,root)&&isAbsolute(roots[root]))
    const dir=resolve(roots[root])
    requireOk(realpathSync.native(dir)===dir&&lstatSync(dir).isDirectory())
    requireOk(legacy===undefined)
    files.set(file,{dir,sha256})
  }
  const permits=(agent,principal,file)=>agent?.session?.id===sessionId&&principal===principalDigest&&files.has(file)
  return {
    permits,
    async save(agent,principal,file,current){
      requireOk(current()&&permits(agent,principal,file))
      const {dir,sha256}=files.get(file),path=join(dir,file)
      requireOk(lstatSync(path).isFile()&&realpathSync.native(path)===path)
      const fd=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0))
      let data
      try{
        const stat=await fd.stat()
        requireOk(stat.isFile()&&stat.nlink===1&&stat.size>8)
        if(stat.size>limit)throw Error('VI_MEDIA_TOO_LARGE')
        data=Buffer.alloc(stat.size)
        for(let n=0;n<data.length;){
          requireOk(current())
          const {bytesRead:count}=await fd.read(data,n,data.length-n,n)
          requireOk(count>0)
          n+=count
        }
        requireOk((await fd.stat()).size===stat.size&&data.subarray(0,8).toString('hex')==='89504e470d0a1a0a')
        requireOk(createHash('sha256').update(data).digest('hex')===sha256)
      }finally{await fd.close()}
      requireOk(current())
      const ref=await attachments.saveImage({data,mediaType:'image/png',name:file})
      requireOk(current()&&ref?.attachmentId)
      return ref
    }
  }
}
export function reserve(childId,run){
  requireOk(!slots.has(childId))
  slots.set(childId,run)
  return ()=>slots.delete(childId)
}
// Shared lease guard. DSH preset-scoped guards do not inherit into a child.
export function authorizeReservedDelivery(exec){
  const run=slots.get(exec.agent?.session?.id);
  if(!run||!run.current()||exec.name!=='send_image'||exec.arguments?.file!==run.file||
    Object.keys(exec.arguments??{}).length!==1||typeof exec.callId!=='string'||!exec.callId||
    run.used||(run.sent&&(run.authorizedChild!==exec.agent||run.sentCallId!==exec.callId)))return false;
  run.sent=true;run.authorizedChild=exec.agent;run.sentCallId=exec.callId;return true;
}
// Install only in the dedicated child preset. Registration grants no file access.
export const inject=['tools','agentPresets']
export function apply(ctx){
  ctx.tools.guard(exec=>{
    if(ctx.agentPresets.presetForSession(exec.agent.session)!=='vi-media-worker'||!authorizeReservedDelivery(exec))
      return 'media worker may only send its reserved image once';
    return undefined;
  });
  ctx.tools.register({
    name:'send_image',description:'Deliver the one authorized image.',
    parameters:{type:'object',additionalProperties:false,properties:{file:{type:'string'}},required:['file']},
    output:{
      schema:{type:'object',properties:{receipt:{type:'string'}},required:['receipt'],additionalProperties:false},
      render:()=>[{type:'text',text:'image submitted'}],
      presentationMeta:({file},{receipt})=>({viImageDelivery:{schema:'vi-send-image/1',ok:true,file,receipt}})
    },
    async execute(args,exec){
      const run=slots.get(exec.agent?.session?.id)
      const checks=[ctx.agentPresets.presetForSession(exec.agent.session)==='vi-media-worker',!!run,!!run?.current(),!!run?.sent,run?.authorizedChild===exec.agent&&run?.sentCallId===exec.callId,!run?.used,args.file===run?.file,Object.keys(args).length===1]
      if(checks.some(v=>!v))throw Error('VI_MEDIA_DENIED_'+checks.map(v=>v?'1':'0').join(''))
      run.used=true
      run.ref=await run.save()
      requireOk(run.current())
      run.receipt=randomUUID()
      return {receipt:run.receipt}
    }
  })
}
