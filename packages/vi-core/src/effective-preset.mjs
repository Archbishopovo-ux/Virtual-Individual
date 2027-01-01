/** Resolve the current adopted preset; Session header only records its creation baseline. */
export function effectivePreset(ctx,agent){
  const session=agent?.session;
  if(!session)return null;
  let projections;
  try { projections=ctx?.sessionProjections; } catch { /* Legacy host: use its durable selection log. */ }
  if(typeof projections?.stateOf==='function'){
    try { const value=projections.stateOf(session,'agentPreset');return typeof value==='string'&&value?value:null; }
    catch { return null; }
  }
  if(typeof session.snapshotEvents==='function'){
    try {
      const events=session.snapshotEvents();if(!Array.isArray(events))return null;
      const selected=events.findLast(e=>e?.type==='agent-preset/selected');
      if(selected){const value=selected.data?.agentPreset;return typeof value==='string'&&value?value:null;}
    }catch { return null; }
  }
  const initial=session.header?.agentPreset;
  return typeof initial==='string'&&initial?initial:null;
}
