// GlassSlotLens — Dedicated WebGL2 sliding translucent Liquid Glass lens for `#guess-slots`.
// Powered by the shared `vendor-glass-engine.js` context with a fast local 2D backdrop cache
// (no `drawDom(document.body)`), damped spring physics with velocity-based liquid stretch,
// 0fps at rest, and graceful CSS fallback when WebGL2 is unavailable or lost.

import {
  DESIGN_HEIGHT,
  clamp,
  getGlassEngine,
  lerp,
  stepSpring,
  surfaceColorOf,
} from './vendor-glass-engine.js';

/** Spring configs converted from `{ k: 340, d: 28 }` and `{ k: 300, d: 26 }`. */
const MOVE_SPRING = {
  omega: Math.sqrt(340),
  zeta: 28 / (2 * Math.sqrt(340)),
};
const VIS_SPRING = {
  omega: Math.sqrt(300),
  zeta: 26 / (2 * Math.sqrt(300)),
};

/** Canvas padding around `stageEl` for drop shadow + velocity stretch headroom. */
const PAD_X = 24;
const PAD_Y = 24;

/** Maximum backing-store pixel ratio (matches `vendor-glass-engine.js`). */
const MAX_DPR = 1.5;

/** Theme palettes for translucent Liquid Glass optics. */
const OPTICS_THEME = {
  pearl: {
    baseBg: '#F3F6FA',
    tint: [0.95, 0.98, 1.0],
    borderCss: 'rgba(44, 108, 178, 0.42)',
    borderRgb: [44 / 255, 108 / 255, 178 / 255],
    borderAlpha: 0.42,
    activeWellFill: 'rgba(232, 243, 255, 0.62)',
    activeWellStroke: 'rgba(44, 108, 178, 0.14)',
    filledBg: 'rgba(255, 255, 255, 0.88)',
    filledStroke: 'rgba(15, 23, 42, 0.11)',
    emptyBg: 'rgba(15, 23, 42, 0.045)',
    emptyStroke: 'rgba(15, 23, 42, 0.08)',
    dupBg: 'rgba(255, 232, 236, 0.90)',
    dupStroke: 'rgba(214, 58, 86, 0.45)',
    dupInk: '#be123c',
    ink: '#11161C',
  },
  warm: {
    baseBg: '#FAF3E8',
    tint: [1.0, 0.99, 0.96],
    borderCss: 'rgba(118, 92, 54, 0.38)',
    borderRgb: [118 / 255, 92 / 255, 54 / 255],
    borderAlpha: 0.38,
    activeWellFill: 'rgba(252, 242, 224, 0.64)',
    activeWellStroke: 'rgba(118, 92, 54, 0.15)',
    filledBg: 'rgba(255, 252, 246, 0.88)',
    filledStroke: 'rgba(118, 92, 54, 0.14)',
    emptyBg: 'rgba(118, 92, 54, 0.055)',
    emptyStroke: 'rgba(118, 92, 54, 0.10)',
    dupBg: 'rgba(255, 230, 228, 0.90)',
    dupStroke: 'rgba(196, 62, 68, 0.45)',
    dupInk: '#a62632',
    ink: '#241b13',
  },
};

const NOOP_HANDLE = {
  moveTo() {},
  refreshContent() {},
  refreshTheme() {},
  destroy() {},
};

function currentThemeKey() {
  return document.documentElement.getAttribute('data-theme') === 'warm' ? 'warm' : 'pearl';
}

function roundRectPath(ctx, x, y, w, h, r) {
  const cr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + cr, y);
  ctx.lineTo(x + w - cr, y);
  ctx.arcTo(x + w, y, x + w, y + cr, cr);
  ctx.lineTo(x + w, y + h - cr);
  ctx.arcTo(x + w, y + h, x + w - cr, y + h, cr);
  ctx.lineTo(x + cr, y + h);
  ctx.arcTo(x, y + h, x, y + h - cr, cr);
  ctx.lineTo(x, y + cr);
  ctx.arcTo(x, y, x + cr, y, cr);
  ctx.closePath();
}

