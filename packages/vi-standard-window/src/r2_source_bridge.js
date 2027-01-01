let current=null, rowsKey='', composing=false, lastMessageId=null,pendingRelease=null;
let surfaces=null,q17=null;
let queueReleaseSeen=0n;
let historyKey='', historyFrame=0, pendingHistoryAnchor=null, historyRequestAnchor=null;
function releaseAccepted(scope){if(current?.scope!==scope)return;pendingRelease=scope;finishRelease();}
function finishRelease(){if(pendingRelease===current?.scope&&!current.draft&&!msgInput.value){pendingRelease=null;if(document.activeElement===msgInput)msgInput.blur();}}
// Keep the exact original caret node: only trusted active work may show its source blink.
const sourceWorkDesc=document.getElementById('ppDesc'),sourceWorkCaret=sourceWorkDesc.querySelector('.pp-caret'),sourceWorkText=document.createTextNode('');sourceWorkDesc.insertBefore(sourceWorkText,sourceWorkCaret);
const sourceNotice=document.createElement('div');sourceNotice.id='sourceAuthorityNotice';sourceNotice.className='source-authority-notice';sourceNotice.setAttribute('role','status');sourceNotice.setAttribute('aria-live','polite');sayEl.appendChild(sourceNotice);const sourceAnnouncer=document.createElement('div');sourceAnnouncer.className='source-screenreader';sourceAnnouncer.setAttribute('role','status');sourceAnnouncer.setAttribute('aria-live','polite');winEl.appendChild(sourceAnnouncer);
const node=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;};
const trustedKeys={heart:'❤',thumb:'👍',spark:'✨',smile:'☺',think:'🤔',flame:'🔥'};
const actualKeys=new Set([...Object.values(trustedKeys),'👏','😂','🎉','🙏']);
// Keep the original toast presentation and duration; stale feedback must not mask newer authority.
let sourceToastEpoch=0,sourceAnnouncementSeen=0n;
function clearSourceToast(){sourceToastEpoch++;clearTimeout(showToast._t);showToast._t=undefined;toastEl.dataset.on='0';toastEl.textContent='';toastEl.style.visibility='hidden';}
function showSourceToast(msg){toastEl.style.visibility='';showToast(msg);}
const actionUI=(kind,data={})=>{if(current&&sourceHost.dataset.sourceReady==='1'&&!sourceAbort.signal.aborted){if(kind==='action')clearSourceToast();dioxus.send({kind,scope:current.scope,...data});}};
// Standard R2 only: visible controls derive from this exact snapshot, never model text or fixture flags.
/* Known ordinary attach wait presentation only: preserve all other exact text and typed errors. */
function r2OrdinaryWait(s,text){
 if(s?.state!=='connecting'||typeof text!=='string')return false;
 return ['正在连接：R27_ATTACH_WAITING（等待 Host 就绪，已禁止发送）','正在连接：等待 Host 就绪，已禁止发送','正在连接：等待 Host 就绪，已禁止发送。'].includes(text.trim());
}
function r2QuietWaitingNotice(s,text){return r2OrdinaryWait(s,text)?'':text;}
function r2QuietWaitingHistory(s){return s.state==='connecting'&&s.history?.load===false&&s.history.text==='更早的消息暂不可用：当前会话范围尚未就绪。';}
function r2PersonaAvailable(s){return !!s&&(r2CanStop(s)||!!s.work?.status?.trim()||s.queuePresent===true||['thinking','connecting','offline'].includes(s.state));}
function r2SyncPersonaAvailability(s){
 const available=r2PersonaAvailable(s);
 if(!available&&!personaPanel.hidden)setPersonaOpen(false);
 viSlotBtn.setAttribute('aria-disabled',String(!available));
 viSlotBtn.title=available?'点击展开 VI 当前活动':'VI 暂无活动';
 viSlotBtn.setAttribute('aria-label',available?'VI 形象位 · 点击查看工作状态':'VI 形象位 · 暂无活动');
}
function r2CanStop(s){return s?.stopReady===true&&typeof s.stopTurn==='string'&&s.stopTurn.length>0;}
function r2ShowStop(s){return r2CanStop(s)&&(!s.canSend||(!document.getElementById('msgInput').value.trim()&&(!Array.isArray(s.attachments)||s.attachments.length===0)));}
function r2Stop(){if(r2CanStop(current))actionUI('escape',{stop:current.stopTurn});}
const r2PersonaStop=node('button','r2-persona-stop','停止');r2PersonaStop.type='button';r2PersonaStop.hidden=true;r2PersonaStop.addEventListener('click',r2Stop,sourceListening);document.querySelector('#personaPanel .pp-head').append(r2PersonaStop);
const r2EscHint=node('div','r2-stop-hint','Esc 停止');r2EscHint.hidden=true;r2EscHint.setAttribute('aria-hidden','true');sayEl.appendChild(r2EscHint);
const empty=document.getElementById('emptyState');const r2Starters=node('div','r2-empty-starters');for(const text of ['聊聊今天','一起想个点子']){const b=node('button','r2-starter',text);b.type='button';b.addEventListener('click',()=>{if(current?.state!=='empty'||current.draft||msgInput.value||composing)return;msgInput.value=text;msgInput.dispatchEvent(new Event('input',{bubbles:true}));msgInput.focus();},sourceListening);r2Starters.append(b);}empty.append(r2Starters);
const r2StripLabel=document.querySelector('#stripBtn span:last-child');
function r2EnsureStripBadge(){const s=document.getElementById('stripBtn'),old=s.querySelector('.r2-strip-mini'),source=document.getElementById('viSlotSvg');if(old||!source?.childElementCount)return;const clone=source.cloneNode(true),els=[clone,...clone.querySelectorAll('*')],map=new Map();for(const e of els){if(e.id){map.set(e.id,'std-r2-strip-'+e.id);e.id=map.get(e.id);}}for(const e of els)for(const attr of [...e.attributes]){let v=attr.value;for(const [a,b] of map){v=v.replaceAll(`url(#${a})`,`url(#${b})`);if(v===`#${a}`)v=`#${b}`;}if(v!==attr.value)e.setAttribute(attr.name,v);}clone.classList.add('r2-strip-mini');clone.setAttribute('aria-hidden','true');s.querySelector('.strip-dot')?.replaceWith(clone);}
function r2Presentation(s){const stop=r2ShowStop(s);sendBtn.dataset.r2Stop=stop?'1':'0';sendBtn.dataset.r2EmptyReady=(!stop&&s.normalEmptyReady===true&&!s.canSend&&!msgInput.value.trim())?'1':'0';sendBtn.disabled=stop?false:!s.canSend;sendBtn.title=stop?'停止本轮':s.sendTitle;sendBtn.setAttribute('aria-label',stop?'停止本轮':'发送');sendBtn.setAttribute('aria-disabled',String(sendBtn.disabled));r2PersonaStop.hidden=!r2CanStop(s);r2EscHint.hidden=!r2CanStop(s);r2Starters.hidden=s.state!=='empty'||!!s.draft;const labels={thinking:'正在思考',connecting:'重连中',offline:'没连上',empty:'',chat:''};const actualWork=typeof s.work?.status==='string'?s.work.status.trim():'';const short=s.state==='offline'||s.state==='connecting'?labels[s.state]:s.queuePresent?'排着呢':actualWork||labels[s.state]||'';document.getElementById('ppLiveTag').textContent='';document.getElementById('ppFileName').textContent='';sourceWorkText.nodeValue=actualWork||short||'暂未接入';r2StripLabel.textContent=short?'seen · '+short:'seen';viMeta.hidden=!short;viStatusLabel.textContent=short;r2EnsureStripBadge();}
function r2HoverActions(grp,m){let bar=grp.querySelector('.hover-bar');if(!bar){bar=node('div','hover-bar');bar.setAttribute('aria-label','消息操作');grp.append(bar);}for(const [kind,label] of [['copy','复制'],['quote','引用']]){const b=node('button','hb-btn r2-hb-text',label);b.type='button';b.dataset.r2MessageAction=kind;b.setAttribute('aria-label',label);bar.append(b);}if(q17)q17.enhanceHoverBar(bar,grp,m);}

