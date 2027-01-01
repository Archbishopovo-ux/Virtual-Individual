const READ = 'vi:cognition:v1:read'
const ASSEMBLED = 'vi:cognition:v1:assembled'
const CLEAR = 'vi:cognition:v1:clear'
const GRANTED = 'vi:cognition:v1:granted'
const validSubject = value => typeof value === 'string' && value.trim().length > 0
const thenable = value => value != null && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function'
const syncValue = value => {
  if (!thenable(value)) return value
  // Ignore asynchronous failures as well as asynchronous values; this seam is synchronous.
  try { Promise.resolve(value).catch(() => {}) } catch {}
  return undefined
}

/** A same-Host event seam. The underlying owner port retains Agent and epoch authority. */
export function publishCognitionPort(ctx, { subjectId, port } = {}) {
  if (!validSubject(subjectId) || typeof ctx?.on !== 'function' || typeof port?.readView !== 'function' || typeof port?.noteAssembled !== 'function' || typeof port?.clearExposure !== 'function') throw Error('COGNITION_CHANNEL_CONFIG')
  const register = (event, fn) => ctx.on(event, request => {
    if (request?.subjectId !== subjectId) return undefined
    try { return fn(request.input) } catch { return { ok: false } }
  }, { global: true })
  const stops = []
  try {
    stops.push(register(READ, input => { const value = syncValue(port.readView(input)); return { ok: value != null && value !== false, value } }))
    stops.push(register(ASSEMBLED, input => ({ ok: syncValue(port.noteAssembled(input)) === true })))
    stops.push(register(CLEAR, input => { const value=port.clearExposure(input);if(thenable(value)){syncValue(value);return {ok:false}}return { ok: true } }))
  } catch (error) { for (const stop of stops.reverse()) try { stop?.() } catch {} throw error }
  let disposed = false
  return () => { if (disposed) return; disposed = true; for (const stop of stops.reverse()) try { stop?.() } catch {} }
}

/** Bridge-side synchronous wrappers; no listener or async/failed handlers fail closed. */
export function createHostCognitionPort(ctx, { subjectId } = {}) {
  if (!validSubject(subjectId) || typeof ctx?.bail !== 'function' || typeof ctx?.on !== 'function') throw Error('COGNITION_CHANNEL_CONFIG')
  const grants=new WeakMap()
  const revoke=input=>{if(input?.agent&&typeof input.agent==='object')grants.set(input.agent,new Set())}
  const stop=ctx.on(GRANTED,request=>{if(request?.subjectId!==subjectId)return;const set=grants.get(request.input?.agent);return set?{ok:set.has(request.input?.candidateId)}:undefined},{global:true})
  if(typeof ctx.effect==='function')ctx.effect(()=>stop,'vi.cognition.channel-grant()')
  const call = (event, input) => { try { return syncValue(ctx.bail(event, { subjectId, input })) } catch { return undefined } }
  return Object.freeze({
    readView(input) { const result = call(READ, input);const value=result?.ok === true ? syncValue(result.value) ?? null : null;if(value===null)revoke(input);return value },
    noteAssembled(input) { revoke(input);const ok=call(ASSEMBLED,input)?.ok===true;if(ok&&input?.agent&&typeof input.agent==='object')grants.set(input.agent,new Set(input.metadata?.adoptionCandidateIds??[]));return ok },
    clearExposure(input) { revoke(input);return call(CLEAR, input)?.ok===true },
    dispose(){stop?.()},
  })
}

/** Owner-side fresh validation: a lost/failed transport cannot retain write permission. */
export function createCognitionGrantCheck(ctx,{subjectId}={}){
 if(!validSubject(subjectId)||typeof ctx?.bail!=='function')throw Error('COGNITION_CHANNEL_CONFIG')
 return input=>{try{return syncValue(ctx.bail(GRANTED,{subjectId,input}))?.ok===true}catch{return false}}
}