function offsetRectInStage(el, stage) {
  let x = 0;
  let y = 0;
  let node = el;
  while (node && node !== stage) {
    x += node.offsetLeft || 0;
    y += node.offsetTop || 0;
    const parent = node.offsetParent;
    if (parent && parent !== stage) {
      x += parent.clientLeft || 0;
      y += parent.clientTop || 0;
    }
    node = parent;
  }
  const w = el.offsetWidth || 0;
  const h = el.offsetHeight || 0;
  if (node !== stage) {
    const sr = stage.getBoundingClientRect();
    const er = el.getBoundingClientRect();
    return {
      x: er.left - sr.left,
      y: er.top - sr.top,
      w: w || er.width,
      h: h || er.height,
    };
  }
  return { x, y, w, h };
}

function readSlotRadius(slotEl, w, h) {
  if (!slotEl) return Math.min(20, w / 2, h / 2);
  const raw = getComputedStyle(slotEl).borderTopLeftRadius;
  const parsed = raw && raw.endsWith('%')
    ? (Math.min(w, h) * parseFloat(raw)) / 100
    : parseFloat(raw);
  const radius = Number.isFinite(parsed) && parsed > 0 ? parsed : 20;
  return Math.min(radius, w / 2, h / 2);
}

/**
 * Attaches a sliding translucent WebGL2 Liquid Glass lens over `#guess-slots`.
 *
 * @param {HTMLElement} stageEl - `.boxes-stage` (`position: relative;`)
 * @param {HTMLElement} slotsEl - `#guess-slots` containing `<button class="box">` slots
 * @param {HTMLElement} lensHostEl - `#slot-glass-lens` (`position: absolute; inset: 0; pointer-events: none; z-index: 2;`)
 * @returns {{ moveTo(slotIndex: number, immediate?: boolean): void, refreshContent(): void, refreshTheme(): void, destroy(): void }}
 */
