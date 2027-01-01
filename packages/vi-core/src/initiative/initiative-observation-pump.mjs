/** One observation slot is a transport budget/deduplication key, not a decision to speak. */
export function createObservationPump({readObservation,observe,clock=Date.now,sampleMs,intervalMs=1000,onError=()=>{},setTimer=setInterval,clearTimer=clearInterval}){
 if(!Number.isSafeInteger(sampleMs)||sampleMs<1||!Number.isSafeInteger(intervalMs)||intervalMs<1)throw TypeError('OBSERVATION_CADENCE_REQUIRED');
 let timer=null,busy=false,stopped=false,lastSlot=null;
 async function tick(){
  if(stopped||busy)return 'busy-or-stopped';
  const at=clock();
  if(!Number.isFinite(at)||at<0)return 'invalid-clock';
  const slot=Math.floor(at/sampleMs);
  if(lastSlot!==null&&slot<=lastSlot)return 'same-slot';
  busy=true;
  try{
   const observation=await readObservation({observationId:'clock-slot:'+slot});
   if(!observation)return 'unbound';
   if(stopped)return 'stopped';
   const outcome=await observe(observation);
   if(outcome!=='busy'&&outcome!=='ineligible'&&outcome!=='stale')lastSlot=slot;
   return outcome;
  }catch(e){onError(e);return 'error';}
  finally{busy=false;}
 }
 function start(){if(timer!==null)return;stopped=false;timer=setTimer(()=>{void tick()},intervalMs);timer?.unref?.();}
 function stop(){stopped=true;if(timer!==null)clearTimer(timer);timer=null;}
 return {tick,start,stop};
}