// A successful revalidation and spawn belong to the same JS callback.
export async function recoverWindow({draft,attempt,recover,baseline,page,current,spawnNext}){
 const same=async()=>{
  try{return current()&&baseline===await page()&&current()}catch{return false}
 }
 if(!await same()){
  await recover(draft,false)
  throw Error('VI_FIRST_USE_UNCERTAIN')
 }
 if(attempt!==1){
  await recover(draft,false)
  if(!await same())throw Error('VI_FIRST_USE_UNCERTAIN')
  return 'retry-failed'
 }
 const next=await recover(draft,true)
 if(next===null){
  if(!await same())throw Error('VI_FIRST_USE_UNCERTAIN')
  return 'cancelled'
 }
 if(typeof next!=='string'||!next.trim()||Buffer.byteLength(next)>8192||next.includes('\0'))throw Error('VI_FIRST_USE_RETRY_DRAFT')
 if(!await same()||!current()){
  await recover(next,false)
  throw Error('VI_FIRST_USE_UNCERTAIN')
 }
 spawnNext(next)
 return 'retry'
}