export function attachGuessSlotLens(stageEl, slotsEl, lensHostEl) {
  if (typeof window === 'undefined' || !stageEl || !slotsEl || !lensHostEl) {
    return NOOP_HANDLE;
  }

  const engine = getGlassEngine();
  const reducedQuery = typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;
  const isReducedMotion = () => Boolean(reducedQuery?.matches);

  // Build lens layer DOM inside lensHostEl.
  const canvas = document.createElement('canvas');
  canvas.setAttribute('data-slot-lens-canvas', '');
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText = 'position:absolute;pointer-events:none;left:0;top:0;width:0;height:0;opacity:0;';

  const cursorEl = document.createElement('span');
  cursorEl.className = 'slot-glass-cursor';
  cursorEl.setAttribute('aria-hidden', 'true');
  cursorEl.style.opacity = '0';

  const fallbackEl = document.createElement('span');
  fallbackEl.className = 'slot-glass-fallback';
  fallbackEl.setAttribute('aria-hidden', 'true');
  fallbackEl.style.opacity = '0';

  lensHostEl.appendChild(canvas);
  lensHostEl.appendChild(fallbackEl);
  lensHostEl.appendChild(cursorEl);

  const ctx = canvas.getContext('2d');

  // Cached local 2D backdrop canvas (no full-DOM snapshot!).
  const backCache = document.createElement('canvas');
  const backCtx = backCache.getContext('2d');

  // Spring state (CSS px relative to stageEl).
  const sx = { x: 0, v: 0 };
  const sw = { x: 0, v: 0 };
  const sh = { x: 0, v: 0 };
  const vis = { x: 0, v: 0 };

  let targetX = 0;
  let targetY = 0;
  let targetW = 0;
  let targetH = 0;
  let targetR = 20;
  let sy = 0;
  let visTarget = 0;
  let activeSlot = -1;
  let hasPosition = false;

  let stageW = Math.max(0, stageEl.offsetWidth || 0);
  let stageH = Math.max(0, stageEl.offsetHeight || 0);
  let themeKey = currentThemeKey();
  let surfaceRgb = [0.953, 0.965, 0.980];
  let surfaceCss = OPTICS_THEME[themeKey].baseBg;
  let borderRgb = OPTICS_THEME[themeKey].borderRgb;
  let borderAlpha = OPTICS_THEME[themeKey].borderAlpha;

  let backdropDirty = true;
  let cacheVersion = 0;
  let uploadedVersion = -1;
  let lastBackW = 0;
  let lastBackH = 0;
  let lastFbW = -1;
  let lastFbH = -1;
  let lastCursorBaseW = 0;

  let ready = false;
  let lost = false;
  let destroyed = false;

  // Initialize live attributes on host.
  lensHostEl.setAttribute('data-lens-x', '0.0');
  lensHostEl.setAttribute('data-lens-active', '0');

  const resolveThemeColors = () => {
    themeKey = currentThemeKey();
    const palette = OPTICS_THEME[themeKey];
    const resolvedBase = engine?.resolveColor(palette.baseBg);
    const base = resolvedBase
      ? [resolvedBase[0], resolvedBase[1], resolvedBase[2]]
      : themeKey === 'warm'
        ? [0.980, 0.953, 0.910]
        : [0.953, 0.965, 0.980];

    const rawSurface = surfaceColorOf(stageEl);
    const resolvedSurface = engine?.resolveColor(rawSurface);
    if (resolvedSurface) {
      const a = resolvedSurface[3];
      surfaceRgb = [
        lerp(base[0], resolvedSurface[0], a),
        lerp(base[1], resolvedSurface[1], a),
        lerp(base[2], resolvedSurface[2], a),
      ];
      surfaceCss = `rgb(${Math.round(surfaceRgb[0] * 255)}, ${Math.round(surfaceRgb[1] * 255)}, ${Math.round(surfaceRgb[2] * 255)})`;
    } else {
      surfaceRgb = base;
      surfaceCss = palette.baseBg;
    }

    const resolvedBorder = engine?.resolveColor(palette.borderCss);
    if (resolvedBorder) {
      borderRgb = [resolvedBorder[0], resolvedBorder[1], resolvedBorder[2]];
      borderAlpha = clamp(resolvedBorder[3] < 0.999 ? resolvedBorder[3] : palette.borderAlpha);
    } else {
      borderRgb = palette.borderRgb;
      borderAlpha = palette.borderAlpha;
    }
  };

  resolveThemeColors();

  const computeTravel = () => {
    const speed = Math.abs(sx.v) / Math.max(40, targetW);
    return clamp(speed * 0.14, 0, 1);
  };

  const syncOverlay = (travel) => {
    if (destroyed) return;
    const opacity = vis.x <= 0.005 && visTarget === 0 ? 0 : clamp(vis.x, 0, 1);
    const opStr = opacity.toFixed(3);

    lensHostEl.setAttribute('data-lens-x', sx.x.toFixed(1));
    lensHostEl.setAttribute('data-lens-active', visTarget > 0.5 ? '1' : '0');

    canvas.style.opacity = opStr;
    cursorEl.style.opacity = opStr;
    fallbackEl.style.opacity = opStr;

    if (!hasPosition || sw.x < 2 || sh.x < 2) return;

    const stretchX = 1 + travel * 0.14;
    const stretchY = 1 - travel * 0.06;

    // Fallback pill follows the exact same spring + velocity stretch.
    const fbW = Math.max(2, targetW || sw.x);
    const fbH = Math.max(2, targetH || sh.x);
    if (Math.abs(fbW - lastFbW) > 0.25 || Math.abs(fbH - lastFbH) > 0.25) {
      lastFbW = fbW;
      lastFbH = fbH;
      fallbackEl.style.width = `${fbW.toFixed(2)}px`;
      fallbackEl.style.height = `${fbH.toFixed(2)}px`;
      fallbackEl.style.borderRadius = `${targetR.toFixed(2)}px`;
    }
    const fbScaleX = (sw.x / fbW) * stretchX;
    const fbScaleY = (sh.x / fbH) * stretchY;
    const fbX = sx.x - fbW / 2;
    const fbY = sy - fbH / 2;
    fallbackEl.style.transform = `translate3d(${fbX.toFixed(2)}px, ${fbY.toFixed(2)}px, 0) scale(${fbScaleX.toFixed(4)}, ${fbScaleY.toFixed(4)})`;

    // Bottom indicator pill rides the exact same spring via translate3d.
    if (!lastCursorBaseW) {
      lastCursorBaseW = cursorEl.offsetWidth || 20;
    }
    const cursorW = lastCursorBaseW || 20;
    const cursorScaleX = clamp((sw.x / 56) * (1 + travel * 0.22), 0.72, 1.4);
    const cursorX = sx.x - cursorW / 2;
    const cursorY = sy + (sh.x * stretchY) / 2 - Math.max(9, sh.x * 0.16);
    cursorEl.style.transform = `translate3d(${cursorX.toFixed(2)}px, ${cursorY.toFixed(2)}px, 0) scaleX(${cursorScaleX.toFixed(4)})`;
  };

  const repaintBackdropCache = () => {
    if (!backCtx) return;
    stageW = Math.max(0, stageEl.offsetWidth || 0);
    stageH = Math.max(0, stageEl.offsetHeight || 0);
    if (stageW < 2 || stageH < 2) return;

    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    const totalW = stageW + PAD_X * 2;
    const totalH = stageH + PAD_Y * 2;
    const devW = Math.max(2, Math.round(totalW * dpr));
    const devH = Math.max(2, Math.round(totalH * dpr));

    if (backCache.width !== devW || backCache.height !== devH) {
      backCache.width = devW;
      backCache.height = devH;
    }

    const palette = OPTICS_THEME[themeKey];
    backCtx.setTransform(1, 0, 0, 1, 0, 0);
    backCtx.clearRect(0, 0, devW, devH);
    backCtx.setTransform(dpr, 0, 0, dpr, PAD_X * dpr, PAD_Y * dpr);

    // Fill with resolved opaque parent surface color.
    backCtx.fillStyle = surfaceCss;
    backCtx.fillRect(-PAD_X, -PAD_Y, totalW, totalH);

    // Paint each `.box` slot and its `.box-digit` glyph in exact stage coordinates.
    const slots = slotsEl.children;
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      if (!slot || slot.nodeType !== 1) continue;
      const r = offsetRectInStage(slot, stageEl);
      if (r.w < 2 || r.h < 2) continue;

      const rad = readSlotRadius(slot, r.w, r.h);
      const isTarget = i === activeSlot;
      const isDup = slot.classList.contains('duplicate');
      const digitEl = slot.querySelector('.box-digit');
      const glyph = (digitEl ? digitEl.textContent : slot.textContent || '').trim();
      const isFilled = slot.classList.contains('filled') || glyph.length > 0;

      roundRectPath(backCtx, r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1, rad);
      if (isDup) {
        backCtx.fillStyle = palette.dupBg;
        backCtx.fill();
        backCtx.lineWidth = 1;
        backCtx.strokeStyle = palette.dupStroke;
        backCtx.stroke();
      } else if (isTarget && !isFilled) {
        backCtx.fillStyle = palette.activeWellFill;
        backCtx.fill();
        backCtx.lineWidth = 1;
        backCtx.strokeStyle = palette.activeWellStroke;
        backCtx.stroke();
      } else if (isFilled) {
        backCtx.fillStyle = palette.filledBg;
        backCtx.fill();
        backCtx.lineWidth = 1;
        backCtx.strokeStyle = palette.filledStroke;
        backCtx.stroke();
      } else {
        backCtx.fillStyle = palette.emptyBg;
        backCtx.fill();
        backCtx.lineWidth = 1;
        backCtx.strokeStyle = palette.emptyStroke;
        backCtx.stroke();
      }

      if (glyph) {
        const cs = getComputedStyle(digitEl || slot);
        const fontWeight = cs.fontWeight || '600';
        const fontSize = cs.fontSize || `${Math.round(r.h * 0.48)}px`;
        const fontFamily = cs.fontFamily || 'ui-monospace, SFMono-Regular, Menlo, monospace';
        backCtx.font = `${fontWeight} ${fontSize} ${fontFamily}`;
        backCtx.textAlign = 'center';
        backCtx.textBaseline = 'middle';
        backCtx.fillStyle = isDup ? palette.dupInk : (cs.color || palette.ink);
        backCtx.fillText(glyph, r.x + r.w / 2, r.y + r.h / 2 + 0.5);
      }
    }

    backdropDirty = false;
    cacheVersion += 1;
  };

  const paintRefractionBack = (back) => {
    const bw = back.canvas.width;
    const bh = back.canvas.height;
    if (backdropDirty || backCache.width < 2 || backCache.height < 2) {
      repaintBackdropCache();
    }
    if (backCache.width < 2 || backCache.height < 2) return false;
    if (uploadedVersion === cacheVersion && lastBackW === bw && lastBackH === bh) {
      return false;
    }
    back.save();
    back.setTransform(1, 0, 0, 1, 0, 0);
    back.clearRect(0, 0, bw, bh);
    back.drawImage(backCache, 0, 0, backCache.width, backCache.height, 0, 0, bw, bh);
    back.restore();
    lastBackW = bw;
    lastBackH = bh;
    uploadedVersion = cacheVersion;
    return true;
  };

  const measureSlot = (idx) => {
    if (idx < 0 || !slotsEl.children || idx >= slotsEl.children.length) return null;
    const slot = slotsEl.children[idx];
    if (!slot || slot.nodeType !== 1) return null;
    const r = offsetRectInStage(slot, stageEl);
    if (r.w < 2 || r.h < 2) return null;
    return {
      cx: r.x + r.w / 2,
      cy: r.y + r.h / 2,
      w: r.w,
      h: r.h,
      r: readSlotRadius(slot, r.w, r.h),
    };
  };

  const view = engine && ctx
    ? {
        canvas,
        ctx,
        dirty: true,
        visible: true,
        button: false,
        cohere: false,
        pull: false,
        choices: false,
        step: (dt, still) => {
          if (destroyed) return false;
          if (still) {
            const changed =
              sx.x !== targetX ||
              sw.x !== targetW ||
              sh.x !== targetH ||
              vis.x !== visTarget ||
              sx.v !== 0 ||
              sw.v !== 0 ||
              sh.v !== 0 ||
              vis.v !== 0;
            sx.x = targetX;
            sw.x = targetW;
            sh.x = targetH;
            vis.x = visTarget;
            sx.v = sw.v = sh.v = vis.v = 0;
            syncOverlay(0);
            if (changed) view.dirty = true;
            return false;
          }

          let moving = false;
          if (hasPosition) {
            const mx = stepSpring(sx, targetX, MOVE_SPRING, dt);
            const mw = stepSpring(sw, targetW, MOVE_SPRING, dt);
            const mh = stepSpring(sh, targetH, MOVE_SPRING, dt);
            moving = mx || mw || mh;
          }
          const mv = stepSpring(vis, visTarget, VIS_SPRING, dt);
          moving = moving || mv;

          const travel = hasPosition ? computeTravel() : 0;
          syncOverlay(travel);
          return moving;
        },
        lens: (refresh) => {
          if (destroyed || lost) return null;
          if (refresh) {
            stageW = Math.max(0, stageEl.offsetWidth || 0);
            stageH = Math.max(0, stageEl.offsetHeight || 0);
            const nextTheme = currentThemeKey();
            if (nextTheme !== themeKey) {
              resolveThemeColors();
            }
            backdropDirty = true;
            if (activeSlot >= 0) {
              const m = measureSlot(activeSlot);
              if (m) {
                targetX = m.cx;
                targetY = m.cy;
                targetW = m.w;
                targetH = m.h;
                targetR = m.r;
                sy = m.cy;
                if (!hasPosition) {
                  sx.x = m.cx;
                  sw.x = m.w;
                  sh.x = m.h;
                  sx.v = sw.v = sh.v = 0;
                  hasPosition = true;
                }
              }
            }
          }

          if (vis.x <= 0.01 && visTarget === 0) {
            if (canvas.width > 0 && canvas.height > 0) {
              ctx.clearRect(0, 0, canvas.width, canvas.height);
            }
            return null;
          }
          if (!hasPosition || stageW < 2 || stageH < 2 || sw.x < 2 || sh.x < 2) {
            return null;
          }

          const travel = computeTravel();
          const hx = (sw.x / 2) * (1 + travel * 0.14);
          const hy = (sh.x / 2) * (1 - travel * 0.06);
          const unit = Math.max(1, targetH || sh.x) / DESIGN_HEIGHT;
          const bevel = 18;
          const radius = Math.min(targetR, hx, hy);
          const palette = OPTICS_THEME[themeKey];
          const stageRect = stageEl.getBoundingClientRect();

          return {
            left: -PAD_X,
            top: -PAD_Y,
            width: stageW + PAD_X * 2,
            height: stageH + PAD_Y * 2,
            unit,
            cx: PAD_X + sx.x,
            cy: PAD_Y + sy,
            hx,
            hy,
            radius,
            bodyX: 0,
            bevel,
            band: bevel * 0.35,
            shadow: 0.08,
            shadowSoftness: 18,
            shadowOffset: 8,
            strength: 1,
            color: palette.tint,
            border: borderRgb,
            borderAlpha,
            borderWidth: 1.25,
            surface: surfaceRgb,
            edgeClear: 0.12,
            cursorLight: false,
            pointerLight: false,
            refraction: {
              paint: paintRefractionBack,
              refract: lerp(44, 56, travel),
              magnify: 0.06,
              dispersion: lerp(0.28, 0.40, travel),
              blurCenter: 0.25,
              blurEdge: 0.85,
              blur: 0.4,
              blurMix: 0.25,
              frost: 0.14,
            },
            screenX: stageRect.left + sx.x,
            screenY: stageRect.top + sy,
          };
        },
        drawn: () => {
          if (destroyed || lost || ready) return;
          ready = true;
          lensHostEl.setAttribute('data-lens-ready', '');
        },
        lost: () => {
          lost = true;
          ready = false;
          uploadedVersion = -1;
          lensHostEl.removeAttribute('data-lens-ready');
          if (canvas.width > 0 && canvas.height > 0) {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
          }
          syncOverlay(0);
        },
      }
    : null;

  if (view && engine) {
    engine.add(view);
  }

  const wakeView = (dirty = true, repaint = true) => {
    if (!view || !engine || destroyed || lost) return;
    if (dirty) view.dirty = true;
    if (repaint) view.repaint = true;
    engine.wake();
  };

  const moveTo = (slotIndex, immediate = false) => {
    if (destroyed) return;
    const prevSlot = activeSlot;

    if (slotIndex < 0 || !slotsEl.children || slotIndex >= slotsEl.children.length) {
      activeSlot = -1;
      visTarget = 0;
      backdropDirty = true;
      if (immediate || isReducedMotion() || !view || lost) {
        vis.x = 0;
        vis.v = 0;
      }
      syncOverlay(computeTravel());
      wakeView(true, true);
      return;
    }

    activeSlot = slotIndex;
    const m = measureSlot(slotIndex);
    visTarget = 1;
    if (prevSlot !== slotIndex) {
      backdropDirty = true;
    }

    if (!m) {
      // Stage is temporarily hidden (`display: none`); wait for ResizeObserver.
      lensHostEl.setAttribute('data-lens-active', '1');
      return;
    }

    const shouldSnap = !hasPosition || vis.x < 0.05 || immediate || isReducedMotion() || !view || lost;
    targetX = m.cx;
    targetY = m.cy;
    targetW = m.w;
    targetH = m.h;
    targetR = m.r;
    sy = m.cy;
    hasPosition = true;

    if (shouldSnap) {
      sx.x = targetX;
      sx.v = 0;
      sw.x = targetW;
      sw.v = 0;
      sh.x = targetH;
      sh.v = 0;
      if (immediate || isReducedMotion() || !view || lost) {
        vis.x = 1;
        vis.v = 0;
      }
    }

    syncOverlay(shouldSnap ? 0 : computeTravel());
    wakeView(true, true);
  };

  const refreshContent = () => {
    if (destroyed) return;
    backdropDirty = true;
    if (activeSlot >= 0) {
      const m = measureSlot(activeSlot);
      if (m) {
        targetX = m.cx;
        targetY = m.cy;
        targetW = m.w;
        targetH = m.h;
        targetR = m.r;
        sy = m.cy;
        if (!hasPosition) {
          sx.x = m.cx;
          sw.x = m.w;
          sh.x = m.h;
          sx.v = sw.v = sh.v = 0;
          hasPosition = true;
          syncOverlay(0);
        }
      }
    }
    wakeView(true, true);
  };

  const refreshTheme = () => {
    if (destroyed) return;
    resolveThemeColors();
    backdropDirty = true;
    uploadedVersion = -1;
    wakeView(true, true);
  };

  const handleResize = () => {
    if (destroyed) return;
    stageW = Math.max(0, stageEl.offsetWidth || 0);
    stageH = Math.max(0, stageEl.offsetHeight || 0);
    lastCursorBaseW = 0;
    backdropDirty = true;
    uploadedVersion = -1;

    if (activeSlot >= 0) {
      const m = measureSlot(activeSlot);
      if (m) {
        targetX = m.cx;
        targetY = m.cy;
        targetW = m.w;
        targetH = m.h;
        targetR = m.r;
        sy = m.cy;
        sx.x = m.cx;
        sx.v = 0;
        sw.x = m.w;
        sw.v = 0;
        sh.x = m.h;
        sh.v = 0;
        hasPosition = true;
        if (!view || lost || isReducedMotion()) {
          vis.x = visTarget;
          vis.v = 0;
        }
        syncOverlay(0);
      }
    }
    wakeView(true, true);
  };

  const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(handleResize) : null;
  if (resizeObserver) {
    resizeObserver.observe(stageEl);
  }

  const handleReducedChange = () => {
    if (destroyed) return;
    if (isReducedMotion()) {
      sx.x = targetX;
      sw.x = targetW;
      sh.x = targetH;
      vis.x = visTarget;
      sx.v = sw.v = sh.v = vis.v = 0;
      syncOverlay(0);
    }
    wakeView(true, true);
  };
  if (reducedQuery?.addEventListener) {
    reducedQuery.addEventListener('change', handleReducedChange);
  }

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    if (resizeObserver) resizeObserver.disconnect();
    if (reducedQuery?.removeEventListener) {
      reducedQuery.removeEventListener('change', handleReducedChange);
    }
    if (view && engine) {
      engine.remove(view);
    }
    if (ctx && canvas.width > 0 && canvas.height > 0) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    canvas.remove();
    cursorEl.remove();
    fallbackEl.remove();
    lensHostEl.removeAttribute('data-lens-ready');
    lensHostEl.removeAttribute('data-lens-active');
    lensHostEl.removeAttribute('data-lens-x');
  };

  return {
    moveTo,
    refreshContent,
    refreshTheme,
    destroy,
  };
}
