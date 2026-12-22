// ============================================================
// 原生 Zero-Build WebGL2 Liquid Glass Popup 引擎（js/glass-popup.js）
// 忠實移植自 bilalgursen/liquid-glass（MIT）glass-popup.tsx / glass-menu.tsx / glass-dropdown-menu.tsx：
//   1. opening === 'stretch'（GlassDropdownMenu / 詳情「⋯」選單）：
//      從觸發圓鈕長出液態頸部（WebGL2 smooth-union blob）→ 拉細斷裂（detachAt = 0.1）→
//      雙向回彈反衝（recoil）→ --glass-i 項目階梯浮現；關閉時完全逆播放錄製軌跡並搶先於 70ms 淡出內容。
//   2. opening === 'grow'（GlassMenu / 一週營業時間展開卡）：
//      由觸發膠囊自身輪廓以非對稱領先指數（lead: 1.6, follow: 1.4）與圓角門檻（round: 0.34）
//      流暢澆灌成完整卡片，內容原位隨玻璃展開去模糊顯現，關閉依同路徑原路收回。
//   3. 零全域重排快照（僅擷取詳情頁容器、嚴格跳過地圖底圖）並支援無障礙實色／無 WebGL2 平滑降級。
// ============================================================

import {
  getGlassEngine,
  stepSpring,
  GOOEY,
  MENU,
  QUICK,
  clamp,
  lerp,
  smooth,
  mixRgb,
  rgbCss,
  surfaceColorOf
} from './vendor-glass-engine.js';
import { drawDom } from './vendor-dom-snapshot.js';
import { prefersReducedMotion, setMotionBusy, shouldSkipFrame60Hz } from './physics.js';

const CARD = {
  tint: 0.54,
  darkTint: 0.56,
  dark: [0.04, 0.08, 0.16],
  blur: 10.25,
  frostMix: 0.89,
  frostEdge: 1.15,
  saturation: 1.5,
  bendCurve: 12,
  bendDepth: 0.7
};

const LINE = {
  alpha: 0.24,
  darkAlpha: 0.64,
  width: 1.25
};

const DESIGN_HEIGHT = 120;
const PAD = 28;
const PAD_BOTTOM = 44;
const LIST_OUT = 0.07;
const ATTACH = { omega: 28, zeta: 1 };
const LET_GO = { omega: 16, zeta: 1 };
const NEAR_EDGE = 0.3;
const SOFT_MIN = 2;

// 速度倍數：對齊 QUICK.stretch (2.12x / 1.12x) 並微調行動端手指節奏，確保頸部斷裂與反衝肉眼清晰流暢
const STRETCH_PACE = { open: 1.45, close: 1.08 };
const HEADER_STRETCH_PACE = { open: 1.58, close: 1.48 };
const HEADER_ITEMS = { gap: 0.032, fade: 0.14 };

const popupStates = new WeakMap();
const activePopups = new Set();
const allPopups = new Set();
let popupRafId = 0;
let popupLastTs = 0;
let solidMode = false;
let themeObsAttached = false;

function readThemeSurface(originEl, drawerEl) {
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  const isMem = document.body.classList.contains('is-memory-mode');
  if (isDark && isMem) return [28 / 255, 20 / 255, 13 / 255];
  if (isDark) return [12 / 255, 19 / 255, 34 / 255];
  if (isMem) return [250 / 255, 243 / 255, 232 / 255];
  return [238 / 255, 243 / 255, 250 / 255];
}

function getThemeBackdropCss() {
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  const isMem = document.body.classList.contains('is-memory-mode');
  if (isDark && isMem) return '#1c140d';
  if (isDark) return '#0c1322';
  if (isMem) return '#faf3e8';
  return '#eef3fa';
}

function ensureThemeObserver() {
  if (themeObsAttached || typeof MutationObserver !== 'function') return;
  themeObsAttached = true;
  const markAllStale = () => {
    activePopups.forEach((drawerEl) => {
      const st = popupStates.get(drawerEl);
      if (!st) return;
      st.colorsDirty = true;
      if (st.page) st.page.stale = true;
      if (st.view) st.view.dirty = true;
    });
    const engine = getGlassEngine();
    if (engine) engine.wake();
  };
  const mo = new MutationObserver(markAllStale);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  if (document.body) {
    mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  }
}

function ensurePopupCanvas(st) {
  if (st.canvas && st.canvas.isConnected) return st.canvas;
  const canvas = document.createElement('canvas');
  const isHeaderMode = st.mode === 'header-popover';
  canvas.className = isHeaderMode ? 'rb-header-popup-canvas' : 'rb-detail-popup-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.left = '0px';
  canvas.style.top = '0px';
  canvas.style.width = '0px';
  canvas.style.height = '0px';
  if (isHeaderMode) {
    const portal = st.drawerEl.parentElement || document.getElementById('headerPopoverPortal');
    if (portal) portal.insertBefore(canvas, portal.firstChild);
  } else if (st.stageEl) {
    st.stageEl.insertBefore(canvas, st.stageEl.firstChild);
  }
  st.canvas = canvas;
  st.ctx = canvas.getContext('2d');
  return canvas;
}

function ensureHeaderGlassEl(st) {
  if (st.headerGlassEl && st.headerGlassEl.isConnected) return st.headerGlassEl;
  const el = document.createElement('div');
  el.className = 'rb-header-popup-glass';
  el.setAttribute('aria-hidden', 'true');
  el.style.display = 'none';
  const portal = st.drawerEl.parentElement || document.getElementById('headerPopoverPortal');
  if (portal) portal.insertBefore(el, st.drawerEl);
  st.headerGlassEl = el;
  return el;
}

function syncHeaderGlassBackdrop(st, filterValue) {
  const el = st.headerGlassEl;
  if (!el) return;
  if (!solidMode && filterValue) {
    el.style.backdropFilter = filterValue;
    el.style.setProperty('-webkit-backdrop-filter', filterValue);
  } else {
    el.style.removeProperty('backdrop-filter');
    el.style.removeProperty('-webkit-backdrop-filter');
  }
}

function hideHeaderGlassEl(st) {
  const el = st.headerGlassEl;
  if (!el) return;
  el.style.display = 'none';
  el.style.transform = '';
  el.style.opacity = '';
  el.style.zIndex = '';
  el.style.removeProperty('backdrop-filter');
  el.style.removeProperty('-webkit-backdrop-filter');
}

function ensurePageBuffer(st) {
  if (!st.page) {
    st.page = {
      canvas: document.createElement('canvas'),
      ctx: null,
      key: '',
      fill: '',
      stale: true,
      at: 0
    };
  }
  return st.page;
}

function syncInlineScrollOffset(st) {
  if (!st || st.mode === 'header-popover' || !st.measuredScrollEl) return;
  const curScroll = st.measuredScrollEl.scrollTop || 0;
  const dy = curScroll - (st.measuredScrollTop || 0);
  if (Math.abs(dy) < 0.25) return;
  st.baseTop = st.rawBaseTop - dy;
  st.c.top = st.baseTop + st.openMarginTop * clamp(st.open.x, 0, 1);
  st.a.top = st.rawATop - dy;
}

function measurePopupPair(st) {
  const { drawerEl, stageEl, originEl, swayEl, openMarginTop, mode } = st;
  if (mode === 'header-popover') {
    // The header panel only translates here. Keep the fractional border box
    // so the animated shell and settled panel share exactly the same edges.
    const rect = drawerEl.getBoundingClientRect();
    const cW = Math.max(rect.width, 1);
    const cH = Math.max(rect.height, 1);
    const parsedTop = parseFloat(drawerEl.style.top || '');
    const cTop = Number.isFinite(parsedTop) ? parsedTop : rect.top;
    st.baseTop = cTop;
    st.rawBaseTop = cTop;
    st.c = { left: rect.left, top: cTop, width: cW, height: cH };
  } else {
    const dRect = drawerEl.getBoundingClientRect();
    const sRect = stageEl.getBoundingClientRect();
    const curMt = parseFloat(drawerEl.style.marginTop || '0') || 0;
    const baseTop = dRect.top - curMt;
    const cW = Math.max(stageEl.offsetWidth || sRect.width || 180, 1);
    const cH = Math.max(stageEl.offsetHeight || sRect.height || 80, 1);
    st.baseTop = baseTop;
    st.rawBaseTop = baseTop;
    st.measuredScrollEl = drawerEl.closest('#mobileSheetScrollBody, #previewSection');
    st.measuredScrollTop = st.measuredScrollEl ? (st.measuredScrollEl.scrollTop || 0) : 0;
    st.c = {
      left: sRect.left,
      top: baseTop + openMarginTop * clamp(st.open.x, 0, 1),
      width: cW,
      height: cH
    };
  }

  const measureBtn = originEl && originEl.isConnected ? originEl : (swayEl && swayEl.isConnected ? swayEl : null);
  if (measureBtn) {
    const r = measureBtn.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      const oW = measureBtn.offsetWidth || r.width;
      const oH = measureBtn.offsetHeight || r.height;
      const oCx = r.left + r.width / 2;
      const swayOffsetY = (measureBtn === (swayEl || originEl) && st.lastSwayY) ? st.lastSwayY : 0;
      const oCy = (r.top + r.height / 2) - swayOffsetY;
      const headerBottom = mode === 'header-popover' ? (st.baseTop - 12) : null;
      const aTop = headerBottom !== null ? Math.max(oCy - oH / 2, headerBottom - oH) : (oCy - oH / 2);
      st.a = {
        left: oCx - oW / 2,
        top: aTop,
        width: oW,
        height: oH
      };
      st.rawATop = aTop;
      return;
    }
  }
  const fallbackATop = st.baseTop - 38;
  st.a = {
    left: st.c.left + st.c.width - 30,
    top: fallbackATop,
    width: 30,
    height: 30
  };
  st.rawATop = fallbackATop;
}

