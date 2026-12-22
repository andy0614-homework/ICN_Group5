// ============================================================
// GlassLens — Vanilla ESM port of bilalgursen/liquid-glass `glass-lens.tsx`
// Driven by verbatim WebGL2 `engine.ts` + `dom-snapshot.ts` (MIT).
// Zero npm runtime dependencies, 0fps at rest.
// ============================================================

import { drawAround } from './vendor-dom-snapshot.js';
import {
  SPRINGS,
  clamp,
  getGlassEngine,
  lerp,
  stepSpring,
  surfaceColorOf
} from './vendor-glass-engine.js';
import { triggerHaptic } from './physics.js';

/** Exact upstream constants from bilalgursen/liquid-glass `glass-lens.tsx` */
const OPTION_UNITS = 80;
const OPTICS = (OPTION_UNITS * 1.35) / 120;
const TRAVEL_W = 0.12;
const TRAVEL_H = 0.35;
const HOLD = 100;
const GRACE = 80;

const solidMediaQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)')
  : null;

const reducedMediaQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-reduced-motion: reduce)')
  : null;

const isReducedOrSolid = () => Boolean(reducedMediaQuery?.matches || solidMediaQuery?.matches);

const isVisibleColor = (c) => Boolean(c && c !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(c) && !/\/\s*0\)$/.test(c));

function parseRadiusPx(v, w, h) {
  if (!v) return 0;
  return v.endsWith('%') ? (Math.min(w, h) * parseFloat(v)) / 100 : (parseFloat(v) || 0);
}

function cornerOf(el, w, h) {
  if (!el) return 0;
  return parseRadiusPx(getComputedStyle(el).borderTopLeftRadius, w, h);
}

function isBtnSelected(btn) {
  return Boolean(
    btn && (
      btn.classList.contains('is-active') ||
      btn.getAttribute('aria-pressed') === 'true' ||
      btn.getAttribute('aria-selected') === 'true'
    )
  );
}

const svgCache = new WeakMap();

