  // ── 精准复用 seen-logo-lab.html 的母品牌字标路径与 VI 几何 ──
  const S_PATH = "M 134 80 C 134 62 118 48 92 48 C 63 48 44 63 44 84 C 44 103 58 114 84 119 L 101 122 C 113 125 117 130 117 137 C 117 146 108 152 93 152 C 77 152 67 145 65 133 L 40 135 C 43 159 62 174 93 174 C 124 174 144 159 144 135 C 144 114 129 103 102 98 L 85 95 C 74 93 70 88 70 82 C 70 74 78 69 91 69 C 104 69 111 75 112 84 Z";
  const E_OUTER = "M 102 48 C 64 48 39 74 39 111 C 39 149 65 174 104 174 C 133 174 155 159 161 136 L 134 133 C 129 145 118 151 104 151 C 83 151 69 138 66 118 L 163 118 C 164 114 164 110 164 106 C 164 72 140 48 102 48 Z M 67 98 C 70 80 83 70 102 70 C 121 70 134 80 136 98 Z";
  const N_PATH = "M 42 52 L 68 52 L 68 69 C 76 55 90 48 108 48 C 135 48 151 66 151 94 L 151 170 L 124 170 L 124 98 C 124 81 115 71 100 71 C 82 71 70 84 70 105 L 70 170 L 42 170 Z";
  const E1_X = 152;
  const E2_X = 312;
  const N_X = 474;
  const E1_EYE = { cx: E1_X + 101.5, cy: 87.5 };
  const E2_EYE = { cx: E2_X + 101.5, cy: 87.5 };

  const VI_FINAL_SVG_TEMPLATE = `<line x1="320.0" y1="444.0" x2="254.0" y2="311.5" stroke="__VI_PRIMARY__" stroke-width="16.0" stroke-linecap="round"/>
  <line x1="320.0" y1="444.0" x2="386.0" y2="311.5" stroke="__VI_PRIMARY__" stroke-width="16.0" stroke-linecap="round"/>
  <circle cx="242.4" cy="288.3" r="8.0" fill="__VI_ACCENT__"/>
  <line x1="230.8" y1="265.0" x2="208.5" y2="220.3" stroke="__VI_PRIMARY__" stroke-width="16.0" stroke-linecap="round"/>
  <circle cx="196.8" cy="197.0" r="7.6" fill="__VI_ACCENT__"/>
  <line x1="186.1" y1="175.5" x2="172.8" y2="148.7" stroke="__VI_PRIMARY__" stroke-width="14.0" stroke-linecap="round"/>
  <circle cx="161.2" cy="125.4" r="6.2" fill="__VI_ACCENT__"/>
  <line x1="289.6" y1="439.0" x2="256.6" y2="372.8" stroke="__VI_PRIMARY__" stroke-width="15.0" stroke-linecap="round"/>
  <circle cx="245.0" cy="349.6" r="7.8" fill="__VI_ACCENT__"/>
  <line x1="233.4" y1="326.3" x2="203.9" y2="267.2" stroke="__VI_PRIMARY__" stroke-width="15.0" stroke-linecap="round"/>
  <circle cx="192.3" cy="244.0" r="7.4" fill="__VI_PRIMARY__"/>
  <line x1="181.6" y1="222.5" x2="166.4" y2="192.0" stroke="__VI_PRIMARY__" stroke-width="13.0" stroke-linecap="round"/>
  <circle cx="155.7" cy="170.6" r="6.0" fill="__VI_PRIMARY__"/>
  <circle cx="145.0" cy="149.1" r="4.8" fill="__VI_ACCENT__"/>
  <line x1="260.1" y1="435.9" x2="238.7" y2="392.9" stroke="__VI_PRIMARY__" stroke-width="14.0" stroke-linecap="round"/>
  <circle cx="227.1" cy="369.7" r="7.2" fill="__VI_PRIMARY__"/>
  <line x1="215.5" y1="346.4" x2="196.7" y2="308.8" stroke="__VI_PRIMARY__" stroke-width="13.5" stroke-linecap="round"/>
  <circle cx="185.1" cy="285.5" r="7.0" fill="__VI_ACCENT__"/>
  <line x1="174.4" y1="264.1" x2="160.1" y2="235.4" stroke="__VI_PRIMARY__" stroke-width="12.0" stroke-linecap="round"/>
  <circle cx="149.4" cy="213.9" r="5.6" fill="__VI_PRIMARY__"/>
  <circle cx="137.8" cy="190.7" r="4.5" fill="__VI_ACCENT__"/>
  <circle cx="397.6" cy="288.3" r="8.0" fill="__VI_ACCENT__"/>
  <line x1="409.2" y1="265.0" x2="431.5" y2="220.3" stroke="__VI_PRIMARY__" stroke-width="16.0" stroke-linecap="round"/>
  <circle cx="443.2" cy="197.0" r="7.6" fill="__VI_ACCENT__"/>
  <line x1="453.9" y1="175.5" x2="467.2" y2="148.7" stroke="__VI_PRIMARY__" stroke-width="14.0" stroke-linecap="round"/>
  <circle cx="478.8" cy="125.4" r="6.2" fill="__VI_ACCENT__"/>
  <line x1="350.4" y1="439.0" x2="383.4" y2="372.8" stroke="__VI_PRIMARY__" stroke-width="15.0" stroke-linecap="round"/>
  <circle cx="395.0" cy="349.6" r="7.8" fill="__VI_ACCENT__"/>
  <line x1="406.6" y1="326.3" x2="436.1" y2="267.2" stroke="__VI_PRIMARY__" stroke-width="15.0" stroke-linecap="round"/>
  <circle cx="447.7" cy="244.0" r="7.4" fill="__VI_PRIMARY__"/>
  <line x1="458.4" y1="222.5" x2="473.6" y2="192.0" stroke="__VI_PRIMARY__" stroke-width="13.0" stroke-linecap="round"/>
  <circle cx="484.3" cy="170.6" r="6.0" fill="__VI_PRIMARY__"/>
  <circle cx="495.0" cy="149.1" r="4.8" fill="__VI_ACCENT__"/>
  <line x1="379.9" y1="435.9" x2="401.3" y2="392.9" stroke="__VI_PRIMARY__" stroke-width="14.0" stroke-linecap="round"/>
  <circle cx="412.9" cy="369.7" r="7.2" fill="__VI_PRIMARY__"/>
  <line x1="424.5" y1="346.4" x2="443.3" y2="308.8" stroke="__VI_PRIMARY__" stroke-width="13.5" stroke-linecap="round"/>
  <circle cx="454.9" cy="285.5" r="7.0" fill="__VI_ACCENT__"/>
  <line x1="465.6" y1="264.1" x2="479.9" y2="235.4" stroke="__VI_PRIMARY__" stroke-width="12.0" stroke-linecap="round"/>
  <circle cx="490.6" cy="213.9" r="5.6" fill="__VI_PRIMARY__"/>
  <circle cx="502.2" cy="190.7" r="4.5" fill="__VI_ACCENT__"/>
  <rect x="312" y="468" width="16" height="32" rx="8" fill="__VI_PRIMARY__"/>
  <circle cx="294" cy="480" r="8" fill="__VI_PRIMARY__"/>
  <circle cx="346" cy="480" r="8" fill="__VI_PRIMARY__"/>
  <circle cx="282" cy="508" r="6.5" fill="__VI_ACCENT__"/>
  <circle cx="358" cy="508" r="6.5" fill="__VI_ACCENT__"/>
  <rect x="313" y="514" width="14" height="22" rx="7" fill="__VI_PRIMARY__"/>
  <circle cx="296" cy="526" r="5" fill="__VI_PRIMARY__"/>
  <circle cx="344" cy="526" r="5" fill="__VI_PRIMARY__"/>
  <circle cx="320" cy="552" r="5.5" fill="__VI_ACCENT__"/>
  <rect x="303" y="274" width="34" height="106" rx="14" fill="__VI_ACCENT__"/>
  <rect x="290.5" y="130.0" width="15.0" height="88.0" rx="7.5" fill="__VI_PRIMARY__"/>
  <circle cx="298" cy="236" r="7.5" fill="__VI_ACCENT__"/>
  <rect x="290.5" y="256.0" width="15.0" height="70.0" rx="7.5" fill="__VI_PRIMARY__"/>
  <rect x="290.5" y="340.0" width="15.0" height="22.0" rx="7.5" fill="__VI_PRIMARY__"/>
  <circle cx="320" cy="144" r="7.8" fill="__VI_ACCENT__"/>
  <rect x="312.5" y="168.0" width="15.0" height="72.0" rx="7.5" fill="__VI_PRIMARY__"/>
  <rect x="312.5" y="256.0" width="15.0" height="48.0" rx="7.5" fill="__VI_ACCENT__"/>
  <rect x="312.5" y="318.0" width="15.0" height="92.0" rx="7.5" fill="__VI_PRIMARY__"/>
  <rect x="334.5" y="130.0" width="15.0" height="74.0" rx="7.5" fill="__VI_PRIMARY__"/>
  <circle cx="342" cy="222" r="7.5" fill="__VI_PRIMARY__"/>
  <rect x="334.5" y="242.0" width="15.0" height="84.0" rx="7.5" fill="__VI_PRIMARY__"/>
  <rect x="334.5" y="340.0" width="15.0" height="22.0" rx="7.5" fill="__VI_PRIMARY__"/>`;
  const VI_RAY_ANGLES = [-90, -138, -42, -168, -12, -90];
  const VI_RAY_SPEEDS = [46, 42, 42, 34, 34, 62];

  const THEME_TOKENS = {
    light: {
      ink: '#141416',
      pupil: '#B5030F',
      viPrimary: '#141416',
      viAccent: '#B5030F',
      midGlow: '#DF1B2A',
      hotTip: '#FF5260',
      label: '#FFFFFF / #141416 / #B5030F'
    },
    'dark-red': {
      ink: '#EEEDE9',
      pupil: '#D83B4D',
      viPrimary: '#EEEDE9',
      viAccent: '#D83B4D',
      midGlow: '#FF6B7C',
      hotTip: '#FFF2F4',
      label: '#121316 / #EEEDE9 / #D83B4D'
    },
    'dark-gold': {
      ink: '#ECE8E0',
      pupil: '#C49A45',
      viPrimary: '#ECE8E0',
      viAccent: '#C49A45',
      midGlow: '#E8C470',
      hotTip: '#FFF8E6',
      label: '#121316 / #ECE8E0 / #C49A45'
    }
  };

  const app = {
    theme: 'light',
    slot: 'balanced',
    finish: 'alabaster',
    state: 'chat',
    pinned: false,
    collapsed: false,
    // seen 眼神
    leftX: 0,
    rightX: 0,
    leftY: 0,
    rightY: 0,
    targetLX: 0,
    targetRX: 0,
    targetLY: 2.2,
    targetRY: 2.2,
    blinkScale: 0,
    isBlinking: false,
    blinkPhase: 0,
    pointerActiveAt: 0,
    // VI 等离子时钟
    viPhase: 0,
    viLoopMs: 1314,
    burstOverride: 0,
    lastTs: performance.now(),
    quoteText: '',
    ctxTargetText: ''
  };

  const winEl = document.getElementById('win');
  const seenSvg = document.getElementById('seenTopSvg');
  const viSvg = document.getElementById('viSlotSvg');
  const talkEl = document.getElementById('talk');
  const showcaseWrap = document.getElementById('showcaseWrap');
  const viSlotBtn = document.getElementById('viSlotBtn');
  const personaPanel = document.getElementById('personaPanel');
  const viMeta = document.getElementById('viMeta');
  const viStatusLabel = document.getElementById('viStatusLabel');
  const ppLiveTag = document.getElementById('ppLiveTag');
  const ppTempo = document.getElementById('ppTempo');
  const statusText = document.getElementById('statusText');
  const sayEl = document.getElementById('say');
  const msgInput = document.getElementById('msgInput');
  const sendBtn = document.getElementById('sendBtn');
  const jumpBtn = document.getElementById('jumpBtn');
  const qbar = document.getElementById('qbar');
  const qbarText = document.getElementById('qbarText');
  const stripBtn = document.getElementById('stripBtn');
  const specPalette = document.getElementById('specPalette');
  const specClock = document.getElementById('specClock');
  const ctxMenu = document.getElementById('ctxMenu');
  const rxPicker = document.getElementById('rxPicker');
  let activeRxGrp = null;
  const toastEl = document.getElementById('toast');

  function clamp01(v) { return Math.max(0, Math.min(1, v)); }
  function smoothStep(x) { x = clamp01(x); return x * x * (3 - 2 * x); }
  function viPulse(p, a, b) {
    if (p < a || p > b) return 0;
    return Math.sin(((p - a) / (b - a)) * Math.PI);
  }
  function getAttrNum(attrs, name) {
    const m = attrs.match(new RegExp(name + '="([^"]+)"'));
    return m ? parseFloat(m[1]) : null;
  }
  function hexToRgbStr(hex) {
    const h = hex.replace('#', '');
    const n = parseInt(h, 16);
    return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
  }

  let seenDom = null;
  function renderSeenMark() {
    const t = THEME_TOKENS[app.theme];
    const isLight = app.theme === 'light';
    const seenInk = isLight ? '#FFFFFF' : t.ink;
    const seenPupil = isLight ? '#FFE5E7' : t.pupil;
    seenSvg.innerHTML = `
      <defs>
        <clipPath id="sE1Clip"><path d="M ${E1_X + 67} 98 C ${E1_X + 70} 80 ${E1_X + 83} 70 ${E1_X + 102} 70 C ${E1_X + 121} 70 ${E1_X + 134} 80 ${E1_X + 136} 98 Z"/></clipPath>
        <clipPath id="sE2Clip"><path d="M ${E2_X + 67} 98 C ${E2_X + 70} 80 ${E2_X + 83} 70 ${E2_X + 102} 70 C ${E2_X + 121} 70 ${E2_X + 134} 80 ${E2_X + 136} 98 Z"/></clipPath>
      </defs>
      <path d="${S_PATH}" fill="${seenInk}"/>
      <g transform="translate(${E1_X}, 0)"><path d="${E_OUTER}" fill="${seenInk}" fill-rule="evenodd"/></g>
      <g transform="translate(${E2_X}, 0)"><path d="${E_OUTER}" fill="${seenInk}" fill-rule="evenodd"/></g>
      <g transform="translate(${N_X}, 0)"><path d="${N_PATH}" fill="${seenInk}"/></g>
      <g id="seenPupilL" clip-path="url(#sE1Clip)">
        <circle cx="${E1_EYE.cx}" cy="${E1_EYE.cy}" r="11.4" fill="${seenPupil}"/>
      </g>
      <g id="seenPupilR" clip-path="url(#sE2Clip)">
        <circle cx="${E2_EYE.cx}" cy="${E2_EYE.cy}" r="11.4" fill="${seenPupil}"/>
      </g>
      <rect id="seenLidL" x="${E1_X + 62}" y="68" width="78" height="32" fill="${seenInk}" clip-path="url(#sE1Clip)" style="transform-origin:center 70px;transform:scaleY(0)"/>
      <rect id="seenLidR" x="${E2_X + 62}" y="68" width="78" height="32" fill="${seenInk}" clip-path="url(#sE2Clip)" style="transform-origin:center 70px;transform:scaleY(0)"/>
    `;
    seenDom = {
      pL: document.querySelector('#seenPupilL circle'),
      pR: document.querySelector('#seenPupilR circle'),
      lL: document.getElementById('seenLidL'),
      lR: document.getElementById('seenLidR')
    };
  }

  let viDom = null;
  function getViPalette() {
    const t = THEME_TOKENS[app.theme];
    if (app.finish === 'obsidian') {
      const isGold = app.theme === 'dark-gold';
      return {
        primary: '#F3EFE8',
        accent: isGold ? '#C49A45' : '#E04355',
        midGlow: isGold ? '#E8C470' : '#FF7282',
        hotTip: isGold ? '#FFF8E6' : '#FFF2F4'
      };
    }
    if (app.finish === 'oxblood') {
      return {
        primary: '#FAF6F0',
        accent: '#FFD3C8',
        midGlow: '#FFE6DF',
        hotTip: '#FFFFFF'
      };
    }
    return {
      primary: t.viPrimary,
      accent: t.viAccent,
      midGlow: t.midGlow,
      hotTip: t.hotTip
    };
  }

  function renderViEmblem() {
    const t = getViPalette();
    const raw = VI_FINAL_SVG_TEMPLATE
      .replaceAll('__VI_PRIMARY__', t.primary)
      .replaceAll('__VI_ACCENT__', t.accent);

    const upper = [];
    const orb = [];
    let idx = 0;

    raw.replace(/<(line|circle|rect)\b([^>]*?)\/>/g, (full, tag, attrs) => {
      const id = `vi_e_${idx++}`;
      let cx = 320, cy = 320;
      if (tag === 'circle') { cx = getAttrNum(attrs, 'cx') ?? 320; cy = getAttrNum(attrs, 'cy') ?? 320; }
      else if (tag === 'line') { cx = ((getAttrNum(attrs, 'x1') ?? 320) + (getAttrNum(attrs, 'x2') ?? 320)) / 2; cy = ((getAttrNum(attrs, 'y1') ?? 320) + (getAttrNum(attrs, 'y2') ?? 320)) / 2; }
      else if (tag === 'rect') { cx = (getAttrNum(attrs, 'x') ?? 320) + (getAttrNum(attrs, 'width') ?? 0) / 2; cy = (getAttrNum(attrs, 'y') ?? 320) + (getAttrNum(attrs, 'height') ?? 0) / 2; }

      if (tag === 'rect' && attrs.includes('height="106"')) return '';
      if (cy < 450 && Math.abs(cx - 320) < 4) return '';

      const elStr = `<${tag} id="${id}"${attrs}/>`;
      if (cy >= 460) {
        orb.push({ id, dx: cx - 320, dy: cy - 508, normUp: clamp01((552 - cy) / 86), elStr });
      } else if (cx < 276) {
        upper.push({ id, role: 'left', norm: clamp01((cy - 125) / 320), elStr });
      } else if (cx > 364) {
        upper.push({ id, role: 'right', norm: clamp01((cy - 125) / 320), elStr });
      } else {
        upper.push({ id, role: 'spine', normUp: clamp01((444 - cy) / 314), elStr });
      }
      return '';
    });

    const vPoly = `<polyline points="254,311.5 320,444 386,311.5" fill="none" stroke="${t.primary}" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"/>`;
    const conduit = `
      <g>
        <defs>
          <clipPath id="viECClip"><rect id="viEClipR" x="312" y="406" width="16" height="0" rx="6"/></clipPath>
          <linearGradient id="viEGrad" x1="0" y1="1" x2="0" y2="0">
            <stop offset="0%" stop-color="${t.accent}" stop-opacity="0.92"/>
            <stop offset="65%" stop-color="${t.midGlow}" stop-opacity="0.98"/>
            <stop offset="100%" stop-color="${t.hotTip}" stop-opacity="1"/>
          </linearGradient>
        </defs>
        <rect x="313.5" y="132" width="13" height="274" rx="6.5" fill="${t.accent}" fill-opacity="0.18" stroke="${t.accent}" stroke-width="1.2" stroke-opacity="0.52"/>
        <rect id="viEFill" x="316.5" y="135" width="7" height="268" rx="3.5" fill="url(#viEGrad)" clip-path="url(#viECClip)"/>
        <rect id="viETip" x="317" y="400" width="6" height="16" rx="3" fill="${t.hotTip}" opacity="0"/>
        <circle id="viERingA" cx="320" cy="130" r="6" fill="none" stroke="${t.accent}" stroke-width="2.8" opacity="0"/>
        <circle id="viERingB" cx="320" cy="130" r="8" fill="none" stroke="${t.hotTip}" stroke-width="1.8" opacity="0"/>
        <circle id="viEFlash" cx="320" cy="132" r="9" fill="${t.hotTip}" opacity="0"/>
        ${[0,1,2,3,4,5].map(i => `<line id="viERay${i}" x1="320" y1="130" x2="320" y2="112" stroke="${i === 0 ? t.hotTip : t.accent}" stroke-width="2.4" stroke-linecap="round" opacity="0"/>`).join('')}
      </g>
    `;

    viSvg.innerHTML = `
      <g id="viERecoil" style="transform-origin:320px 340px;">
        <g>${vPoly}${upper.map(u => u.elStr).join('')}${conduit}</g>
        <g id="viEOrb" style="transform-origin:320px 508px;">${orb.map(o => o.elStr).join('')}</g>
      </g>
    `;

    viDom = {
      recoil: document.getElementById('viERecoil'),
      glowRgb: hexToRgbStr(t.accent),
      left: upper.filter(u => u.role === 'left').map(u => ({ el: document.getElementById(u.id), norm: u.norm })),
      right: upper.filter(u => u.role === 'right').map(u => ({ el: document.getElementById(u.id), norm: u.norm })),
      spine: upper.filter(u => u.role === 'spine').map(u => ({ el: document.getElementById(u.id), normUp: u.normUp })),
      orbGroup: document.getElementById('viEOrb'),
      orb: orb.map(o => ({ el: document.getElementById(o.id), dx: o.dx, dy: o.dy, normUp: o.normUp })),
      clipR: document.getElementById('viEClipR'),
      fill: document.getElementById('viEFill'),
      tip: document.getElementById('viETip'),
      ringA: document.getElementById('viERingA'),
      ringB: document.getElementById('viERingB'),
      flash: document.getElementById('viEFlash'),
      rays: [0,1,2,3,4,5].map(i => document.getElementById('viERay' + i))
    };
  }

  function updateViPlasma(p, idleDim) {
    if (!viDom) return;
    const d = viDom;
    const glowRgb = d.glowRgb;
    const baseOp = idleDim ? 0.42 : 1;

    for (const n of d.left) {
      const c = 0.06 + n.norm * 0.30;
      const w = idleDim ? 0 : viPulse(p, c - 0.12, c + 0.12);
      n.el.setAttribute('opacity', ((0.48 + w * 0.52) * baseOp).toFixed(3));
      const push = w * 3.8;
      n.el.style.transform = `translate(${push.toFixed(2)}px, ${(push * 1.9).toFixed(2)}px)`;
    }
    for (const n of d.right) {
      const c = 0.06 + n.norm * 0.30;
      const w = idleDim ? 0 : viPulse(p, c - 0.12, c + 0.12);
      n.el.setAttribute('opacity', ((0.48 + w * 0.52) * baseOp).toFixed(3));
      const push = w * 3.8;
      n.el.style.transform = `translate(${(-push).toFixed(2)}px, ${(push * 1.9).toFixed(2)}px)`;
    }

    let gatherX = 0, gatherY = 0, oy = 0, orbGlow = 0;
    if (!idleDim) {
      if (p >= 0.24 && p < 0.48) {
        const u = smoothStep((p - 0.24) / 0.24);
        gatherX = u * 0.20; gatherY = u * 0.12; oy = u * 4.5; orbGlow = u * 0.85;
      } else if (p >= 0.48 && p < 0.58) {
        const u = (p - 0.48) / 0.10;
        const snap = 1 - Math.pow(1 - u, 2.6);
        gatherX = 0.20 + snap * 0.04; gatherY = 0.12 - snap * 0.26; oy = 4.5 - snap * 12.0; orbGlow = 0.85 + Math.sin(u * Math.PI) * 0.15;
      } else if (p >= 0.58 && p < 0.84) {
        const u = smoothStep((p - 0.58) / 0.26);
        gatherX = 0.24 * (1 - u); gatherY = -0.14 * (1 - u); oy = -7.5 * (1 - u); orbGlow = (1 - u) * 0.85;
      }
    }
    d.orbGroup.style.transform = `translateY(${oy.toFixed(2)}px)`;

    // 脉冲波后坐反馈：S 弧器物本体纹丝不动，只在 VI 发射瞬间沿弧底向外扩散一道克制绯红细波纹
    const canopyMain = document.getElementById('canopyMainPath');
    if (viSlotBtn && viSlotBtn.style.transform) viSlotBtn.style.transform = '';
    if (canopyMain && (winEl.dataset.cradle === 'scurve' || winEl.dataset.cradle === 'progress')) {
      const isScr = winEl.dataset.scrolled === '1';
      const baseBelly = isScr ? 82 : 100;
      const staticFillD = isScr
        ? `M0,0 H400 V58 L296,58 C260,58 240,82 200,82 C160,82 140,58 104,58 L0,58 Z`
        : `M0,0 H400 V58 L308,58 C268,58 248,100 200,100 C152,100 132,58 92,58 L0,58 Z`;
      const staticRimD = isScr
        ? `M0,58 L104,58 C140,58 160,82 200,82 C240,82 260,58 296,58 L400,58`
        : `M0,58 L92,58 C132,58 152,100 200,100 C248,100 268,58 308,58 L400,58`;
      if (canopyMain.dataset.base !== String(baseBelly)) {
        canopyMain.dataset.base = String(baseBelly);
        canopyMain.setAttribute('d', staticFillD);
        const canopySpec = document.getElementById('canopySpecPath');
        if (canopySpec) canopySpec.setAttribute('d', staticFillD);
        const canopyRim = document.getElementById('canopyRimPath');
        if (canopyRim) canopyRim.setAttribute('d', staticRimD);
        const canopyProg = document.getElementById('canopyProgPath');
        if (canopyProg) canopyProg.setAttribute('d', `M138,61 C156,66 172,${baseBelly} 200,${baseBelly} C228,${baseBelly} 244,66 262,61`);
      }

      const airBlast = document.getElementById('canopyAirBlast');
      const airCore = document.getElementById('canopyAirCore');
      const rim = document.getElementById('canopyRimPath');
      if (!idleDim && app.state === 'chat' && (!personaPanel || personaPanel.hidden) && p >= 0.48 && p < 0.88) {
        const u = (p - 0.48) / 0.40;
        const ease = 1 - Math.pow(1 - u, 2.2);
        const drop = ease * 15;
        const spread = ease * 34;
        const fade = Math.pow(1 - u, 1.35);
        const xHalf = isScr ? 54 : 68;
        const yEdge = isScr ? 62 : 68;
        if (airBlast) {
          const xL = (200 - xHalf - spread).toFixed(1);
          const xR = (200 + xHalf + spread).toFixed(1);
          const yS = (yEdge + drop * 0.24).toFixed(1);
          const yB = (baseBelly + 8 + drop * 1.18).toFixed(1);
          airBlast.setAttribute('d', `M${xL},${yS} Q200,${yB} ${xR},${yS}`);
          airBlast.setAttribute('stroke-width', (16 + ease * 20).toFixed(1));
          airBlast.setAttribute('opacity', (fade * 0.44).toFixed(3));
        }
        if (airCore) {
          const coreDrop = ease * 10;
          const coreSpread = ease * 22;
          const cxL = (200 - xHalf * 0.72 - coreSpread).toFixed(1);
          const cxR = (200 + xHalf * 0.72 + coreSpread).toFixed(1);
          const cyS = (yEdge + 4 + coreDrop * 0.22).toFixed(1);
          const cyB = (baseBelly + 4 + coreDrop).toFixed(1);
          airCore.setAttribute('d', `M${cxL},${cyS} Q200,${cyB} ${cxR},${cyS}`);
          airCore.setAttribute('stroke-width', (9 + ease * 12).toFixed(1));
          airCore.setAttribute('opacity', (fade * 0.56).toFixed(3));
        }
        if (rim) {
          const rimA = 0.26 + fade * 0.34;
          rim.setAttribute('stroke', `rgba(255,228,232,${rimA.toFixed(3)})`);
        }
      } else {
        if (airBlast) airBlast.setAttribute('opacity', '0');
        if (airCore) airCore.setAttribute('opacity', '0');
        if (rim) rim.setAttribute('stroke', 'rgba(255,228,232,0.26)');
      }
    }
    for (const n of d.orb) {
      const arrowLead = oy < 0 ? oy * 0.10 * n.normUp : 0;
      n.el.style.transform = `translate(${(-n.dx * gatherX).toFixed(2)}px, ${(-n.dy * gatherY + arrowLead).toFixed(2)}px)`;
      n.el.setAttribute('opacity', (clamp01(0.52 + orbGlow * 0.48) * baseOp).toFixed(3));
    }
    for (const n of d.spine) {
      const c = 0.54 + n.normUp * 0.20;
      const w = idleDim ? 0 : viPulse(p, c - 0.10, c + 0.14);
      n.el.setAttribute('opacity', ((0.88 + w * 0.12) * baseOp).toFixed(3));
    }

    const maxH = 274;
    let fillRatio = 0, conduitGlow = 0, beamW = 7;
    if (!idleDim) {
      if (p >= 0.50 && p < 0.62) {
        const u = (p - 0.50) / 0.12;
        fillRatio = Math.pow(u, 1.55); conduitGlow = 0.45 + fillRatio * 0.55; beamW = 7 + u * 2.2;
      } else if (p >= 0.62 && p < 0.74) {
        const u = (p - 0.62) / 0.12;
        fillRatio = 1; conduitGlow = 1; beamW = 11.5 - smoothStep(u) * 4.5;
      } else if (p >= 0.74 && p < 0.94) {
        const u = smoothStep((p - 0.74) / 0.20);
        fillRatio = 1; conduitGlow = 1 - u; beamW = 7;
      }
    }
    const h = fillRatio * maxH;
    const topY = 406 - h;
    d.clipR.setAttribute('y', topY.toFixed(1));
    d.clipR.setAttribute('height', h.toFixed(1));
    d.fill.setAttribute('width', beamW.toFixed(2));
    d.fill.setAttribute('x', (320 - beamW / 2).toFixed(2));
    d.fill.setAttribute('opacity', clamp01(conduitGlow * 0.98 + (!idleDim && p >= 0.50 && p < 0.66 ? 0.2 : 0)).toFixed(3));
    d.fill.style.filter = conduitGlow > 0.08
      ? `drop-shadow(0 0 ${(p >= 0.62 && p < 0.74 ? 18 : conduitGlow * 10).toFixed(1)}px rgba(${glowRgb},${clamp01(conduitGlow * 0.85).toFixed(2)}))`
      : 'none';

    const showTip = !idleDim && p >= 0.51 && p < 0.72;
    const tipOp = showTip ? Math.sin(((p - 0.51) / 0.21) * Math.PI) : 0;
    d.tip.setAttribute('y', Math.max(134, topY - 4).toFixed(1));
    d.tip.setAttribute('opacity', (tipOp * 0.9).toFixed(3));

    d.ringA.setAttribute('opacity', '0');
    d.ringB.setAttribute('opacity', '0');
    d.flash.setAttribute('opacity', '0');
    d.rays.forEach(r => r.setAttribute('opacity', '0'));
    d.recoil.style.transform = 'none';

    if (!idleDim && p >= 0.61 && p < 0.88) {
      const u = (p - 0.61) / 0.27;
      const burst = 1 - Math.pow(1 - u, 3.0);
      const fade = 1 - Math.pow(u, 1.35);
      const rayModeA = app.theme === 'light' && app.finish === 'alabaster';
      const ringFront = 6 + burst * (rayModeA ? 44 : 52);
      d.ringA.setAttribute('r', ringFront.toFixed(1));
      d.ringA.setAttribute('stroke-width', ((rayModeA ? 2.6 : 2.8) * (1 - u) + 0.5).toFixed(2));
      d.ringA.setAttribute('opacity', (fade * 0.88).toFixed(3));
      d.ringB.setAttribute('r', (4 + burst * (rayModeA ? 30 : 32)).toFixed(1));
      d.ringB.setAttribute('opacity', (Math.max(0, 1 - u * 1.6) * 0.95).toFixed(3));
      const fU = Math.min(1, u / 0.35);
      d.flash.setAttribute('r', (12 * (1 - fU * 0.4)).toFixed(1));
      d.flash.setAttribute('opacity', (Math.max(0, 1 - fU) * 0.95).toFixed(3));

      const rayLeadsA = [12, 12, 12, 8, 8];
      const palette = getViPalette();
      d.rays.forEach((ray, i) => {
        if (rayModeA && i >= rayLeadsA.length) return; // previous reset keeps sixth ray hidden
        const rad = VI_RAY_ANGLES[i] * Math.PI / 180;
        const dist = rayModeA ? ringFront + 5 + burst * rayLeadsA[i] : 6 + burst * VI_RAY_SPEEDS[i];
        const len = rayModeA ? (i === 0 ? 24 : 14) * (1 - u * 0.62) : (14 + (i === 5 ? 8 : 0)) * (1 - u * 0.65);
        const x1 = 320 + Math.cos(rad) * dist;
        const y1 = 130 + Math.sin(rad) * dist;
        ray.setAttribute('x1', x1.toFixed(1));
        ray.setAttribute('y1', y1.toFixed(1));
        ray.setAttribute('x2', (x1 + Math.cos(rad) * len).toFixed(1));
        ray.setAttribute('y2', (y1 + Math.sin(rad) * len).toFixed(1));
        ray.setAttribute('stroke', rayModeA ? (i === 0 ? '#B5030F' : '#8C000A') : (i === 0 ? palette.hotTip : palette.accent));
        ray.setAttribute('stroke-width', (rayModeA ? (i === 0 ? 3.2 : 2.6) : 2.4).toFixed(1));
        ray.setAttribute('opacity', (fade * (rayModeA ? 0.95 : 0.92)).toFixed(3));
      });
      const kick = u < 0.28 ? Math.sin((u / 0.28) * Math.PI) : 0;
      d.recoil.style.transform = `translateY(${(-kick * 3.4).toFixed(2)}px) scale(${(1 + kick * 0.026).toFixed(4)})`;
    }
  }

  function triggerBlink() {
    if (app.isBlinking) return;
    app.isBlinking = true;
    app.blinkPhase = 0;
  }

  function triggerPulseBurst() {
    app.viPhase = 0.56;
    showToast('已触发 VI 等离子冲击波');
  }

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.dataset.on = '1';
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => { toastEl.dataset.on = '0'; }, 1800);
  }

  function applyTheme(name) {
    app.theme = name;
    document.body.dataset.theme = name;
    if (specPalette) specPalette.textContent = THEME_TOKENS[name].label;
    renderSeenMark();
    renderViEmblem();
    syncChips('#themeChips', 'data-theme', name);
  }

  function applyFinish(name) {
    app.finish = name;
    winEl.dataset.finish = name;
    renderViEmblem();
    syncChips('#finishChips', 'data-finish', name);
  }

  function applySlot(name) {
    app.slot = name;
    winEl.dataset.slot = name;
    syncChips('#slotChips', 'data-slot', name);
  }

  function applyState(name) {
    app.state = name;
    winEl.dataset.state = name;
    syncChips('#stateChips', 'data-state', name);
    if (name === 'thinking') {
      app.viLoopMs = 520;
      viMeta.hidden = false;
      viStatusLabel.textContent = '正在想…';
      ppLiveTag.textContent = 'SYNC 520ms';
      ppTempo.textContent = '周期 520ms';
      if (specClock) specClock.textContent = 'thinking · 520ms';
    } else if (name === 'connecting') {
      app.viLoopMs = 1314;
      viMeta.hidden = false;
      statusText.textContent = '正在重新连接 VI Host…';
      viStatusLabel.textContent = '重连中';
      ppLiveTag.textContent = 'RETRY';
      ppTempo.textContent = '周期 1314ms';
      if (specClock) specClock.textContent = 'connecting · 1314ms';
    } else if (name === 'offline') {
      app.viLoopMs = 0;
      viMeta.hidden = false;
      statusText.textContent = '当前离线';
      viStatusLabel.textContent = '离线';
      ppLiveTag.textContent = 'OFFLINE';
      ppTempo.textContent = '已静默';
      if (specClock) specClock.textContent = 'offline · paused';
    } else if (name === 'empty') {
      app.viLoopMs = 1314;
      viMeta.hidden = true;
      ppLiveTag.textContent = 'IDLE 1314';
      ppTempo.textContent = '周期 1314ms';
      if (specClock) specClock.textContent = 'idle · 1314ms';
    } else {
      app.viLoopMs = 1314;
      viMeta.hidden = true;
      ppLiveTag.textContent = 'LIVE 1314';
      ppTempo.textContent = '周期 1314ms';
      if (specClock) specClock.textContent = 'running · 1314ms';
    }
  }

  function syncChips(sel, attr, val) {
    document.querySelectorAll(`${sel} .chip`).forEach(btn => {
      btn.dataset.on = btn.getAttribute(attr) === val ? '1' : '0';
    });
  }

  function setPersonaOpen(open) {
    personaPanel.hidden = !open;
    viSlotBtn.setAttribute('aria-expanded', String(open));
  }

  function scrollToBottom() {
    talkEl.scrollTop = talkEl.scrollHeight;
    updateScrollState();
  }

  function updateScrollState() {
    const top = talkEl.scrollTop;
    const distBottom = talkEl.scrollHeight - top - talkEl.clientHeight;
    const isScrolled = showcaseWrap.dataset.scrolled === '1';
    // 迟滞阈值（滞回区间 12px ~ 52px）：叠加绝对定位叠层，彻底消除滚动边界抖动
    if (!isScrolled && top > 52) {
      showcaseWrap.dataset.scrolled = '1'; winEl.dataset.scrolled = '1';
    } else if (isScrolled && top < 12) {
      showcaseWrap.dataset.scrolled = '0'; winEl.dataset.scrolled = '0';
    }
    talkEl.dataset.top = top > 10 ? '1' : '0';
    jumpBtn.dataset.on = distBottom > 60 ? '1' : '0';
  }


  const RX_GLYPHS = {
    heart: {
      label: '喜欢',
      svg: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 20.4c-.3 0-.6-.1-.8-.3C6.8 16.5 3.6 13.6 3.6 9.5 3.6 6.8 5.7 4.7 8.3 4.7c1.6 0 3 .8 3.7 2 .8-1.2 2.1-2 3.7-2 2.6 0 4.7 2.1 4.7 4.8 0 4.1-3.2 7-7.6 10.6-.2.2-.5.3-.8.3Z"/></svg>'
    },
    thumb: {
      label: '赞',
      svg: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7.2 10.5H4.5A1.5 1.5 0 0 0 3 12v6.5A1.5 1.5 0 0 0 4.5 20h2.7a.8.8 0 0 0 .8-.8v-7.9a.8.8 0 0 0-.8-.8Zm12.4-.2h-4.9l.7-3.4c.15-.7-.08-1.45-.6-1.95l-.95-.95-4.3 4.65a1.5 1.5 0 0 0-.4 1.02V18.4c0 .88.72 1.6 1.6 1.6h6.4c.78 0 1.46-.5 1.72-1.24l1.82-5.2c.44-1.26-.49-2.58-1.82-2.58-.23 0-.23-.68-.17-.68Z"/></svg>'
    },
    spark: {
      label: '惊艳',
      svg: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.8 14 10 21.2 12 14 14 12 21.2 10 14 2.8 12 10 10 12 2.8Z"/></svg>'
    },
    smile: {
      label: '笑了',
      svg: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M12 2.8a9.2 9.2 0 1 0 0 18.4 9.2 9.2 0 0 0 0-18.4ZM9 10.3a1.3 1.3 0 1 1-2.6 0 1.3 1.3 0 0 1 2.6 0Zm8.6 0a1.3 1.3 0 1 1-2.6 0 1.3 1.3 0 0 1 2.6 0Zm-9.9 3.6a1 1 0 0 1 1.4.2 3.8 3.8 0 0 0 5.8 0 1 1 0 1 1 1.55 1.26 5.8 5.8 0 0 1-8.9 0 1 1 0 0 1 .15-1.46Z"/></svg>'
    },
    think: {
      label: '想想',
      svg: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 3.2c-3.1 0-5.4 1.9-5.4 4.7a1.25 1.25 0 1 0 2.5 0c0-1.4 1.2-2.3 2.9-2.3s2.8.85 2.8 2.1c0 1.1-.6 1.7-2 2.6-1.5.95-2.1 2-2.1 3.7v.35a1.25 1.25 0 1 0 2.5 0V14c0-.85.3-1.35 1.3-2 1.75-1.1 2.85-2.35 2.85-4.3 0-2.75-2.35-4.5-5.35-4.5ZM12 17.6a1.55 1.55 0 1 0 0 3.1 1.55 1.55 0 0 0 0-3.1Z"/></svg>'
    },
    flame: {
      label: '燃',
      svg: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12.7 2.8c.45 2.8-1.1 4.6-2.2 5.9-1.2 1.4-2.1 2.4-2.1 4.6a3.9 3.9 0 0 0 7.8 0c0-2.5-1.6-4.4-2.6-5.5 2.8.8 5.2 3.5 5.2 6.9a6.8 6.8 0 1 1-13.6 0c0-3.5 2.1-5.8 3.9-7.9 1.2-1.4 2.4-2.7 3.6-4Z"/></svg>'
    }
  };

  // Render full picker bar & unified context-menu reaction row from custom flat SVG glyphs
  const rxOptionsHtml = Object.entries(RX_GLYPHS).map(([key, g]) =>
    `<button type="button" class="rx-opt" data-emoji="${key}" title="${g.label}" aria-label="${g.label}">${g.svg}</button>`
  ).join('');
  rxPicker.innerHTML = rxOptionsHtml;
  const ctxRxRow = document.getElementById('ctxRxRow');
  if (ctxRxRow) ctxRxRow.innerHTML = rxOptionsHtml;
  let activeCtxGrp = null;
  function closeCtxMenu() {
    ctxMenu.hidden = true;
    activeCtxGrp = null;
    delete document.body.dataset.ctxOpen;
  }

  function enhanceGroupReactions(grp) {
    if (!grp || grp.querySelector('.rx-strip')) return;
    const strip = document.createElement('div');
    strip.className = 'rx-strip';

    const ts = grp.querySelector(':scope > .ts');
    if (ts) {
      grp.insertBefore(strip, ts);
    } else {
      grp.appendChild(strip);
    }

    // Discord 式行尾右上悬停快捷反应条
    const bar = document.createElement('div');
    bar.className = 'hover-bar';
    bar.setAttribute('aria-label', '快速反应');
    ['heart', 'thumb', 'spark'].forEach(key => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'hb-btn';
      b.dataset.quick = key;
      b.title = RX_GLYPHS[key].label;
      b.setAttribute('aria-label', RX_GLYPHS[key].label);
      b.innerHTML = RX_GLYPHS[key].svg;
      bar.appendChild(b);
    });
    const sep = document.createElement('span');
    sep.className = 'hb-sep';
    bar.appendChild(sep);

    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'hb-btn rx-add';
    moreBtn.title = '更多反应';
    moreBtn.setAttribute('aria-label', '更多反应');
    moreBtn.setAttribute('aria-expanded', 'false');
    moreBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5.5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="18.5" cy="12" r="2"/></svg>';
    bar.appendChild(moreBtn);
    grp.appendChild(bar);
  }

  function openRxPicker(grp, x, y) {
    if (activeRxGrp) {
      activeRxGrp.dataset.rxOpen = '0';
      const prevBtn = activeRxGrp.querySelector('.rx-add');
      if (prevBtn) prevBtn.setAttribute('aria-expanded', 'false');
    }
    activeRxGrp = grp;
    grp.dataset.rxOpen = '1';
    const btn = grp.querySelector('.rx-add');
    if (btn) btn.setAttribute('aria-expanded', 'true');
    rxPicker.hidden = false;
    const pw = 204;
    rxPicker.style.left = Math.max(10, Math.min(window.innerWidth - pw - 10, x - pw / 2)) + 'px';
    rxPicker.style.top = Math.max(10, Math.min(window.innerHeight - 48, y - 46)) + 'px';
  }

  function closeRxPicker() {
    rxPicker.hidden = true;
    if (activeRxGrp) {
      activeRxGrp.dataset.rxOpen = '0';
      const btn = activeRxGrp.querySelector('.rx-add');
      if (btn) btn.setAttribute('aria-expanded', 'false');
      activeRxGrp = null;
    }
  }

  // Enhance existing messages + seed one subtle flat vector heart on first VI message
  function parseHmMinutes(tsText) {
    const m = (tsText || '').match(/(\d{1,2}):(\d{2})/);
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  }
  function applyTimestampGrouping() {
    let lastShownMin = null;
    talkEl.querySelectorAll('.grp').forEach((grp, idx) => {
      const ts = grp.querySelector(':scope > .ts');
      if (!ts) return;
      const curMin = parseHmMinutes(ts.textContent);
      if (idx === 0 || curMin === null || lastShownMin === null || Math.abs(curMin - lastShownMin) >= 5) {
        grp.dataset.tsQuiet = '0';
        if (curMin !== null) lastShownMin = curMin;
      } else {
        grp.dataset.tsQuiet = '1';
      }
    });
  }
  let lightboxReturnFocus = null;
  function openLightbox(srcUrl, capText, returnFocus) {
    lightboxReturnFocus = returnFocus || null;
    lightboxImg.src = srcUrl;
    lightboxCap.textContent = capText || '';
    lightbox.hidden = false;
  }
  function closeLightbox(restoreFocus = true) {
    const target = lightboxReturnFocus;
    lightboxReturnFocus = null;
    lightbox.hidden = true;
    lightboxImg.src = '';
    if (restoreFocus && target?.isConnected) target.focus({preventScroll:true});
  }

  document.addEventListener('pointermove', e => {
    if (sourceReduce.matches) return;
    const rect = seenSvg.getBoundingClientRect();
    if (!rect.width) return;
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    const dx = Math.max(-1, Math.min(1, (e.clientX - cx) / 260));
    const dy = Math.max(-1, Math.min(1, (e.clientY - cy) / 240));
    app.targetLX = dx * 10;
    app.targetRX = dx * 10;
    app.targetLY = dy * 5.2;
    app.targetRY = dy * 5.2;
    app.pointerActiveAt = performance.now();
  }, { passive: true, signal: sourceAbort.signal });

  // ── 单时钟主循环：驱动 seen 眼神/眨眼 + VI 等离子心跳 ──
  function tick(ts) {
    if (!winEl.isConnected || sourceAbort.signal.aborted || sourceReduce.matches) return;
    const dt = Math.min(64, Math.max(0, ts - app.lastTs));
    app.lastTs = ts;

    // 1. seen 眼神：3.2s 无指针动作时温和看向下方 VI 形象位
    if (ts - app.pointerActiveAt > 3200) {
      app.targetLX = 2.4;
      app.targetRX = 2.4;
      app.targetLY = 3.8;
      app.targetRY = 3.8;
    }
    const ease = 0.14;
    app.leftX += (app.targetLX - app.leftX) * ease;
    app.rightX += (app.targetRX - app.rightX) * ease;
    app.leftY += (app.targetLY - app.leftY) * ease;
    app.rightY += (app.targetRY - app.rightY) * ease;

    if (app.isBlinking) {
      app.blinkPhase += dt / 190;
      if (app.blinkPhase >= 1) {
        app.isBlinking = false;
        app.blinkScale = 0;
      } else {
        app.blinkScale = Math.sin(app.blinkPhase * Math.PI);
      }
    }

    if (seenDom && seenDom.pL && seenDom.pR) {
      seenDom.pL.setAttribute('cx', (E1_EYE.cx + app.leftX).toFixed(2));
      seenDom.pL.setAttribute('cy', (E1_EYE.cy + app.leftY).toFixed(2));
      seenDom.pR.setAttribute('cx', (E2_EYE.cx + app.rightX).toFixed(2));
      seenDom.pR.setAttribute('cy', (E2_EYE.cy + app.rightY).toFixed(2));
      seenDom.lL.style.transform = `scaleY(${app.blinkScale.toFixed(3)})`;
      seenDom.lR.style.transform = `scaleY(${app.blinkScale.toFixed(3)})`;
    }

    // 2. VI 等离子单时钟
    if (app.state === 'offline' || app.viLoopMs <= 0) {
      updateViPlasma(0, true);
    } else {
      app.viPhase = (app.viPhase + dt / app.viLoopMs) % 1;
      updateViPlasma(app.viPhase, false);
    }

    sourceFrame = requestAnimationFrame(tick);
  }

  // 自动自然眨眼
  function scheduleBlink() {
    sourceBlinkTimer = setTimeout(() => {
      if (sourceAbort.signal.aborted || sourceReduce.matches) return;
      triggerBlink();
      scheduleBlink();
    }, 3800 + Math.random() * 2800);
  }

  // 初始化
