// The local preview has one explicitly selected production route and no workbench,
// media or initiative. A subject's persisted launch.json is not another runtime owner.
const exact=(o,keys)=>o!==null&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const keys=['schema','root','node','cliPackage','coreExe','desktopExe','model','modelChoices','memoryWorker','workbenchWorker','initiative'];
const routeKeys=['provider','model'];
export function validatePreviewLaunchConfig(config,{root,runtime,route}){
 const need=v=>{if(!v)throw Error('VI_LOCAL_SUBJECT_CONFIG_SCOPE')};
 need(exact(config,keys)&&config.schema==='vi-individual-launch-config/1'&&config.root===root);
 for(const k of ['node','cliPackage','coreExe','desktopExe'])need(config[k]===runtime[k]);
 const validRoute=o=>exact(o,routeKeys)&&o.provider===route.provider&&o.model===route.model;
 need(validRoute(config.model)&&Array.isArray(config.modelChoices)&&config.modelChoices.length===1&&validRoute(config.modelChoices[0]));
 const w=config.memoryWorker;
 need(exact(w,[...routeKeys,'reasoningEffort','maxTokens'])&&w.provider===route.provider&&w.model===route.model&&w.reasoningEffort==='off'&&w.maxTokens===2048);
 need(config.workbenchWorker===null&&config.initiative===false);
 return true;
}
