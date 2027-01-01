// The pinned DSH package enables canonical log upload by default. This VI host does not
// need its independent upload field or subagent-parent attribution header. Keep the
// adapter and its normal selected model context; prevent the contributor from loading.
const pluginId='session-log-deepseek';
const pluginName='@deepseek-ai/dsh-session-log-deepseek';
export const sessionLogPrivacyOverlay=()=>({id:pluginId,disabled:true,config:{enabled:false}});
export function assertSessionLogPrivacy(effective){
 let pinnedDisabled=0,active=0;
 const seen=new WeakSet();
 function visit(v,ancestorDisabled=false){
  if(!v||typeof v!=='object')return;
  // Shared YAML aliases can be reached beneath both active and disabled paths;
  // traverse every placement, but reject cycles rather than skipping active aliases.
  if(seen.has(v))throw Error('VI_LAUNCH_PRIVACY_CONFIG_CYCLE');seen.add(v);
  const inactive=ancestorDisabled||v.disabled===true;
  const match=v.id===pluginId||v.name===pluginName;
  if(match&&!inactive)active++;
  if(v.id===pluginId&&v.name===pluginName&&v.disabled===true&&v.config?.enabled===false&&!ancestorDisabled)pinnedDisabled++;
  for(const child of Object.values(v))visit(child,inactive);
  seen.delete(v);
 }
 visit(effective);
 if(active!==0||pinnedDisabled!==1)throw Error('VI_LAUNCH_SESSION_LOG_PRIVACY');
 return true;
}