function readPopupColors(st, engine) {
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  const isMem = document.body.classList.contains('is-memory-mode');
  const isHeaderMode = st.mode === 'header-popover';
  let surface = readThemeSurface(st.originEl, st.drawerEl);
  if (!isHeaderMode && engine && typeof engine.resolveColor === 'function' && st.stageEl?.parentElement) {
    const resolved = engine.resolveColor(surfaceColorOf(st.stageEl.parentElement));
    if (resolved && resolved[3] > 0.5) {
      surface = [resolved[0], resolved[1], resolved[2]];
    }
  }
  const lightTone = !isDark && (0.2126 * surface[0] + 0.7152 * surface[1] + 0.0722 * surface[2] > 0.35);
  st.lightTone = lightTone;
  st.surface = surface;
  if (isHeaderMode) {
    if (lightTone) {
      st.tint = [245 / 255, 248 / 255, 253 / 255];
      st.cardTint = isMem ? [252 / 255, 246 / 255, 236 / 255] : [244 / 255, 248 / 255, 254 / 255];
      st.cover = 0.36;
      st.cardCover = 0.42;
    } else {
      st.tint = isMem ? [42 / 255, 30 / 255, 20 / 255] : [20 / 255, 32 / 255, 56 / 255];
      st.cardTint = isMem ? [36 / 255, 25 / 255, 16 / 255] : [14 / 255, 22 / 255, 38 / 255];
      st.cover = 0.28;
      st.cardCover = 0.34;
    }
  } else if (lightTone) {
    st.tint = [1, 1, 1];
    st.cardTint = isMem ? [1, 250 / 255, 240 / 255] : [1, 1, 1];
    st.cover = CARD.tint;
    st.cardCover = CARD.tint;
  } else {
    st.tint = isMem ? [42 / 255, 30 / 255, 20 / 255] : [20 / 255, 30 / 255, 52 / 255];
    st.cardTint = isMem ? [36 / 255, 26 / 255, 17 / 255] : CARD.dark;
    st.cover = CARD.darkTint;
    st.cardCover = CARD.darkTint;
  }
  st.colorsDirty = false;
}

function surfaceGlassOf(st) {
  const isHeaderMode = st.mode === 'header-popover';
  return {
    frost: st.cardCover,
    blur: isHeaderMode ? 2.2 : CARD.blur,
    bendCurve: isHeaderMode ? 1.55 : CARD.bendCurve,
    bendDepth: isHeaderMode ? 1.45 : CARD.bendDepth,
    borderAlpha: isHeaderMode ? (st.lightTone ? 0.28 : 0.72) : (st.lightTone ? LINE.alpha : LINE.darkAlpha),
    borderWidth: isHeaderMode ? 1.35 : LINE.width,
    color: st.cardTint,
    saturation: isHeaderMode ? 1.42 : CARD.saturation,
    borderShade: st.lightTone ? 0 : 1
  };
}

function computeStretchShape(st) {
  const { a, c, openMarginTop } = st;
  const stageTopNow = st.baseTop + openMarginTop * clamp(st.open.x, 0, 1);
  const stageBox = { left: c.left, top: stageTopNow, right: c.left + c.width, bottom: stageTopNow + c.height, width: c.width, height: c.height };

  const b = clamp(st.bridge.x, 0, 1.1);
  const y = clamp(st.open.x, -0.04, 1.08);
  const t = clamp(y);
  const rc = Math.round(st.recoil.x * 128) / 128;
  const hold = b * smooth(0, 0.6, t);

  const aCx = a.left + a.width / 2;
  const aCy = a.top + a.height / 2;
  const body = {
    cx: aCx,
    cy: aCy + GOOEY.triggerSag * hold - GOOEY.triggerJolt * rc,
    hx: Math.max(a.width / 2 - 1.5 * hold + 3.2 * rc, 1),
    hy: Math.max(a.height / 2 + hold - 2 * rc, 1)
  };

  const isHeaderMode = st.mode === 'header-popover';
  const edge = a.top + a.height;
  const panelNear = stageBox.top;
  const panelFar = stageBox.bottom;
  const neckPullEff = isHeaderMode ? 9 : GOOEY.neckPull;
  const jolt = GOOEY.panelJolt * rc * smooth(0, 0.35, t);
  const near = lerp(isHeaderMode ? edge - 2 : edge - 6, panelNear - neckPullEff * b, smooth(0, NEAR_EDGE, t)) + jolt;
  const far = lerp(edge - 1, panelFar, y) + jolt * 0.5;
  // The header trigger still recoils. Its detached shell reaches the real
  // panel width on the original position spring, independently of that recoil.
  const widthRecoil = isHeaderMode ? 1 : (1 - 0.012 * rc);
  const hx = Math.max(lerp(a.width * 0.3, stageBox.width / 2, y) * widthRecoil, 1);
  const hy = Math.max(Math.abs(far - near) / 2, 0.5);
  const cxT = isHeaderMode ? smooth(0, 0.68, t) : t;
  const cx = lerp(body.cx, stageBox.left + stageBox.width / 2, cxT);
  const cy = (near + far) / 2;
  const r = Math.min(lerp(st.baseRadius, st.baseRadius * 1.8, b), hx, hy);

  const small = 1 - smooth(2, 2.4, a.width / Math.max(a.height, 1));
  const k = Math.max(lerp(GOOEY.neckSoftness, GOOEY.smallNeckSoftness, small) * b * smooth(0, 90, far - edge), 0.05);
  const joined = k > 2 * Math.max(near - (body.cy + body.hy), 0);

  const blob = {
    x: cx - body.cx,
    y: cy - body.cy,
    hx,
    hy,
    r,
    k,
    neck: {
      x: 0,
      w: Math.max(a.width * lerp(0.2, 0.6, clamp(b)), small * a.height * lerp(GOOEY.smallNeck, GOOEY.smallNeckWide, clamp(b)))
    },
    fade: {
      amount: clamp(GOOEY.smallEdgeFade) * small,
      reach: GOOEY.smallEdgeReach
    },
    material: surfaceGlassOf(st)
  };

  const card = (1 - smooth(0, 0.35, clamp(b))) * smooth(0.35, 0.8, t);
  const parted = card > 0 && !joined;
  const rideY = 0.75 * GOOEY.panelJolt * rc * smooth(0, 0.35, t);

  return {
    a: { left: a.left, top: a.top, right: a.left + a.width, bottom: a.top + a.height, width: a.width, height: a.height },
    c: stageBox,
    body,
    blob,
    panel: { cx, cy, hx, hy, r },
    joined,
    parted,
    card,
    t,
    far,
    near,
    hold,
    rc,
    rideY
  };
}

function computeGrowShape(st) {
  const { a, c, openMarginTop } = st;
  const p = st.open.x;
  const t = clamp(p);
  const stageTopNow = st.baseTop + openMarginTop * t;
  const stageBox = { left: c.left, top: stageTopNow, right: c.left + c.width, bottom: stageTopNow + c.height, width: c.width, height: c.height };

  const aCx = a.left + a.width / 2;
  const aCy = a.top + a.height / 2;
  const cCx = stageBox.left + stageBox.width / 2;
  const cCy = stageBox.top + stageBox.height / 2;

  const ease = (leads) => {
    if (p >= 1) return p;
    const clamped = Math.max(p, 0);
    return leads
      ? 1 - Math.pow(1 - clamped, MENU.lead)
      : Math.pow(clamped, MENU.follow);
  };
  const apartY = stageBox.top >= a.top + a.height - 0.5 || stageBox.bottom <= a.top + 0.5;
  const apartX = stageBox.left >= a.left + a.width - 0.5 || stageBox.right <= a.left + 0.5;
  const offX = Math.abs(cCx - aCx) / Math.max(stageBox.width, 1);
  const offY = Math.abs(cCy - aCy) / Math.max(stageBox.height, 1);
  const alongY = apartY === apartX ? offY >= offX : apartY;

  const px = ease(!alongY);
  const py = ease(alongY);
  const hx = Math.max(lerp(a.width / 2, stageBox.width / 2, px), 0.5);
  const hy = Math.max(lerp(a.height / 2, stageBox.height / 2, py), 0.5);
  const cx = lerp(aCx, cCx, px);
  const cy = lerp(aCy, cCy, py);

  const half = Math.min(hx, hy);
  const own = lerp(Math.min(a.width / 2, a.height / 2), Math.min(st.baseRadius, half), t);
  const round = Math.min(half, Math.max(own, 2 * MENU.round * half));
  const r = Math.min(half, lerp(own, round, 1 - smooth(MENU.roundFrom, Math.max(MENU.roundUntil, MENU.roundFrom + 0.01), t)));
  const card = smooth(MENU.frostFrom, Math.max(MENU.frostTo, MENU.frostFrom + 0.01), t);

  return {
    a: { left: a.left, top: a.top, right: a.left + a.width, bottom: a.top + a.height, width: a.width, height: a.height },
    c: stageBox,
    body: { cx, cy, hx, hy },
    panel: { cx, cy, hx, hy, r },
    card,
    t,
    far: cy + hy,
    near: cy - hy
  };
}