function toggleReaction(grp,key) {if(grp&&grp.dataset.reactable==='1'&&trustedKeys[key])actionUI('react',{id:grp.dataset.id,emoji:trustedKeys[key]});}
function reflectReaction(strip,r,reactable) {
 const key=Object.keys(trustedKeys).find(k=>trustedKeys[k]===r.emoji);const known=actualKeys.has(r.emoji);const b=node(reactable&&known?'button':'span','rx-badge');b.dataset.me=r.mine?'1':'0';b.dataset.emoji=key||'';b.dataset.actualEmoji=r.emoji;
 if(key){b.innerHTML=RX_GLYPHS[key].svg;b.setAttribute('aria-label',RX_GLYPHS[key].label);}else b.append(node('span','',r.emoji));
 b.append(node('span','rx-count',String(r.count)));if(b.tagName==='BUTTON')b.type='button';strip.append(b);
}
function renderInline(target,children){for(const x of children||[]){if(x.kind==='text'){target.append(document.createTextNode(x.text));continue;}if(x.kind==='code'){target.append(node('code','',x.text));continue;}if(x.kind==='link'){let url;try{url=new URL(x.href);}catch(_){};if(!url||!['https:','http:'].includes(url.protocol)||url.username||url.password){renderInline(target,x.children);continue;}const a=node('a');a.href=url.href;a.target='_blank';a.rel='noopener noreferrer';renderInline(a,x.children);target.append(a);continue;}if(['strong','em','s'].includes(x.kind)){const el=node(x.kind);renderInline(el,x.children);target.append(el);}}}
function renderMarkdown(bubble,m){if(!m.markdown?.length||(m.markdown.length===1&&m.markdown[0].kind==='p'&&m.markdown[0].children.every(x=>x.kind==='text'))){bubble.append(document.createTextNode(m.text));return;}const md=bubble;md.classList.add('md');md.dataset.markdown='safe';for(const b of m.markdown){if(b.kind==='code'){const card=node('div','code-card'),head=node('div','code-head'),copy=node('button','code-copy','复制'),pre=node('pre');copy.type='button';copy.dataset.copyCode='1';head.append(node('span','',b.lang||'code'),copy);const code=node('code');const tokenKinds=new Set(['kw','fn','str','cmt']);if(b.tokens?.length){for(const tok of b.tokens){if(tokenKinds.has(tok.kind))code.append(node('span','tok-'+tok.kind,tok.text));else code.append(document.createTextNode(tok.text));}}else code.textContent=b.text;pre.append(code);card.append(head,pre);md.append(card);}else if(b.kind==='table'){const wrap=node('div','md-table-wrap'),table=node('table'),thead=node('thead'),head=node('tr'),tbody=node('tbody');b.headers.forEach((xs,i)=>{const cell=node('th');const a=b.align[i];if(['left','center','right'].includes(a))cell.style.textAlign=a;renderInline(cell,xs);head.append(cell);});thead.append(head);b.rows.forEach(row=>{const tr=node('tr');row.forEach((xs,i)=>{const cell=node('td'),a=b.align[i];if(['left','center','right'].includes(a))cell.style.textAlign=a;renderInline(cell,xs);tr.append(cell);});tbody.append(tr);});table.append(thead,tbody);wrap.append(table);md.append(wrap);}else if(b.kind==='list'){const list=node(b.ordered?'ol':'ul');b.items.forEach(xs=>{const li=node('li');renderInline(li,xs);list.append(li);});md.append(list);}else if(b.kind==='hr')md.append(node('hr'));else{const tag=b.kind==='heading'?'h'+Math.max(1,Math.min(6,b.level)):b.kind;const el=node(tag);if(tag==='blockquote'){const p=node('p');renderInline(p,b.children);el.append(p);}else renderInline(el,b.children);md.append(el);}}}
function renderRows(snapshot) {
 const rows=snapshot.messages,key=JSON.stringify([rows,snapshot.history,snapshot.state]);if(key===rowsKey)return;const oldTop=talkEl.scrollTop,oldHeight=talkEl.scrollHeight,near=oldHeight-oldTop-talkEl.clientHeight<=60;
 const oldGroups=Array.from(talkEl.querySelectorAll('.grp[data-id]')),first=oldGroups[0]?.dataset.id,retained=new Set(rows.map(x=>x.id));
 const nextHistoryKey=JSON.stringify(snapshot.history),prepend=first&&rows.findIndex(x=>x.id===first)>0,historyChanged=!!rowsKey&&historyKey!==nextHistoryKey;
 // A prepend or history-header change must hold the visible old message, not total content height.
 const pending=pendingHistoryAnchor,keepPending=pending&&pending.scope===snapshot.scope&&retained.has(pending.id)&&Math.abs(oldTop-pending.expectedTop)<=1;
 const requested=historyRequestAnchor&&historyRequestAnchor.scope===snapshot.scope&&retained.has(historyRequestAnchor.id)?historyRequestAnchor:null;
 let anchor=null;if(prepend||historyChanged||keepPending){const viewport=talkEl.getBoundingClientRect();const visible=oldGroups.find(g=>{const box=g.getBoundingClientRect();return retained.has(g.dataset.id)&&box.bottom>viewport.top&&box.top<viewport.bottom;});
  if(requested)anchor={...requested};else if(keepPending)anchor={id:pending.id,offset:pending.offset,scope:snapshot.scope};else if(visible)anchor={id:visible.dataset.id,offset:visible.getBoundingClientRect().top-viewport.top,scope:snapshot.scope};}
 cancelHistoryAnchor();if(prepend||(historyChanged&&(!snapshot.history||snapshot.history.load)))historyRequestAnchor=null;historyKey=nextHistoryKey;
 rowsKey=key;const fragment=document.createDocumentFragment();
 if(snapshot.history&&!r2QuietWaitingHistory(snapshot)){const h=node('div','source-history',snapshot.history.text);if(snapshot.history.load){const load=node('button','act-chip','加载更早');load.type='button';load.dataset.history='1';h.append(load);}fragment.append(h);}
 for(const m of rows){if(m.day)fragment.append(node('div','day',m.day)); const grp=node('div','grp '+m.role);grp.dataset.id=m.id;grp.dataset.receipt=m.receipt||'';grp.dataset.reactable=m.reactable?'1':'0';
  if(m.text||m.quote){const bubble=node('div','b '+m.role);if(m.quote)bubble.append(node('div','source-quote',m.quote));if(!(q17&&q17.renderBubble(bubble,m,renderMarkdown)))renderMarkdown(bubble,m);grp.append(bubble);}
  if(m.picture){const media=node('div','msg-media'),grid=node('div','msg-img-grid'),card=node('button','msg-img-card'),img=node('img');grid.dataset.count='1';card.type='button';card.setAttribute('aria-label','查看已核验图片');img.src=m.picture.url;img.alt=m.picture.alt;card.dataset.media='1';card.append(img);grid.append(card);media.append(grid);if(m.picture.caption)media.append(node('span','msg-img-cap',m.picture.caption));grp.append(media);}
  if(m.actions?.length){const acts=node('div','acts');if(m.actionTitle)acts.setAttribute('aria-label',m.actionTitle);for(const a of m.actions){const btn=node('button','act-chip',a.label);btn.type='button';btn.disabled=!a.enabled;btn.dataset.actionItem=a.id;btn.title=a.enabled?'执行动作':'不可用或已派发';acts.append(btn);}grp.append(acts);}
  const ts=node('div','ts',m.time);if(m.receipt)ts.append(node('span','rd',m.receipt));grp.append(ts);
  if(m.reactable){enhanceGroupReactions(grp);grp.querySelectorAll('[data-quick]').forEach(b=>{b.disabled=!trustedKeys[b.dataset.quick];});}if(!m.streaming)r2HoverActions(grp,m);
  if(m.reactions.length){let strip=grp.querySelector('.rx-strip');if(!strip){strip=node('div','rx-strip');grp.insertBefore(strip,ts);}m.reactions.forEach(r=>reflectReaction(strip,r,m.reactable));}
  fragment.append(grp);
 }
 if(snapshot.state==='thinking'){const grp=node('div','grp theirs'),dots=node('div','thinking-row');dots.setAttribute('aria-label','正在思考');dots.append(node('i'),node('i'),node('i'));grp.append(dots);fragment.append(grp);}
 closeCtxMenu();closeRxPicker();talkEl.replaceChildren(fragment);applyTimestampGrouping();talkEl.querySelectorAll('.grp[data-receipt]:not([data-receipt=""])').forEach(g=>g.dataset.tsQuiet='0');
 if(anchor){cancelExplicitJump();holdHistoryAnchor(anchor);}else if(prepend||historyChanged){talkEl.scrollTop=oldTop;}else if(near||!first)scrollToBottom();else talkEl.scrollTop=oldTop;
 updateScrollState();
 if(surfaces)surfaces.refreshSearch(false);
}
// Bounded same-scope correction for layout settling; explicit user input cancels it.
function cancelHistoryAnchor(){cancelAnimationFrame(historyFrame);historyFrame=0;pendingHistoryAnchor=null;}
function cancelHistoryInteraction(){cancelHistoryAnchor();historyRequestAnchor=null;}
function captureHistoryRequest(){const viewport=talkEl.getBoundingClientRect();const row=Array.from(talkEl.querySelectorAll('.grp[data-id]')).find(g=>{const r=g.getBoundingClientRect();return r.bottom>viewport.top&&r.top<viewport.bottom;});historyRequestAnchor=row?{id:row.dataset.id,offset:row.getBoundingClientRect().top-viewport.top,scope:current?.scope}:null;}
function holdHistoryAnchor(anchor){
 const align=()=>{const row=Array.from(talkEl.querySelectorAll('.grp[data-id]')).find(g=>g.dataset.id===anchor.id);if(!row)return false;
  const delta=row.getBoundingClientRect().top-talkEl.getBoundingClientRect().top-anchor.offset;
  if(Math.abs(delta)>.25)talkEl.scrollTop+=delta;anchor.expectedTop=talkEl.scrollTop;updateScrollState();return true;};
 if(!align())return;pendingHistoryAnchor=anchor;let remaining=2;
 const settle=()=>{historyFrame=0;if(pendingHistoryAnchor!==anchor||sourceAbort.signal.aborted||current?.scope!==anchor.scope||Math.abs(talkEl.scrollTop-anchor.expectedTop)>1||!align()){cancelHistoryAnchor();return;}
  if(--remaining>0)historyFrame=requestAnimationFrame(settle);else pendingHistoryAnchor=null;};
 historyFrame=requestAnimationFrame(settle);
}
function update(snapshot) {
 if(!snapshot||sourceAbort.signal.aborted)return;
 const scopeChanged=!current||current.scope!==snapshot.scope;
 if(scopeChanged||!snapshot.attachmentIngress)resetSourceDrag();
 if(scopeChanged){clearSourceToast();cancelExplicitJump();cancelHistoryInteraction();historyKey='';rowsKey='';lastMessageId=null;closeCtxMenu();closeRxPicker();closeLightbox(false);setPersonaOpen(false);talkEl.replaceChildren();composing=false;pendingRelease=null;}
 const previous=current;current=snapshot;
 const newId=snapshot.messages.at(-1)?.id;
 if(!scopeChanged&&lastMessageId&&newId!==lastMessageId&&snapshot.messages.at(-1)?.role==='theirs'&&snapshot.state==='chat')app.viPhase=0.57;
 lastMessageId=newId;
 if(scopeChanged||!previous||previous.state!==snapshot.state)applyState(snapshot.state);
 // Status labels come from the Rust authority, not the preview's local retry.
 if(snapshot.connection)statusText.textContent=snapshot.connection;const waitDetail=[snapshot.notice,snapshot.q6?.residualNotice,snapshot.announcement].find(t=>r2OrdinaryWait(snapshot,t));statusText.title=waitDetail||'';
 document.getElementById('retryBtn').hidden=snapshot.state!=='offline';
 document.getElementById('pinBtn').dataset.on=snapshot.pinned?'1':'0';winEl.dataset.pinned=snapshot.pinned?'1':'0';
 document.getElementById('pinBtn').setAttribute('aria-pressed',String(snapshot.pinned));
 document.getElementById('minBtn').disabled=false;document.getElementById('minBtn').title='最小化至小球或托盘';
 const plus=document.getElementById('plusBtn');plus.disabled=false;
 const strip=document.getElementById('attachStrip');strip.replaceChildren();for(const a of snapshot.attachments||[]){const thumb=node('div','attach-thumb');if(a.picture){const img=node('img');img.src=a.picture.url;img.alt=a.name;thumb.append(img);}else thumb.append(node('span','',a.name+' · '+a.meta));const cancel=node('button','attach-x','×');cancel.type='button';cancel.disabled=!snapshot.attachmentCommand;cancel.dataset.attachmentId=a.id;cancel.setAttribute('aria-label','移除附件');thumb.append(cancel);strip.append(thumb);}strip.hidden=!strip.children.length;
 if(scopeChanged||(!composing&&msgInput.value!==snapshot.draft)){msgInput.value=snapshot.draft;msgInput.style.height='auto';msgInput.style.height=Math.min(112,msgInput.scrollHeight)+'px';}
 const queueRelease=typeof snapshot.queueReleased==='string'&&/^[0-9]{1,20}$/.test(snapshot.queueReleased)?BigInt(snapshot.queueReleased):0n;
 const freshQueueRelease=!scopeChanged&&queueRelease>queueReleaseSeen;if(scopeChanged||queueRelease>queueReleaseSeen)queueReleaseSeen=queueRelease;
 if(freshQueueRelease&&!snapshot.queueToken&&!snapshot.draft&&!composing)releaseAccepted(snapshot.scope);
 finishRelease();
 const has=msgInput.value.trim().length>0;sayEl.dataset.has=has?'1':'0';sayEl.dataset.typing=has?'1':'0';sendBtn.disabled=!snapshot.canSend;sendBtn.title=snapshot.sendTitle;sendBtn.setAttribute('aria-disabled',String(sendBtn.disabled));
 qbar.hidden=!snapshot.quote;qbarText.textContent=snapshot.quote||'';
  // Q6-NATIVE merge point A (conflict point): typed Q6 surfaces render after renderRows below;
  // snapshots without snapshot.q6 keep the original notice/announcer block below unchanged.
  if(!(snapshot.q6&&window.__viR2Q6)){sourceNotice.textContent=r2QuietWaitingNotice(snapshot,snapshot.notice||'');if(snapshot.queuePresent){const q=node('button','act-chip','取回排队草稿');q.title='有新稿时复制旧排队草稿';q.type='button';q.disabled=!snapshot.queueCancelable||typeof snapshot.queueToken!=='string';q.dataset.queueCancel=snapshot.queueToken||'';sourceNotice.append(q);}sourceNotice.hidden=!sourceNotice.textContent;sourceAnnouncer.textContent=snapshot.announcement&&snapshot.announcement!==snapshot.notice?snapshot.announcement:'';}// Consume only the monotonic authority version, including suppressed events; never replay on mount/scope change.
 const announcementSeq=typeof snapshot.announcementSeq==='string'&&/^[0-9]{1,20}$/.test(snapshot.announcementSeq)?BigInt(snapshot.announcementSeq):null;
 const freshAnnouncement=announcementSeq!==null&&announcementSeq>sourceAnnouncementSeen;if(freshAnnouncement)sourceAnnouncementSeen=announcementSeq;
 const actionEvent=snapshot.actionToastEvent;const freshAction=!!actionEvent&&freshAnnouncement&&actionEvent.seq===snapshot.announcementSeq&&actionEvent.scope===snapshot.scope;
 const ordinaryToast=!actionEvent&&snapshot.toast!==previous?.toast&&(announcementSeq===null||freshAnnouncement);
 if(!scopeChanged){if(snapshot.notice&&snapshot.notice!==previous?.notice)clearSourceToast();else if(snapshot.toast&&(freshAction||ordinaryToast)){sourceToastEpoch++;showSourceToast(snapshot.toast);}}
 sourceWorkCaret.hidden=!snapshot.work;sourceWorkCaret.style.display=snapshot.work?'':'none';r2Presentation(snapshot);r2SyncPersonaAvailability(snapshot);
 if(surfaces)surfaces.onSnapshot(snapshot,scopeChanged);
 renderRows(snapshot);
 if(q17)q17.update({snapshot,scopeChanged});
 if(window.__viR2Q6)window.__viR2Q6.update({snapshot,talkEl,winEl,sayEl,sourceNotice,sourceAnnouncer,actionUI,updateScrollState}); // Q6-NATIVE merge point B
 if(sourceReduce.matches)updateViPlasma(0,snapshot.state==='offline');
}
function submit(explicit=false){if(composing||!current?.canSend||current.draft!==msgInput.value)return;if(current.queueMode){if(explicit&&typeof current.queueIntent==='string')actionUI('queueSubmit',{queueIntent:current.queueIntent,text:msgInput.value});}else actionUI('send');}
msgInput.addEventListener('input',()=>{pendingRelease=null;const has=msgInput.value.trim().length>0;sayEl.dataset.has=has?'1':'0';sayEl.dataset.typing=has?'1':'0';msgInput.style.height='auto';msgInput.style.height=Math.min(112,msgInput.scrollHeight)+'px';actionUI('draft',{text:msgInput.value});},sourceListening);
msgInput.addEventListener('compositionstart',()=>{pendingRelease=null;composing=true;},sourceListening);msgInput.addEventListener('compositionend',()=>{composing=false;actionUI('draft',{text:msgInput.value});},sourceListening);
msgInput.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&!composing&&!e.repeat){e.preventDefault();submit();}},sourceListening);
sendBtn.addEventListener('mousedown',e=>{if(current?.queueMode)e.preventDefault();},sourceListening);sendBtn.addEventListener('click',()=>{if(r2ShowStop(current))r2Stop();else submit(true);},sourceListening);document.getElementById('plusBtn').addEventListener('click',()=>{if(surfaces)surfaces.toggleDrawer();},sourceListening);
function acceptSelectedPng(file){if(!current?.attachmentIngress||!file||file.type!=='image/png'||file.size>8*1024*1024||!file.name.toLowerCase().endsWith('.png'))return;const scope=current.scope;const reader=new FileReader();reader.onload=()=>{if(current?.scope===scope&&current.attachmentIngress&&typeof reader.result==='string'&&reader.result.startsWith('data:image/png;base64,'))actionUI('attachmentAdd',{name:file.name,data:reader.result.slice(22)});};reader.readAsDataURL(file);}
function pickSelectedPng(){if(!current?.attachmentIngress)return;const picker=document.createElement('input');picker.type='file';picker.accept='image/png,.png';picker.addEventListener('change',()=>acceptSelectedPng(picker.files[0]),{once:true});picker.click();}
msgInput.addEventListener('paste',e=>{if(current?.attachmentIngress){const f=Array.from(e.clipboardData?.files||[]).find(x=>x.type==='image/png');if(f){e.preventDefault();acceptSelectedPng(f);}}},sourceListening);
// Original source drag depth, restricted to current trusted attachment ingress.
const veil=document.getElementById('dropVeil'),sourceStageArea=talkEl.parentElement;let dragDepth=0;
const fileDrag=e=>Array.from(e.dataTransfer?.types||[]).includes('Files');
// Even without trusted ingress, an HTML fallback drop must never navigate the source host.
// Prevent default only; the original gated stage-area listeners still own attachment intents.
function preventSourceDropNavigation(e){
 const data=e.dataTransfer;if(!data)return;const types=Array.from(data.types||[],x=>String(x).toLowerCase());
 const files=types.includes('files'),uri=types.some(x=>['text/uri-list','text/x-moz-url','url'].includes(x));
 const editable=e.target instanceof Element&&!!e.target.closest('textarea,input:not([type="file"]),[contenteditable="true"]');
 const plainUri=e.type==='drop'&&!editable&&types.includes('text/plain')&&/^(?:https?|file|dioxus):/i.test(data.getData('text/plain').trim());
 if(!files&&!uri&&!plainUri)return;e.preventDefault();
 if(e.type==='dragover'&&(!files||!current?.attachmentIngress||!sourceStageArea.contains(e.target)))data.dropEffect='none';
}
for(const name of ['dragenter','dragover','drop'])sourceHost.addEventListener(name,preventSourceDropNavigation,{...sourceListening,capture:true});