function drawSvg(ctx, el, color, x, y, w, h, redraw) {
  let byColor = svgCache.get(el);
  if (!byColor) {
    byColor = new Map();
    svgCache.set(el, byColor);
  }
  let img = byColor.get(color);
  if (!img) {
    const clone = el.cloneNode(true);
    clone.removeAttribute('class');
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', String(w));
    clone.setAttribute('height', String(h));
    clone.style.color = color;
    img = new Image();
    img.onload = redraw;
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(clone))}`;
    byColor.set(color, img);
  }
  if (img.complete && img.naturalWidth) ctx.drawImage(img, x, y, w, h);
}

let cachedLang;
let langResolved = false;
function getDocLang() {
  if (langResolved) return cachedLang;
  langResolved = true;
  try {
    cachedLang = Intl.getCanonicalLocales(document.documentElement.lang)[0];
  } catch {
    cachedLang = undefined;
  }
  return cachedLang;
}

/**
 * Paints the segmented control into `back` (track + unselected tint/colors) and `front`
 * (option labels + icons in the selected text color) for WebGL2 lens refraction.
 */
function paintOptions(back, front, root, selectedColor, through, redraw) {
  const o = root.getBoundingClientRect();
  const rw = root.offsetWidth;
  const rh = root.offsetHeight;
  const sx = rw > 2 && o.width > 0 ? o.width / rw : 1;
  const sy = rh > 2 && o.height > 0 ? o.height / rh : 1;
  const lang = getDocLang();

  // Paint ::before pseudo-trough background/border when track uses .rb-ios-track::before
  const rootStyle = getComputedStyle(root);
  if (root.classList.contains('rb-ios-track') || !isVisibleColor(rootStyle.backgroundColor)) {
    const beforeStyle = getComputedStyle(root, '::before');
    if (beforeStyle && beforeStyle.content && beforeStyle.content !== 'none') {
      const rw = root.offsetWidth;
      const rh = root.offsetHeight;
      const radius = Math.min(parseFloat(beforeStyle.borderTopLeftRadius) || 0, rw / 2, rh / 2);
      if (isVisibleColor(beforeStyle.backgroundColor)) {
        back.beginPath();
        back.roundRect(0, 0, rw, rh, radius);
        back.fillStyle = beforeStyle.backgroundColor;
        back.fill();
      }
      const bw = parseFloat(beforeStyle.borderTopWidth) || 0;
      if (bw > 0 && beforeStyle.borderTopStyle !== 'none' && isVisibleColor(beforeStyle.borderTopColor)) {
        back.beginPath();
        back.roundRect(bw / 2, bw / 2, rw - bw, rh - bw, Math.max(0, radius - bw / 2));
        back.lineWidth = bw;
        back.strokeStyle = beforeStyle.borderTopColor;
        back.stroke();
      }
    }
  }

  const walk = (el) => {
    if (
      el instanceof HTMLCanvasElement ||
      el.hasAttribute('data-glass-highlight') ||
      el.classList.contains('sr-only')
    ) {
      return;
    }
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden') return;
    if (el.tagName === 'BUTTON' && el.offsetWidth <= 1) return;

    const r = el.getBoundingClientRect();
    const x = (r.left - o.left) / sx;
    const y = (r.top - o.top) / sy;
    const w = r.width / sx;
    const h = r.height / sy;

    if (el instanceof SVGSVGElement) {
      if (w < 1 || h < 1) return;
      drawSvg(back, el, through(st.color), x, y, w, h, redraw);
      drawSvg(front, el, selectedColor, x, y, w, h, redraw);
      return;
    }

    if (st.display !== 'contents' && w > 1 && h > 1) {
      const radius = Math.min(parseFloat(st.borderTopLeftRadius) || 0, w / 2, h / 2);
      if (isVisibleColor(st.backgroundColor)) {
        back.beginPath();
        back.roundRect(x, y, w, h, radius);
        back.fillStyle = st.backgroundColor;
        back.fill();
      }
      const bw = parseFloat(st.borderTopWidth) || 0;
      if (bw > 0 && st.borderTopStyle !== 'none' && isVisibleColor(st.borderTopColor)) {
        back.beginPath();
        back.roundRect(x + bw / 2, y + bw / 2, w - bw, h - bw, Math.max(0, radius - bw / 2));
        back.lineWidth = bw;
        back.strokeStyle = st.borderTopColor;
        back.stroke();
      }
    }

    for (const n of el.childNodes) {
      if (n instanceof Element) {
        walk(n);
      } else if (n.nodeType === Node.TEXT_NODE && n.textContent && n.textContent.trim()) {
        const range = document.createRange();
        range.selectNodeContents(n);
        const m = range.getBoundingClientRect();
        const mw = m.width / sx;
        const mh = m.height / sy;
        if (mw < 1) continue;
        const raw = n.textContent.trim();
        const text = st.textTransform === 'uppercase'
          ? raw.toLocaleUpperCase(lang)
          : st.textTransform === 'lowercase'
            ? raw.toLocaleLowerCase(lang)
            : raw;
        const pairs = [
          [back, through(st.color)],
          [front, selectedColor]
        ];
        for (let i = 0; i < pairs.length; i++) {
          const [ctx, color] = pairs[i];
          ctx.font = `${st.fontStyle} ${st.fontWeight} ${st.fontSize} ${st.fontFamily}`;
          if ('letterSpacing' in ctx) {
            ctx.letterSpacing = st.letterSpacing === 'normal' ? '0px' : st.letterSpacing;
          }
          ctx.textAlign = 'left';
          ctx.textBaseline = 'alphabetic';
          const mt = ctx.measureText(text);
          const ascent = mt.fontBoundingBoxAscent ?? mt.actualBoundingBoxAscent ?? (parseFloat(st.fontSize) * 0.8);
          const descent = mt.fontBoundingBoxDescent ?? mt.actualBoundingBoxDescent ?? (parseFloat(st.fontSize) * 0.2);
          ctx.fillStyle = color;
          ctx.fillText(
            text,
            (m.left - o.left) / sx,
            (m.top - o.top) / sy + (mh - ascent - descent) / 2 + ascent
          );
        }
      }
    }
  };

  walk(root);
}

const controllersByContainer = new WeakMap();

export function getGlassTabsController(containerEl) {
  return containerEl ? (controllersByContainer.get(containerEl) || null) : null;
}

/**
 * Mounts an authentic WebGL2 `GlassLens` onto a segmented control + sliding thumb DOM pair.
 */
export function attachGlassTabsLens(containerEl, thumbEl, options = {}) {
  if (!containerEl || !thumbEl) return null;
  if (controllersByContainer.has(containerEl)) {
    return controllersByContainer.get(containerEl);
  }

  const root = containerEl;
  const forcePill = Boolean(options.pill);
  const lensGlassEl = thumbEl.querySelector('.rb-lens-glass');
  const getBaseLeft = () => {
    const raw = parseFloat(getComputedStyle(thumbEl).left);
    return Number.isFinite(raw) ? raw : 0;
  };
  let baseLeft = getBaseLeft();
  let lastThumbW = -1;

  const placeThumb = (left, w) => {
    if (w > 0 && Math.abs(w - lastThumbW) > 0.25) {
      lastThumbW = w;
      thumbEl.style.width = `${w}px`;
    }
    thumbEl.style.transform = `translate3d(${(left - baseLeft).toFixed(2)}px, 0, 0)`;
    thumbEl.dataset.lastLeft = String(left);
    if (!thumbEl.classList.contains('rb-role-nav-thumb')) {
      thumbEl.style.opacity = '1';
    }
  };

  root.dataset.glassHost = '';
  thumbEl.dataset.glassHighlight = '';

  const engine = getGlassEngine();
  if (!engine) {
    // Graceful non-WebGL2 fallback: snap resting CSS thumb without distortion
    const fallbackCtrl = {
      syncToButton(activeBtn) {
        if (!activeBtn || !(activeBtn.offsetWidth > 0)) return;
        thumbEl.classList.remove('is-lg-spring-driven');
        placeThumb(activeBtn.offsetLeft, activeBtn.offsetWidth);
      },
      setExternalProgress(progress) {
        const btns = Array.from(root.querySelectorAll('button')).filter((b) => b.offsetWidth > 1);
        if (btns.length < 2) return;
        const p = Math.max(0, Math.min(1, Number(progress) || 0));
        const first = btns[0];
        const last = btns[btns.length - 1];
        const left = lerp(first.offsetLeft, last.offsetLeft, p);
        const w = lerp(first.offsetWidth, last.offsetWidth, p);
        thumbEl.classList.add('is-lg-spring-driven');
        placeThumb(left, w);
      },
      refreshTheme() {},
      forceStop() {},
      destroy() { controllersByContainer.delete(root); }
    };
    controllersByContainer.set(root, fallbackCtrl);
    return fallbackCtrl;
  }

  let canvas = root.querySelector(':scope > canvas.lg-glass-lens-canvas');
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.className = 'lg-glass-lens-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.cssText = 'position:absolute;z-index:30;max-width:none;pointer-events:none;width:0;height:0;';
    root.insertBefore(canvas, root.firstChild);
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  thumbEl.classList.add('is-lg-spring-driven');

  let target = null;
  let active = false;
  let pressed = false;
  let finger = -1;
  let byKey = false;
  let dragX = null;
  let dragY = null;
  let externalGoal = null;
  let apart = false;
  let leaving = false;
  let holdTimer = 0;
  let graceTimer = 0;
  let clickSuppressTimer = 0;
  let colorRefreshTimer = 0;
  let fade = null;
  let color = [1, 1, 1];
  let surface = [1, 1, 1];
  let selectedColor = 'white';
  let track = [1, 1, 1];
  let ioVisible = false;
  let wasTraveling = false;
  let lastHapticBtn = null;
  let cachedRootBox = null;
  let cachedOptionBoxes = null;
  let cachedTrackOffsetW = 0;
  let cachedTrackOffsetH = 0;
  let cachedStyleKey = '';
  let optionsPaintDirty = true;
  let lastOptionsPaintKey = '';
  let lastPaintBw = 0;
  let lastPaintBh = 0;
  let lastPaintFw = 0;
  let lastPaintFh = 0;
  const optBackCanvas = document.createElement('canvas');
  const optFrontCanvas = document.createElement('canvas');
  const optBackCtx = optBackCanvas.getContext('2d');
  const optFrontCtx = optFrontCanvas.getContext('2d');

  const isLayoutVisible = () =>
    root.isConnected &&
    root.offsetWidth > 2 &&
    root.offsetHeight > 2 &&
    getComputedStyle(root).visibility !== 'hidden';

  const luminance = (c) => {
    const [r, g, b] = c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const reads = (css) => {
    const c = engine.resolveColor(css);
    const a = luminance([0, 1, 2].map((i) => lerp(track[i], c[i], c[3])));
    const b = luminance(track);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };
  const through = (own) => (reads(selectedColor) >= reads(own) ? selectedColor : own);

  const mx = { x: 0, v: 0 };
  const my = { x: 0, v: 0 };
  const mw = { x: 0, v: 0 };
  const mh = { x: 0, v: 0 };
  const mr = { x: 0, v: 0 };
  const press = { x: 0, v: 0 };
  const bud = { x: 1, v: 0 };

  const place = (b) => {
    mx.x = b.x;
    my.x = b.y;
    mw.x = b.w;
    mh.x = b.h;
    mr.x = b.r ?? Math.min(b.w, b.h) / 2;
    mx.v = my.v = mw.v = mh.v = mr.v = 0;
  };

  const getOptionButtons = () =>
    Array.from(root.querySelectorAll('button')).filter((b) => b.offsetWidth > 1 && !b.disabled);

  const optionBoxes = () => {
    const a = root.getBoundingClientRect();
    cachedRootBox = a;
    cachedTrackOffsetW = root.offsetWidth;
    cachedTrackOffsetH = root.offsetHeight;
    const sx = cachedTrackOffsetW > 2 && a.width > 0 ? a.width / cachedTrackOffsetW : 1;
    const sy = cachedTrackOffsetH > 2 && a.height > 0 ? a.height / cachedTrackOffsetH : 1;
    baseLeft = getBaseLeft();
    cachedOptionBoxes = getOptionButtons().map((el) => {
      const b = el.getBoundingClientRect();
      return {
        el,
        leftInRoot: (b.left - a.left) / sx - root.clientLeft,
        x: (b.left - a.left + b.width / 2) / sx,
        y: (b.top - a.top + b.height / 2) / sy,
        w: b.width / sx,
        h: b.height / sy
      };
    });
    return cachedOptionBoxes;
  };

  const refreshCachedGeometry = () => optionBoxes();

  const computeOptionsPaintKey = () => {
    const theme = document.documentElement.getAttribute('data-theme') || '';
    const mem = document.body.classList.contains('is-memory-mode') ? '1' : '0';
    const labels = (cachedOptionBoxes && cachedOptionBoxes.length)
      ? cachedOptionBoxes.map((o) => o.el.textContent.trim()).join('|')
      : getOptionButtons().map((b) => b.textContent.trim()).join('|');
    const w = cachedTrackOffsetW || root.offsetWidth;
    const h = cachedTrackOffsetH || root.offsetHeight;
    return `${theme}|${mem}|${selectedColor}|${w}x${h}|${labels}`;
  };

  const nearest = (x, y, boxes = null) => {
    let best = null;
    let d = Infinity;
    const list = boxes || cachedOptionBoxes || optionBoxes();
    for (const o of list) {
      const dd = Math.abs(o.x - x) + Math.abs(o.y - y) * 4;
      if (dd < d) {
        d = dd;
        best = o;
      }
    }
    return best;
  };

  const cancelFade = () => {
    if (fade) {
      try { fade.cancel(); } catch (_) {}
      fade = null;
    }
  };

  const stop = () => {
    active = false;
    press.x = press.v = 0;
    apart = false;
    leaving = false;
    wasTraveling = false;
    externalGoal = null;
    bud.x = 1;
    bud.v = 0;
    cancelFade();
    if (target) place(target);
    if (cachedOptionBoxes && cachedOptionBoxes.length) {
      const selBox = cachedOptionBoxes.find((o) => isBtnSelected(o.el))
        || (target ? cachedOptionBoxes.find((o) => Math.abs(o.x - target.x) < 2) : null);
      if (selBox) placeThumb(selBox.leftInRoot, selBox.w);
    } else {
      const activeBtn = getOptionButtons().find(isBtnSelected);
      if (activeBtn && activeBtn.offsetWidth > 0) {
        placeThumb(activeBtn.offsetLeft, activeBtn.offsetWidth);
      }
    }
    delete root.dataset.glassMoving;
    delete root.dataset.glassTraveling;
    delete root.dataset.glassApart;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    view.dirty = true;
    const refreshSelectedColor = () => {
      if (active) return;
      const activeBtn = getOptionButtons().find(isBtnSelected);
      if (!activeBtn) return;
      const nextColor = getComputedStyle(activeBtn).color;
      if (nextColor && nextColor !== selectedColor) {
        selectedColor = nextColor;
        optionsPaintDirty = true;
      }
    };
    refreshSelectedColor();
    clearTimeout(colorRefreshTimer);
    colorRefreshTimer = window.setTimeout(() => {
      colorRefreshTimer = 0;
      refreshSelectedColor();
    }, 400);
  };

  const start = () => {
    if (active || !target) return;
    place(target);
    active = true;
  };

  const suppressClickOnce = () => {
    const blocker = (ev) => {
      ev.stopImmediatePropagation();
      ev.preventDefault();
    };
    root.addEventListener('click', blocker, { capture: true, once: true });
    if (clickSuppressTimer) clearTimeout(clickSuppressTimer);
    clickSuppressTimer = window.setTimeout(() => {
      root.removeEventListener('click', blocker, true);
      clickSuppressTimer = 0;
    }, 70);
  };

  const view = {
    canvas,
    ctx,
    dirty: false,
    visible: false,
    step: (dt, still) => {
      if (!active || !target) return false;
      if (still || solidMediaQuery?.matches) {
        stop();
        return false;
      }
      let goal = target;
      if (dragX !== null) {
        const all = cachedOptionBoxes || optionBoxes();
        const near = nearest(dragX, dragY ?? my.x, all);
        if (near && all.length) {
          const xs = all.map((o) => o.x);
          goal = { x: clamp(dragX, Math.min(...xs), Math.max(...xs)), y: near.y, w: near.w, h: near.h, r: target.r };
        }
      } else if (externalGoal !== null) {
        goal = externalGoal;
      } else if (apart) {
        goal = { x: mx.x, y: my.x, w: mw.x, h: mh.x, r: target.r };
      }

      const spring = (dragX !== null || externalGoal !== null) ? SPRINGS.drag : SPRINGS.slide;
      const a = stepSpring(mx, goal.x, spring, dt);
      const b = stepSpring(my, goal.y, spring, dt);
      const c = stepSpring(mw, goal.w, spring, dt);
      const d = stepSpring(mh, goal.h, spring, dt);
      const f = goal.r !== null && stepSpring(mr, goal.r, spring, dt);

      const traveling = dragX === null && externalGoal === null &&
        Math.hypot(mx.x - goal.x, my.x - goal.y) > target.w * 0.06;
      if (wasTraveling && !traveling && !pressed && !apart && !leaving && externalGoal === null) {
        engine.light(view, { brief: true });
      }
      wasTraveling = traveling;

      const open = pressed || traveling || apart || (externalGoal !== null);
      if (!open || leaving) delete root.dataset.glassTraveling;
      else if ('glassMoving' in root.dataset) root.dataset.glassTraveling = '';

      const e = stepSpring(press, open ? 1 : 0, SPRINGS.press, dt);
      const g = stepSpring(bud, leaving ? 0 : 1, SPRINGS.press, dt);
      if (leaving && bud.x < 0.02) {
        stop();
        return false;
      }
      const moving = a || b || c || d || e || f || g;
      // The lens has landed, and stays for as long as its light does: handed back to the flat
      // highlight sooner, the rest of the light would go out in one frame.
      if (!moving && !pressed && !apart && externalGoal === null && !engine.lit(view)) {
        stop();
      }
      return moving;
    },
    lens: () => {
      if (!active || !target) return null;
      const s = clamp(bud.x, 0, 1.15);
      if (s < 0.02) return null;
      const p = clamp(press.x, -0.12, 1.15);
      const pc = clamp(press.x);
      const frost = 1 - pc;
      const padX = 16;
      const tall = Math.max(target.h, mh.x);
      const isCompactPill = tall <= 30;
      const padTop = Math.round(tall * 0.3 + 6);
      const padBottom = Math.round(tall * 1.1 + 8);
      if (!cachedRootBox || !(cachedTrackOffsetW > 0)) {
        refreshCachedGeometry();
      }
      const box = cachedRootBox;
      const trackW = cachedTrackOffsetW || root.offsetWidth;
      const trackH = cachedTrackOffsetH || root.offsetHeight;
      const lensBoxW = trackW + 2 * padX;
      const lensBoxH = trackH + padTop + padBottom;
      const unit = (mh.x / OPTION_UNITS) * s;
      const swell = 1 + TRAVEL_H * p;
      const hx = (mw.x / 2) * (1 + TRAVEL_W * p) * s;
      const hy = (mh.x / 2) * swell * s;
      const bevel = lerp(OPTION_UNITS * 0.42, (isCompactPill ? 46 : 62) * OPTICS, pc);
      const pill = target.r === null;
      const radius = pill ? 999 : Math.min(mr.x * swell * s, hx, hy);

      return {
        left: -padX - root.clientLeft,
        top: -padTop - root.clientTop,
        width: lensBoxW,
        height: lensBoxH,
        unit,
        cx: padX + mx.x,
        cy: padTop + my.x,
        hx,
        hy,
        radius,
        bodyX: 0,
        bevel: pill ? bevel : Math.min(bevel, (radius / unit) * 1.2),
        band: pill ? undefined : bevel * 0.35,
        shadow: 0.12 * lerp(0.55, 1, pc),
        shadowSoftness: 34 * OPTICS * lerp(0.6, 1, pc),
        shadowOffset: 22 * OPTICS * lerp(0.5, 1, pc),
        strength: pc,
        color,
        surface,
        edgeClear: 0,
        refraction: {
          paint: (back, front) => {
            const bw = back.canvas.width;
            const bh = back.canvas.height;
            const fw = front.canvas.width;
            const fh = front.canvas.height;
            if (!optionsPaintDirty && lastOptionsPaintKey) {
              if (bw === lastPaintBw && bh === lastPaintBh && fw === lastPaintFw && fh === lastPaintFh) {
                return false;
              }
              if (optBackCtx && optFrontCtx && optFrontCanvas.width === fw && optFrontCanvas.height === fh) {
                back.save();
                back.setTransform(1, 0, 0, 1, 0, 0);
                back.drawImage(optBackCanvas, 0, 0, optBackCanvas.width, optBackCanvas.height, 0, 0, bw, bh);
                back.restore();
                front.save();
                front.setTransform(1, 0, 0, 1, 0, 0);
                front.drawImage(optFrontCanvas, 0, 0);
                front.restore();
                lastPaintBw = bw;
                lastPaintBh = bh;
                lastPaintFw = fw;
                lastPaintFh = fh;
                return;
              }
            }
            const key = computeOptionsPaintKey();
            if (!optionsPaintDirty && key === lastOptionsPaintKey) {
              if (bw === lastPaintBw && bh === lastPaintBh && fw === lastPaintFw && fh === lastPaintFh) {
                return false;
              }
              if (optBackCtx && optFrontCtx && optFrontCanvas.width === fw && optFrontCanvas.height === fh) {
                back.save();
                back.setTransform(1, 0, 0, 1, 0, 0);
                back.drawImage(optBackCanvas, 0, 0, optBackCanvas.width, optBackCanvas.height, 0, 0, bw, bh);
                back.restore();
                front.save();
                front.setTransform(1, 0, 0, 1, 0, 0);
                front.drawImage(optFrontCanvas, 0, 0);
                front.restore();
                lastPaintBw = bw;
                lastPaintBh = bh;
                lastPaintFw = fw;
                lastPaintFh = fh;
                return;
              }
            }
            if (optBackCtx && optFrontCtx) {
              if (optBackCanvas.width !== fw || optBackCanvas.height !== fh) {
                optBackCanvas.width = fw;
                optBackCanvas.height = fh;
              }
              if (optFrontCanvas.width !== fw || optFrontCanvas.height !== fh) {
                optFrontCanvas.width = fw;
                optFrontCanvas.height = fh;
              }
              const sx = fw / Math.max(1, lensBoxW);
              const sy = fh / Math.max(1, lensBoxH);
              optBackCtx.setTransform(1, 0, 0, 1, 0, 0);
              optBackCtx.clearRect(0, 0, fw, fh);
              optBackCtx.setTransform(sx, 0, 0, sy, 0, 0);
              optBackCtx.translate(padX, padTop);
              optFrontCtx.setTransform(1, 0, 0, 1, 0, 0);
              optFrontCtx.clearRect(0, 0, fw, fh);
              optFrontCtx.setTransform(sx, 0, 0, sy, 0, 0);
              optFrontCtx.translate(padX, padTop);
              paintOptions(optBackCtx, optFrontCtx, root, selectedColor, through, () => {
                optionsPaintDirty = true;
                view.dirty = true;
                engine.wake();
              });
              back.save();
              back.setTransform(1, 0, 0, 1, 0, 0);
              back.drawImage(optBackCanvas, 0, 0, fw, fh, 0, 0, bw, bh);
              back.restore();
              front.save();
              front.setTransform(1, 0, 0, 1, 0, 0);
              front.drawImage(optFrontCanvas, 0, 0);
              front.restore();
              lastOptionsPaintKey = key;
              optionsPaintDirty = false;
              lastPaintBw = bw;
              lastPaintBh = bh;
              lastPaintFw = fw;
              lastPaintFh = fh;
              return;
            }
            back.translate(padX, padTop);
            front.translate(padX, padTop);
            paintOptions(back, front, root, selectedColor, through, () => {
              optionsPaintDirty = true;
              view.dirty = true;
              engine.wake();
            });
            lastOptionsPaintKey = key;
            optionsPaintDirty = false;
          },
          refract: lerp(6, isCompactPill ? 22 : 37, pc) * OPTICS * lerp(0.06, 1, pc),
          magnify: 0.12 * pc,
          dispersion: (isCompactPill ? 0.03 : 0.12) * pc,
          blurCenter: lerp(0.35, 4, frost),
          blurEdge: lerp(2.2, 4, frost),
          frost
        },
        cursorLight: true,
        pointerLight: true,
        reflection: (root.id === 'mobileExpandedSegmented' || root.id === 'mobileTravelModeSegmented')
          ? undefined
          : {
              height: tall,
              paint: (around, reach) => {
                const aroundRoot =
                  root.closest('#mobileSheetFloatHeader, #mobilePaneList, #roleSwitcherPopover, .rb-toolbar, #mobileSheetSurface') ||
                  root.parentElement ||
                  root;
                drawAround(
                  around,
                  aroundRoot,
                  {
                    left: box.left - padX,
                    top: box.top - padTop,
                    width: lensBoxW,
                    height: lensBoxH
                  },
                  reach,
                  {
                    skip: (el) =>
                      el === canvas ||
                      el.hasAttribute('data-glass-skip') ||
                      el.id === 'interactiveMap' ||
                      el.classList.contains('rb-map-canvas-stage'),
                    onStale: () => {
                      view.dirty = true;
                      engine.wake();
                    }
                  }
                );
              }
            },
        screenX: box.left + mx.x,
        screenY: box.top + my.x
      };
    },
    drawn: () => {
      if (!active || 'glassMoving' in root.dataset) return;
      root.dataset.glassMoving = '';
      if (pressed || wasTraveling || apart || externalGoal !== null) {
        root.dataset.glassTraveling = '';
      }
    },
    lost: () => {
      clearTimeout(holdTimer);
      clearTimeout(graceTimer);
      pressed = false;
      finger = -1;
      dragX = dragY = null;
      externalGoal = null;
      stop();
    }
  };

  const measure = (preferredBtn = null, forceStyleRead = false) => {
    const el = preferredBtn || getOptionButtons().find(isBtnSelected);
    if (!el) return null;
    if (root.id === 'roleNavTrack' && !thumbEl.classList.contains('is-visible')) return null;
    const a = root.getBoundingClientRect();
    const b = el.getBoundingClientRect();
    if (a.width < 2 || a.height < 2 || b.width < 2 || b.height < 2) return null;
    const rw = root.offsetWidth;
    const rh = root.offsetHeight;
    const sx = rw > 2 ? a.width / rw : 1;
    const sy = rh > 2 ? a.height / rh : 1;

    const theme = document.documentElement.getAttribute('data-theme') || '';
    const mem = document.body.classList.contains('is-memory-mode') ? '1' : '0';
    const nextStyleKey = `${theme}|${mem}|${root.id}`;
    if (forceStyleRead || cachedStyleKey !== nextStyleKey) {
      const rootCs = getComputedStyle(root);
      const lensColorVar = rootCs.getPropertyValue('--lg-tabs-lens-color').trim();
      const thumbBg = isVisibleColor(lensColorVar) ? lensColorVar : getComputedStyle(thumbEl).backgroundColor;
      const c = engine.resolveColor(isVisibleColor(thumbBg) ? thumbBg : 'white');
      color = [c[0], c[1], c[2]];

      const surfVar = rootCs.getPropertyValue('--lg-tabs-surface-color').trim();
      const s = engine.resolveColor(isVisibleColor(surfVar) ? surfVar : surfaceColorOf(root.parentElement));
      surface = [s[0], s[1], s[2]];

      const troughEl = root.querySelector('.lg-dual-pill-trough');
      let trackCss = troughEl ? getComputedStyle(troughEl).backgroundColor : rootCs.backgroundColor;
      if (!isVisibleColor(trackCss) && root.classList.contains('rb-ios-track')) {
        trackCss = getComputedStyle(root, '::before').backgroundColor;
      }
      const t = engine.resolveColor(isVisibleColor(trackCss) ? trackCss : 'transparent');
      track = [lerp(s[0], t[0], t[3]), lerp(s[1], t[1], t[3]), lerp(s[2], t[2], t[3])];

      const st = getComputedStyle(el);
      if (!active) selectedColor = st.color;
      cachedStyleKey = nextStyleKey;
    }

    const w = b.width / sx;
    const bh = b.height / sy;
    const h = lensGlassEl?.offsetHeight || thumbEl.offsetHeight || bh;
    let r = forcePill ? null : cornerOf(lensGlassEl || thumbEl, w, h);
    if (!forcePill && r >= Math.min(w, h) / 2 - 0.5) r = null;

    return {
      x: (b.left - a.left) / sx + w / 2,
      y: (b.top - a.top) / sy + bh / 2,
      w,
      h,
      r
    };
  };

  const syncToButton = (activeBtn, opts = {}) => {
    const immediate = Boolean(opts.immediate);
    const keepColor = selectedColor;
    const old = target;
    let btn = activeBtn;
    let next = null;

    if (btn && cachedOptionBoxes && cachedOptionBoxes.length >= 2 && target && cachedStyleKey) {
      const hit = cachedOptionBoxes.find((o) => o.el === btn);
      if (hit) {
        next = { x: hit.x, y: hit.y, w: hit.w, h: hit.h, r: target.r };
        placeThumb(hit.leftInRoot, hit.w);
      }
    }

    if (!next) {
      if (!btn) btn = getOptionButtons().find(isBtnSelected);
      if (!btn) return;
      if (root.id === 'roleNavTrack' && !thumbEl.classList.contains('is-visible')) return;
      const btnLeft = btn.offsetLeft;
      const btnW = btn.offsetWidth;
      if (!(btnW > 0)) return;
      next = measure(btn);
      if (!next) return;
      if (!cachedOptionBoxes || cachedTrackOffsetW !== root.offsetWidth) {
        refreshCachedGeometry();
      }
      placeThumb(btnLeft, btnW);
    }

    if (!lastOptionsPaintKey || computeOptionsPaintKey() !== lastOptionsPaintKey) {
      optionsPaintDirty = true;
    }

    if (apart) {
      apart = false;
      leaving = false;
      delete root.dataset.glassApart;
      clearTimeout(graceTimer);
      cancelFade();
    }

    const same = Boolean(
      old &&
      Math.abs(next.x - old.x) < 0.5 &&
      Math.abs(next.y - old.y) < 0.5 &&
      Math.abs(next.w - old.w) < 0.5 &&
      Math.abs(next.h - old.h) < 0.5 &&
      next.r === old.r
    );
    if (same && !active) {
      target = next;
      return;
    }

    const canAnimate = !immediate && !byKey && Boolean(old) && (view.visible || (cachedTrackOffsetW > 2 && root.isConnected) || isLayoutVisible()) && !isReducedOrSolid();
    if (!canAnimate) {
      target = next;
      if (active && !pressed) stop();
      return;
    }

    selectedColor = keepColor;
    view.visible = true;
    start();
    target = next;
    engine.wake();
  };

  const setExternalProgress = (rawProgress, opts = {}) => {
    const isActive = Boolean(opts.active);
    const immediate = Boolean(opts.immediate);
    const isPressed = Boolean(opts.pressed);
    const p = Math.max(0, Math.min(1, Number(rawProgress) || 0));

    if (immediate || isReducedOrSolid()) {
      const btns = getOptionButtons();
      if (btns.length < 2) return;
      const first = btns[0];
      const last = btns[btns.length - 1];
      placeThumb(lerp(first.offsetLeft, last.offsetLeft, p), lerp(first.offsetWidth, last.offsetWidth, p));
      pressed = false;
      externalGoal = null;
      const sel = btns.find(isBtnSelected) || (p >= 0.5 ? last : first);
      target = measure(sel);
      if (active) stop();
      return;
    }

    const boxes = (cachedOptionBoxes && cachedOptionBoxes.length >= 2 && cachedTrackOffsetW > 0)
      ? cachedOptionBoxes
      : optionBoxes();
    if (boxes.length < 2) return;

    const firstBox = boxes[0];
    const lastBox = boxes[boxes.length - 1];
    if (!active || isActive || 'glassMoving' in root.dataset) {
      placeThumb(lerp(firstBox.leftInRoot, lastBox.leftInRoot, p), lerp(firstBox.w, lastBox.w, p));
    }

    if (!isActive) {
      pressed = false;
      externalGoal = null;
      const oldTarget = target;
      const hit = boxes.find((o) => isBtnSelected(o.el)) || (p >= 0.5 ? boxes[boxes.length - 1] : boxes[0]);
      if (hit) {
        const nextTarget = { x: hit.x, y: hit.y, w: hit.w, h: hit.h, r: target ? target.r : null };
        if (!active && oldTarget && Math.hypot(nextTarget.x - oldTarget.x, nextTarget.y - oldTarget.y) > 0.5 && !isReducedOrSolid()) {
          view.visible = true;
          start();
          target = nextTarget;
          engine.wake();
          return;
        }
        target = nextTarget;
      }
      if (active) {
        view.visible = true;
        engine.wake();
      }
      return;
    }

    if (!target) {
      const btns = getOptionButtons();
      target = measure(btns.find(isBtnSelected) || btns[0]);
    }
    if (!target) return;

    const gx = lerp(firstBox.x, lastBox.x, p);
    const gy = lerp(firstBox.y, lastBox.y, p);
    const gw = lerp(firstBox.w, lastBox.w, p);
    const gh = lerp(firstBox.h, lastBox.h, p);
    externalGoal = { x: gx, y: gy, w: gw, h: gh, r: target.r };
    pressed = isPressed;
    view.visible = true;
    if (!active) {
      if (!lastOptionsPaintKey) optionsPaintDirty = true;
      active = true;
      place(externalGoal);
      press.x = 0;
      press.v = 0;
    }
    engine.wake();
  };

  // Pointer interactions: faithful to upstream glass-lens.tsx (tap to slide, hold 100ms to bud, drag across)
  let downX = 0;
  let downY = 0;
  let moved = false;

  const localX = (e) => e.clientX - root.getBoundingClientRect().left;

  const appear = () => {
    holdTimer = 0;
    if (!pressed || active || !target || !(view.visible || isLayoutVisible())) return;
    const x = dragX ?? downX;
    const all = refreshCachedGeometry();
    const near = nearest(x, downY, all);
    if (!near) return;
    const xs = all.map((o) => o.x);
    if (!xs.length) return;
    view.visible = true;
    optionsPaintDirty = true;
    place({ x: clamp(x, Math.min(...xs), Math.max(...xs)), y: near.y, w: near.w, h: near.h, r: target.r });
    bud.x = 0;
    bud.v = 0;
    press.x = 1;
    press.v = 0;
    apart = true;
    active = true;
    dragX = x;
    dragY = downY;
    lastHapticBtn = near.el;
    root.dataset.glassApart = '';
    cancelFade();
    fade = thumbEl.animate(
      [{ opacity: getComputedStyle(thumbEl).opacity }, { opacity: 0 }],
      { duration: 140, easing: 'ease-out', fill: 'both' }
    );
    engine.wake();
  };

  const leave = () => {
    graceTimer = 0;
    if (!apart || pressed) return;
    leaving = true;
    try { fade?.reverse(); } catch (_) {}
    engine.wake();
  };

  const onMove = (e) => {
    if (e.pointerId !== finger) return;
    const rect = cachedRootBox || root.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (!moved) {
      const dx = x - downX;
      const dy = y - downY;
      if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx) * 1.2) {
        finger = -1;
        pressed = false;
        dragX = dragY = null;
        clearTimeout(holdTimer);
        holdTimer = 0;
        removeEventListener('pointermove', onMove);
        removeEventListener('pointerup', onUp);
        removeEventListener('pointercancel', onUp);
        if (active) engine.wake();
        return;
      }
      if (Math.abs(dx) < 4) return;
      moved = true;
    }
    dragX = x;
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = 0;
      appear();
    }
    const near = nearest(x, dragY ?? my.x);
    if (near && near.el !== lastHapticBtn) {
      lastHapticBtn = near.el;
      triggerHaptic('selection', { syncGesture: true });
    }
    engine.wake();
  };

  const onUp = (e) => {
    if (e.pointerId !== finger) return;
    finger = -1;
    removeEventListener('pointermove', onMove);
    removeEventListener('pointerup', onUp);
    removeEventListener('pointercancel', onUp);
    clearTimeout(holdTimer);
    holdTimer = 0;
    pressed = false;
    lastHapticBtn = null;

    if (moved && dragX !== null && e.type === 'pointerup') {
      const near = nearest(dragX, dragY ?? my.x);
      if (near && !isBtnSelected(near.el)) {
        near.el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
        near.el.click();
        suppressClickOnce();
      } else {
        apart = false;
        delete root.dataset.glassApart;
      }
    }

    if (apart) {
      if (e.type === 'pointercancel') leave();
      else graceTimer = window.setTimeout(leave, GRACE);
    }
    dragX = dragY = null;
    engine.wake();
  };

  const onDown = (e) => {
    byKey = false;
    if (e.button !== 0 || finger !== -1 || isReducedOrSolid()) return;
    if (root.id === 'roleNavTrack' && !thumbEl.classList.contains('is-visible')) return;
    const option = e.target instanceof Element ? e.target.closest('button') : null;
    if (!option || option.disabled) return;

    if (!target) target = measure();
    if (!target || !(view.visible || isLayoutVisible())) return;
    view.visible = true;

    clearTimeout(holdTimer);
    clearTimeout(graceTimer);
    if (leaving) stop();

    pressed = true;
    finger = e.pointerId;
    moved = false;
    externalGoal = null;
    refreshCachedGeometry();
    optionsPaintDirty = true;
    const rootRect = cachedRootBox || root.getBoundingClientRect();
    downX = e.clientX - rootRect.left;
    downY = e.clientY - rootRect.top;
    lastHapticBtn = option;
    triggerHaptic('soft', { syncGesture: true });

    const other = !active && !isBtnSelected(option);
    if (other) {
      holdTimer = window.setTimeout(appear, HOLD);
    } else {
      start();
    }

    addEventListener('pointermove', onMove, { passive: true });
    addEventListener('pointerup', onUp, { passive: true });
    addEventListener('pointercancel', onUp, { passive: true });
    engine.wake();
  };

  const onKey = () => {
    byKey = true;
  };

  root.addEventListener('pointerdown', onDown, { passive: true });
  root.addEventListener('keydown', onKey, { capture: true, passive: true });

  const prevTouchAction = root.style.touchAction;
  root.style.touchAction = root.id === 'mobileExpandedSegmented' ? 'none' : 'pan-y';

  const io = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver(([entry]) => {
      ioVisible = Boolean(entry?.isIntersecting);
      if (!active) view.visible = ioVisible;
      if (ioVisible && !target) {
        const initBtn = getOptionButtons().find(isBtnSelected);
        if (initBtn) {
          placeThumb(initBtn.offsetLeft, initBtn.offsetWidth);
          target = measure(initBtn);
        }
      }
    })
    : null;
  if (io) io.observe(root);

  const ro = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => {
      if (cachedTrackOffsetW === root.offsetWidth && cachedTrackOffsetH === root.offsetHeight) {
        return;
      }
      optionsPaintDirty = true;
      if (active) return;
      refreshCachedGeometry();
      const activeBtn = getOptionButtons().find(isBtnSelected);
      if (activeBtn && activeBtn.offsetWidth > 0) {
        placeThumb(activeBtn.offsetLeft, activeBtn.offsetWidth);
        target = measure(activeBtn);
      }
    })
    : null;
  if (ro) ro.observe(root);

  engine.add(view);

  const initBtn = getOptionButtons().find(isBtnSelected);
  if (initBtn && initBtn.offsetWidth > 0) {
    placeThumb(initBtn.offsetLeft, initBtn.offsetWidth);
    target = measure(initBtn);
    view.visible = isLayoutVisible();
  }

  const ctrl = {
    syncToButton,
    setExternalProgress,
    refreshBounds() {
      if (!root.isConnected || root.offsetWidth <= 2 || active) return;
      cachedRootBox = root.getBoundingClientRect();
      view.visible = isLayoutVisible();
    },
    warmUp() {
      if (isReducedOrSolid() || !root.isConnected) return;
      if (root.offsetWidth <= 2 || root.offsetHeight <= 2) return;
      if (!target) target = measure(null, true);
      if (!target) return;
      place(target);
      refreshCachedGeometry();
      if ((optionsPaintDirty || !lastOptionsPaintKey) && optBackCtx && optFrontCtx) {
        const padX = 16;
        const tall = Math.max(target.h, mh.x);
        const padTop = Math.round(tall * 0.3 + 6);
        const padBottom = Math.round(tall * 1.1 + 8);
        const trackW = cachedTrackOffsetW || root.offsetWidth;
        const trackH = cachedTrackOffsetH || root.offsetHeight;
        const lensBoxW = trackW + 2 * padX;
        const lensBoxH = trackH + padTop + padBottom;
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        const fw = Math.max(2, Math.round(lensBoxW * dpr));
        const fh = Math.max(2, Math.round(lensBoxH * dpr));
        canvas.style.left = `${-padX - root.clientLeft}px`;
        canvas.style.top = `${-padTop - root.clientTop}px`;
        canvas.style.width = `${lensBoxW}px`;
        canvas.style.height = `${lensBoxH}px`;
        if (canvas.width !== fw || canvas.height !== fh) {
          canvas.width = fw;
          canvas.height = fh;
        }
        ctx.clearRect(0, 0, fw, fh);
        if (optBackCanvas.width !== fw || optBackCanvas.height !== fh) {
          optBackCanvas.width = fw;
          optBackCanvas.height = fh;
        }
        if (optFrontCanvas.width !== fw || optFrontCanvas.height !== fh) {
          optFrontCanvas.width = fw;
          optFrontCanvas.height = fh;
        }
        const sx = fw / Math.max(1, lensBoxW);
        const sy = fh / Math.max(1, lensBoxH);
        optBackCtx.setTransform(1, 0, 0, 1, 0, 0);
        optBackCtx.clearRect(0, 0, fw, fh);
        optBackCtx.setTransform(sx, 0, 0, sy, 0, 0);
        optBackCtx.translate(padX, padTop);
        optFrontCtx.setTransform(1, 0, 0, 1, 0, 0);
        optFrontCtx.clearRect(0, 0, fw, fh);
        optFrontCtx.setTransform(sx, 0, 0, sy, 0, 0);
        optFrontCtx.translate(padX, padTop);
        paintOptions(optBackCtx, optFrontCtx, root, selectedColor, through, () => {
          optionsPaintDirty = true;
          if (active) {
            view.dirty = true;
            engine.wake();
          }
        });
        lastOptionsPaintKey = computeOptionsPaintKey();
        optionsPaintDirty = false;
      }
    },
    refreshTheme() {
      cachedStyleKey = '';
      optionsPaintDirty = true;
      view.dirty = true;
      const activeBtn = getOptionButtons().find(isBtnSelected);
      if (activeBtn) {
        selectedColor = getComputedStyle(activeBtn).color;
        if (!active) {
          const refreshed = measure(activeBtn, true);
          if (refreshed) target = refreshed;
        }
      }
      if (active) engine.wake();
    },
    forceStop() {
      clearTimeout(holdTimer);
      clearTimeout(graceTimer);
      finger = -1;
      pressed = false;
      dragX = dragY = null;
      externalGoal = null;
      stop();
    },
    destroy() {
      engine.remove(view);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (io) io.disconnect();
      if (ro) ro.disconnect();
      root.removeEventListener('pointerdown', onDown);
      root.removeEventListener('keydown', onKey, { capture: true });
      removeEventListener('pointermove', onMove);
      removeEventListener('pointerup', onUp);
      removeEventListener('pointercancel', onUp);
      clearTimeout(holdTimer);
      clearTimeout(graceTimer);
      clearTimeout(clickSuppressTimer);
      clearTimeout(colorRefreshTimer);
      cancelFade();
      root.style.touchAction = prevTouchAction;
      delete root.dataset.glassHost;
      delete root.dataset.glassMoving;
      delete root.dataset.glassTraveling;
      delete root.dataset.glassApart;
      delete thumbEl.dataset.glassHighlight;
      controllersByContainer.delete(root);
    }
  };

  controllersByContainer.set(root, ctrl);
  return ctrl;
}