function buildLensDescriptor(st, engine, refresh) {
  const isHeaderMode = st.mode === 'header-popover';
  const isOpenState = isHeaderMode
    ? st.drawerEl.dataset.lgSelectState === 'open'
    : st.drawerEl.dataset.lgMenuState === 'open';
  if (!st.active && !isOpenState) return null;
  if (solidMode || !engine) return null;
  if (refresh || st.colorsDirty) readPopupColors(st, engine);

  const s = st.shape;
  if (!s) return null;
  if (s.t < 0.004 && st.goal === 0) return null;

  const { a, c } = s;
  const L = Math.floor(Math.min(a.left, c.left, s.panel.cx - s.panel.hx) - PAD);
  const T = Math.floor(Math.min(a.top, c.top, s.panel.cy - s.panel.hy) - PAD);
  const R = Math.ceil(Math.max(a.right, c.right, s.panel.cx + s.panel.hx) + PAD);
  const B = Math.ceil(Math.max(a.bottom, c.bottom, s.panel.cy + s.panel.hy) + PAD_BOTTOM);
  const box = { L, T, W: Math.max(4, R - L), H: Math.max(4, B - T) };

  const page = ensurePageBuffer(st);
  const paintRefraction = (back) => {
    const fill = getThemeBackdropCss();
    const recoloured = fill !== page.fill;
    page.fill = fill;
    back.fillStyle = fill;
    back.fillRect(0, 0, box.W, box.H);

    if (isHeaderMode) {
      // 頂部懸浮氣泡禁止離屏複製地圖 DOM：改以主題色斜向光學色階作為折射光場，讓 WebGL2 邊緣折射與亮環飽滿立體
      const grad = back.createLinearGradient(0, 0, box.W, box.H);
      if (st.lightTone) {
        grad.addColorStop(0, '#ffffff');
        grad.addColorStop(0.32, '#e4edfb');
        grad.addColorStop(0.68, '#d4e1f6');
        grad.addColorStop(1, '#f4f8ff');
      } else {
        grad.addColorStop(0, '#3a6b8c');
        grad.addColorStop(0.35, '#11223b');
        grad.addColorStop(0.72, '#0b162a');
        grad.addColorStop(1, '#254d6c');
      }
      back.fillStyle = grad;
      back.fillRect(0, 0, box.W, box.H);
      return recoloured || refresh;
    }

    const target = back.canvas;
    const key = `${target.width}:${target.height}:${box.L}:${box.T}:${st.snapEpoch}`;
    const again = page.stale || key !== page.key;
    if (!page.ctx) page.ctx = page.canvas.getContext('2d');

    if (page.ctx && again) {
      page.stale = false;
      page.key = key;
      if (page.canvas.width !== target.width || page.canvas.height !== target.height) {
        page.canvas.width = target.width;
        page.canvas.height = target.height;
      }
      page.ctx.setTransform(1, 0, 0, 1, 0, 0);
      page.ctx.fillStyle = fill;
      page.ctx.fillRect(0, 0, target.width, target.height);
      page.ctx.setTransform(back.getTransform());

      const snapRoot = document.getElementById('mobilePaneDetail')
        || document.getElementById('previewDetailAnimBody')
        || document.getElementById('previewSection');
      if (snapRoot) {
        const region = { left: box.L, top: box.T, right: box.L + box.W, bottom: box.T + box.H };
        drawDom(page.ctx, snapRoot, {
          origin: { left: box.L, top: box.T },
          region,
          skip: (el) => (
            el === st.drawerEl
            || el === st.stageEl
            || el === st.originEl
            || el === st.canvas
            || el.id === 'interactiveMap'
            || el.hasAttribute('data-glass-skip')
          ),
          onStale: () => {
            page.stale = true;
            if (st.view) st.view.repaint = true;
            engine.wake();
          }
        });
      }
    }
    back.save();
    back.setTransform(1, 0, 0, 1, 0, 0);
    back.drawImage(page.canvas, 0, 0);
    back.restore();
    return again || recoloured;
  };

  const unit = (a.height) / DESIGN_HEIGHT;
  if (st.opening === 'stretch') {
    const useBlob = !s.parted && s.blob;
    const card = s.parted ? 1 : 0;
    const baseLens = {
      width: box.W,
      height: box.H,
      unit: useBlob ? unit : Math.max(0.28, (s.panel.hx * 2) / 360),
      cx: useBlob ? (s.body.cx - box.L) : (s.panel.cx - box.L),
      cy: useBlob ? (s.body.cy - box.T) : (s.panel.cy - box.T),
      hx: useBlob ? s.body.hx : s.panel.hx,
      hy: useBlob ? s.body.hy : s.panel.hy,
      radius: useBlob ? 999 : s.panel.r,
      bodyX: 0,
      blob: useBlob ? s.blob : undefined,
      bevel: DESIGN_HEIGHT * 0.42,
      shadow: (isHeaderMode ? 0.18 : 0.14) * lerp(0.55, 1, s.t),
      shadowSoftness: (isHeaderMode ? 36 : 32) * lerp(0.6, 1, s.t),
      shadowOffset: (isHeaderMode ? 22 : 20) * lerp(0.5, 1, s.t),
      strength: 1 - card,
      tune: {
        bendCurve: lerp(1.6, CARD.bendCurve, card),
        bendDepth: lerp(1, CARD.bendDepth, card),
        saturation: lerp(1, CARD.saturation, card),
        frostEdge: CARD.frostEdge,
        fresnel: 1 - card
      },
      color: card > 0 ? mixRgb(st.tint, st.cardTint, card) : st.tint,
      border: card > 0 ? (st.lightTone ? [0, 0, 0] : [1, 1, 1]) : undefined,
      borderAlpha: card > 0 ? card * (st.lightTone ? (isHeaderMode ? 0.16 : LINE.alpha) : (isHeaderMode ? 0.48 : LINE.darkAlpha)) : undefined,
      borderWidth: card > 0 ? (isHeaderMode ? 0.65 : LINE.width) : undefined,
      surface: st.surface,
      edgeClear: 0.2,
      cursorLight: card < 0.5,
      refraction: {
        paint: paintRefraction,
        refract: 42,
        magnify: 0,
        dispersion: lerp(0.10, 0, card),
        blurCenter: 0.35,
        blurEdge: 2.0,
        frost: lerp(st.cover, st.cardCover, card),
        blur: CARD.blur * card,
        blurMix: CARD.frostMix
      },
      screenX: useBlob ? s.body.cx : s.panel.cx,
      screenY: useBlob ? s.body.cy : s.panel.cy,
      left: isHeaderMode ? box.L : (box.L - c.left),
      top: isHeaderMode ? box.T : (box.T - c.top)
    };
    return baseLens;
  }

  // opening === 'grow'
  const card = s.card;
  return {
    width: box.W,
    height: box.H,
    unit: Math.max(0.24, Math.min(unit, 0.34)),
    cx: s.panel.cx - box.L,
    cy: s.panel.cy - box.T,
    hx: s.panel.hx,
    hy: s.panel.hy,
    radius: s.panel.r,
    bodyX: 0,
    blob: undefined,
    bevel: DESIGN_HEIGHT * 0.42,
    shadow: 0.14 * lerp(0.55, 1, s.t),
    shadowSoftness: 32 * lerp(0.6, 1, s.t),
    shadowOffset: 20 * lerp(0.5, 1, s.t),
    strength: 1 - card,
    tune: {
      bendCurve: lerp(1.6, CARD.bendCurve, card),
      bendDepth: lerp(1, CARD.bendDepth, card),
      saturation: lerp(1, CARD.saturation, card),
      frostEdge: CARD.frostEdge,
      fresnel: 1 - card
    },
    color: mixRgb(st.tint, st.cardTint, card),
    border: card > 0.02 ? (st.lightTone ? [0, 0, 0] : [1, 1, 1]) : undefined,
    borderAlpha: card > 0.02 ? card * (st.lightTone ? LINE.alpha : LINE.darkAlpha) : undefined,
    borderWidth: card > 0.02 ? LINE.width : undefined,
    surface: st.surface,
    edgeClear: 0.2,
    cursorLight: false,
    refraction: {
      paint: paintRefraction,
      refract: 42,
      magnify: 0,
      dispersion: lerp(0.08, 0, card),
      blurCenter: 0.35,
      blurEdge: 2.0,
      frost: lerp(st.cover, st.cardCover, card),
      blur: CARD.blur * card,
      blurMix: CARD.frostMix
    },
    screenX: s.panel.cx,
    screenY: s.panel.cy,
    left: box.L - c.left,
    top: box.T - c.top
  };
}

function attachEngineView(st) {
  if (solidMode) return false;
  const engine = getGlassEngine();
  if (!engine) return false;
  ensureThemeObserver();
  ensurePopupCanvas(st);
  if (st.view) {
    st.view.visible = true;
    st.view.dirty = true;
    engine.wake();
    return true;
  }
  const view = {
    canvas: st.canvas,
    ctx: st.ctx,
    dirty: true,
    repaint: true,
    visible: true,
    choices: st.opening === 'grow',
    step: () => st.active,
    lens: (refresh) => buildLensDescriptor(st, engine, refresh),
    drawn: () => {},
    lost: () => {
      st.drawerEl.dataset.lgWebglPopup = '0';
      st.view = null;
    }
  };
  st.view = view;
  engine.add(view);
  engine.wake();
  return true;
}

