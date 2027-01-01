// Native resource coordinator; deliberately excluded from the trusted-local editable modules.
if(typeof dioxus.recv==='function'){
 let hotSheet=null;
 const hotCurrent=()=>sourceHost.isConnected&&sourceHost.dataset.owner===EXPECTED_OWNER&&!sourceAbort.signal.aborted;
 const hotDiscard=()=>{if(hotSheet){hotSheet.remove();hotSheet=null;}};
 sourceAbort.signal.addEventListener('abort',hotDiscard,{once:true});
 function validateFrontend(candidate){
   if(!candidate||typeof candidate.id!=='string'||typeof candidate.code!=='string'||typeof candidate.html!=='string')return false;
   try{
     // Check syntax without executing the new code. Local JS is executable trust, not a sandbox.
     const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
     new AsyncFunction('dioxus',candidate.code);
     const template=document.createElement('template');template.innerHTML=candidate.html;
     const ids=new Set();
     for(const e of template.content.querySelectorAll('*')){
       if(['SCRIPT','STYLE','IFRAME','LINK','BASE','META','OBJECT','EMBED','FORM','FOREIGNOBJECT'].includes(e.tagName.toUpperCase()))return false;
       if(e.id){if(ids.has(e.id))return false;ids.add(e.id);}
       for(const a of e.attributes){
         const n=a.name.toLowerCase(),v=a.value.trim();
         if(n.startsWith('on')||['srcset','action','formaction','srcdoc','ping'].includes(n))return false;
         if(n==='src'&&v!=='')return false;
         if((n==='href'||n==='xlink:href')&&v!==''&&!/^#[A-Za-z0-9_-]+$/.test(v))return false;
         if(n==='style'&&/url\s*\(|@import|expression\s*\(/i.test(v))return false;
       }
     }
     if(!template.content.querySelector('#win.win')||!R2_REQUIRED_IDS.every(x=>ids.has(x)))return false;
     return true;
   }catch(_){return false;}
 }
 (async()=>{
  try{
   while(hotCurrent()){
    dioxus.send({kind:'__r2_hot_poll',owner:EXPECTED_OWNER});
    const result=await dioxus.recv();
    if(!hotCurrent())break;
    if(result?.kind!=='__r2_hot_result')break;
    if(typeof result.status==='string')sourceHost.dataset.r2HotStyle=result.status;
    if(typeof result.frontendStatus==='string')sourceHost.dataset.r2HotFrontend=result.frontendStatus;
    if(typeof result.css==='string'){
     if(!result.css)hotDiscard();
     else{if(!hotSheet){hotSheet=document.createElement('style');hotSheet.dataset.viR2HotOwner=EXPECTED_OWNER;document.head.appendChild(hotSheet);}hotSheet.textContent=result.css;}
    }
    // Respect current authority, IME composition and in-flight turns; restore from current snapshot.
    if(result.frontend&&current&&!composing&&current.state!=='thinking'&&!r2CanStop(current)&&!current.queuePresent&&msgInput.value===current.draft){
      const candidate=result.frontend;
      const valid=validateFrontend(candidate);if(valid){sourceHost.setAttribute('inert','');setTimeout(()=>{if(hotCurrent())sourceHost.removeAttribute('inert');},1500);}dioxus.send({kind:valid?'__r2_frontend_accept':'__r2_frontend_reject',owner:EXPECTED_OWNER,revision:candidate.id,scope:current.scope});
    }
    await new Promise(resolve=>setTimeout(resolve,750));
   }
  }finally{hotDiscard();}
 })();
}
await new Promise(resolve=>sourceAbort.signal.addEventListener('abort',resolve,{once:true}));

