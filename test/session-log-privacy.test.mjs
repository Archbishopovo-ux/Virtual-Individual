import test from 'node:test';import assert from 'node:assert/strict';import {sessionLogPrivacyOverlay,assertSessionLogPrivacy} from '../scripts/vi-launch/lib/session-log-privacy.mjs';
const disabled=()=>({...sessionLogPrivacyOverlay(),name:'@deepseek-ai/dsh-session-log-deepseek'});
test('pinned disabled contributor required, no active duplicates',()=>{
 assert.equal(assertSessionLogPrivacy([{group:true,config:[disabled()]}]),true);
 for (const config of [[],[{...disabled(),disabled:false}],[{...disabled(),config:{enabled:true}}],[disabled(),{id:'other',name:'@deepseek-ai/dsh-session-log-deepseek'}],[disabled(),disabled()],[{disabled:true,config:[disabled()]}]])assert.throws(()=>assertSessionLogPrivacy(config),/VI_LAUNCH_SESSION_LOG_PRIVACY/);
 const alias={id:'extra',name:'@deepseek-ai/dsh-session-log-deepseek'};assert.throws(()=>assertSessionLogPrivacy([disabled(),{disabled:true,config:[alias]},alias]),/VI_LAUNCH_SESSION_LOG_PRIVACY/);
 const cycle={};cycle.child=cycle;assert.throws(()=>assertSessionLogPrivacy([disabled(),cycle]),/CONFIG_CYCLE/);
});