function detachEngineView(st) {
  if (!st.view) return;
  const engine = getGlassEngine();
  if (engine) engine.remove(st.view);
  if (st.ctx && st.canvas) {
    st.ctx.clearRect(0, 0, st.canvas.width, st.canvas.height);
  }
  st.view = null;
}

function buildSyntheticGooeyTape(maxIndex, isHeaderMode = false) {
  const detachAt = isHeaderMode ? 0.48 : GOOEY.detachAt;
  const itemsAt = isHeaderMode ? 0.91 : GOOEY.itemsAt;
  const itemsGap = isHeaderMode ? HEADER_ITEMS.gap : GOOEY.itemsGap;
  const itemsFade = isHeaderMode ? HEADER_ITEMS.fade : GOOEY.itemsFade;
  const frames = [];
  const sim = {
    open: { x: 0, v: 0 },
    bridge: { x: 0, v: 0 },
    recoil: { x: 0, v: 0 },
    reveal: 0,
    pushed: false,
    snapped: false,
    wasJoined: false,
    t: 0
  };
  const maxReveal = (maxIndex + 1) * itemsGap + itemsFade + 0.05;
  const dt = 1 / 60;
  frames.push({ t: 0, open: 0, bridge: 0, rc: 0, reveal: 0, snapped: false });
  for (let i = 0; i < 90; i++) {
    sim.t += dt;
    stepSpring(sim.open, 1, { omega: GOOEY.openSpeed, zeta: GOOEY.openDamping }, dt);
    const attached = sim.open.x < detachAt;
    stepSpring(sim.bridge, attached ? 1 : 0, attached ? ATTACH : sim.snapped ? LET_GO : { omega: GOOEY.snapSpeed, zeta: 1 }, dt);
    if (!sim.pushed && sim.open.x > 0.02) {
      sim.pushed = true;
      sim.recoil.v += (GOOEY.kick / GOOEY.weight) * 0.5;
    }
    if (!sim.snapped && sim.open.x >= detachAt + 0.06) {
      sim.snapped = true;
      sim.recoil.v += GOOEY.kick / GOOEY.weight;
    }
    stepSpring(sim.recoil, 0, { omega: GOOEY.recoilSpeed / Math.sqrt(GOOEY.weight), zeta: GOOEY.recoilDamping }, dt);
    if (sim.open.x > itemsAt && sim.reveal < maxReveal) {
      sim.reveal = Math.min(sim.reveal + dt, maxReveal);
    }
    frames.push({
      t: sim.t,
      open: sim.open.x,
      bridge: sim.bridge.x,
      rc: sim.recoil.x,
      reveal: sim.reveal,
      snapped: sim.snapped
    });
    if (sim.open.x > 0.995 && sim.bridge.x < 0.02 && Math.abs(sim.recoil.x) < 0.02 && sim.reveal >= maxReveal) break;
  }
  return frames;
}

