import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {registerHooks} from 'node:module';
import {createHash} from 'node:crypto';
const packageJson=process.env.VI_DSH_PACKAGE_JSON;
if(typeof packageJson!=='string'||!path.isAbsolute(packageJson))throw Error('VI_RC2_HOST_PACKAGE_REQUIRED');
const manifest=JSON.parse(fs.readFileSync(packageJson,'utf8'));
if(manifest.name!=='@deepseek-ai/dsh'||manifest.version!=='0.3.0-rc.2')throw Error('VI_RC2_HOST_PIN_REQUIRED');
const root=fs.realpathSync(path.dirname(path.dirname(packageJson)));
const checks={
 'dsh-system-prompt':'8B77EB8261320DCDC956B2E0BE7164892BD37A2EA9707DF1BB3E731FDB01C16F',
 'dsh-agent-loop':'0FD3FDBA8BC06C1B88E364495B93EE19809F6EA55EB9D00AB52268B2DC3C14D0',
 'dsh-llm-deepseek':'01957EA15B98476D67B8C4E1F8BD1C48682FFDB6BC184E4AFE42289A120A8782'
};
const sha=s=>createHash('sha256').update(s).digest('hex').toUpperCase();
function one(s,a,b){
 const i=s.indexOf(a);if(i<0||s.indexOf(a,i+a.length)>=0)throw Error('VI_RC2_PATCH_ANCHOR_MISMATCH '+a);
 return s.slice(0,i)+b+s.slice(i+a.length);
}
const normalizePath=value=>process.platform==='win32'?value.toLowerCase():value;
const target=new Map();
for(const [name,hash] of Object.entries(checks)){
 const filename=path.join(root,name,'lib','index.js');
 const bytes=fs.readFileSync(filename);if(sha(bytes)!==hash)throw Error('VI_RC2_PIN_MISMATCH '+name);
 let s=bytes.toString('utf8').replace(/\r\n/g,'\n');
 if(name==='dsh-system-prompt'){
   s=one(s,'\tcontexts;\n','\tcontexts;\n\trequestContexts = new NamedEntries((name) => new Error("request context "+name+" already registered"));\n');
   s=one(s,'this.contexts.isEmpty() &&','this.contexts.isEmpty() && this.requestContexts.isEmpty() &&');
   s=one(s,'var SystemPrompt = class extends Service {','var SystemPrompt = class extends Service {\n\trequestContextVersion;');
   s=one(s,'\tsuppressRuntimeContext() {',[
     '\trequestContext(context) {',
     '\t\tif(this.requestContextVersion!==1) throw Error("request-context/v1 consumer is unavailable");',
     '\t\tif(!Number.isFinite(context.order)) throw TypeError("request-context order must be finite");',
     '\t\treturn this.layers.effect(this.ctx, layer=>layer.requestContexts.insert(context.name,context), {label:"systemPrompt.requestContext()"});',
     '\t}',
     '\tenableRequestContext(version) { if(version!==1) throw Error("unsupported request-context version"); this.requestContextVersion=version; }',
     '\tresolveRequestContext(assembly, context) {',
     '\t\tconst providers=this.layers.merge(context.scope, layer=>layer.requestContexts);',
     '\t\tconst suppressed=!this.layers.global.runtimeContextSuppressors.isEmpty() || this.layers.chainLayers(context.scope).some(layer=>!layer.runtimeContextSuppressors.isEmpty());',
     '\t\treturn [...providers.values()].filter(entry=>!suppressed || entry.required===true).sort((a,b)=>a.order-b.order)',
     '\t\t\t.map(entry=>resolveContext(entry,context)).map(entry=>({name:entry.name,text:entry.interpolate===false?entry.text:interpolate(entry,assembly.variables,"context")})).filter(entry=>entry.text.length>0);',
     '\t}',
     '\tsuppressRuntimeContext() {'].join('\n'));
 }else if(name==='dsh-agent-loop'){
   s=one(s,'\t\tctx.systemPrompt.variable("provider",','\t\tctx.systemPrompt.enableRequestContext(1);\n\t\tctx.systemPrompt.variable("provider",');
   s=one(s,'\t\t\tconst sections = renderContextSections(this.loopCtx.systemPrompt.refreshContext(assembly, {\n\t\t\t\t...assembleContextFor(this, signal),\n\t\t\t\tmodelSelection: decision.selection\n\t\t\t}));','\t\t\tconst assemblyContext={...assembleContextFor(this,signal),modelSelection:decision.selection};\n\t\t\tconst sections = renderContextSections(this.loopCtx.systemPrompt.refreshContext(assembly, assemblyContext));');
   const mk='const parts = firstAttempt ? this.loopCtx.systemPrompt.resolveRequestContext(assembly,assemblyContext) : [];\n\t\t\tconst requestOnly = parts.length===0 ? undefined : createUserMessage({content:[{type:"text",text:"<system-reminder>\\nRequest-only continuity context.\\n\\n"+parts.map(part=>part.text).join("\\n\\n").replace(/<\\/?system-reminder\\b/gi,tag=>"<\\\\"+tag.slice(1))+"\\n</system-reminder>"}],source:{kind:SOURCE,form:"notice",summary:"Request-only continuity context"}});\n\t\t\tsignal.throwIfAborted();\n\t\t\tfirstAttempt = false;';
   s=one(s,'firstAttempt = false;',mk);
   s=one(s,'}, startsRequestSeries, signal);\n\t\t\tconst live','}, startsRequestSeries, signal, requestOnly);\n\t\t\tconst live');
   s=one(s,'buildRequest(config, preparedCall, tools, position, startsRequestSeries, signal) {','buildRequest(config, preparedCall, tools, position, startsRequestSeries, signal, requestOnly) {');
   s=one(s,'const boundaryMessages = session.deriveMessages();','const history = session.deriveMessages();\n\t\tconst boundaryMessages = requestOnly===undefined ? history : [...history,requestOnly];');
   s=one(s,'messages: boundaryMessages,\n\t\t\ttoolHistory:','messages: boundaryMessages,\n\t\t\t...requestOnly===undefined ? {} : { hasRequestOnlyContext:true },\n\t\t\ttoolHistory:');
 }else{
   s=one(s,'if (await files.retry(detail)) continue;','if ((!options.hasRequestOnlyContext || response.status === 400) && await files.retry(detail)) continue;');
 }
 target.set(normalizePath(fs.realpathSync(filename)),s);
}
registerHooks({load(url,context,next){
 if(url.startsWith('file:')){
   const key=normalizePath(fileURLToPath(url));
   const source=target.get(key);
   if(source!==undefined)return {format:'module',source,shortCircuit:true};
 }
 return next(url,context);
}});