function resetSourceDrag(){dragDepth=0;veil.hidden=true;}
sourceStageArea.addEventListener('dragenter',e=>{if(!current?.attachmentIngress||!fileDrag(e))return;e.preventDefault();dragDepth++;veil.hidden=false;},sourceListening);
sourceStageArea.addEventListener('dragover',e=>{if(!current?.attachmentIngress||!fileDrag(e))return;e.preventDefault();},sourceListening);
sourceStageArea.addEventListener('dragleave',()=>{if(!current?.attachmentIngress){resetSourceDrag();return;}dragDepth=Math.max(0,dragDepth-1);if(dragDepth===0)veil.hidden=true;},sourceListening);
sourceStageArea.addEventListener('drop',e=>{const allowed=current?.attachmentIngress&&fileDrag(e)&&e.dataTransfer?.files.length;resetSourceDrag();if(allowed){e.preventDefault();acceptSelectedPng(e.dataTransfer.files[0]);}},sourceListening);
window.addEventListener('dragend',resetSourceDrag,sourceListening);window.addEventListener('blur',resetSourceDrag,sourceListening);
document.getElementById('attachStrip').addEventListener('click',e=>{const button=e.target.closest('[data-attachment-id]');if(button&&!button.disabled)actionUI('attachmentCancel',{id:button.dataset.attachmentId});},sourceListening);sourceNotice.addEventListener('click',e=>{const q=e.target.closest('[data-queue-cancel]');if(q&&!q.disabled&&q.dataset.queueCancel)actionUI('queueCancel',{queueToken:q.dataset.queueCancel});},sourceListening);document.getElementById('pinBtn').addEventListener('click',()=>actionUI('pin'),sourceListening);document.getElementById('closeBtn').addEventListener('click',()=>actionUI('close'),sourceListening);document.getElementById('minBtn').addEventListener('click',()=>actionUI('close'),sourceListening);document.getElementById('retryBtn').addEventListener('click',()=>actionUI('reconnect'),sourceListening);document.getElementById('qbarClose').addEventListener('click',()=>actionUI('clearQuote'),sourceListening);
winEl.querySelector('.lid').addEventListener('mousedown',e=>{if(!e.target.closest('button')&&e.button===0)actionUI('drag');},sourceListening);
document.getElementById('seenBtn').addEventListener('click',()=>{if(!sourceReduce.matches)triggerBlink();},sourceListening);viSlotBtn.addEventListener('click',e=>{e.stopPropagation();if(r2PersonaAvailable(current))setPersonaOpen(personaPanel.hidden);},sourceListening);// Only an explicit jump can schedule a second alignment: the original source settles
// scrollHeight one frame after changing scroll state. Never force ordinary scrolling.
let jumpFrame=0;
function cancelExplicitJump(){cancelAnimationFrame(jumpFrame);jumpFrame=0;}
function explicitJump(){
 cancelExplicitJump();cancelHistoryInteraction();const scope=current?.scope;scrollToBottom();
 jumpFrame=requestAnimationFrame(()=>{jumpFrame=requestAnimationFrame(()=>{
  jumpFrame=0;if(sourceAbort.signal.aborted||scope!==current?.scope)return;
  scrollToBottom();
 });});
}
for(const typ of ['wheel','touchstart','pointerdown','keydown'])talkEl.addEventListener(typ,()=>{cancelExplicitJump();cancelHistoryInteraction();},{...sourceListening,passive:true});
jumpBtn.addEventListener('click',explicitJump,sourceListening);talkEl.addEventListener('scroll',()=>{closeCtxMenu();closeRxPicker();updateScrollState();},{...sourceListening,passive:true});
rxPicker.querySelectorAll('.rx-opt').forEach(b=>{b.disabled=!trustedKeys[b.dataset.emoji];});ctxRxRow?.querySelectorAll('.rx-opt').forEach(b=>{b.disabled=!trustedKeys[b.dataset.emoji];});
talkEl.addEventListener('click',e=>{const grp=e.target.closest('.grp'),quick=e.target.closest('[data-quick]'),more=e.target.closest('.rx-add'),badge=e.target.closest('.rx-badge'),media=e.target.closest('[data-media]');const ma=e.target.closest('[data-r2-message-action]');if(ma&&grp?.dataset.id&&['copy','quote'].includes(ma.dataset.r2MessageAction)){actionUI(ma.dataset.r2MessageAction,{id:grp.dataset.id});return;}if(e.target.closest('[data-history]')){captureHistoryRequest();actionUI('history');return;}const item=e.target.closest('[data-action-item]');if(item){if(!item.disabled)actionUI('action',{id:grp.dataset.id,item:item.dataset.actionItem});return;}const code=e.target.closest('.code-copy');if(code){const text=code.closest('.code-card')?.querySelector('pre')?.textContent||'';const scope=current?.scope,epoch=++sourceToastEpoch;const report=msg=>{if(!sourceAbort.signal.aborted&&current?.scope===scope&&sourceToastEpoch===epoch)showSourceToast(msg);};navigator.clipboard?.writeText(text).then(()=>report('已复制代码')).catch(()=>report('复制失败'));return;}if(quick){toggleReaction(grp,quick.dataset.quick);return;}if(more){const r=more.getBoundingClientRect();openRxPicker(grp,r.left+r.width/2,r.top);return;}if(badge){if(grp?.dataset.reactable==='1'&&actualKeys.has(badge.dataset.actualEmoji))actionUI('react',{id:grp.dataset.id,emoji:badge.dataset.actualEmoji});return;}if(media){const pic=current?.messages.find(m=>m.id===grp.dataset.id)?.picture;if(pic)openLightbox(pic.url,pic.caption||pic.alt,media);}},sourceListening);
rxPicker.addEventListener('click',e=>{const opt=e.target.closest('.rx-opt');if(opt){toggleReaction(activeRxGrp,opt.dataset.emoji);closeRxPicker();}},sourceListening);ctxRxRow?.addEventListener('click',e=>{const opt=e.target.closest('.rx-opt');if(opt){toggleReaction(activeCtxGrp,opt.dataset.emoji);closeCtxMenu();}},sourceListening);
talkEl.addEventListener('contextmenu',e=>{const grp=e.target.closest('.grp');if(!grp?.dataset.id)return;e.preventDefault();closeRxPicker();activeCtxGrp=grp;ctxMenu.hidden=false;document.body.dataset.ctxOpen='1';ctxMenu.style.left=Math.max(8,Math.min(innerWidth-ctxMenu.offsetWidth-8,e.clientX))+'px';ctxMenu.style.top=Math.max(8,Math.min(innerHeight-ctxMenu.offsetHeight-8,e.clientY))+'px';},sourceListening);
for(const [id,kind] of [['ctxQuote','quote'],['ctxCopy','copy']])document.getElementById(id).addEventListener('click',()=>{if(activeCtxGrp)actionUI(kind,{id:activeCtxGrp.dataset.id});closeCtxMenu();},sourceListening);
lightbox.addEventListener('click',e=>{if(e.target===lightbox||e.target.closest('#lightboxClose'))closeLightbox();},sourceListening);document.addEventListener('click',e=>{if(!personaPanel.hidden&&!personaPanel.contains(e.target)&&!viSlotBtn.contains(e.target))setPersonaOpen(false);if(!ctxMenu.hidden&&!ctxMenu.contains(e.target))closeCtxMenu();if(!rxPicker.hidden&&!rxPicker.contains(e.target)&&!e.target.closest('.rx-add'))closeRxPicker();},sourceListening);
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.isComposing&&!composing&&!e.repeat){if(!veil.hidden){resetSourceDrag();return;}if(!lightbox.hidden)closeLightbox();else if(!ctxMenu.hidden)closeCtxMenu();else if(!rxPicker.hidden)closeRxPicker();else if(!personaPanel.hidden)setPersonaOpen(false);else actionUI('escape',{stop:current?.stopTurn??null});}},sourceListening);
function syncMotion(){cancelAnimationFrame(sourceFrame);clearTimeout(sourceBlinkTimer);if(sourceAbort.signal.aborted)return;if(sourceReduce.matches){app.targetLX=app.targetRX=app.targetLY=app.targetRY=0;app.lookLX=app.lookRX=app.lookLY=app.lookRY=0;updateViPlasma(0,app.state==='offline');return;}app.lastTs=performance.now();sourceFrame=requestAnimationFrame(tick);scheduleBlink();}
function dispose(){if(surfaces){surfaces.dispose();surfaces=null;}if(q17){q17.dispose();q17=null;}if(sourceAbort.signal.aborted)return;clearSourceToast();resetSourceDrag();delete sourceHost.dataset.sourceReady;sourceHost.setAttribute('inert','');delete sourceHost.__viSourcePendingSnapshot;cancelExplicitJump();cancelHistoryInteraction();sourceAbort.abort();if(window.__viR2Q6)window.__viR2Q6.dispose();cancelAnimationFrame(sourceFrame);clearTimeout(sourceBlinkTimer);sourceReduce.removeEventListener('change',syncMotion);observer.disconnect();delete document.body.dataset.ctxOpen;if(window.__viSourceR2?.dispose===dispose)delete window.__viSourceR2;}
const observer=new MutationObserver(()=>{if(!sourceRoot.isConnected)dispose();});observer.observe(document.documentElement,{childList:true,subtree:true});sourceReduce.addEventListener('change',syncMotion);window.addEventListener('pagehide',dispose,sourceListening);
surfaces=window.__viR2CreateSurfaces?window.__viR2CreateSurfaces({host:sourceHost,root:sourceRoot,plus:document.getElementById('plusBtn'),signal:sourceAbort.signal,upload:pickSelectedPng,model:(index,confirm)=>actionUI('modelChoose',{index,confirm}),modelCancel:()=>actionUI('modelCancel')}):null;
q17=window.__viR2CreateQ17?window.__viR2CreateQ17({winEl,talkEl,signal:sourceAbort.signal,onLayout:updateScrollState}):null;
renderSeenMark();renderViEmblem();
const firstSnapshot=sourceHost.__viSourcePendingSnapshot||INITIAL_SNAPSHOT;
delete sourceHost.__viSourcePendingSnapshot;
update(firstSnapshot);
updateViPlasma(app.viPhase,app.state==='offline');
syncMotion();
window.__viSourceR2={owner:EXPECTED_OWNER,update,dispose,releaseAccepted};
// Same JS turn: reveal only this still-connected owner after source drawing and authority projection.
if(sourceHost.isConnected&&sourceHost.dataset.owner===EXPECTED_OWNER&&!sourceAbort.signal.aborted){
 sourceHost.dataset.sourceReady='1';sourceHost.removeAttribute('inert');
}
// Native-only style updates use the same live Dioxus channel as the owner view.
if(typeof dioxus.recv==='function'){
 let hotSheet=null;
 const hotCurrent=()=>sourceHost.isConnected&&sourceHost.dataset.owner===EXPECTED_OWNER&&!sourceAbort.signal.aborted;
 const hotDiscard=()=>{if(hotSheet){hotSheet.remove();hotSheet=null;}};
 sourceAbort.signal.addEventListener('abort',hotDiscard,{once:true});
 (async()=>{
  try{
   while(hotCurrent()){
    dioxus.send({kind:'__r2_hot_poll',owner:EXPECTED_OWNER});
    const update=await dioxus.recv();
    if(!hotCurrent())break;
    if(update?.kind!=='__r2_hot_result')break;
    if(typeof update.status==='string')sourceHost.dataset.r2HotStyle=update.status;
    if(typeof update.css==='string'){
     if(!update.css)hotDiscard();
     else{if(!hotSheet){hotSheet=document.createElement('style');hotSheet.dataset.viR2HotOwner=EXPECTED_OWNER;document.head.appendChild(hotSheet);}hotSheet.textContent=update.css;}
    }
    await new Promise(resolve=>setTimeout(resolve,750));
   }
  }finally{hotDiscard();}
 })();
}
await new Promise(resolve=>sourceAbort.signal.addEventListener('abort',resolve,{once:true}));