// Standard R2 light drawer (+) and current-conversation Ctrl+F find.
// Factory invoked by r2_source_bridge.js with the bridge's own lifecycle signal,
// upload intent closure and host/root references. No network, no new Host RPC.
(function () {
  'use strict';
  if (typeof window.__viR2CreateSurfaces === 'function') return;

  function makeEl(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const key of Object.keys(attrs)) {
        const val = attrs[key];
        if (val === null || val === undefined || val === false) continue;
        if (key === 'text') node.textContent = String(val);
        else if (key === 'className') node.className = val;
        else if (key === 'disabled') node.disabled = !!val;
        else if (key === 'value') node.value = val;
        else node.setAttribute(key, val === true ? '' : String(val));
      }
    }
    if (children) {
      for (const child of children) if (child) node.appendChild(child);
    }
    return node;
  }

  function safeLineClass(cls) {
    return cls === 'c1-line c1-busy-notice' || cls === 'c1-line c1-unsaved-notice' ? cls : 'c1-line';
  }

  function focusable(el) {
    return !!(el && el.isConnected && !el.disabled && el.getClientRects().length > 0);
  }

  function visibleEl(el) {
    return !!(el && !el.hidden && el.getClientRects().length > 0 && window.getComputedStyle(el).display !== 'none');
  }

  window.__viR2CreateSurfaces = function (env) {
    if (!env || !env.root || !env.plus) return null;
    const root = env.root;
    const plusBtn = env.plus;
    const signal = env.signal || null;
    const listenOpts = signal ? { signal } : undefined;
    const talkEl = root.querySelector('#talk') || document.getElementById('talk');
    const sayEl = document.getElementById('say') || root.querySelector('.say');
    const lidEl = root.querySelector('.lid') || document.querySelector('.lid');
    const msgInput = document.getElementById('msgInput');
    const parent = document.body || hostParent();
    function hostParent() { return env.host && env.host.parentNode ? env.host.parentNode : document.documentElement; }

    const state = {
      drawerOpen: false,
      historyView: false,
      modelView: false,
      modelState: null,
      modelKey: '',
      searchOpen: false,
      composing: false,
      attachmentIngress: false,
      scope: '',
      matches: [],
      current: -1,
      c1: { open: false, heading: '', lines: [], buttons: [], owned: false },
      returnFocus: null,
      searchReturnFocus: null,
      disposed: false,
      layoutRaf: 0,
      c1Busy: false,
    };

    // --- Drawer DOM (built locally; C1 data arrives only from Rust setC1 payload) ---
    const titleEl = makeEl('h2', { id: 'q7-drawer-title', className: 'q7-title', text: '更多' });
    const closeBtn = makeEl('button', { id: 'q7-drawer-close', className: 'q7-icon-btn', type: 'button', 'aria-label': '关闭更多面板', title: '关闭（Esc）', text: '×' });
    const headEl = makeEl('header', { className: 'q7-head' }, [titleEl, closeBtn]);

    const uploadSub = makeEl('span', { id: 'q7-upload-sub', className: 'q7-item-sub', text: '当前宿主未提供附件入口' });
    const uploadBadge = makeEl('span', { id: 'q7-upload-badge', className: 'q7-badge', text: '未接入' });
    const uploadBtn = makeEl('button', {
      id: 'q7-item-upload', className: 'q7-item', type: 'button', disabled: true,
      'data-wired': 'false', 'aria-describedby': 'q7-upload-sub',
    }, [
      makeEl('span', { className: 'q7-item-text' }, [makeEl('span', { className: 'q7-item-label', text: '上传文件' }), uploadSub]),
      uploadBadge,
    ]);

    function rootItem(id, label, sub, extra, badgeText) {
      const parts = [makeEl('span', { className: 'q7-item-text' }, [
        makeEl('span', { className: 'q7-item-label', text: label }),
        sub ? makeEl('span', { className: 'q7-item-sub', text: sub }) : null,
      ])];
      if (badgeText) parts.push(makeEl('span', { className: 'q7-badge', text: badgeText }));
      if (extra) for (const node of extra) parts.push(node);
      return makeEl('button', Object.assign({ id, className: 'q7-item', type: 'button' }, id === 'q7-item-tasks' || id === 'q7-item-export' || id === 'q7-item-settings' ? { disabled: true } : {}), parts);
    }

    const newSessionBtn = rootItem('q7-item-new-session', '新对话', '个体会话迁移暂未接入', null, '未接入');
    newSessionBtn.disabled = true;
    const historyBtn = rootItem('q7-item-history', '历史会话', '当前身份可打开的会话列表', [makeEl('span', { className: 'q7-item-arrow', 'aria-hidden': 'true', text: '›' })]);
    historyBtn.setAttribute('aria-controls', 'q13-history-panel');
    historyBtn.setAttribute('aria-expanded', 'false');
    const tasksBtn = rootItem('q7-item-tasks', '后台任务', '当前无真实后台任务列表接口', null, '未接入');
    tasksBtn.setAttribute('data-wired', 'false');
    const exportBtn = rootItem('q7-item-export', '导出记录', '本地 C1 无导出命令或接口', null, '未接入');
    exportBtn.setAttribute('data-wired', 'false');
    const sepEl = makeEl('div', { className: 'q7-sep', role: 'separator', 'aria-orientation': 'horizontal' });
    const settingsBtn = rootItem('q7-item-settings', '切换模型', '仅显示已配置的模型', null, '');
    settingsBtn.setAttribute('data-wired', 'false');
    newSessionBtn.setAttribute('data-wired', 'c1');
    historyBtn.setAttribute('data-wired', 'c1');
    uploadBtn.setAttribute('data-wired', 'false');

    const rootView = makeEl('div', { id: 'q7-root-view', className: 'q7-root-view' }, [
      uploadBtn, newSessionBtn, historyBtn, tasksBtn, exportBtn, sepEl, settingsBtn,
    ]);

    const backBtn = makeEl('button', { id: 'q13-history-back', className: 'q7-back-btn', type: 'button', 'aria-label': '返回更多菜单' }, [
      makeEl('span', { 'aria-hidden': 'true', text: '‹' }), document.createTextNode('返回'),
    ]);
    const archiveInput = makeEl('input', { id: 'q13-history-search', type: 'text', disabled: true, placeholder: '未接入', 'aria-describedby': 'q13-archive-note' });
    archiveInput.value = '';
    const archiveBox = makeEl('div', { className: 'q13-archive-box' }, [
      makeEl('label', { className: 'q13-archive-label', for: 'q13-history-search', text: '跨会话 / 归档检索' }),
      archiveInput,
      makeEl('p', { id: 'q13-archive-note', className: 'q13-archive-note', text: '跨会话正文与归档检索缺少真实接口契约，未接入；下方仅为当前身份真实会话列表。' }),
    ]);
    const linesBox = makeEl('div', { id: 'q13-c1-lines', className: 'q13-c1-lines', 'aria-live': 'polite', 'aria-atomic': 'false' });
    const sessionList = makeEl('div', { id: 'q13-session-list', className: 'q13-session-list', role: 'group', 'aria-label': '历史会话列表' });
    const retryBtn = makeEl('button', { className: 'q13-retry-btn', type: 'button', text: '重新读取会话列表' });
    const localBox = makeEl('div', { id: 'q13-history-local', className: 'q13-history-local', hidden: true }, [
      makeEl('p', { text: '列表当前未打开。可重新读取当前身份会话。' }), retryBtn,
    ]);
    const historyPanel = makeEl('div', { id: 'q13-history-panel', className: 'q7-history-panel', hidden: true }, [
      makeEl('div', { className: 'q7-hist-bar' }, [backBtn, makeEl('span', { className: 'q13-scope-chip', text: '当前身份' })]),
      archiveBox, linesBox, sessionList, localBox,
    ]);

    const bodyEl = makeEl('div', { id: 'q7-body', className: 'q7-body' }, [rootView, historyPanel]);
    const drawer = makeEl('section', {
      id: 'q7-drawer', className: 'q7-surface q7-drawer', role: 'dialog', 'aria-modal': 'false',
      'aria-labelledby': 'q7-drawer-title', tabindex: '-1', hidden: true,
    }, [headEl, bodyEl, makeEl('div', { className: 'q7-foot', text: '本地入口 · 权限与发送限制沿用当前会话' })]);

    // --- Current-conversation find bar DOM ---
    const scopeTag = makeEl('span', { className: 'q13-scope-tag', 'aria-hidden': 'true', text: '当前对话' });
    const searchLabel = makeEl('label', { className: 'q-sr-only', for: 'q13-search-input', text: '在当前显示的对话中查找' });
    const searchInput = makeEl('input', { id: 'q13-search-input', type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: '查找当前对话…', enterkeyhint: 'next' });
    const countEl = makeEl('span', { id: 'q13-search-count', className: 'q13-count', role: 'status', 'aria-live': 'polite', text: '0/0' });
    const prevBtn = makeEl('button', { id: 'q13-search-prev', className: 'q13-btn', type: 'button', 'aria-label': '上一处匹配', title: '上一处（Shift+F3 / Shift+Enter）', text: '↑', disabled: true });
    const nextBtn = makeEl('button', { id: 'q13-search-next', className: 'q13-btn', type: 'button', 'aria-label': '下一处匹配', title: '下一处（F3 / Enter）', text: '↓', disabled: true });
    const searchCloseBtn = makeEl('button', { id: 'q13-search-close', className: 'q13-btn', type: 'button', 'aria-label': '关闭查找', title: '关闭查找（Esc）', text: '×' });
    const searchBar = makeEl('section', { id: 'q13-page-search', className: 'q7-surface q13-search', role: 'search', 'aria-label': '当前对话查找', hidden: true }, [
      scopeTag, searchLabel, searchInput, countEl, prevBtn, nextBtn, searchCloseBtn,
    ]);

    parent.appendChild(drawer);
    parent.appendChild(searchBar);

    function currentScopeToken() { return state.scope; }
    function sendC1(action, extra) {
      const payload = Object.assign({ action, generation: currentScopeToken() }, extra || {});
      if (typeof window.__viR2DrawerC1Send === 'function') window.__viR2DrawerC1Send(payload);
    }

    function syncPlus() {
      plusBtn.disabled = false;
      plusBtn.setAttribute('aria-haspopup', 'dialog');
      plusBtn.setAttribute('aria-controls', 'q7-drawer');
      plusBtn.setAttribute('aria-expanded', state.drawerOpen ? 'true' : 'false');
      plusBtn.title = state.drawerOpen ? '收起更多' : '更多';
      plusBtn.setAttribute('aria-label', plusBtn.title);
    }

    function syncUploadRow() {
      const ok = state.attachmentIngress;
      uploadBtn.disabled = !ok;
      uploadBtn.setAttribute('data-wired', ok ? 'attachment-intent' : 'false');
      uploadBadge.hidden = ok;
      uploadSub.textContent = ok ? '添加图片到当前输入框' : '当前宿主未提供附件入口回调，暂不可选';
    }

    function syncViewDom() {
      rootView.hidden = state.historyView;
      historyPanel.hidden = !state.historyView;
      titleEl.textContent = state.historyView ? (state.modelView ? '切换模型' : '历史会话') : '更多';
      archiveBox.hidden=state.modelView;
      historyBtn.setAttribute('aria-expanded', state.historyView ? 'true' : 'false');
      drawer.hidden = !state.drawerOpen;
      syncPlus();
    }

    function firstEnabledItem() {
      const items = drawer.querySelectorAll('.q7-item:not(:disabled)');
      return items && items.length ? items[0] : null;
    }

    function isComposingEvent(e) {
      return !!(state.composing || e.isComposing || e.keyCode === 229);
    }

    function visibleC1Panel() {
      const panel = document.getElementById('c1-panel');
      return visibleEl(panel) ? panel : null;
    }

    function hasPrioritySourceOverlay() {
      const ids = ['dropVeil', 'lightbox', 'ctxMenu', 'rxPicker', 'personaPanel'];
      for (const id of ids) {
        const el = document.getElementById(id);
        if (visibleEl(el)) return true;
      }
      return false;
    }

    // --- Geometry (avoids lid, composer, Q15 quote/attachment tray and search bar) ---
    function layoutSurfaces() {
      if (state.disposed || !root.isConnected) return;
      const winRect = root.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const marginX = winRect.width < 230 ? 8 : 12;
      const leftPx = Math.round(Math.max(0, winRect.left + marginX));
      const rightPx = Math.round(Math.max(0, vw - winRect.right + marginX));
      for (const el of [drawer, searchBar]) {
        el.style.left = leftPx + 'px';
        el.style.right = rightPx + 'px';
      }

      const lidBottom = lidEl && lidEl.isConnected ? lidEl.getBoundingClientRect().bottom : winRect.top;
      const slot = document.getElementById('viSlotBtn') || document.getElementById('viSlot');
      const slotBottom = visibleEl(slot) ? slot.getBoundingClientRect().bottom : 0;

      const bottomCandidates = [sayEl];
      const tray = root.querySelector('#quoteAttachTray') || document.getElementById('quoteAttachTray');
      const qbar = root.querySelector('#qbar') || document.getElementById('qbar');
      const strip = root.querySelector('#attachStrip') || document.getElementById('attachStrip');
      bottomCandidates.push(tray, qbar, strip);
      let bottomTopY = winRect.bottom;
      for (const el of bottomCandidates) {
        if (visibleEl(el)) bottomTopY = Math.min(bottomTopY, el.getBoundingClientRect().top);
      }
      bottomTopY = Math.round(bottomTopY);

      if (state.searchOpen && !searchBar.hidden) {
        const sh = searchBar.offsetHeight || 44;
        const desiredSearchTop = Math.max(lidBottom + 8, Math.min(slotBottom, bottomTopY - 120), winRect.top + 96);
        const minTop = Math.round(lidBottom + 6);
        const maxBottomY = Math.round(bottomTopY - 8 - sh);
        const low = Math.min(minTop, maxBottomY);
        const high = Math.max(minTop, maxBottomY);
        let searchTop = Math.max(low, Math.min(Math.round(desiredSearchTop), high));
        const activeMark = state.current >= 0 ? state.matches[state.current] : null;
        if (activeMark && activeMark.isConnected) {
          const mr = activeMark.getBoundingClientRect();
          const overlapsAt = (y) => mr.bottom > y - 6 && mr.top < y + sh + 6;
          if (overlapsAt(searchTop)) {
            const candidates = [
              desiredSearchTop,
              mr.top - sh - 8,
              mr.bottom + 8,
              maxBottomY,
            ].map((y) => Math.max(low, Math.min(Math.round(y), high)));
            let best = searchTop, bestScore = Infinity;
            for (const y of candidates) {
              const score = (overlapsAt(y) ? 100000 : 0) + Math.abs(y - desiredSearchTop);
              if (score < bestScore) { bestScore = score; best = y; }
            }
            searchTop = best;
          }
        }
        searchBar.style.top = searchTop + 'px';
      }

      if (state.drawerOpen && !drawer.hidden) {
        let topCeiling = Math.round(lidBottom + 8);
        if (state.searchOpen && visibleEl(searchBar)) {
          topCeiling = Math.max(topCeiling, Math.round(searchBar.getBoundingClientRect().bottom + 8));
        }
        const drawerBottomEdgeY = bottomTopY - 8;
        const maxH = Math.max(96, drawerBottomEdgeY - topCeiling);
        drawer.style.bottom = Math.max(0, Math.round(vh - drawerBottomEdgeY)) + 'px';
        drawer.style.top = 'auto';
        drawer.style.maxHeight = maxH + 'px';
      }
    }

    function scheduleLayout() {
      if (state.layoutRaf || state.disposed) return;
      state.layoutRaf = window.requestAnimationFrame(function () {
        state.layoutRaf = 0;
        layoutSurfaces();
      });
    }

    // --- Highlights over rendered message bubbles only (DOM text nodes, never model data) ---
    function clearHighlights() {
      if (!talkEl || !talkEl.isConnected) { state.matches = []; state.current = -1; return; }
      const marks = Array.prototype.slice.call(talkEl.querySelectorAll('mark.q13-hit'));
      const parents = new Set();
      for (const m of marks) {
        const p = m.parentNode;
        if (!p) continue;
        parents.add(p);
        p.replaceChild(document.createTextNode(m.textContent || ''), m);
      }
      parents.forEach(function (p) { if (p.isConnected) p.normalize(); });
      state.matches = [];
      state.current = -1;
      updateCount();
    }

    function updateCount() {
      countEl.textContent = state.matches.length ? (state.current + 1) + '/' + state.matches.length : '0/0';
      prevBtn.disabled = state.matches.length === 0;
      nextBtn.disabled = state.matches.length === 0;
    }

    function paintCurrentMark() {
      state.matches.forEach(function (m, idx) { m.setAttribute('data-current', idx === state.current ? '1' : '0'); });
      updateCount();
    }

    function scrollMarkIntoView(mark) {
      if (!mark || !mark.isConnected || !talkEl) return;
      const r = mark.getBoundingClientRect();
      const t = talkEl.getBoundingClientRect();
      let topInset = 12;
      if (state.searchOpen && visibleEl(searchBar)) {
        const sRect = searchBar.getBoundingClientRect();
        if (sRect.bottom > t.top) topInset = Math.max(topInset, sRect.bottom - t.top + 12);
      }
      let bottomInset = 12;
      if (state.drawerOpen && visibleEl(drawer)) {
        const dRect = drawer.getBoundingClientRect();
        if (dRect.top < t.bottom) bottomInset = Math.max(bottomInset, t.bottom - dRect.top + 12);
      }
      if (r.top < t.top + topInset) talkEl.scrollTop -= (t.top + topInset - r.top) + 4;
      else if (r.bottom > t.bottom - bottomInset) talkEl.scrollTop += (r.bottom - (t.bottom - bottomInset)) + 4;
    }

    function applyHighlights(scrollToCurrent, resetIndex) {
      const prevIdx = resetIndex ? 0 : Math.max(0, state.current);
      clearHighlights();
      const raw = searchInput.value || '';
      if (!state.searchOpen || !raw.trim() || !talkEl || !talkEl.isConnected) {
        updateCount();
        return;
      }
      const q = raw.toLowerCase();
      const bubbles = Array.prototype.slice.call(talkEl.querySelectorAll('.b'));
      for (const bubble of bubbles) {
        if (!bubble.isConnected) continue;
        const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT, {
          acceptNode: function (node) {
            if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
            const p = node.parentElement;
            if (!p || !bubble.contains(p)) return NodeFilter.FILTER_REJECT;
            if (p.closest('button, .hover-bar, .rx-strip, mark.q13-hit, script, style')) return NodeFilter.FILTER_REJECT;
            return node.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
          },
        });
        const nodes = [];
        while (walker.nextNode()) nodes.push(walker.currentNode);
        for (const node of nodes) {
          const text = node.nodeValue || '';
          const low = text.toLowerCase();
          let pos = 0, hit = low.indexOf(q, pos);
          if (hit < 0) continue;
          const frag = document.createDocumentFragment();
          while (hit >= 0) {
            if (hit > pos) frag.appendChild(document.createTextNode(text.slice(pos, hit)));
            const mark = document.createElement('mark');
            mark.className = 'q13-hit';
            mark.setAttribute('data-current', '0');
            mark.textContent = text.slice(hit, hit + raw.length);
            frag.appendChild(mark);
            state.matches.push(mark);
            pos = hit + raw.length;
            hit = low.indexOf(q, pos);
          }
          if (pos < text.length) frag.appendChild(document.createTextNode(text.slice(pos)));
          if (node.parentNode) node.parentNode.replaceChild(frag, node);
        }
      }
      if (state.matches.length) {
        state.current = Math.min(prevIdx, state.matches.length - 1);
        paintCurrentMark();
        if (scrollToCurrent) {
          scrollMarkIntoView(state.matches[state.current]);
          layoutSurfaces();
        }
      } else {
        state.current = -1;
        updateCount();
      }
    }

    function stepMatch(delta) {
      if (!state.searchOpen) return;
      if (!state.matches.length) { updateCount(); return; }
      const len = state.matches.length;
      state.current = ((state.current + delta) % len + len) % len;
      paintCurrentMark();
      scrollMarkIntoView(state.matches[state.current]);
      layoutSurfaces();
    }

    function openSearch() {
      if (state.disposed) return;
      if (!state.searchOpen) {
        state.searchReturnFocus = document.activeElement && document.activeElement !== document.body ? document.activeElement : plusBtn;
        state.searchOpen = true;
        searchBar.hidden = false;
      }
      layoutSurfaces();
      applyHighlights(false, false);
      searchInput.focus({ preventScroll: true });
      try { searchInput.select(); } catch (_) {}
    }

    function closeSearch(restoreFocus) {
      if (!state.searchOpen && !state.matches.length) return;
      state.searchOpen = false;
      clearHighlights();
      searchBar.hidden = true;
      layoutSurfaces();
      if (restoreFocus !== false) {
        const target = focusable(state.searchReturnFocus) ? state.searchReturnFocus
          : (state.drawerOpen && firstEnabledItem() ? firstEnabledItem() : (focusable(plusBtn) ? plusBtn : msgInput));
        if (focusable(target)) target.focus({ preventScroll: true });
      }
    }

    // --- History subview driven by authoritative C1 props pushed by Rust ---
    function activeSessionIndex() {
      const active = document.activeElement;
      if (!active || !sessionList.contains(active)) return -1;
      return Number(active.getAttribute('data-c1-index'));
    }

    function renderHistoryContent() {
      if(state.modelView){
        const data=state.modelState||{},choices=Array.isArray(data.models)?data.models:[],active=data.currentModel,proposal=data.modelProposal;
        linesBox.replaceChildren(makeEl('p',{className:'c1-line',text:active?'当前：'+active.provider+' / '+active.model:'当前模型未确认'}));
        if(proposal!=null)linesBox.append(makeEl('p',{className:'c1-line',text:'确认切换到所选模型？后续对话将由该模型处理。'}));
        sessionList.replaceChildren();localBox.hidden=true;
        choices.forEach((m,index)=>{const selected=active&&m.provider===active.provider&&m.model===active.model&&m.reasoningEffort===active.reasoningEffort;
          const label=proposal===index?'确认切换：'+m.model:m.provider+' / '+m.model;
          const b=makeEl('button',{className:'q13-session-btn',type:'button',disabled:!data.modelReady||selected,text:label});
          if(selected)b.append(makeEl('span',{className:'q13-current-badge',text:'当前'}));
          b.addEventListener('click',()=>{if(!b.disabled)env.model?.(index,proposal===index);},listenOpts);sessionList.append(b);
        });
        if(proposal!=null){const b=makeEl('button',{className:'q13-session-btn',type:'button',text:'取消切换'});b.addEventListener('click',()=>env.modelCancel?.(),listenOpts);sessionList.append(b);}
        return;
      }
      const data = state.c1 || { open: false, lines: [], buttons: [] };
      linesBox.replaceChildren();
      const lines = Array.isArray(data.lines) ? data.lines : [];
      for (const line of lines) {
        linesBox.appendChild(makeEl('p', { className: safeLineClass(line && line.class), text: line && line.text != null ? String(line.text) : '' }));
      }
      linesBox.setAttribute('aria-busy', 'false');

      const prevIdx = activeSessionIndex();
      const focusWasInList = prevIdx >= 0;
      sessionList.replaceChildren();
      localBox.hidden = !!data.open;
      if (!data.open) { state.c1Busy = false; return; }

      const buttons = Array.isArray(data.buttons) ? data.buttons : [];
      buttons.forEach(function (b, idx) {
        const selected = !!(b && b.selected);
        const labelSpan = makeEl('span', { className: 'q13-session-label', text: b && b.label != null ? String(b.label) : '' });
        const kids = [labelSpan];
        if (selected) kids.push(makeEl('span', { className: 'q13-current-badge', text: '当前' }));
        const btn = makeEl('button', {
          className: 'q13-session-btn', type: 'button',
          disabled: !!(b && b.disabled),
          'data-c1-index': String(idx),
          'aria-current': selected ? 'true' : 'false',
        }, kids);
        btn.addEventListener('click', function () {
          if (btn.disabled || state.disposed) return;
          sendC1('button', { index: idx });
        }, listenOpts);
        sessionList.appendChild(btn);
      });
      if (focusWasInList) {
        const candidates = sessionList.querySelectorAll('.q13-session-btn:not(:disabled)');
        const same = sessionList.querySelector('.q13-session-btn[data-c1-index="' + prevIdx + '"]:not(:disabled)');
        const target = same || (candidates.length ? candidates[0] : backBtn);
        if (focusable(target)) target.focus({ preventScroll: true });
      }
    }

    function openHistoryView(focusBack) {
      if (state.disposed) return;
      if (!state.drawerOpen) {
        state.drawerOpen = true;
        state.returnFocus = plusBtn;
      }
      state.historyView = true;state.modelView=false;
      state.c1={open:true,heading:'历史会话',lines:[{text:'当前个体仅有一个连续会话。使用对话区加载更早或查找当前对话。',class:'c1-line'}],buttons:[],owned:true};
      syncViewDom();
      renderHistoryContent();
      layoutSurfaces();
      if (focusBack !== false) {
        focusable(backBtn) && backBtn.focus({ preventScroll: true });
      }
    }

    function closeHistoryView(restoreFocus) {
      if (!state.historyView) return;
      state.historyView = false;if(state.modelView)env.modelCancel?.();state.modelView=false;
      syncViewDom();
      layoutSurfaces();
      if (restoreFocus !== false && state.drawerOpen && focusable(historyBtn)) {
        historyBtn.focus({ preventScroll: true });
      }
    }

    // notifyRust=false is used only when external C1 modal already took ownership of C1.
    function closeDrawerInternal(restoreFocus, notifyRust) {
      if (!state.drawerOpen) return;
      const wasHistory = state.historyView;
      state.drawerOpen = false;
      if(state.modelView)env.modelCancel?.();state.modelView=false;
      state.historyView = false;
      syncViewDom();
      layoutSurfaces();
      if (wasHistory && notifyRust !== false) sendC1('closeHistory');
      if (restoreFocus !== false) {
        const target = focusable(state.returnFocus) ? state.returnFocus : plusBtn;
        if (focusable(target)) target.focus({ preventScroll: true });
      }
    }

    function closeDrawer(restoreFocus) { closeDrawerInternal(restoreFocus !== false, true); }

    function openDrawer() {
      if (state.disposed) return;
      if (visibleC1Panel()) return;
      if (state.drawerOpen) { closeDrawer(true); return; }
      state.returnFocus = document.activeElement && focusable(document.activeElement) ? document.activeElement : plusBtn;
      state.drawerOpen = true;
      state.historyView = false;
      syncViewDom();
      layoutSurfaces();
      if (state.searchOpen && state.current >= 0 && state.matches[state.current]) {
        scrollMarkIntoView(state.matches[state.current]);
        layoutSurfaces();
      }
      const first = firstEnabledItem();
      if (first) first.focus({ preventScroll: true });
    }

    function toggleDrawer() {
      if (state.drawerOpen) closeDrawer(true);
      else openDrawer();
    }

    // --- Event wiring (all cleaned up via bridge signal and dispose) ---
    plusBtn.addEventListener('pointerdown', function () { if (state.drawerOpen) state.returnFocus = plusBtn; }, listenOpts);
    closeBtn.addEventListener('click', function () { closeDrawer(true); }, listenOpts);
    backBtn.addEventListener('click', function () { closeHistoryView(true); }, listenOpts);
    retryBtn.addEventListener('click', function () {
      state.historyView = true;
      syncViewDom();
      sendC1('openHistory');
    }, listenOpts);
    historyBtn.addEventListener('click', function () {
      if (state.historyView) closeHistoryView(true);
      else openHistoryView(true);
    }, listenOpts);
    newSessionBtn.addEventListener('click', function () {
      if (state.disposed) return;
      closeDrawerInternal(false, false);
      if (state.searchOpen) closeSearch(false);
      sendC1('newSession');
      window.requestAnimationFrame(function () {
        if (state.disposed || state.drawerOpen) return;
        if (!visibleC1Panel() && focusable(msgInput)) msgInput.focus({ preventScroll: true });
      });
    }, listenOpts);
    settingsBtn.addEventListener('click',function(){if(state.disposed||settingsBtn.disabled)return;state.modelView=true;state.historyView=true;syncViewDom();renderHistoryContent();layoutSurfaces();},listenOpts);
    uploadBtn.addEventListener('click', function () {
      if (state.disposed || !state.attachmentIngress) return;
      closeDrawer(false);
      if (typeof env.upload === 'function') env.upload();
    }, listenOpts);

    prevBtn.addEventListener('click', function () { stepMatch(-1); }, listenOpts);
    nextBtn.addEventListener('click', function () { stepMatch(1); }, listenOpts);
    searchCloseBtn.addEventListener('click', function () { closeSearch(true); }, listenOpts);
    searchInput.addEventListener('input', function () { applyHighlights(true, true); }, listenOpts);
    searchInput.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      if (isComposingEvent(e)) { e.stopPropagation(); return; }
      e.preventDefault();
      e.stopPropagation();
      stepMatch(e.shiftKey ? -1 : 1);
    }, listenOpts);

    drawer.addEventListener('focusin', function (e) {
      const target = e.target;
      if (!target || !bodyEl.contains(target)) return;
      const r = target.getBoundingClientRect(), b = bodyEl.getBoundingClientRect();
      if (r.top < b.top) bodyEl.scrollTop -= b.top - r.top + 6;
      else if (r.bottom > b.bottom) bodyEl.scrollTop += r.bottom - b.bottom + 6;
    }, listenOpts);

    window.addEventListener('compositionstart', function () { state.composing = true; }, Object.assign({ capture: true }, listenOpts || {}));
    window.addEventListener('compositionend', function () { state.composing = false; }, Object.assign({ capture: true }, listenOpts || {}));

    window.addEventListener('keydown', function (e) {
      if (state.disposed) return;
      const composing = isComposingEvent(e);
      if (e.ctrlKey && !e.metaKey && !e.altKey && !composing && !e.repeat && (e.key === 'f' || e.key === 'F')) {
        if (visibleC1Panel()) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        openSearch();
        return;
      }
      if (composing) {
      const target = e.target || document.activeElement;
      const inLocal = drawer.contains(target) || searchBar.contains(target) || state.searchOpen || state.drawerOpen;
      if (inLocal && (e.key === 'Escape' || e.key === 'F3')) {
        if (e.key === 'Escape') e.preventDefault();
        e.stopImmediatePropagation();
      }
      return;
    }
      if (e.key === 'Escape') {
        if (e.repeat || hasPrioritySourceOverlay() || visibleC1Panel()) return;
        const active = document.activeElement;
        const inSearch = searchBar.contains(active);
        const inDrawer = drawer.contains(active);
        if (inSearch || (state.searchOpen && !state.drawerOpen)) {
          e.preventDefault(); e.stopImmediatePropagation();
          closeSearch(true);
          return;
        }
        if (state.drawerOpen && state.historyView && (inDrawer || !state.searchOpen)) {
          e.preventDefault(); e.stopImmediatePropagation();
          closeHistoryView(true);
          return;
        }
        if (state.drawerOpen) {
          e.preventDefault(); e.stopImmediatePropagation();
          closeDrawer(true);
          return;
        }
        if (state.searchOpen) {
          e.preventDefault(); e.stopImmediatePropagation();
          closeSearch(true);
        }
        return;
      }
      if (e.key === 'F3') {
        if (!state.searchOpen) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        stepMatch(e.shiftKey ? -1 : 1);
      }
    }, Object.assign({ capture: true }, listenOpts || {}));

    document.addEventListener('pointerdown', function (e) {
      if (!state.drawerOpen) return;
      const t = e.target;
      if (!t || !(drawer.contains(t) || plusBtn.contains(t) || (state.searchOpen && searchBar.contains(t)))) {
        closeDrawer(false);
      }
    }, Object.assign({ capture: true }, listenOpts || {}));

    window.addEventListener('resize', scheduleLayout, listenOpts);
    let ro = null;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(scheduleLayout);
      for (const el of [root, sayEl, root.querySelector('#quoteAttachTray') || document.getElementById('quoteAttachTray'), document.getElementById('qbar'), document.getElementById('attachStrip')]) {
        if (el) ro.observe(el);
      }
    }

    const api = {
      openDrawer,
      closeDrawer,
      toggleDrawer,
      openSearch,
      closeSearch,
      onSnapshot: function (snapshot, scopeChanged) {
        state.scope = snapshot && snapshot.scope != null ? String(snapshot.scope) : '';
        state.attachmentIngress = !!(snapshot && snapshot.attachmentIngress);
        state.modelState={models:snapshot?.models,currentModel:snapshot?.currentModel,modelProposal:snapshot?.modelProposal,modelReady:snapshot?.modelReady};
        settingsBtn.disabled=!Array.isArray(snapshot?.models)||snapshot.models.length===0;
        const mk=JSON.stringify(state.modelState);if(state.modelView&&mk!==state.modelKey)renderHistoryContent();state.modelKey=mk;
        syncUploadRow();
        syncPlus();
        if (scopeChanged) {
          closeDrawerInternal(false, false);
          closeSearch(false);
        } else if (state.searchOpen) {
          // Non-structural updates (e.g. theme/state flags) keep highlights fresh without scrolling jumps.
          if (!talkEl || !talkEl.querySelector('mark.q13-hit')) applyHighlights(false, false);
          scheduleLayout();
        } else {
          scheduleLayout();
        }
      },
      refreshSearch: function () {
        if (state.searchOpen && (searchInput.value || '').trim()) applyHighlights(false, false);
      },
      setC1: function (payload) {
        if (!payload || typeof payload !== 'object') return;
        state.c1 = {
          open: !!payload.open,
          heading: payload.heading || '',
          lines: Array.isArray(payload.lines) ? payload.lines : [],
          buttons: Array.isArray(payload.buttons) ? payload.buttons : [],
          owned: !!payload.owned,
        };
        if (!state.historyView) return;
        if (state.c1.open && !state.c1.owned) {
          // External C1 entry (e.g. tray 更多) opened: yield drawer and keep its modal untouched.
          closeDrawerInternal(false, false);
          closeSearch(false);
          return;
        }
        renderHistoryContent();
        scheduleLayout();
      },
      layout: layoutSurfaces,
      dispose: function () {
        if (state.disposed) return;
        state.disposed = true;
        if (state.layoutRaf) window.cancelAnimationFrame(state.layoutRaf);
        state.layoutRaf = 0;
        if (ro) { try { ro.disconnect(); } catch (_) {} ro = null; }
        clearHighlights();
        drawer.remove();
        searchBar.remove();
        plusBtn.removeAttribute('aria-expanded');
        plusBtn.removeAttribute('aria-controls');
        plusBtn.removeAttribute('aria-haspopup');
        if (window.__viR2Surfaces === api) {
          try { delete window.__viR2Surfaces; } catch (_) { window.__viR2Surfaces = null; }
        }
      },
    };

    syncPlus();
    syncUploadRow();
    syncViewDom();
    window.__viR2Surfaces = api;
    if (window.__viR2PendingC1 && typeof window.__viR2PendingC1 === 'object') {
      const pending = window.__viR2PendingC1;
      try { delete window.__viR2PendingC1; } catch (_) { window.__viR2PendingC1 = null; }
      api.setC1(pending);
    }
    return api;
  };
})();
