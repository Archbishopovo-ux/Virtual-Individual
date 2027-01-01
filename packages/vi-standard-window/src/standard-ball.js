/* Seen 标准小球局部动效引擎（无网络字体/外部依赖）。
 * 提取自 seen-vi-triple-summon-motion-v8.html 的 VI_INNER / 节点明暗 / applyState / 时间轴公式，
 * 顶爆星芒替换为 seen-vi-ray-burst-lab-v2.html 方案 A（5 道，环在内芒在外 +5px，最终红阶）。
 */
(function(){
  if (window.__viStandardBall) return;
  var VI_INNER = `
<polyline points="254,311.5 320,444 386,311.5" fill="none" class="vi-stroke-main" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"/>
<circle cx="242.4" cy="288.3" r="8.0" class="vi-fill-accent"/>
<line x1="230.8" y1="265.0" x2="208.5" y2="220.3" class="vi-stroke-main" stroke-width="16.0" stroke-linecap="round"/>
<circle cx="196.8" cy="197.0" r="7.6" class="vi-fill-accent"/>
<line x1="186.1" y1="175.5" x2="172.8" y2="148.7" class="vi-stroke-main" stroke-width="14.0" stroke-linecap="round"/>
<circle cx="161.2" cy="125.4" r="6.2" class="vi-fill-accent"/>
<line x1="289.6" y1="439.0" x2="256.6" y2="372.8" class="vi-stroke-main" stroke-width="15.0" stroke-linecap="round"/>
<circle cx="245.0" cy="349.6" r="7.8" class="vi-fill-accent"/>
<line x1="233.4" y1="326.3" x2="203.9" y2="267.2" class="vi-stroke-main" stroke-width="15.0" stroke-linecap="round"/>
<circle cx="192.3" cy="244.0" r="7.4" class="vi-fill-main"/>
<line x1="181.6" y1="222.5" x2="166.4" y2="192.0" class="vi-stroke-main" stroke-width="13.0" stroke-linecap="round"/>
<circle cx="155.7" cy="170.6" r="6.0" class="vi-fill-main"/>
<circle cx="145.0" cy="149.1" r="4.8" class="vi-fill-accent"/>
<line x1="260.1" y1="435.9" x2="238.7" y2="392.9" class="vi-stroke-main" stroke-width="14.0" stroke-linecap="round"/>
<circle cx="227.1" cy="369.7" r="7.2" class="vi-fill-main"/>
<line x1="215.5" y1="346.4" x2="196.7" y2="308.8" class="vi-stroke-main" stroke-width="13.5" stroke-linecap="round"/>
<circle cx="185.1" cy="285.5" r="7.0" class="vi-fill-accent"/>
<line x1="174.4" y1="264.1" x2="160.1" y2="235.4" class="vi-stroke-main" stroke-width="12.0" stroke-linecap="round"/>
<circle cx="149.4" cy="213.9" r="5.6" class="vi-fill-main"/>
<circle cx="137.8" cy="190.7" r="4.5" class="vi-fill-accent"/>
<circle cx="397.6" cy="288.3" r="8.0" class="vi-fill-accent"/>
<line x1="409.2" y1="265.0" x2="431.5" y2="220.3" class="vi-stroke-main" stroke-width="16.0" stroke-linecap="round"/>
<circle cx="443.2" cy="197.0" r="7.6" class="vi-fill-accent"/>
<line x1="453.9" y1="175.5" x2="467.2" y2="148.7" class="vi-stroke-main" stroke-width="14.0" stroke-linecap="round"/>
<circle cx="478.8" cy="125.4" r="6.2" class="vi-fill-accent"/>
<line x1="350.4" y1="439.0" x2="383.4" y2="372.8" class="vi-stroke-main" stroke-width="15.0" stroke-linecap="round"/>
<circle cx="395.0" cy="349.6" r="7.8" class="vi-fill-accent"/>
<line x1="406.6" y1="326.3" x2="436.1" y2="267.2" class="vi-stroke-main" stroke-width="15.0" stroke-linecap="round"/>
<circle cx="447.7" cy="244.0" r="7.4" class="vi-fill-main"/>
<line x1="458.4" y1="222.5" x2="473.6" y2="192.0" class="vi-stroke-main" stroke-width="13.0" stroke-linecap="round"/>
<circle cx="484.3" cy="170.6" r="6.0" class="vi-fill-main"/>
<circle cx="495.0" cy="149.1" r="4.8" class="vi-fill-accent"/>
<line x1="379.9" y1="435.9" x2="401.3" y2="392.9" class="vi-stroke-main" stroke-width="14.0" stroke-linecap="round"/>
<circle cx="412.9" cy="369.7" r="7.2" class="vi-fill-main"/>
<line x1="424.5" y1="346.4" x2="443.3" y2="308.8" class="vi-stroke-main" stroke-width="13.5" stroke-linecap="round"/>
<circle cx="454.9" cy="285.5" r="7.0" class="vi-fill-accent"/>
<line x1="465.6" y1="264.1" x2="479.9" y2="235.4" class="vi-stroke-main" stroke-width="12.0" stroke-linecap="round"/>
<circle cx="490.6" cy="213.9" r="5.6" class="vi-fill-main"/>
<circle cx="502.2" cy="190.7" r="4.5" class="vi-fill-accent"/>
<rect x="290.5" y="130.0" width="15.0" height="88.0" rx="7.5" class="vi-fill-main"/>
<circle cx="298" cy="236" r="7.5" class="vi-fill-accent"/>
<rect x="290.5" y="256.0" width="15.0" height="70.0" rx="7.5" class="vi-fill-main"/>
<rect x="290.5" y="340.0" width="15.0" height="22.0" rx="7.5" class="vi-fill-main"/>
<rect x="334.5" y="130.0" width="15.0" height="74.0" rx="7.5" class="vi-fill-main"/>
<circle cx="342" cy="222" r="7.5" class="vi-fill-main"/>
<rect x="334.5" y="242.0" width="15.0" height="84.0" rx="7.5" class="vi-fill-main"/>
<rect x="334.5" y="340.0" width="15.0" height="22.0" rx="7.5" class="vi-fill-main"/>
<rect x="312" y="468" width="16" height="32" rx="8" class="vi-fill-main"/>
<circle cx="294" cy="480" r="8" class="vi-fill-main"/>
<circle cx="346" cy="480" r="8" class="vi-fill-main"/>
<circle cx="282" cy="508" r="6.5" class="vi-fill-accent"/>
<circle cx="358" cy="508" r="6.5" class="vi-fill-accent"/>
<rect x="313" y="514" width="14" height="22" rx="7" class="vi-fill-main"/>
<circle cx="296" cy="526" r="5" class="vi-fill-main"/>
<circle cx="344" cy="526" r="5" class="vi-fill-main"/>
<circle cx="320" cy="552" r="5.5" class="vi-fill-accent"/>
  `;
  var ACCENT = '#B5030F', MID = '#DF1B2A', HOT = '#FF5260', RAY_LEAD = '#8C000A';
  var BASE_RATE = 0.35; // 内部 0–790ms → 实际约 2257ms（≈2.26s）

  // 方案 A · 单道尖长芒（seen-vi-ray-burst-lab-v2.html MODES.single）
  var VI_RAY_ANGLES = [-90, -138, -42, -168, -12];
  var VI_RAY_LEADS = [12, 12, 12, 8, 8];

  function clamp01Local(v){ return Math.max(0, Math.min(1, v)); }
  function easeOutCubic(t){ return 1 - Math.pow(1 - t, 3); }
  function clamp01(v){ return Math.max(0, Math.min(1, v)); }

  function buildBallSVG(uid, px) {
    return `
      <svg class="vi-svg" width="${px}" height="${Math.round(px * 505 / 460)}" viewBox="90 70 460 505" fill="none" role="img" aria-label="VI Plasma Ball">
        <defs>
          <clipPath id="${uid}_clip"><rect id="${uid}_clipR" x="312" y="400" width="16" height="0" rx="6"/></clipPath>
          <linearGradient id="${uid}_core" x1="0" y1="1" x2="0" y2="0">
            <stop offset="0%" stop-color="${ACCENT}" stop-opacity="0.92"/>
            <stop offset="68%" stop-color="${MID}" stop-opacity="0.98"/>
            <stop offset="100%" stop-color="${HOT}" stop-opacity="1"/>
          </linearGradient>
          <radialGradient id="${uid}_halo" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stop-color="${HOT}" stop-opacity="0.95"/>
            <stop offset="42%" stop-color="${MID}" stop-opacity="0.52"/>
            <stop offset="100%" stop-color="${ACCENT}" stop-opacity="0"/>
          </radialGradient>
        </defs>
        <g id="${uid}_recoil" style="transform-origin:320px 132px"><g id="${uid}_vi">${VI_INNER}</g>
        <g id="${uid}_tube">
          <rect x="313.5" y="132" width="13" height="274" rx="6.5" fill="${ACCENT}" fill-opacity="0.14" stroke="${ACCENT}" stroke-width="1" stroke-opacity="0.45"/>
          <rect id="${uid}_fill" x="316.5" y="138" width="7" height="262" rx="3.5" fill="url(#${uid}_core)" clip-path="url(#${uid}_clip)"/>
          <circle id="${uid}_ringA" cx="320" cy="130" r="6" fill="none" stroke="${ACCENT}" stroke-width="2.6" opacity="0"/>
          <rect id="${uid}_comet" x="317" y="400" width="6" height="16" rx="3" fill="${MID}" opacity="0"/>
          <circle id="${uid}_ringB" cx="320" cy="130" r="4" fill="none" stroke="${MID}" stroke-width="2.0" opacity="0"/>
          <circle id="${uid}_flash" cx="320" cy="132" r="12" fill="${MID}" opacity="0"/>
          <circle id="${uid}_haloC" cx="320" cy="132" r="18" fill="url(#${uid}_halo)" opacity="0"/>
          <circle id="${uid}_tip" cx="320" cy="132" r="4.4" fill="${HOT}" stroke="${ACCENT}" stroke-width="1" opacity="0"/>
          ${[0,1,2,3,4].map(i => `<line id="${uid}_ray${i}" x1="320" y1="130" x2="320" y2="112" stroke="${i===0?ACCENT:RAY_LEAD}" stroke-width="${i===0?3.2:2.6}" stroke-linecap="round" opacity="0"/>`).join('')}
        </g>
        </g>
      </svg>
    `;
  }

  var s = { uid: 'b', px: 34, mounted: false };
  var motionEnabled = true;
  var rafId = 0;
  var lastState = null;
  // Idle-only SVG opacity loop; independent from the original summon timeline.
  var idleResting = false, idleRaf = 0, idleStart = null, idleLast = -Infinity;
  var idleRoot = null, idleIntersection = null, idleAttributes = null, idleInView = false;

  function reduceMotionActive() {
    try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }
    catch (e) { return false; }
  }
  function isMotionEnabled() { return motionEnabled && !reduceMotionActive(); }

  function initRefs() {
    s.bloom = s.anchor.querySelector('.ball-bloom');
    s.shell = s.anchor.querySelector('.ball-shell');
    s.shell.innerHTML = buildBallSVG(s.uid, s.px);
    s.clipR = document.getElementById(`${s.uid}_clipR`);
    s.ringA = document.getElementById(`${s.uid}_ringA`);
    s.ringB = document.getElementById(`${s.uid}_ringB`);
    s.haloC = document.getElementById(`${s.uid}_haloC`);
    s.tip   = document.getElementById(`${s.uid}_tip`);
    s.fill  = document.getElementById(`${s.uid}_fill`);
    s.flash = document.getElementById(`${s.uid}_flash`);
    s.comet = document.getElementById(`${s.uid}_comet`);
    s.recoil = document.getElementById(`${s.uid}_recoil`);
    s.rays  = [0,1,2,3,4].map(i => document.getElementById(`${s.uid}_ray${i}`));
    var viG = document.getElementById(`${s.uid}_vi`);

    s.leftNodes = [];
    s.rightNodes = [];
    s.spineNodes = [];
    s.orbNodes = [];

    [...viG.querySelectorAll('circle,rect,line')].forEach(n => {
      let cx = 320, cy = 320;
      if (n.tagName === 'circle') {
        cx = +n.getAttribute('cx'); cy = +n.getAttribute('cy');
      } else if (n.tagName === 'rect') {
        cx = +n.getAttribute('x') + (+n.getAttribute('width')) / 2;
        cy = +n.getAttribute('y') + (+n.getAttribute('height')) / 2;
      } else if (n.tagName === 'line') {
        cx = (+n.getAttribute('x1') + (+n.getAttribute('x2'))) / 2;
        cy = (+n.getAttribute('y1') + (+n.getAttribute('y2'))) / 2;
      }
      const norm = clamp01Local((cy - 125) / 320);
      const normUp = clamp01Local((444 - cy) / 314);
      if (cy >= 460) {
        // Bottom 9-node cluster (keep slight organic luminance difference by radial depth)
        const rDist = Math.hypot(cx - 320, cy - 508);
        s.orbNodes.push({ el: n, restOp: clamp01Local(0.86 - (rDist / 72) * 0.34) });
      } else if (cx < 276) {
        // Left wing: brighter near the converging V core, dimmer out at wing tips (0.48..1.00)
        const restOp = 0.46 + Math.pow(norm, 1.15) * 0.54;
        s.leftNodes.push({ el: n, norm, restOp });
      } else if (cx > 364) {
        const restOp = 0.46 + Math.pow(norm, 1.15) * 0.54;
        s.rightNodes.push({ el: n, norm, restOp });
      } else {
        // Central spine rails: steady high presence with subtle vertical taper
        const restOp = 0.78 + normUp * 0.22;
        s.spineNodes.push({ el: n, normUp, restOp });
      }
    });
    s.mounted = true;
  }

  function ensureMounted() {
    var host = document.getElementById('vi-standard-ball');
    if (!host) return false;
    if (s.mounted && host.querySelector('.ball-anchor')) return true;
    host.innerHTML = '<div class="ball-anchor"><div class="ball-bloom"></div><div class="ball-shell"></div></div>';
    s.root = document.getElementById('vi-ball');
    s.anchor = host.querySelector('.ball-anchor');
    initRefs();
    setResting();
    return true;
  }

  function applyLuminance(mode) {
    // mode: 'rest' | 'flat' | { leftBoost, orbBoost, spineBoost }
    const applyOp = (list, fn) => list.forEach(item => item.el.setAttribute('opacity', fn(item).toFixed(3)));
    if (mode === 'flat') {
      applyOp(s.leftNodes, () => 1);
      applyOp(s.rightNodes, () => 1);
      applyOp(s.spineNodes, () => 1);
      applyOp(s.orbNodes, () => 1);
    } else if (mode === 'rest') {
      applyOp(s.leftNodes, it => it.restOp);
      applyOp(s.rightNodes, it => it.restOp);
      applyOp(s.spineNodes, it => it.restOp);
      applyOp(s.orbNodes, it => it.restOp);
    } else {
      applyOp(s.leftNodes, it => clamp01Local(it.restOp + (mode.leftBoost || 0) * (1 - it.restOp)));
      applyOp(s.rightNodes, it => clamp01Local(it.restOp + (mode.leftBoost || 0) * (1 - it.restOp)));
      applyOp(s.spineNodes, it => clamp01Local(it.restOp + (mode.spineBoost || 0) * 0.14));
      applyOp(s.orbNodes, it => clamp01Local(it.restOp + (mode.orbBoost || 0) * (1 - it.restOp)));
    }
  }

  function paintIdleLuminance(elapsed) {
    const t = 2 * Math.PI * ((elapsed % 3600) / 3600);
    const envelope = Math.pow(Math.sin(t / 2), 2);
    const paint = (list, phase) => list.forEach((item, i) => {
      const wave = Math.sin(t - phase(item, i)) * envelope * 0.06;
      item.el.setAttribute('opacity', clamp01Local(item.restOp + wave).toFixed(3));
    });
    // Existing v8 rest luminance and R2 phase offsets, not a new geometry or status.
    const wingPhase = it => 2 * Math.PI * (0.06 + it.norm * 0.30);
    paint(s.leftNodes, wingPhase);
    paint(s.rightNodes, wingPhase);
    paint(s.spineNodes, it => 2 * Math.PI * (0.54 + it.normUp * 0.20));
    paint(s.orbNodes, (_, i) => 2 * Math.PI * (0.24 + i * 0.025));
  }

  function idleVisible() {
    const r = s.root;
    if (!idleResting || !isMotionEnabled() || document.hidden || !idleInView ||
        !r || !r.isConnected || r.hidden || r.classList.contains('vi-leave') ||
        r.classList.contains('island')) return false;
    const style = window.getComputedStyle(r);
    return style.display !== 'none' && style.visibility === 'visible' && +style.opacity !== 0;
  }

  function stopIdleLuminance() {
    const wasRunning = idleRaf || idleStart !== null;
    if (idleRaf) cancelAnimationFrame(idleRaf);
    idleRaf = 0; idleStart = null; idleLast = -Infinity;
    if (wasRunning && s.mounted) applyLuminance('rest');
  }

  function idleFrame(now) {
    idleRaf = 0;
    if (!idleVisible()) { stopIdleLuminance(); return; }
    if (idleStart === null) idleStart = now;
    if (now - idleLast >= 50) { // 20 Hz max SVG writes, only while visible
      paintIdleLuminance(now - idleStart);
      idleLast = now;
    }
    idleRaf = requestAnimationFrame(idleFrame);
  }

  function syncIdleLuminance() {
    if (!idleVisible()) { stopIdleLuminance(); return; }
    if (!idleRaf) idleRaf = requestAnimationFrame(idleFrame);
  }

  function watchIdleRoot() {
    if (idleRoot === s.root) return;
    stopIdleLuminance();
    if (idleIntersection) idleIntersection.disconnect();
    if (idleAttributes) idleAttributes.disconnect();
    const root = idleRoot = s.root;
    idleInView = false; // fail static if a visible intersection cannot be observed
    if (!root) return;
    if (window.IntersectionObserver) {
      idleIntersection = new IntersectionObserver(entries => {
        if (idleRoot !== root) return;
        const entry = entries.find(e => e.target === root);
        if (entry) { idleInView = entry.isIntersecting; syncIdleLuminance(); }
      });
      idleIntersection.observe(root);
    }
    if (window.MutationObserver) {
      idleAttributes = new MutationObserver(() => {
        if (idleRoot === root) syncIdleLuminance();
      });
      idleAttributes.observe(root, { attributes: true, attributeFilter: ['class', 'hidden', 'style'] });
    }
  }

  function leaveIdleLuminance() {
    idleResting = false;
    stopIdleLuminance();
  }

  function applyState(state) {
    lastState = state;
    s.anchor.style.opacity = state.shellOp.toFixed(3);
    s.anchor.style.transform = `translate3d(0, ${state.shellY.toFixed(2)}px, 0) scale(${state.shellScale.toFixed(3)})`;
    s.bloom.style.opacity = state.bloomOp.toFixed(3);
    s.bloom.style.transform = `scale(${state.bloomScale.toFixed(3)})`;

    const h = 274 * state.fillFrac;
    const topY = 406 - h;
    s.clipR.setAttribute('y', topY.toFixed(2));
    s.clipR.setAttribute('height', h.toFixed(2));

    const bw = state.beamW ?? 7;
    s.fill.setAttribute('width', bw.toFixed(2));
    s.fill.setAttribute('x', (320 - bw / 2).toFixed(2));
    // 固定 rgba(181,3,15,...)（--vi-accent #B5030F），避免部分 WebView 不解析 filter 内 var()。
    s.fill.style.filter = (state.beamGlow || 0) > 0.08
      ? `drop-shadow(0 0 ${(12 + (state.beamGlow || 0) * 8).toFixed(1)}px rgba(181,3,15,${(state.beamGlow * 0.85).toFixed(2)}))`
      : 'none';

    s.ringA.setAttribute('r', state.ringAR.toFixed(2));
    s.ringA.setAttribute('stroke-width', (state.ringAW ?? 2.4).toFixed(2));
    s.ringA.setAttribute('opacity', state.ringAOp.toFixed(3));
    s.ringB.setAttribute('r', state.ringBR.toFixed(2));
    s.ringB.setAttribute('opacity', state.ringBOp.toFixed(3));
    s.flash.setAttribute('r', (state.flashR ?? 12).toFixed(2));
    s.flash.setAttribute('opacity', (state.flashOp ?? 0).toFixed(3));
    s.haloC.setAttribute('opacity', state.haloOp.toFixed(3));
    s.tip.setAttribute('opacity', state.tipOp.toFixed(3));
    s.comet.setAttribute('y', Math.max(134, topY - 4).toFixed(1));
    s.comet.setAttribute('opacity', (state.cometOp ?? 0).toFixed(3));

    const bBurst = state.rayU ?? -1;
    if (bBurst >= 0 && bBurst < 1) {
      const burst = 1 - Math.pow(1 - bBurst, 3.0);
      const fade = 1 - Math.pow(bBurst, 1.35);
      const ringFront = 6 + burst * 44;
      s.rays.forEach((ray, i) => {
        const rad = VI_RAY_ANGLES[i] * Math.PI / 180;
        const dist = ringFront + 5 + burst * VI_RAY_LEADS[i];
        const len = (i === 0 ? 24 : 14) * (1 - bBurst * 0.62);
        const x1 = 320 + Math.cos(rad) * dist;
        const y1 = 130 + Math.sin(rad) * dist;
        ray.setAttribute('x1', x1.toFixed(1));
        ray.setAttribute('y1', y1.toFixed(1));
        ray.setAttribute('x2', (x1 + Math.cos(rad) * len).toFixed(1));
        ray.setAttribute('y2', (y1 + Math.sin(rad) * len).toFixed(1));
        ray.setAttribute('stroke', i === 0 ? '#B5030F' : '#8C000A');
        ray.setAttribute('stroke-width', (i === 0 ? 3.2 : 2.6).toFixed(1));
        ray.setAttribute('opacity', (fade * 0.95).toFixed(3));
      });
    } else {
      s.rays.forEach(ray => ray.setAttribute('opacity', '0'));
    }
    const kick = state.recoilKick ?? 0;
    s.recoil.style.transform = kick > 0.001
      ? `translateY(${(-kick * 3.2).toFixed(2)}px) scale(${(1 + kick * 0.024).toFixed(4)})`
      : 'none';

    s.orbNodes.forEach(it => {
      it.el.style.transformBox = 'fill-box';
      it.el.style.transformOrigin = 'center';
      it.el.style.transform = `translateY(${state.orbShiftY.toFixed(2)}px) scale(${state.orbScale.toFixed(3)})`;
    });
  }

  function setBeatAndPhase(idx, label) {
    if (s.root) { s.root.dataset.phase = label; s.root.dataset.beat = String(idx); }
  }

  function setResting() {
    if (!s.mounted && !ensureMounted()) return;
    cancelAnimationFrame(rafId);
    rafId = 0;
    stopIdleLuminance();
    setBeatAndPhase(3, 'rest');
    applyLuminance('rest');
    applyState({
      shellOp: 1, shellY: 0, shellScale: 1,
      bloomOp: 0, bloomScale: 1,
      fillFrac: 1, orbScale: 1, orbShiftY: 0,
      beamW: 7, beamGlow: 0.14,
      ringAR: 6, ringAW: 2.6, ringAOp: 0, ringBR: 4, ringBOp: 0,
      flashR: 12, flashOp: 0, cometOp: 0, rayU: -1, recoilKick: 0,
      haloOp: 0.34, tipOp: 0.92
    });
    idleResting = true;
    watchIdleRoot();
    syncIdleLuminance();
  }

  // 纯函数式时间轴求值：返回 { state, lum, beat, label }（内部时钟 ms ∈ [0,790]）
  function computeTimeline(ms) {
    // Beat 1: 0–180ms 白瓷托点落位
    const b1 = clamp01(ms / 180);
    const e1 = easeOutCubic(b1);
    const shellOp = e1;
    const shellY = (1 - e1) * 9;
    const shellScale = 0.90 + 0.10 * e1;

    // Beat 2A: 120–240ms 蓄压；Beat 2B: 240–340ms 上推；Beat 2C: 340–540ms 归位
    let orbScale = 1;
    let orbShiftY = 0;
    if (ms >= 120 && ms < 240) {
      const p = easeOutCubic(clamp01((ms - 120) / 120));
      orbScale = 1 - 0.12 * p;
      orbShiftY = 2.6 * p;
    } else if (ms >= 240 && ms < 340) {
      const p = easeOutCubic(clamp01((ms - 240) / 100));
      orbScale = 0.88 + 0.14 * p;
      orbShiftY = 2.6 - 10.1 * p;
    } else if (ms >= 340 && ms < 540) {
      const p = easeOutCubic(clamp01((ms - 340) / 200));
      orbScale = 1.02 - 0.02 * p;
      orbShiftY = -7.5 * (1 - p);
    }

    // Beat 2D: 290–470ms 等离子亮芯发射（严格晚于 240ms 上推启动）
    const fillP = clamp01((ms - 290) / 180);
    const fillFrac = Math.pow(fillP, 1.55);
    const cometOp = (ms >= 295 && ms < 495) ? Math.sin(clamp01((ms - 295) / 200) * Math.PI) * 0.95 : 0;

    // 撞顶瞬时 beamW 暴胀至 11.5px 再收回 7px
    let beamW = 7;
    let beamGlow = 0;
    if (ms >= 290 && ms < 470) {
      const u = (ms - 290) / 180;
      beamW = 7 + u * 2.2;
      beamGlow = 0.45 + u * 0.55;
    } else if (ms >= 470 && ms < 590) {
      const u = (ms - 470) / 120;
      beamW = 11.5 - easeOutCubic(u) * 4.5;
      beamGlow = 1.0;
    } else if (ms >= 590 && ms < 790) {
      const u = (ms - 590) / 200;
      beamW = 7;
      beamGlow = 1.0 - easeOutCubic(u);
    }

    let ringAR = 6, ringAW = 2.6, ringAOp = 0;
    let ringBR = 4, ringBOp = 0;
    let flashR = 12, flashOp = 0;
    let rayU = -1, recoilKick = 0;
    if (ms >= 470 && ms < 790) {
      const u = (ms - 470) / 320;
      const burst = 1 - Math.pow(1 - u, 3.0);
      const fade = 1 - Math.pow(u, 1.35);
      ringAR = 6 + burst * 44;
      ringAW = 2.6 * (1 - u) + 0.5;
      ringAOp = fade * 0.86;
      ringBR = 4 + burst * 30;
      ringBOp = Math.max(0, 1 - u * 1.6) * 0.95;
      const fU = Math.min(1, u / 0.35);
      flashR = 12 * (1 - fU * 0.4);
      flashOp = Math.max(0, 1 - fU) * 0.95;
      rayU = u;
      recoilKick = u < 0.28 ? Math.sin((u / 0.28) * Math.PI) : 0;
    }

    const bloomIn = clamp01((ms - 410) / 90);
    const bloomOut = clamp01((ms - 520) / 260);
    const bloomOp = Math.max(0, bloomIn * 0.92 - bloomOut * 0.92);
    const bloomScale = 0.92 + 0.28 * easeOutCubic(clamp01((ms - 410) / 360));

    const tipIn = clamp01((ms - 445) / 55);
    const haloOp = tipIn * (ms < 540 ? 0.68 : 0.68 - 0.34 * clamp01((ms - 540) / 240));
    const tipOp = tipIn * 0.92;

    const wingWave = ms < 240 ? Math.sin(clamp01(ms / 240) * Math.PI) * 0.72 : 0;
    const orbWave = (ms >= 120 && ms < 390) ? Math.sin(clamp01((ms - 120) / 270) * Math.PI) * 0.92 : 0;
    const spineWave = (ms >= 290 && ms < 540) ? Math.sin(clamp01((ms - 290) / 250) * Math.PI) : 0;

    let beat = 3, label = 'top-burst';
    if (ms < 180) { beat = 1; label = 'shell-settle'; }
    else if (ms < 290) { beat = 2; label = 'orb-press-pump'; }
    else if (ms < 480) { beat = 2; label = 'plasma-rise'; }

    return {
      state: {
        shellOp, shellY, shellScale,
        bloomOp, bloomScale,
        fillFrac, orbScale, orbShiftY,
        beamW, beamGlow,
        ringAR, ringAW, ringAOp, ringBR, ringBOp,
        flashR, flashOp, cometOp, rayU, recoilKick,
        haloOp, tipOp
      },
      lum: { leftBoost: wingWave, orbBoost: orbWave, spineBoost: spineWave },
      beat, label
    };
  }

  function frameAt(internalMs) {
    if (!ensureMounted()) return null;
    leaveIdleLuminance();
    cancelAnimationFrame(rafId);
    rafId = 0;
    if (internalMs >= 790) { setResting(); return lastState; }
    const r = computeTimeline(internalMs);
    setBeatAndPhase(r.beat, r.label);
    applyLuminance(r.lum);
    applyState(r.state);
    return r.state;
  }

  function playSummon(speed) {
    if (!ensureMounted()) return false;
    leaveIdleLuminance();
    cancelAnimationFrame(rafId);
    rafId = 0;
    speed = (typeof speed === 'number' && speed > 0) ? speed : 1;
    // 【回归基本功】0ms 直出完整素白瓷球与满芯等离子管，并保留 190ms 轻碰暖光反馈
    if (!isMotionEnabled()) {
      setResting();
      ackTap();
      if (s.root) s.root.dataset.phase = 'rest-basic';
      return true;
    }
    const t0 = performance.now();
    function frame(now) {
      const ms = (now - t0) * speed * BASE_RATE;
      if (ms >= 790) {
        setResting();
        return;
      }
      const r = computeTimeline(ms);
      setBeatAndPhase(r.beat, r.label);
      applyLuminance(r.lum);
      applyState(r.state);
      rafId = requestAnimationFrame(frame);
    }
    rafId = requestAnimationFrame(frame);
    return true;
  }

  var tapTimer = 0;
  function ackTap() {
    var b = document.getElementById('vi-ball');
    if (!b || b.classList.contains('island')) return;
    b.classList.remove('vi-tap');
    void b.offsetWidth;
    b.classList.add('vi-tap');
    clearTimeout(tapTimer);
    tapTimer = setTimeout(function(){ b.classList.remove('vi-tap'); }, 190);
  }

  function enter() {
    var b = document.getElementById('vi-ball');
    if (b) b.classList.remove('vi-leave');
    setResting();
  }

  function setMotionEnabled(on) {
    motionEnabled = !!on;
    if (!motionEnabled) setResting();
    else syncIdleLuminance();
  }

  document.addEventListener('visibilitychange', syncIdleLuminance);

  try {
    var mq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    if (mq) {
      var onChange = function(){ if (mq.matches) setResting(); else syncIdleLuminance(); };
      if (mq.addEventListener) mq.addEventListener('change', onChange);
      else if (mq.addListener) mq.addListener(onChange);
    }
  } catch (e) {}

  window.__viStandardBall = {
    ensureMounted: ensureMounted,
    playSummon: playSummon,
    triggerSummon: function(){ return playSummon(1); },
    frameAt: frameAt,
    computeTimeline: computeTimeline,
    setResting: setResting,
    setMotionEnabled: setMotionEnabled,
    isMotionEnabled: isMotionEnabled,
    ackTap: ackTap,
    enter: enter,
    BASE_RATE: BASE_RATE,
    RAY_ANGLES: VI_RAY_ANGLES.slice(),
    RAY_LEADS: VI_RAY_LEADS.slice(),
    state: function(){
      return {
        mounted: s.mounted,
        phase: s.root ? (s.root.dataset.phase || '') : '',
        rafActive: !!rafId,
        nodeCounts: s.mounted ? {
          left: s.leftNodes.length, right: s.rightNodes.length,
          spine: s.spineNodes.length, orb: s.orbNodes.length,
          rays: s.rays.length
        } : null,
        last: lastState
      };
    }
  };

  // 挂接在 custom head 时 DOM 尚未生成：监听 DOM 就绪后即挂载静态活体球（0ms）。
  function bootWhenReady() {
    if (ensureMounted()) return true;
    return false;
  }
  if (!bootWhenReady()) {
    if (window.MutationObserver) {
      var mo = new MutationObserver(function(){
        if (bootWhenReady()) mo.disconnect();
      });
      mo.observe(document.documentElement || document, { childList: true, subtree: true });
    }
    document.addEventListener('DOMContentLoaded', function(){ bootWhenReady(); });
  }
})();
