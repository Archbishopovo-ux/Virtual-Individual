// Q17 standard R2: three-tier (<core>/<expand>/<detail>) presentation — schemes 1+2 only.
// Factory per R2 window instance (mirrors __viR2CreateSurfaces isolation pattern):
// - Reuses bridge's existing renderMarkdown + typed Rust segment markdown blocks.
// - Plain untagged messages (no m.q17) are never touched by renderBubble -> core original path.
// - Zero in-flow control rows: global toggle is absolute near avatar; per-message tiers live in Q5 .hover-bar.
// - Per-message choices keyed by stable message id, scope-isolated; global switch clears overrides
//   so an explicit global choice always recomputes every message. No persistence/feedback/prompt code.
(function () {
  'use strict';
  // A trusted hot generation replaces the previous factory rather than retaining stale code.

  const ORDER = ['short', 'mid', 'full'];
  const GLOBAL_LABEL = { short: '短', mid: '中', full: '全' };
  const MSG_LABEL = { short: '短', mid: '中', full: '完整' };
  const NEXT = { short: 'mid', mid: 'full', full: 'short' };
  const INTERACTIVE_SELECTOR = [
    'a', 'button', '[role="button"]', 'input', 'textarea', 'select', 'label',
    '[contenteditable="true"]', '.hover-bar', '.rx-strip', '.code-card', '.source-quote',
    '[data-action-item]', '[data-media]', '[data-r2-message-action]', '[data-history]',
  ].join(',');

/* Study 15 / 03; adapt the archived particle formula to the live Seen renderer.
 * The existing disclosure owns focus, semantics and truth. Canvas is decorative.
 */
const clamp=x=>Math.max(0,Math.min(1,x));
const smooth=x=>{x=clamp(x);return x*x*(3-2*x);};
const CONDENSE_MS=680;
function stepThoughtInk(progress,target,elapsed,reduced=false){
  const next=reduced?target:progress+Math.sign(target-progress)*Math.min(Math.abs(target-progress),Math.max(0,elapsed)/CONDENSE_MS);
  return {next,ink:smooth((next-.65)/.35),gather:smooth(next/.78)};
}

function mountQ17Dust(talk,signal){
  const d=talk.ownerDocument,w=d.defaultView;
  if(!w?.IntersectionObserver||!w.ResizeObserver||!w.matchMedia||talk.__viDustMounted)return;
  talk.__viDustMounted=true;
  const motion=w.matchMedia('(prefers-reduced-motion: reduce)');
  const contrast=w.matchMedia('(forced-colors: active)');
  const states=new Map();
  let frame=0,last=0,disposed=false,idleTimer=0;
  const visible=new Set();
  const kick=()=>{
    if(idleTimer){w.clearTimeout(idleTimer);idleTimer=0;}
    if(!disposed&&!frame&&!d.hidden)frame=w.requestAnimationFrame(paint);
  };

  const io=new w.IntersectionObserver(entries=>{
    for(const e of entries){
      const s=states.get(e.target);
      if(!s)continue;
      if(e.isIntersecting)visible.add(s);
      else{visible.delete(s);resetCanvas(s);}
    }
    kick();
  },{root:talk});
  const ro=new w.ResizeObserver(entries=>{
    for(const e of entries){const s=states.get(e.target);if(s)s.layout=true;}
    kick();
  });
  function resetCanvas(s){
    if(s.canvas&&s.ctx)s.ctx.clearRect(0,0,s.canvas.width,s.canvas.height);s.canvas=null;s.ctx=null;s.points=[];s.targets=false;s.layout=true;
    delete s.p.dataset.dustCanvas;s.p.style.removeProperty('--thought-ink');
  }
  // 流式替换末段只处理增删的子树，避免每个片段都扫描历史。
  function track(p) {
    if(states.has(p))return;
    const ink=p.querySelector('.thought-ink');
    if(!ink)return;
    states.set(p,{p,ink,layout:true,progress:Number(p.dataset.revealed==='true'),points:[],targets:false});
    io.observe(p);
    ro.observe(p);
  }
  function untrack(p) {
    const s=states.get(p);
    if(!s || talk.contains(p))return;
    io.unobserve(p);
    ro.unobserve(p);
    resetCanvas(s);
    visible.delete(s);
    states.delete(p);
  }
  function visit(node, fn) {
    if(node.nodeType!==1)return;
    if(node.matches('.line.thought'))fn(node);
    else if(node.childElementCount)node.querySelectorAll('.line.thought').forEach(fn);
  }
  function install(s){
    const width=s.p.clientWidth,height=s.p.clientHeight;
    if(!width||!height||width*height>300000){resetCanvas(s);return false;}
    const c=s.p.querySelector('canvas.thought-dust');
    if(!c)return false;
    if(!s.canvas){s.ctx=c.getContext('2d');if(!s.ctx)return false;s.canvas=c;}
    const ratio=Math.min(2,w.devicePixelRatio||1);
    c.width=Math.ceil(width*ratio);c.height=Math.ceil(height*ratio);
    s.ctx.setTransform(ratio,0,0,ratio,0,0);
    s.width=width;s.height=height;s.layout=false;s.targets=false;
    const box=s.p.getBoundingClientRect(),scale=box.width/width||1;
    const range=d.createRange();range.selectNodeContents(s.ink);
    // Collapsed thought never has plaintext in DOM; paint a generic dust band, not a hidden glyph mask.
    const lines=s.p.dataset.revealed==='true'?Array.from(range.getClientRects()).filter(r=>r.width>0&&r.height>0):[{left:box.left+3*scale,top:box.top,width:Math.min(box.width*.88,260*scale),height:Math.min(box.height,24*scale)}];
    let seed=5831;
    const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
    s.points=[];
    for(const line of lines){
      const width=line.width/scale,height=line.height/scale,x=(line.left-box.left)/scale,y=(line.top-box.top)/scale+height*.54;
      const n=Math.min(460,Math.max(18,Math.round(width*1.25)));
      for(let i=0;i<n&&s.points.length<1800;i++){
        s.points.push({x:x+random()*width,y:y+(random()-.5)*Math.min(12,height*.65),phase:random()*6.283,r:.32+random()*.54,a:.17+random()*.35,drift:.5+random()*1.2});
      }
    }
    if(!s.points.length){resetCanvas(s);return false;}
    s.p.style.setProperty('--thought-ink',String(stepThoughtInk(s.progress,s.progress,0).ink));
    s.p.dataset.dustCanvas='1';
    return true;
  }
  function sampleGlyphs(s){
    s.targets=true;
    const mask=d.createElement('canvas');mask.width=s.width*2;mask.height=s.height*2;
    const mc=mask.getContext('2d',{willReadFrequently:true});if(!mc)return;
    mc.scale(2,2);
    const style=w.getComputedStyle(s.ink);
    mc.font=[style.fontStyle,style.fontWeight,style.fontSize,style.fontFamily].join(' ');
    mc.textBaseline='middle';mc.fillStyle='#fff';
    const box=s.p.getBoundingClientRect(),scale=box.width/s.width||1;
    const node=s.ink.firstChild;if(node?.nodeType!==3)return;
    const r=d.createRange();
    for(let i=0;i<Math.min(node.length,2400);){
      const ch=String.fromCodePoint(node.data.codePointAt(i)),end=i+ch.length;
      if(!/^\s$/u.test(ch)){
        r.setStart(node,i);r.setEnd(node,end);
        const rect=r.getBoundingClientRect();
        if(rect.width>0)mc.fillText(ch,(rect.left-box.left)/scale,(rect.top+rect.height*.5-box.top)/scale,rect.width/scale);
      }
      i=end;
    }
    const pixels=mc.getImageData(0,0,mask.width,mask.height).data,points=[];
    for(let y=1;y<mask.height;y+=3)for(let x=1;x<mask.width;x+=3){
      if(pixels[(y*mask.width+x)*4+3]>120)points.push([x/2,y/2]);
    }
    if(!points.length)return;
    for(let i=points.length-1;i>0;i--){
      const j=((Math.imul(i+413,2654435761)>>>0)%(i+1));
      [points[i],points[j]]=[points[j],points[i]];
    }
    const original=s.points.length,n=Math.min(1800,Math.max(original,points.length));
    for(let i=0;i<n;i++){
      if(i>=original)s.points.push({...s.points[i%original],extra:true});
      [s.points[i].tx,s.points[i].ty]=points[i%points.length];
    }
  }
  function paint(t){
    frame=0;if(disposed||d.hidden)return;

    if(motion.matches||contrast.matches){
      for(const s of states.values()){s.progress=Number(s.p.dataset.revealed==='true');if(s.canvas)resetCanvas(s);}
      last=0;return;
    }

    const elapsed=last?Math.min(t-last,67):16;last=t;
    let drift=false,transition=false;
    for(const s of visible){
      const target=Number(s.p.dataset.revealed==='true');
      if(!s.canvas&&s.progress===1&&target===1)continue;
      if(s.layout&&!install(s))continue;
      if(target===1&&target!==s.progress&&!s.targets)sampleGlyphs(s);
      const {next,ink,gather}=stepThoughtInk(s.progress,target,elapsed);
      s.progress=next;
      s.p.style.setProperty('--thought-ink',String(ink));
      const ctx=s.ctx;
      ctx.clearRect(0,0,s.width,s.height);
      if(next===1)continue;
      const fade=1-smooth((next-.72)/.28);
      for(const q of s.points){
        const x=q.x+Math.sin(t*.0011+q.phase)*q.drift,y=q.y+Math.cos(t*.0014+q.phase)*q.drift*.6;
        const xx=x+((q.tx??x)-x)*gather,yy=y+((q.ty??y)-y)*gather;
        const a=(q.extra?gather:1)*(q.a+(.8-q.a)*gather)*fade;
        ctx.fillStyle='rgba(94,84,74,'+a.toFixed(3)+')';
        ctx.beginPath();ctx.arc(xx,yy,q.r+(.75-q.r)*gather,0,Math.PI*2);ctx.fill();
      }
      if(next!==target)transition=true;
      else drift=true;
    }
    // 主动揭晓与收起跟随刷新；静置只让可见浮尘低频微漂，无持续空转回调。
    if(transition)kick();
    else {
      last=0;
      if(drift)idleTimer=w.setTimeout(kick,60);
    }
  }
  visit(talk,track);
  const observer=new w.MutationObserver(records=>{
    for(const r of records){
      if(r.type==='attributes'){const s=states.get(r.target);if(s){s.layout=true;s.targets=false;}kick();continue;}
      if(r.target.nodeType===1&&r.target.matches('.line.thought'))continue;
      r.removedNodes.forEach(node=>visit(node,untrack));
      r.addedNodes.forEach(node=>{if(talk.contains(node))visit(node,track);});
    }
  });
  observer.observe(talk,{subtree:true,childList:true,attributes:true,attributeFilter:['data-revealed']});
  const visibility=()=>{last=0;if(d.hidden&&frame){w.cancelAnimationFrame(frame);frame=0;}kick();};
  const fonts=()=>{for(const s of states.values())s.layout=true;kick();};
  d.fonts?.ready.then(()=>{if(!disposed)fonts();});
  d.addEventListener('visibilitychange',visibility);
  motion.addEventListener('change',kick);contrast.addEventListener('change',kick);
  function cleanup(){
    disposed=true;w.clearTimeout(idleTimer);visible.clear();if(frame)w.cancelAnimationFrame(frame);
    observer.disconnect();io.disconnect();ro.disconnect();
    d.removeEventListener('visibilitychange',visibility);
    motion.removeEventListener('change',kick);contrast.removeEventListener('change',kick);
    for(const s of states.values())resetCanvas(s);states.clear();delete talk.__viDustMounted;
  }
  w.addEventListener('pagehide',cleanup,{once:true});
  if(signal)signal.addEventListener('abort',cleanup,{once:true});
  kick();return cleanup;
}


  function kindVisible(kind, tier) {
    if (kind === 'expand') return tier !== 'short';
    if (kind === 'detail') return tier === 'full';
    return true; // core and conservative unknown kinds belong to core
  }

  function segmentsOf(m) {
    const q = m && m.role === 'theirs' && m.q17;
    return q && Array.isArray(q.segments) ? q.segments : null;
  }

  window.__viR2CreateQ17 = function createQ17(env) {
    const winEl = env && env.winEl;
    const talkEl = env && env.talkEl;
    const signal = env && env.signal;
    if (!winEl || !talkEl) return null;

    const listenOpts = signal ? { signal } : undefined;
    let disposed = false;
    let globalTier = 'mid'; // quiet default matching approved preview v12; explicit choices recompute
    let globalEl = null;
    let positionRaf = 0;
    const overrides = new Map(); // message id (string) -> tier; never crosses scope
    let downPoint = null;
    const originalViews = new WeakMap();
    let layoutRaf = 0;
    let layoutGeneration = 0;
    const dustDispose=mountQ17Dust(talkEl,signal);

    function effectiveTier(id) {
      return overrides.get(String(id)) || globalTier;
    }

    function modeKey(label) {
      if (label === '短') return 'short';
      if (label === '中') return 'mid';
      return 'full';
    }

    function buildTierButton(label, ariaLabel, cls, dataKey) {
      const mode = modeKey(label);
      const b = document.createElement('button');
      b.type = 'button';
      b.className = cls;
      b.textContent = label;
      b.setAttribute('aria-label', ariaLabel);
      b.dataset[dataKey] = mode;
      b.setAttribute('aria-pressed', 'false');
      return b;
    }

    function mountGlobal() {
      if (globalEl || disposed) return;
      globalEl = document.createElement('div');
      globalEl.className = 'q17-global';
      globalEl.setAttribute('role', 'group');
      globalEl.setAttribute('aria-label', '全局阅读长度');
      globalEl.dataset.q17GlobalGroup = '1';
      for (const mode of ORDER) {
        globalEl.append(buildTierButton(GLOBAL_LABEL[mode], `${GLOBAL_LABEL[mode]}（全局阅读长度）`, 'q17-global-btn', 'q17Global'));
      }
      globalEl.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-q17-global]');
        if (!btn || !globalEl.contains(btn)) return;
        setGlobalTier(btn.dataset.q17Global);
      }, listenOpts);
      winEl.append(globalEl);
    }

    function rectsOverlap(a, b) {
      return a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
    }

    function positionGlobal() {
      if (disposed || !globalEl || !globalEl.isConnected) return;
      const names = ['pinBtn', 'minBtn', 'closeBtn'];
      const controls = names.map(id => winEl.querySelector('#' + id));
      const lid = winEl.querySelector('.lid');
      if (!lid || controls.some(el => !el || el.getBoundingClientRect().width <= 0)) {
        globalEl.hidden = true;
        return;
      }
      globalEl.hidden = false;
      const winRect = winEl.getBoundingClientRect();
      const lidRect = lid.getBoundingClientRect();
      const boxes = controls.map(el => el.getBoundingClientRect());
      // Each reading tier is directly beneath its corresponding upper-right window control.
      globalEl.style.left = (boxes[0].left - winRect.left) + 'px';
      globalEl.style.top = (lidRect.bottom - winRect.top + 14) + 'px';
      globalEl.style.width = (boxes[2].right - boxes[0].left) + 'px';
      globalEl.querySelectorAll('button').forEach((btn, i) => {
        btn.style.width = boxes[i].width + 'px';
        btn.style.flex = '0 0 ' + boxes[i].width + 'px';
      });
    }
    function schedulePosition() {
      if (disposed || positionRaf) return;
      positionRaf = requestAnimationFrame(() => {
        positionRaf = 0;
        positionGlobal();
      });
    }

    function syncGlobalButtons() {
      if (!globalEl) return;
      globalEl.querySelectorAll('[data-q17-global]').forEach((b) => {
        b.setAttribute('aria-pressed', String(b.dataset.q17Global === globalTier));
      });
    }

    function syncGroupTier(grp, tier) {
      if (!grp) return;
      const bubble = grp.querySelector(':scope > .b[data-q17="1"]');
      if (bubble) {
        bubble.dataset.tier = tier;
        renderOriginalView(bubble,tier);
        bubble.querySelectorAll(':scope > .q17-seg').forEach((el) => {
          el.hidden = !kindVisible(el.dataset.q17Seg, tier);
        });
      }
      grp.dataset.q17Tier = tier;
      grp.querySelectorAll('[data-q17-msg-tier]').forEach((b) => {
        if (b.closest('.grp') !== grp) return;
        b.setAttribute('aria-pressed', String(b.dataset.q17MsgTier === tier));
      });
    }

    function applyAll() {
      syncGlobalButtons();
      if(globalEl)globalEl.title=talkEl.querySelector('.b[data-q17="1"]')?'普通：核心／展开／完整；角色扮演：对白与正文／加动作／加角色心声':'当前消息没有可切换的有效分层';
      talkEl.querySelectorAll('.grp[data-id]').forEach((grp) => {
        syncGroupTier(grp, effectiveTier(grp.dataset.id));
      });
    }

    // Capture before a user-driven depth change. History readers retain the visible row;
    // latest readers follow the newly expanded bottom, not the old height.
    function captureLayout() {
      const top=talkEl.scrollTop, near=talkEl.scrollHeight-top-talkEl.clientHeight<=60;
      const box=talkEl.getBoundingClientRect();
      const row=Array.from(talkEl.querySelectorAll('.grp[data-id]')).find(g=>g.getBoundingClientRect().bottom>box.top+1);
      return {top,near,id:row?.dataset.id,offset:row?row.getBoundingClientRect().top-box.top:0};
    }
    function restoreLayout(a) {
      const gen=++layoutGeneration;
      if(layoutRaf)cancelAnimationFrame(layoutRaf);
      function apply() {
        if(disposed||gen!==layoutGeneration)return;
        if(a.near)talkEl.scrollTop=talkEl.scrollHeight;
        else {const row=Array.from(talkEl.querySelectorAll('.grp[data-id]')).find(g=>g.dataset.id===a.id);
          if(row)talkEl.scrollTop+=row.getBoundingClientRect().top-talkEl.getBoundingClientRect().top-a.offset;
          else talkEl.scrollTop=a.top;}
        env.onLayout?.();
      }
      apply();
      // One layout settle, only if the user hasn't moved after the immediate adjustment.
      const expected=talkEl.scrollTop;
      layoutRaf=requestAnimationFrame(()=>{layoutRaf=0;if(Math.abs(talkEl.scrollTop-expected)<1)apply();});
    }

    function thoughtButton(raw) {
      const btn=document.createElement('button');btn.type='button';
      btn.className='line thought q17-thought thought-spoiler';btn.dataset.q17Thought='1';
      btn.dataset.revealed='false';btn.setAttribute('aria-expanded','false');
      const complete=raw.trim().startsWith('【')&&raw.trim().endsWith('】');
      const inner=complete?raw.trim().slice(1,-1):'';
      btn.disabled=!complete;btn.setAttribute('aria-label',complete?'揭开心声':'心声尚未完成');
      const ink=document.createElement('span');ink.className='thought-ink';ink.setAttribute('aria-hidden','true');ink.textContent='…';
      const canvas=document.createElement('canvas');canvas.className='thought-dust';canvas.setAttribute('aria-hidden','true');
      btn.append(ink,canvas);
      // Stop row onion-cycle and hover-action handling. Actual private text enters the DOM only after reveal.
      btn.addEventListener('pointerdown',e=>e.stopPropagation(),listenOpts);
      btn.addEventListener('mousedown',e=>e.stopPropagation(),listenOpts);
      btn.addEventListener('click',e=>{
        e.preventDefault();e.stopPropagation();
        if(!complete||disposed)return;
        const a=captureLayout(), open=btn.dataset.revealed!=='true';
        btn.dataset.revealed=String(open);btn.setAttribute('aria-expanded',String(open));
        btn.setAttribute('aria-label',open?'再次遮住心声':'揭开心声');
        ink.textContent=open?inner:'…';ink.setAttribute('aria-hidden',String(!open));
        restoreLayout(a);
      },listenOpts);
      return btn;
    }
    function replaceThought(stage,raw) {
      // Match only the trusted roleplay detail span, never arbitrary bracketed prose.
      const walker=document.createTreeWalker(stage,NodeFilter.SHOW_TEXT);
      const spans=[];let all='',n;
      while((n=walker.nextNode())){spans.push({n,start:all.length,end:all.length+n.length});all+=n.data;}
      const trimmed=raw.trim();const start=all.indexOf(trimmed);
      if(!trimmed||start<0)return false;
      const end=start+trimmed.length;
      const a=spans.find(s=>start>=s.start&&start<s.end),b=spans.find(s=>end>s.start&&end<=s.end);
      if(!a||!b)return false;
      const rg=document.createRange();rg.setStart(a.n,start-a.start);rg.setEnd(b.n,end-b.start);
      rg.deleteContents();rg.insertNode(thoughtButton(trimmed));return true;
    }
    function renderRoleplayFull(bubble,state) {
      let stage=document.createElement('div');
      state.render(stage,state.views.full);
      const details=state.segs.filter(s=>s.kind==='detail');
      // Full view normally retains exact existing Markdown. If Markdown transforms a detail
      // span across nodes, fall back to typed, already-projected segments rather than leak it.
      if(!details.every(s=>replaceThought(stage,s.text||''))){
        stage=document.createElement('div');stage.className='md';stage.dataset.markdown='safe';
        for(const seg of state.segs){
          if(seg.kind==='detail'){stage.append(thoughtButton(seg.text||''));continue;}
          const block=document.createElement('div');block.className='q17-rp-segment';
          state.render(block,{text:seg.text||'',markdown:seg.markdown||[]});stage.append(block);
        }
      }
      if(stage.classList.contains('md'))bubble.classList.add('md');
      if(stage.dataset.markdown)bubble.dataset.markdown=stage.dataset.markdown;
      bubble.append(...Array.from(stage.childNodes));
    }

    function setGlobalTier(mode) {
      if (!ORDER.includes(mode) || disposed) return;
      const anchor=captureLayout();
      globalTier = mode;
      // Explicit global choice recomputes all messages rather than leaving invisible stale overrides.
      overrides.clear();
      applyAll();
      restoreLayout(anchor);
    }

    function setMessageTier(id, mode) {
      if (!ORDER.includes(mode) || disposed || id == null || id === '') return;
      const anchor=captureLayout();
      overrides.set(String(id), mode);
      const grp = Array.from(talkEl.querySelectorAll('.grp[data-id]')).find((g) => g.dataset.id === String(id));
      if (grp) {syncGroupTier(grp, mode);restoreLayout(anchor);}
    }

    function renderOriginalView(bubble,tier) {
      const state=originalViews.get(bubble);
      if(!state || state.tier===tier || !state.views[tier]) return;
      for(const child of state.nodes) child.remove();
      const before=new Set(bubble.childNodes);
      if(state.roleplay&&tier==='full')renderRoleplayFull(bubble,state);else state.render(bubble,state.views[tier]);
      state.nodes=Array.from(bubble.childNodes).filter(child=>!before.has(child));
      state.tier=tier;
    }

    function renderBubble(bubble, m, renderMarkdownFn) {
      if (disposed || !bubble || typeof renderMarkdownFn !== 'function') return false;
      const segs = segmentsOf(m);
      if (!segs) return false; // plain untagged reply: untouched original renderMarkdown path
      bubble.dataset.q17 = '1';
      const tier = effectiveTier(m.id);
      bubble.dataset.tier = tier;
      if(m.q17?.views && ORDER.every(mode=>m.q17.views[mode])) {
        originalViews.set(bubble,{views:m.q17.views,render:renderMarkdownFn,nodes:[],tier:null,roleplay:m.q17.protocol==='roleplay',segs});
        renderOriginalView(bubble,tier);
        return true;
      }
      for (const seg of segs) {
        const kind = seg && ['core', 'expand', 'detail'].includes(seg.kind) ? seg.kind : 'core';
        const wrap = document.createElement('div');
        wrap.className = `q17-seg q17-seg-${kind}`;
        wrap.dataset.q17Seg = kind;
        renderMarkdownFn(wrap, { text: (seg && seg.text) || '', markdown: (seg && seg.markdown) || [] });
        wrap.hidden = !kindVisible(kind, tier);
        bubble.append(wrap);
      }
      return true;
    }

    function enhanceHoverBar(bar, grp, m) {
      if (disposed || !bar || !grp || !m || m.role !== 'theirs' || !segmentsOf(m)) return;
      if (bar.querySelector('[data-q17-msg-tier]')) return;
      const sep = document.createElement('span');
      sep.className = 'hb-sep q17-sep';
      sep.setAttribute('aria-hidden', 'true');
      bar.append(sep);
      for (const mode of ORDER) {
        bar.append(buildTierButton(MSG_LABEL[mode], `${MSG_LABEL[mode]}（本条）`, 'hb-btn r2-hb-text q17-tier-btn', 'q17MsgTier'));
      }
      syncGroupTier(grp, effectiveTier(m.id));
    }

    talkEl.addEventListener('mousedown', (e) => {
      downPoint = { x: e.clientX, y: e.clientY };
    }, listenOpts);

    talkEl.addEventListener('click', (e) => {
      if (disposed) return;
      const tierBtn = e.target instanceof Element ? e.target.closest('[data-q17-msg-tier]') : null;
      if (tierBtn && talkEl.contains(tierBtn)) {
        const grp = tierBtn.closest('.grp[data-id]');
        if (grp) setMessageTier(grp.dataset.id, tierBtn.dataset.q17MsgTier);
        return;
      }
      // Body one-click onion cycle: never swallow links, selection, copy/quote, controls, or modifiers.
      if (e.defaultPrevented || e.button !== 0 || e.detail > 1 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      if (!(e.target instanceof Element)) return;
      const grp = e.target.closest('.grp[data-id]');
      if (!grp || !talkEl.contains(grp)) return;
      const bubble = grp.querySelector(':scope > .b[data-q17="1"]');
      if (!bubble) return; // untagged message never hijacks clicks
      if (e.target.closest(INTERACTIVE_SELECTOR)) return;
      if (downPoint && Math.hypot(e.clientX - downPoint.x, e.clientY - downPoint.y) > 6) return;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().length > 0) return;

      const cur = effectiveTier(grp.dataset.id);
      setMessageTier(grp.dataset.id, NEXT[cur]);
      // Intentionally no preventDefault / stopPropagation: text caret & native behavior preserved.
    }, listenOpts);

    let resizeObserver = null;
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(() => schedulePosition());
      resizeObserver.observe(winEl);
    }
    window.addEventListener('resize', schedulePosition, listenOpts);

    function dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(positionRaf);
      if(layoutRaf)cancelAnimationFrame(layoutRaf);layoutRaf=0;
      dustDispose?.();
      positionRaf = 0;
      if (resizeObserver) { resizeObserver.disconnect(); resizeObserver = null; }
      if (globalEl) { globalEl.remove(); globalEl = null; }
      overrides.clear();
    }
    if (signal) signal.addEventListener('abort', dispose, { once: true });

    return {
      renderBubble,
      enhanceHoverBar,
      update: function (args) {
        if (disposed) return;
        if (args && args.scopeChanged) overrides.clear();
        const ids = new Set(((args && args.snapshot && args.snapshot.messages) || []).map((m) => String(m.id)));
        for (const key of Array.from(overrides.keys())) {
          if (!ids.has(key)) overrides.delete(key);
        }
        mountGlobal();
        applyAll();
        schedulePosition();
      },
      dispose,
    };
  };
})();

