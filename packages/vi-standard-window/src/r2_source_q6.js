/* Q6 native standard R2 surface renderer (independent resource).
 * Only consumes the typed `snapshot.q6` contract produced by `components.rs` ->
 * `r2_source/q6.rs`. Never parses notice/announcement strings for permission or
 * severity, never creates retry/reconnect, never touches Core/Host/permissions.
 * Action whitelist:
 *   - queueCancel       (neutral surface only; exact original bridge intent & disabled rule)
 *   - attachmentCancel  (card surface only; proxies a real existing #attachStrip button)
 * Original retry (#retryBtn), queueSubmit, message receipt (.rd), send/plus disabled,
 * ordinary .toast and .status-bar are untouched.
 */
(function () {
  'use strict';

  let stack = null;
  let stackKey = null;
  let lastActionUI = null;
  let disposed = false;

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function ensureStack() {
    if (stack) return stack;
    stack = document.createElement('div');
    stack.id = 'q6Stack';
    stack.className = 'q6-stack';
    stack.setAttribute('data-q6-native', '1');
    stack.hidden = true;
    stack.addEventListener('click', (ev) => {
      const btn = ev.target && ev.target.closest
        ? ev.target.closest('button[data-q6-act]')
        : null;
      if (!btn || !stack || !stack.contains(btn) || btn.disabled) return;
      const kind = btn.getAttribute('data-q6-act');
      if (kind === 'queueCancel') {
        const token = btn.dataset.queueCancel || '';
        if (token && lastActionUI) lastActionUI('queueCancel', { queueToken: token });
      } else if (kind === 'attachmentCancel') {
        const real = findRealAttachButton(btn.dataset.attachmentId || '');
        // Re-check real button disabled at click time: permission disabled is authoritative.
        if (real && !real.disabled) real.click();
      }
    });
    const resync = () => {
      if (stack) syncActionButtons(lastSnapshot);
    };
    stack.addEventListener('focusin', resync);
    stack.addEventListener('pointerover', resync);
    return stack;
  }

  let lastSnapshot = null;

  function findRealAttachButton(id) {
    if (!id) return null;
    const strip = document.getElementById('attachStrip');
    if (!strip) return null;
    const buttons = strip.querySelectorAll('button.attach-x');
    for (let i = 0; i < buttons.length; i += 1) {
      if (buttons[i].dataset.attachmentId === id) return buttons[i];
    }
    return null;
  }

  // Whitelist normalization: never string-classify text, never accept reconnect/retry.
  function normalizeSurfaces(q6, snapshot) {
    const raw = Array.isArray(q6.surfaces) ? q6.surfaces : [];
    const out = [];
    const seenKeys = new Set();
    const seenTexts = new Set();
    for (const s of raw) {
      if (!s || typeof s !== 'object') continue;
      if (s.surface !== 'card' && s.surface !== 'pill' && s.surface !== 'neutral') continue;
      const sourceKey = typeof s.sourceKey === 'string' ? s.sourceKey.trim() : '';
      const text = typeof s.text === 'string' ? s.text.trim() : '';
      if (!sourceKey || !text) continue;
      if (seenKeys.has(sourceKey) || seenTexts.has(text)) continue;

      // Only carry a whitelisted action matching its surface class.
      let action = null;
      const a = s.action;
      if (a && typeof a === 'object' && typeof a.kind === 'string') {
        if (s.surface === 'neutral' && a.kind === 'queueCancel') {
          action = { kind: 'queueCancel' };
        } else if (s.surface === 'card' && a.kind === 'attachmentCancel'
          && typeof a.attachmentId === 'string' && a.attachmentId.trim()) {
          const real = findRealAttachButton(a.attachmentId);
          // Only render the card action when the real Q15 button exists in DOM.
          if (real) {
            action = {
              kind: 'attachmentCancel',
              attachmentId: a.attachmentId,
              label: typeof a.label === 'string' && a.label.trim() ? a.label : '移除附件',
            };
          }
        }
      }

      seenKeys.add(sourceKey);
      seenTexts.add(text);
      out.push({
        surface: s.surface,
        kind: typeof s.kind === 'string' ? s.kind : 'q6',
        source: typeof s.source === 'string' ? s.source : '',
        code: typeof s.code === 'string' ? s.code : '',
        sourceKey,
        text: s.text,
        action,
      });
    }
    return out;
  }

  function syncActionButtons(snapshot) {
    if (!stack || !snapshot) return;
    const qBtns = stack.querySelectorAll('button[data-q6-act="queueCancel"]');
    const queueDisabled = !snapshot.queueCancelable || typeof snapshot.queueToken !== 'string';
    qBtns.forEach((btn) => { btn.disabled = queueDisabled; });
    const aBtns = stack.querySelectorAll('button[data-q6-act="attachmentCancel"]');
    aBtns.forEach((btn) => {
      const real = findRealAttachButton(btn.dataset.attachmentId || '');
      btn.hidden = !real;
      btn.disabled = !real || !!real.disabled || snapshot.attachmentCommand === false;
    });
  }

  function buildSurfaceNode(item) {
    if (item.surface === 'card') {
      const card = el('div', 'q6-error-card');
      card.dataset.surface = 'card';
      card.dataset.kind = item.kind;
      card.dataset.source = item.source;
      card.dataset.code = item.code;
      card.dataset.sourceKey = item.sourceKey;
      const textEl = el('div', 'q6-error-card-text', item.text);
      textEl.setAttribute('role', 'status');
      textEl.setAttribute('aria-live', 'polite');
      card.appendChild(textEl);
      if (item.action && item.action.kind === 'attachmentCancel') {
        const row = el('div', 'q6-error-card-actions');
        const btn = el('button', 'q6-error-action', item.action.label);
        btn.type = 'button';
        btn.dataset.q6Act = 'attachmentCancel';
        btn.dataset.attachmentId = item.action.attachmentId;
        row.appendChild(btn);
        card.appendChild(row);
      }
      return card;
    }
    if (item.surface === 'pill') {
      const pill = el('div', 'q6-top-pill', item.text);
      pill.dataset.surface = 'pill';
      pill.dataset.kind = item.kind;
      pill.dataset.source = item.source;
      pill.dataset.code = item.code;
      pill.dataset.sourceKey = item.sourceKey;
      pill.setAttribute('role', 'status');
      pill.setAttribute('aria-live', 'polite');
      return pill;
    }
    const box = el('div', 'q6-neutral-notice');
    box.dataset.surface = 'neutral';
    box.dataset.kind = item.kind;
    box.dataset.source = item.source;
    box.dataset.code = item.code;
    box.dataset.sourceKey = item.sourceKey;
    const textEl = el('span', 'q6-neutral-notice-text', item.text);
    textEl.setAttribute('role', 'status');
    textEl.setAttribute('aria-live', 'polite');
    box.appendChild(textEl);
    if (item.action && item.action.kind === 'queueCancel') {
      const btn = el('button', 'q6-neutral-action', '取回排队草稿');
      btn.type = 'button';
      btn.dataset.q6Act = 'queueCancel';
      btn.dataset.queueCancel = lastSnapshot && typeof lastSnapshot.queueToken === 'string'
        ? lastSnapshot.queueToken : '';
      btn.title = '有新稿时复制旧排队草稿';
      btn.disabled = !lastSnapshot || !lastSnapshot.queueCancelable
        || typeof lastSnapshot.queueToken !== 'string';
      box.appendChild(btn);
    }
    return box;
  }

  function makeLegacyQueueButton(snapshot) {
    const q = el('button', 'act-chip', '取回排队草稿');
    q.type = 'button';
    q.title = '有新稿时复制旧排队草稿';
    q.disabled = !snapshot.queueCancelable || typeof snapshot.queueToken !== 'string';
    q.dataset.queueCancel = snapshot.queueToken || '';
    return q;
  }

  function update(opts) {
    if (disposed) return;
    const snapshot = opts.snapshot;
    const q6 = snapshot && snapshot.q6;
    if (!q6 || typeof q6 !== 'object') {
      // Fallback to legacy path (bridge merge point A already restored original notice/announcer).
      if (stack && stack.parentNode) stack.parentNode.removeChild(stack);
      const sayEl = opts.sayEl;
      if (sayEl && opts.sourceNotice && opts.sourceNotice.parentNode !== sayEl) {
        sayEl.appendChild(opts.sourceNotice);
      }
      stackKey = null;
      lastSnapshot = snapshot || null;
      lastActionUI = opts.actionUI || lastActionUI;
      return;
    }
    lastSnapshot = snapshot;
    lastActionUI = opts.actionUI;
    const talkEl = opts.talkEl;
    const winEl = opts.winEl;
    const sourceNotice = opts.sourceNotice;
    const sourceAnnouncer = opts.sourceAnnouncer;
    if (!talkEl || !winEl || !sourceNotice || !sourceAnnouncer) return;

    ensureStack();
    const items = normalizeSurfaces(q6, snapshot);
    const residualText = typeof q6.residualNotice === 'string' ? (typeof r2QuietWaitingNotice === 'function' ? r2QuietWaitingNotice(snapshot,q6.residualNotice) : q6.residualNotice) : '';
    const residualQueue = !q6.queueInSurfaces && !!snapshot.queuePresent;

    // Mirror original sourceNotice population for residual (unprojected) parts only.
    sourceNotice.textContent = residualText;
    if (residualQueue) sourceNotice.appendChild(makeLegacyQueueButton(snapshot));
    sourceNotice.hidden = !sourceNotice.textContent;

    // Screenreader dedupe: never announce the same string on .source-screenreader and a Q6 surface.
    const visibleTexts = items.map((s) => s.text.trim());
    if (!sourceNotice.hidden) visibleTexts.push(sourceNotice.textContent.trim());
    const ann = typeof snapshot.announcement === 'string' ? snapshot.announcement : '';
    sourceAnnouncer.textContent =
      (ann && ann !== (snapshot.notice || '') && !visibleTexts.includes(ann.trim())) ? ann : '';

    const hasContent = items.length > 0 || !sourceNotice.hidden;
    const nextKey = JSON.stringify([
      snapshot.scope || '',
      items,
      residualText,
      residualQueue && sourceNotice.textContent,
      sourceNotice.hidden,
      !!snapshot.queueCancelable,
      typeof snapshot.queueToken === 'string' ? snapshot.queueToken : null,
      !!snapshot.attachmentCommand,
    ]);

    const inTalkBefore = stack.parentElement === talkEl && stack.isConnected;
    const beforeScrollHeight = talkEl.scrollHeight;
    const beforeTop = talkEl.scrollTop;
    const beforeDisplayNone = getComputedStyle(talkEl).display === 'none';

    if (nextKey !== stackKey) {
      const frag = document.createDocumentFragment();
      items.forEach((item) => frag.appendChild(buildSurfaceNode(item)));
      frag.appendChild(sourceNotice);
      stack.replaceChildren(frag);
      stackKey = nextKey;
    } else if (sourceNotice.parentNode !== stack) {
      stack.appendChild(sourceNotice);
    }
    syncActionButtons(snapshot);

    if (!hasContent) {
      const wasInTalk = stack.parentNode === talkEl && !stack.hidden;
      if (stack.parentNode) stack.parentNode.removeChild(stack);
      // Removing a Q6 surface above a scrolled reader must not yank the visible message anchor.
      if (wasInTalk) {
        const delta = talkEl.scrollHeight - beforeScrollHeight;
        if (delta !== 0) {
          const nextTop = beforeTop > 10 ? Math.max(0, beforeTop + delta) : beforeTop;
          if (talkEl.scrollTop !== nextTop) talkEl.scrollTop = nextTop;
        }
      }
      return;
    }

    const isEmpty = winEl.dataset.state === 'empty' || beforeDisplayNone;
    let parentChanged = false;
    if (isEmpty) {
      const face = talkEl.parentElement;
      const emptyEl = document.getElementById('emptyState');
      if (face) {
        const ref = emptyEl && emptyEl.parentNode === face ? emptyEl : null;
        if (stack.parentNode !== face || stack.nextSibling !== ref) {
          face.insertBefore(stack, ref);
          parentChanged = true;
        }
      }
    } else if (stack.parentNode !== talkEl || talkEl.firstChild !== stack) {
      talkEl.insertBefore(stack, talkEl.firstChild);
      parentChanged = true;
    }
    stack.hidden = false;

    // Preserve real reading position. Never force scrollTop=0 on updates:
    // - user scrolled away from top: compensate exact Q6 stack height delta so anchor stays put
    // - user at/near top: keep their existing scrollTop (typically 0 so card is visible)
    if (stack.parentNode === talkEl) {
      const delta = talkEl.scrollHeight - beforeScrollHeight;
      if (delta !== 0 || (parentChanged && !beforeDisplayNone)) {
        const nextTop = beforeTop > 10 ? Math.max(0, beforeTop + delta) : beforeTop;
        if (talkEl.scrollTop !== nextTop) talkEl.scrollTop = nextTop;
      }
    }
  }

  function dispose() {
    disposed = true;
    if (stack && stack.parentNode) stack.parentNode.removeChild(stack);
    stack = null;
    stackKey = null;
    lastActionUI = null;
    lastSnapshot = null;
  }

  window.__viR2Q6 = { update, dispose };
})();