function writePopupDomFrame(st) {
  const { drawerEl, glassEl, listEl, originEl, swayEl, openMarginTop, opening, mode } = st;
  const s = st.shape;
  if (!s) return;

  const isHeaderMode = mode === 'header-popover';
  const settledOpen = isHeaderMode
    ? drawerEl.dataset.lgSelectState === 'open'
    : drawerEl.dataset.lgMenuState === 'open';
  const t = s.t;
  if (!isHeaderMode && !settledOpen) {
    const drawerH = Math.max(0, s.far - st.baseTop);
    const curMt = openMarginTop * t;
    drawerEl.style.height = `${Math.min(st.c.height, Math.max(0, drawerH - curMt)).toFixed(2)}px`;
    drawerEl.style.marginTop = `${curMt.toFixed(2)}px`;
  }

  if (opening === 'stretch') {
    const trigEl = swayEl && swayEl.isConnected ? swayEl : (originEl && originEl.isConnected ? originEl : null);
    if (trigEl) {
      const aHx = Math.max(st.a.width / 2, 1);
      const aHy = Math.max(st.a.height / 2, 1);
      const swayY = GOOEY.triggerSag * s.hold - GOOEY.triggerJolt * s.rc;
      const swaySx = 1 + (3.2 * s.rc - 1.5 * s.hold) / aHx;
      const swaySy = 1 + (s.hold - 2 * s.rc) / aHy;
      st.lastSwayY = Math.abs(swayY) > 0.01 ? swayY : 0;
      trigEl.style.translate = Math.abs(swayY) > 0.01 ? `0px ${swayY.toFixed(2)}px` : '';
      trigEl.style.scale = (Math.abs(swaySx - 1) > 1e-4 || Math.abs(swaySy - 1) > 1e-4)
        ? `${swaySx.toFixed(4)} ${swaySy.toFixed(4)}`
        : '';
    }

    const { cx, cy, hx, hy, r } = s.panel;
    const boxW = Math.max(2, hx * 2);
    const boxH = Math.max(2, hy * 2);
    if (glassEl && !isHeaderMode) {
      if (settledOpen) {
        glassEl.style.transform = '';
        glassEl.style.opacity = '';
      } else {
        const cCx = s.c.left + s.c.width / 2;
        const cCy = s.c.top + s.c.height / 2;
        const dx = cx - cCx;
        const dy = cy - cCy;
        const sx = Math.max(0.08, boxW / Math.max(s.c.width, 1));
        const sy = Math.max(0.08, boxH / Math.max(s.c.height, 1));
        glassEl.style.left = '';
        glassEl.style.top = '';
        glassEl.style.right = '';
        glassEl.style.bottom = '';
        glassEl.style.width = '';
        glassEl.style.height = '';
        glassEl.style.borderRadius = '';
        glassEl.style.transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
        glassEl.style.opacity = smooth(0, 0.08, t).toFixed(3);
      }
    }

    const inTop = Math.max(0, (cy - hy) - s.c.top);
    const inRight = Math.max(0, (s.c.left + s.c.width) - (cx + hx));
    const inBottom = Math.max(0, (s.c.top + s.c.height) - (cy + hy));
    const inLeft = Math.max(0, (cx - hx) - s.c.left);
    const needClip = st.out > 0.001 && (inTop > 0.5 || inRight > 0.5 || inBottom > 0.5 || inLeft > 0.5);
    const clipExpr = needClip
      ? `inset(${inTop.toFixed(1)}px ${inRight.toFixed(1)}px ${inBottom.toFixed(1)}px ${inLeft.toFixed(1)}px round ${r.toFixed(1)}px)`
      : '';

    if (isHeaderMode) {
      if (st.headerGlassEl) {
        const state = drawerEl.dataset.lgSelectState;
        if (state === 'opening' || state === 'closing') {
          const cCx = s.c.left + s.c.width / 2;
          const cCy = s.c.top + s.c.height / 2;
          const dx = s.panel.cx - cCx;
          const dy = s.panel.cy - cCy;
          const sx = Math.max(0.08, (s.panel.hx * 2) / Math.max(s.c.width, 1));
          const sy = Math.max(0.08, (s.panel.hy * 2) / Math.max(s.c.height, 1));
          const alpha = smooth(0, 0.08, t);
          st.headerGlassEl.style.transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
          st.headerGlassEl.style.opacity = alpha.toFixed(3);
        }
      }
      const headerSettledOpen = drawerEl.dataset.lgSelectState === 'open';
      drawerEl.style.transform = (!headerSettledOpen && Math.abs(s.rideY) > 0.02)
        ? `translate3d(-50%, ${s.rideY.toFixed(2)}px, 0)`
        : 'translate3d(-50%, 0px, 0)';
      drawerEl.style.opacity = headerSettledOpen ? '' : st.out.toFixed(3);
      drawerEl.style.clipPath = headerSettledOpen ? '' : clipExpr;
    } else if (listEl) {
      if (settledOpen) {
        listEl.style.transform = '';
        listEl.style.opacity = '';
        listEl.style.clipPath = '';
        listEl.style.filter = '';
      } else {
        listEl.style.transform = Math.abs(s.rideY) > 0.02 ? `translate3d(0, ${s.rideY.toFixed(2)}px, 0)` : '';
        listEl.style.opacity = st.out.toFixed(3);
        listEl.style.clipPath = clipExpr;
        listEl.style.filter = '';
      }
    }

    if (Array.isArray(st.itemEntries) && st.itemEntries.length > 0) {
      const gap = isHeaderMode ? HEADER_ITEMS.gap : GOOEY.itemsGap;
      const fade = Math.max(1e-4, isHeaderMode ? HEADER_ITEMS.fade : GOOEY.itemsFade);
      const outVal = settledOpen ? 1 : st.out;
      for (let i = 0; i < st.itemEntries.length; i++) {
        const item = st.itemEntries[i];
        if (!item || !item.el) continue;
        const itemIn = settledOpen ? 1 : clamp((st.reveal - item.index * gap) / fade, 0, 1);
        const itemOp = (outVal * itemIn).toFixed(3);
        const itemTy = itemIn < 0.999 ? `0px ${((1 - itemIn) * 6).toFixed(2)}px` : '0px 0px';
        if (item.lastOp !== itemOp) {
          item.lastOp = itemOp;
          item.el.style.opacity = itemOp;
        }
        if (item.lastTy !== itemTy) {
          item.lastTy = itemTy;
          item.el.style.translate = itemTy;
        }
      }
    }
  } else {
    const { cx, cy, hx, hy, r } = s.panel;
    const boxW = Math.max(2, hx * 2);
    const boxH = Math.max(2, hy * 2);
    if (glassEl) {
      if (settledOpen) {
        glassEl.style.transform = '';
        glassEl.style.opacity = '';
      } else {
        const cCx = s.c.left + s.c.width / 2;
        const cCy = s.c.top + s.c.height / 2;
        const dx = cx - cCx;
        const dy = cy - cCy;
        const sx = Math.max(0.08, boxW / Math.max(s.c.width, 1));
        const sy = Math.max(0.08, boxH / Math.max(s.c.height, 1));
        glassEl.style.left = '';
        glassEl.style.top = '';
        glassEl.style.right = '';
        glassEl.style.bottom = '';
        glassEl.style.width = '';
        glassEl.style.height = '';
        glassEl.style.borderRadius = '';
        glassEl.style.transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
        glassEl.style.opacity = smooth(0, 0.08, t).toFixed(3);
      }
    }

    const inTop = Math.max(0, (cy - hy) - s.c.top);
    const inRight = Math.max(0, (s.c.left + s.c.width) - (cx + hx));
    const inBottom = Math.max(0, (s.c.top + s.c.height) - (cy + hy));
    const inLeft = Math.max(0, (cx - hx) - s.c.left);
    const needClip = st.out > 0.001 && (inTop > 0.5 || inRight > 0.5 || inBottom > 0.5 || inLeft > 0.5);

    if (listEl) {
      if (settledOpen) {
        listEl.style.transform = '';
        listEl.style.opacity = '';
        listEl.style.clipPath = '';
        listEl.style.filter = '';
      } else {
        listEl.style.transform = '';
        listEl.style.opacity = st.out.toFixed(3);
        listEl.style.clipPath = needClip
          ? `inset(${inTop.toFixed(1)}px ${inRight.toFixed(1)}px ${inBottom.toFixed(1)}px ${inLeft.toFixed(1)}px round ${r.toFixed(1)}px)`
          : '';
        const dpr = (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1;
        const soft = st.out > 0.005 && st.out < 0.995 ? MENU.contentBlur * (1 - st.out) : 0;
        listEl.style.filter = soft * dpr >= SOFT_MIN ? `blur(${soft.toFixed(1)}px)` : '';
      }
    }
  }
}

function clearInlineDomStyles(st) {
  const isHeaderMode = st.mode === 'header-popover';
  if (st.glassEl) {
    st.glassEl.style.left = '';
    st.glassEl.style.top = '';
    st.glassEl.style.right = '';
    st.glassEl.style.bottom = '';
    st.glassEl.style.width = '';
    st.glassEl.style.height = '';
    st.glassEl.style.transform = '';
    st.glassEl.style.borderRadius = '';
    st.glassEl.style.opacity = '';
  }
  if (isHeaderMode) {
    st.drawerEl.style.transform = '';
    st.drawerEl.style.opacity = '';
    st.drawerEl.style.clipPath = '';
  } else if (st.listEl) {
    st.listEl.style.transform = '';
    st.listEl.style.opacity = '';
    st.listEl.style.clipPath = '';
    st.listEl.style.filter = '';
  }
  st.lastSwayY = 0;
  [st.originEl, st.swayEl].forEach((el) => {
    if (el && el.isConnected) {
      el.style.translate = '';
      el.style.scale = '';
      delete el.dataset.lgMenuTrigger;
    }
  });
  st.drawerEl.style.removeProperty('--glass-items');
  st.drawerEl.style.removeProperty('--glass-out');
  st.drawerEl.style.removeProperty('--glass-gap');
  st.drawerEl.style.removeProperty('--glass-fade');
  if (Array.isArray(st.itemEntries)) {
    for (let i = 0; i < st.itemEntries.length; i++) {
      const item = st.itemEntries[i];
      if (!item || !item.el) continue;
      item.lastOp = '';
      item.lastTy = '';
      item.el.style.opacity = '';
      item.el.style.translate = '';
    }
  }
}

function scheduleInlineDetach(st) {
  if (!st || st.mode === 'header-popover') return;
  if (st.detachTimer) {
    clearTimeout(st.detachTimer);
    st.detachTimer = null;
  }
  st.detachTimer = setTimeout(() => {
    st.detachTimer = null;
    if (st.drawerEl.dataset.lgMenuState === 'open' && st.goal === 1 && !st.active) {
      detachEngineView(st);
    }
  }, 130);
}

function finalizeOpen(st) {
  clearInlineDomStyles(st);
  st.open.x = 1;
  st.open.v = 0;
  st.bridge.x = 0;
  st.bridge.v = 0;
  st.recoil.x = 0;
  st.recoil.v = 0;
  st.out = 1;
  const finGap = st.mode === 'header-popover' ? HEADER_ITEMS.gap : GOOEY.itemsGap;
  const finFade = st.mode === 'header-popover' ? HEADER_ITEMS.fade : GOOEY.itemsFade;
  st.reveal = (st.maxIndex + 1) * finGap + finFade + 0.05;
  if (st.mode === 'header-popover') {
    hideHeaderGlassEl(st);
    st.drawerEl.dataset.lgSelectState = 'open';
  } else {
    st.drawerEl.style.height = 'auto';
    st.drawerEl.style.marginTop = `${st.openMarginTop}px`;
    st.drawerEl.dataset.lgMenuState = 'open';
  }
  st.active = false;
  st.shape = st.opening === 'stretch' ? computeStretchShape(st) : computeGrowShape(st);
  if (st.view) {
    st.view.dirty = true;
    const engine = getGlassEngine();
    if (engine) engine.wake();
  }
  if (typeof st.onOpened === 'function') {
    const fn = st.onOpened;
    st.onOpened = null;
    fn();
  }
  if (st.mode === 'header-popover' && st.view) {
    requestAnimationFrame(() => {
      if (st.drawerEl.dataset.lgSelectState === 'open' && !st.active) {
        detachEngineView(st);
      }
    });
  } else if (st.mode !== 'header-popover' && st.view) {
    scheduleInlineDetach(st);
  }
}

function finalizeClose(st) {
  if (st.detachTimer) {
    clearTimeout(st.detachTimer);
    st.detachTimer = null;
  }
  clearInlineDomStyles(st);
  st.open.x = 0;
  st.open.v = 0;
  st.bridge.x = 0;
  st.bridge.v = 0;
  st.recoil.x = 0;
  st.recoil.v = 0;
  st.out = 0;
  st.reveal = 0;
  st.rec = [];
  st.recT = 0;
  st.rewind = null;
  st.pushed = false;
  st.snapped = false;
  st.wasJoined = false;
  st.shape = null;
  st.active = false;
  if (st.mode === 'header-popover') {
    hideHeaderGlassEl(st);
    st.drawerEl.dataset.lgSelectState = 'closed';
    st.drawerEl.style.zIndex = '';
    if (st.canvas) st.canvas.style.zIndex = '';
    const anyHeaderActive = Array.from(allPopups).some((el) => (
      el !== st.drawerEl
      && el.classList.contains('rb-header-popover')
      && (el.dataset.lgSelectState === 'opening' || el.dataset.lgSelectState === 'open' || el.dataset.lgSelectState === 'closing')
    ));
    if (!anyHeaderActive) {
      document.getElementById('appHeader')?.removeAttribute('data-lg-popover-active');
    }
  } else {
    st.drawerEl.style.height = '0px';
    st.drawerEl.style.marginTop = '0px';
    st.drawerEl.dataset.lgMenuState = 'closed';
  }
  detachEngineView(st);
  if (typeof st.onClosed === 'function') {
    const fn = st.onClosed;
    st.onClosed = null;
    fn();
  }
}

function stepStretch(st, dt) {
  const isHeaderMode = st.mode === 'header-popover';
  const detachAt = isHeaderMode ? 0.48 : GOOEY.detachAt;
  const itemsAt = isHeaderMode ? 0.91 : GOOEY.itemsAt;
  const itemsGap = isHeaderMode ? HEADER_ITEMS.gap : GOOEY.itemsGap;
  const itemsFade = isHeaderMode ? HEADER_ITEMS.fade : GOOEY.itemsFade;
  const openPace = isHeaderMode ? HEADER_STRETCH_PACE.open : STRETCH_PACE.open;
  const closePace = isHeaderMode ? HEADER_STRETCH_PACE.close : STRETCH_PACE.close;
  const maxReveal = (st.maxIndex + 1) * itemsGap + itemsFade + 0.05;
  const weight = Math.max(GOOEY.weight, 0.1);
  const kick = GOOEY.kick / weight;
  const small = 1 - smooth(2, 2.4, st.a.width / Math.max(st.a.height, 1));
  const dtEff = dt * (st.goal === 1 ? openPace : closePace);

  if (st.goal === 1 && st.rewind === null) {
    const subSteps = Math.max(1, Math.min(8, Math.ceil(dtEff / 0.012)));
    const subDt = dtEff / subSteps;
    let m1 = false;
    let m2 = false;
    let m3 = false;
    let m4 = false;
    for (let si = 0; si < subSteps; si++) {
      const stageTopSub = st.baseTop + st.openMarginTop * clamp(st.open.x, 0, 1);
      const aBottom = st.a.top + st.a.height;
      const neckPullSub = isHeaderMode ? 9 : GOOEY.neckPull;
      const bSub = clamp(st.bridge.x, 0, 1.1);
      const ySub = clamp(st.open.x, -0.04, 1.08);
      const tSub = clamp(ySub);
      const nearSub = lerp(isHeaderMode ? aBottom - 2 : aBottom - 6, stageTopSub - neckPullSub * bSub, smooth(0, NEAR_EDGE, tSub));
      const farSub = lerp(aBottom - 1, stageTopSub + st.c.height, ySub);
      const holdSub = bSub * smooth(0, 0.6, tSub);
      const bodyCySub = st.a.top + st.a.height / 2 + GOOEY.triggerSag * holdSub;
      const bodyHySub = st.a.height / 2 + holdSub - 2 * st.recoil.x;
      const kSub = Math.max(lerp(GOOEY.neckSoftness, GOOEY.smallNeckSoftness, small) * bSub * smooth(0, 90, farSub - aBottom), 0.05);
      const joinedSub = kSub > 2 * Math.max(nearSub - (bodyCySub + bodyHySub), 0);

      m1 = stepSpring(st.open, 1, { omega: GOOEY.openSpeed, zeta: GOOEY.openDamping }, subDt);
      if (m1 && Math.abs(st.open.x - 1) < 0.003 && Math.abs(st.open.v) < 0.02) {
        st.open.x = 1;
        st.open.v = 0;
        m1 = false;
      }
      const attached = st.open.x < detachAt;
      m2 = stepSpring(st.bridge, attached ? 1 : 0, attached ? ATTACH : st.snapped ? LET_GO : { omega: GOOEY.snapSpeed, zeta: 1 }, subDt);
      if (!attached && m2 && Math.abs(st.bridge.x) < 0.012 && Math.abs(st.bridge.v) < 0.05) {
        st.bridge.x = 0;
        st.bridge.v = 0;
        m2 = false;
      }
      if (!st.pushed && st.open.x > 0.02) {
        st.pushed = true;
        st.recoil.v += kick * 0.5;
      }
      if (st.wasJoined && !joinedSub && !st.snapped) {
        st.snapped = true;
        st.recoil.v += kick;
      }
      st.wasJoined = joinedSub;
      m3 = stepSpring(st.recoil, 0, { omega: GOOEY.recoilSpeed / Math.sqrt(weight), zeta: Math.min(GOOEY.recoilDamping, 0.999) }, subDt);
      if (m3 && Math.abs(st.recoil.x) < 0.02 && Math.abs(st.recoil.v) < 0.05) {
        st.recoil.x = st.recoil.v = 0;
        m3 = false;
      }
      st.out = 1;
      m4 = false;
      if (st.open.x > itemsAt && st.reveal < maxReveal) {
        st.reveal = Math.min(st.reveal + subDt, maxReveal);
        m4 = st.reveal < maxReveal;
      }
    }

    const panelMoving = m1 || m2 || m4;
    if (panelMoving && st.rec.length < 1500) {
      st.recT += dtEff;
      st.rec.push({ t: st.recT, open: st.open.x, bridge: st.bridge.x, rc: st.recoil.x, reveal: st.reveal, snapped: st.snapped });
    }
    st.shape = computeStretchShape(st);
    return !panelMoving && !m3 ? 'done-open' : (!panelMoving ? 'settled-open' : 'moving');
  }

  if (st.goal === 0 && st.rewind !== null) {
    st.rewind -= dtEff * (GOOEY.closeSpeed / Math.max(GOOEY.openSpeed, 0.1));
    st.out = Math.max(0, st.out - dtEff / LIST_OUT);
    if (st.rewind <= 0) return 'done-close';
    let j = st.rec.length - 2;
    while (j > 0 && st.rec[j].t > st.rewind) j--;
    const f0 = st.rec[j];
    const f1 = st.rec[j + 1] || f0;
    const u = clamp((st.rewind - f0.t) / Math.max(f1.t - f0.t, 1e-4));
    st.open.x = lerp(f0.open, f1.open, u);
    st.bridge.x = lerp(f0.bridge, f1.bridge, u);
    st.recoil.x = lerp(f0.rc, f1.rc, u);
    st.reveal = lerp(f0.reveal, f1.reveal, u);
    st.snapped = f0.snapped;
    st.shape = computeStretchShape(st);
    st.wasJoined = st.shape.joined;
    return 'moving';
  }
  return 'done-close';
}

function stepGrow(st, dt) {
  const spring = st.goal === 1
    ? { omega: (2 * Math.PI) / Math.max(QUICK.menu.open, 0.05), zeta: 1 - clamp(MENU.openBounce, 0, 0.95) }
    : { omega: (2 * Math.PI) / Math.max(QUICK.menu.close, 0.05), zeta: 1 - clamp(MENU.closeBounce, 0, 0.95) };
  const subSteps = Math.max(1, Math.min(6, Math.ceil(dt / 0.012)));
  const subDt = dt / subSteps;
  let moving = false;
  for (let i = 0; i < subSteps; i++) {
    moving = stepSpring(st.open, st.goal, spring, subDt);
  }
  const follows = smooth(MENU.contentFrom, Math.max(MENU.contentTo, MENU.contentFrom + 0.01), clamp(st.open.x));
  st.out = st.goal === 0
    ? Math.min(follows, Math.max(0, st.out - dt / Math.max(MENU.closeFade, 0.01)))
    : follows;
  st.shape = computeGrowShape(st);

  if (st.goal === 1 && (!moving || (Math.abs(st.open.x - 1) < 0.004 && Math.abs(st.open.v) < 0.02))) {
    return 'done-open';
  }
  if (st.goal === 0 && st.open.x <= 0.012 && Math.abs(st.open.v) <= 0.15) {
    return 'done-close';
  }
  return 'moving';
}

let stopEngineDriver = null;

function stepActivePopups(dtRaw) {
  if (activePopups.size === 0) {
    setMotionBusy('glass-popup', false);
    return false;
  }
  if (document.hidden) {
    Array.from(activePopups).forEach((drawerEl) => {
      const st = popupStates.get(drawerEl);
      if (!st) return;
      if (st.goal === 1) finalizeOpen(st);
      else finalizeClose(st);
    });
    activePopups.clear();
    setMotionBusy('glass-popup', false);
    return false;
  }

  const dt = Math.min(0.034, Math.max(0.001, dtRaw));
  const reduced = prefersReducedMotion();
  const list = Array.from(activePopups).filter((el) => {
    const st = popupStates.get(el);
    if (!st || !st.active || !el.isConnected) {
      activePopups.delete(el);
      return false;
    }
    return true;
  });
  if (list.length === 0) {
    setMotionBusy('glass-popup', false);
    return false;
  }

  // Batch READ phase first across all active drawers (track container scroll delta without per-frame getBoundingClientRect)
  list.forEach((el) => syncInlineScrollOffset(popupStates.get(el)));

  const engine = solidMode ? null : getGlassEngine();

  // Batch STEP + WRITE phase right before WebGL2 renders the exact same frame
  list.forEach((el) => {
    const st = popupStates.get(el);
    if (reduced) {
      if (st.goal === 1) finalizeOpen(st);
      else finalizeClose(st);
      activePopups.delete(el);
      return;
    }

    const status = st.opening === 'stretch' ? stepStretch(st, dt) : stepGrow(st, dt);
    if (status === 'done-open') {
      finalizeOpen(st);
      activePopups.delete(el);
      return;
    }
    if (status === 'done-close') {
      finalizeClose(st);
      activePopups.delete(el);
      return;
    }
    if (status === 'settled-open') {
      if (st.mode === 'header-popover') {
        if (st.drawerEl.dataset.lgSelectState === 'opening') {
          hideHeaderGlassEl(st);
          st.drawerEl.style.clipPath = '';
          st.drawerEl.style.opacity = '';
          st.drawerEl.style.transform = '';
          st.drawerEl.dataset.lgSelectState = 'open';
          if (typeof st.onOpened === 'function') {
            const fn = st.onOpened;
            st.onOpened = null;
            fn();
          }
          if (st.view) {
            requestAnimationFrame(() => {
              if (st.drawerEl.dataset.lgSelectState === 'open' && st.goal === 1) {
                detachEngineView(st);
              }
            });
          }
        }
      } else if (st.drawerEl.dataset.lgMenuState === 'opening') {
        st.drawerEl.style.height = 'auto';
        st.drawerEl.style.marginTop = `${st.openMarginTop}px`;
        if (st.glassEl) {
          st.glassEl.style.transform = '';
          st.glassEl.style.opacity = '';
        }
        if (st.listEl) {
          st.listEl.style.transform = '';
          st.listEl.style.opacity = '';
          st.listEl.style.clipPath = '';
          st.listEl.style.filter = '';
        }
        st.drawerEl.dataset.lgMenuState = 'open';
        scheduleInlineDetach(st);
      }
    }

    writePopupDomFrame(st);
    if (st.view && engine) {
      st.view.dirty = true;
    }
  });

  const stillGoing = activePopups.size > 0;
  if (!stillGoing) setMotionBusy('glass-popup', false);
  return stillGoing;
}

function startPopupLoop() {
  if (activePopups.size === 0) {
    setMotionBusy('glass-popup', false);
    return;
  }
  setMotionBusy('glass-popup', true);
  const needsWebgl = Array.from(activePopups).some((el) => Boolean(popupStates.get(el)?.view));
  const engine = needsWebgl && !solidMode ? getGlassEngine() : null;
  if (engine && typeof engine.drive === 'function') {
    if (popupRafId) {
      cancelAnimationFrame(popupRafId);
      popupRafId = 0;
    }
    if (!stopEngineDriver) {
      const stopFn = engine.drive((dt) => {
        const keepGoing = stepActivePopups(dt);
        if (!keepGoing) stopEngineDriver = null;
        return keepGoing;
      });
      stopEngineDriver = stopFn;
    } else {
      engine.wake();
    }
    return;
  }

  if (popupRafId) return;
  popupLastTs = 0;

  const tick = (now) => {
    popupRafId = 0;
    if (shouldSkipFrame60Hz(now, popupLastTs)) {
      popupRafId = requestAnimationFrame(tick);
      return;
    }
    const elapsed = popupLastTs > 0 ? Math.max(1, now - popupLastTs) : 16.67;
    popupLastTs = now;
    const keepGoing = stepActivePopups(elapsed / 1000);
    if (keepGoing) {
      popupRafId = requestAnimationFrame(tick);
    }
  };

  popupRafId = requestAnimationFrame(tick);
}

export function openDetailGlassPopup(drawerEl, opts = {}) {
  if (!drawerEl) return;
  const {
    opening = 'grow',
    stageEl = null,
    glassEl = null,
    listEl = null,
    originEl = null,
    items = [],
    baseRadius = 18,
    openMarginTop = 8,
    instant = false,
    onOpened = null,
    onClosed = null
  } = opts;
  if (!stageEl || !listEl) return;

  let st = popupStates.get(drawerEl);
  if (!st) {
    st = {
      drawerEl,
      mode: 'inline',
      opening,
      stageEl,
      glassEl,
      listEl,
      originEl,
      swayEl: originEl,
      lastSwayY: 0,
      baseRadius,
      openMarginTop,
      open: { x: 0, v: 0 },
      bridge: { x: 0, v: 0 },
      recoil: { x: 0, v: 0 },
      reveal: 0,
      maxIndex: 0,
      rec: [],
      recT: 0,
      rewind: null,
      pushed: false,
      snapped: false,
      wasJoined: false,
      out: 0,
      goal: 0,
      active: false,
      a: { left: 0, top: 0, width: 30, height: 30 },
      c: { left: 0, top: 0, width: 184, height: 120 },
      baseTop: 0,
      shape: null,
      canvas: null,
      ctx: null,
      view: null,
      page: null,
      snapEpoch: 0,
      colorsDirty: true,
      lightTone: false,
      surface: [12 / 255, 19 / 255, 34 / 255],
      tint: [20 / 255, 30 / 255, 52 / 255],
      cardTint: CARD.dark,
      cover: CARD.darkTint,
      cardCover: CARD.darkTint,
      prepareFilter: null,
      liveFilterValue: '',
      detachTimer: null,
      onOpened,
      onClosed
    };
    popupStates.set(drawerEl, st);
    allPopups.add(drawerEl);
  } else {
    if (st.detachTimer) {
      clearTimeout(st.detachTimer);
      st.detachTimer = null;
    }
    st.mode = 'inline';
    st.opening = opening;
    st.stageEl = stageEl;
    st.glassEl = glassEl;
    st.listEl = listEl;
    st.originEl = originEl;
    st.swayEl = originEl;
    st.lastSwayY = 0;
    st.baseRadius = baseRadius;
    st.openMarginTop = openMarginTop;
    st.onOpened = onOpened;
    if (onClosed) st.onClosed = onClosed;
  }

  let stretchMaxIndex = 0;
  const itemEntries = [];
  if (opening === 'stretch') {
    drawerEl.dataset.lgDropdownStretch = '1';
    const rawItems = Array.isArray(items) && items.length > 0
      ? items
      : Array.from(listEl.children).filter((el) => !el.classList.contains('hidden'));
    rawItems.forEach((raw, idx) => {
      const el = raw && raw.el ? raw.el : raw;
      if (!el || !el.style) return;
      const itemIdx = raw && typeof raw.index === 'number' ? raw.index : idx;
      el.dataset.glassItem = '1';
      el.style.setProperty('--glass-i', String(itemIdx));
      itemEntries.push({ el, index: itemIdx, lastOp: '', lastTy: '' });
      if (itemIdx > stretchMaxIndex) stretchMaxIndex = itemIdx;
    });
  } else {
    delete drawerEl.dataset.lgDropdownStretch;
  }
  st.itemEntries = itemEntries;
  st.maxIndex = stretchMaxIndex;

  if (originEl && originEl.isConnected) {
    originEl.dataset.lgMenuTrigger = '1';
    originEl.style.translate = '';
    originEl.style.scale = '';
  }

  const sameReversing = opening === 'stretch'
    ? (st.goal === 0 && st.rewind !== null && st.open.x > 0.004 && st.originEl === originEl)
    : (st.goal === 0 && st.open.x > 0.004 && st.originEl === originEl);

  measurePopupPair(st);
  st.snapEpoch++;
  if (st.page) st.page.stale = true;
  st.colorsDirty = true;

  if (st.view) detachEngineView(st);
  drawerEl.dataset.lgWebglPopup = '0';

  if (instant || prefersReducedMotion()) {
    st.goal = 1;
    st.open.x = 1;
    measurePopupPair(st);
    st.shape = opening === 'stretch' ? computeStretchShape(st) : computeGrowShape(st);
    finalizeOpen(st);
    activePopups.delete(drawerEl);
    return;
  }

  if (sameReversing) {
    if (opening === 'stretch') {
      const at = st.rewind;
      st.rec = st.rec.filter((f) => f.t <= at);
      st.recT = at;
      st.rewind = null;
      st.open.v = st.bridge.v = st.recoil.v = 0;
      st.pushed = st.open.x > 0.02;
      st.out = 1;
    }
  } else {
    st.open.x = 0;
    st.open.v = 0;
    st.bridge.x = 0;
    st.bridge.v = 0;
    st.recoil.x = 0;
    st.recoil.v = 0;
    st.reveal = 0;
    st.out = opening === 'stretch' ? 1 : 0;
    st.rec = [{ t: 0, open: 0, bridge: 0, rc: 0, reveal: 0, snapped: false }];
    st.recT = 0;
    st.rewind = null;
    st.pushed = false;
    st.snapped = false;
    st.wasJoined = false;
  }

  st.goal = 1;
  st.active = true;
  drawerEl.dataset.lgMenuState = 'opening';
  st.shape = opening === 'stretch' ? computeStretchShape(st) : computeGrowShape(st);
  writePopupDomFrame(st);
  if (st.view) st.view.dirty = true;
  activePopups.add(drawerEl);
  startPopupLoop();
}

export function closeDetailGlassPopup(drawerEl, opts = {}) {
  if (!drawerEl) return;
  const { instant = false, onClosed = null } = opts;
  const st = popupStates.get(drawerEl);
  if (!st) {
    drawerEl.dataset.lgMenuState = 'closed';
    drawerEl.style.height = '0px';
    drawerEl.style.marginTop = '0px';
    if (typeof onClosed === 'function') onClosed();
    return;
  }

  if (onClosed) st.onClosed = onClosed;

  if (instant || prefersReducedMotion() || st.open.x <= 0.008) {
    finalizeClose(st);
    activePopups.delete(drawerEl);
    return;
  }

  measurePopupPair(st);
  if (st.opening === 'stretch') {
    if (!st.active && st.rec.length <= 1) {
      st.rec = buildSyntheticGooeyTape(st.maxIndex);
      st.recT = st.rec[st.rec.length - 1].t;
    } else if (st.goal === 1 && st.rec.length <= 1) {
      st.rec.push({
        t: 0.016,
        open: Math.max(st.open.x, 0.05),
        bridge: st.bridge.x,
        rc: st.recoil.x,
        reveal: st.reveal,
        snapped: st.snapped
      });
    }
    if (st.rewind === null && st.rec.length > 1) {
      const shown = (st.maxIndex + 1) * GOOEY.itemsGap + GOOEY.itemsFade;
      let i = st.rec.length - 1;
      const isRested = (f) => f.open >= 0.995 && f.bridge <= 0.02 && f.reveal >= shown;
      while (i > 0 && isRested(st.rec[i])) i--;
      st.rewind = st.rec[Math.min(i + 1, st.rec.length - 1)].t;
    }
  }

  if (st.detachTimer) {
    clearTimeout(st.detachTimer);
    st.detachTimer = null;
  }
  st.goal = 0;
  st.active = true;
  drawerEl.dataset.lgMenuState = 'closing';
  if (st.view) detachEngineView(st);
  drawerEl.dataset.lgWebglPopup = '0';
  activePopups.add(drawerEl);
  startPopupLoop();
}

export function openHeaderGlassPopup(menuEl, opts = {}) {
  if (!menuEl) return;
  const {
    originEl = null,
    swayEl = originEl,
    items = [],
    instant = false,
    baseRadius = 22,
    prepareFilter = null,
    onOpened = null,
    onClosed = null
  } = opts;

  let st = popupStates.get(menuEl);
  if (!st) {
    st = {
      drawerEl: menuEl,
      mode: 'header-popover',
      opening: 'stretch',
      stageEl: null,
      glassEl: null,
      headerGlassEl: null,
      listEl: null,
      originEl,
      swayEl,
      lastSwayY: 0,
      baseRadius,
      openMarginTop: 0,
      open: { x: 0, v: 0 },
      bridge: { x: 0, v: 0 },
      recoil: { x: 0, v: 0 },
      reveal: 0,
      maxIndex: 0,
      rec: [],
      recT: 0,
      rewind: null,
      pushed: false,
      snapped: false,
      wasJoined: false,
      out: 0,
      goal: 0,
      active: false,
      a: { left: 0, top: 0, width: 64, height: 30 },
      c: { left: 12, top: 84, width: 340, height: 220 },
      baseTop: 84,
      shape: null,
      canvas: null,
      ctx: null,
      view: null,
      page: null,
      snapEpoch: 0,
      colorsDirty: true,
      lightTone: false,
      surface: [12 / 255, 19 / 255, 34 / 255],
      tint: [18 / 255, 28 / 255, 48 / 255],
      cardTint: [14 / 255, 22 / 255, 38 / 255],
      cover: 0.82,
      cardCover: 0.88,
      prepareFilter,
      liveFilterValue: '',
      onOpened,
      onClosed
    };
    popupStates.set(menuEl, st);
    allPopups.add(menuEl);
  } else {
    st.mode = 'header-popover';
    st.opening = 'stretch';
    st.originEl = originEl;
    st.swayEl = swayEl;
    st.lastSwayY = 0;
    st.baseRadius = baseRadius;
    st.openMarginTop = 0;
    if (prepareFilter) st.prepareFilter = prepareFilter;
    st.onOpened = onOpened;
    if (onClosed) st.onClosed = onClosed;
  }

  let maxIdx = 0;
  const headerItemEntries = [];
  const rawItems = Array.isArray(items) ? items : [];
  rawItems.forEach((raw, idx) => {
    const el = raw && raw.el ? raw.el : raw;
    if (!el || !el.style) return;
    const itemIdx = raw && typeof raw.index === 'number' ? raw.index : idx;
    el.dataset.lgSelectItem = '1';
    el.style.setProperty('--glass-i', String(itemIdx));
    headerItemEntries.push({ el, index: itemIdx, lastOp: '', lastTy: '' });
    if (itemIdx > maxIdx) maxIdx = itemIdx;
  });
  st.itemEntries = headerItemEntries;
  st.maxIndex = maxIdx;

  [originEl, swayEl].forEach((el) => {
    if (el && el.isConnected) {
      el.dataset.lgMenuTrigger = '1';
      el.style.translate = '';
      el.style.scale = '';
    }
  });

  const sameReversing = st.goal === 0 && st.rewind !== null && st.open.x > 0.004 && st.originEl === originEl;

  if (st.view) detachEngineView(st);
  menuEl.dataset.lgSelectPanel = '1';
  menuEl.dataset.lgDropdownStretch = '1';
  menuEl.dataset.lgWebglPopup = '0';
  menuEl.dataset.lgLiveGlassPopup = '1';
  menuEl.dataset.lgSelectState = 'opening';
  document.getElementById('appHeader')?.setAttribute('data-lg-popover-active', '1');
  measurePopupPair(st);
  st.snapEpoch++;
  if (st.page) st.page.stale = true;
  st.colorsDirty = true;
  st.liveFilterValue = (!solidMode && typeof st.prepareFilter === 'function')
    ? st.prepareFilter(menuEl)
    : '';

  if (instant || prefersReducedMotion()) {
    hideHeaderGlassEl(st);
    st.goal = 1;
    st.open.x = 1;
    measurePopupPair(st);
    st.shape = computeStretchShape(st);
    finalizeOpen(st);
    activePopups.delete(menuEl);
    return;
  }

  const glassEl = ensureHeaderGlassEl(st);
  glassEl.style.left = `${st.c.left.toFixed(2)}px`;
  glassEl.style.top = `${st.c.top.toFixed(2)}px`;
  glassEl.style.width = `${st.c.width.toFixed(2)}px`;
  glassEl.style.height = `${st.c.height.toFixed(2)}px`;
  glassEl.style.zIndex = '2';
  glassEl.style.display = 'block';
  syncHeaderGlassBackdrop(st, !solidMode ? st.liveFilterValue : '');
  menuEl.style.zIndex = '3';

  if (sameReversing) {
    const at = st.rewind;
    st.rec = st.rec.filter((f) => f.t <= at);
    st.recT = at;
    st.rewind = null;
    st.open.v = st.bridge.v = st.recoil.v = 0;
    st.pushed = st.open.x > 0.02;
    st.out = 1;
  } else {
    st.open.x = 0;
    st.open.v = 0;
    st.bridge.x = 0;
    st.bridge.v = 0;
    st.recoil.x = 0;
    st.recoil.v = 0;
    st.reveal = 0;
    st.out = 1;
    st.rec = [{ t: 0, open: 0, bridge: 0, rc: 0, reveal: 0, snapped: false }];
    st.recT = 0;
    st.rewind = null;
    st.pushed = false;
    st.snapped = false;
    st.wasJoined = false;
  }

  st.goal = 1;
  st.active = true;
  st.shape = computeStretchShape(st);
  writePopupDomFrame(st);
  if (st.view) st.view.dirty = true;
  activePopups.add(menuEl);
  startPopupLoop();
}

export function closeHeaderGlassPopup(menuEl, opts = {}) {
  if (!menuEl) return;
  const { instant = false, onClosed = null } = opts;
  const st = popupStates.get(menuEl);
  if (!st) {
    menuEl.dataset.lgSelectPanel = '1';
    menuEl.dataset.lgSelectState = 'closed';
    menuEl.style.transform = '';
    menuEl.style.opacity = '';
    menuEl.style.clipPath = '';
    if (typeof onClosed === 'function') onClosed();
    return;
  }

  if (onClosed) st.onClosed = onClosed;

  if (instant || prefersReducedMotion() || st.open.x <= 0.008) {
    finalizeClose(st);
    activePopups.delete(menuEl);
    return;
  }

  if (!(st.menuW > 0 && st.menuH > 0)) {
    measurePopupPair(st);
  }
  if (!st.active && st.rec.length <= 1) {
    st.rec = buildSyntheticGooeyTape(st.maxIndex, true);
    st.recT = st.rec[st.rec.length - 1].t;
  } else if (st.goal === 1 && st.rec.length <= 1) {
    st.rec.push({
      t: 0.016,
      open: Math.max(st.open.x, 0.05),
      bridge: st.bridge.x,
      rc: st.recoil.x,
      reveal: st.reveal,
      snapped: st.snapped
    });
  }
  if (st.rewind === null && st.rec.length > 1) {
    const shown = (st.maxIndex + 1) * HEADER_ITEMS.gap + HEADER_ITEMS.fade;
    let i = st.rec.length - 1;
    const isRested = (f) => f.open >= 0.995 && f.bridge <= 0.02 && f.reveal >= shown;
    while (i > 0 && isRested(st.rec[i])) i--;
    st.rewind = st.rec[Math.min(i + 1, st.rec.length - 1)].t;
  }

  if (st.view) detachEngineView(st);
  const activeFilterValue = menuEl.style.backdropFilter
    || st.liveFilterValue
    || ((!solidMode && typeof st.prepareFilter === 'function') ? st.prepareFilter(menuEl) : '');
  st.liveFilterValue = activeFilterValue;
  if (menuEl.classList.contains('is-refracting')) {
    menuEl.classList.remove('is-refracting');
    menuEl.style.removeProperty('backdrop-filter');
    menuEl.style.removeProperty('-webkit-backdrop-filter');
  }

  const glassEl = ensureHeaderGlassEl(st);
  glassEl.style.left = `${st.c.left.toFixed(2)}px`;
  glassEl.style.top = `${st.c.top.toFixed(2)}px`;
  glassEl.style.width = `${st.c.width.toFixed(2)}px`;
  glassEl.style.height = `${st.c.height.toFixed(2)}px`;
  glassEl.style.transform = 'translate3d(0px, 0px, 0) scale(1, 1)';
  glassEl.style.opacity = '1';
  glassEl.style.zIndex = '0';
  glassEl.style.display = 'block';
  syncHeaderGlassBackdrop(st, !solidMode ? activeFilterValue : '');

  st.goal = 0;
  st.active = true;
  menuEl.dataset.lgLiveGlassPopup = '1';
  menuEl.dataset.lgWebglPopup = '0';
  menuEl.dataset.lgSelectState = 'closing';
  st.shape = computeStretchShape(st);
  menuEl.style.zIndex = '1';
  writePopupDomFrame(st);
  activePopups.add(menuEl);
  startPopupLoop();
}

export function setDetailGlassPopupSolidMode(isSolid) {
  solidMode = Boolean(isSolid);
  allPopups.forEach((el) => {
    if (!el.isConnected) {
      allPopups.delete(el);
      return;
    }
    const st = popupStates.get(el);
    if (!st) return;
    if (st.mode === 'header-popover') {
      el.dataset.lgWebglPopup = '0';
      if (solidMode) {
        syncHeaderGlassBackdrop(st, '');
      }
      return;
    }
    el.dataset.lgWebglPopup = solidMode || !getGlassEngine() ? '0' : '1';
    if (solidMode) {
      detachEngineView(st);
    } else if (st.active || el.dataset.lgMenuState === 'open' || el.dataset.lgSelectState === 'open') {
      attachEngineView(st);
    }
  });
}
