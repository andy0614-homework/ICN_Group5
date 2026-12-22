// ============================================================
// GlassSwitch — Vanilla ESM port of bilalgursen/liquid-glass `controls/Switch.tsx`
// Driven by verbatim WebGL2 controls runtime (`js/vendor-glass-controls.js`).
// Zero npm runtime dependencies, 0fps at rest.
// ============================================================

import {
  PRESS,
  drawTrack,
  getGlassRuntime,
  pressedLens,
  saturate,
  scaleOptics,
  sliderOptics,
  stepSpring
} from './vendor-glass-controls.js';
import { triggerHaptic } from './physics.js';

/** Exact upstream Switch.tsx proportions and constants */
const TRACK = { w: 137, h: 60 };
const KNOB = { w: 81, h: 51 };
const PAD = (TRACK.h - KNOB.h) / 2;
const MARGIN = { x: 60, top: 50, bottom: 130 };
const HEIGHTS = { sm: 22, md: 28, lg: 36 };
const FLICK = { speed: 0.11, window: 80 };

const DEFAULT_OPT = {
  size: 'md',
  lensScale: 1.55,
  refraction: 26,
  knobBounce: 0.3
};

const solidMediaQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)')
  : null;

/**
 * Attaches a WebGL2 Liquid Glass Switch onto an existing `<button role="switch">` + track element.
 * Keeps native click flow intact for Safari user-gesture compatibility (e.g. Notification.requestPermission),
 * while supporting full finger drag + velocity flick on the track/button.
 */
export function attachGlassSwitch(buttonEl, options = {}) {
  if (!buttonEl) return null;
  const trackEl = options.trackEl
    || (options.trackSelector ? buttonEl.querySelector(options.trackSelector) : null)
    || buttonEl.querySelector('.rb-push-switch-track');
  if (!trackEl) return null;

  const sizeKey = options.size && HEIGHTS[options.size] ? options.size : DEFAULT_OPT.size;
  const unit = HEIGHTS[sizeKey] / TRACK.h;
  const w = TRACK.w * unit;
  const h = TRACK.h * unit;
  const travel = TRACK.w - KNOB.w - PAD * 2;
  const lensScale = typeof options.lensScale === 'number' ? options.lensScale : DEFAULT_OPT.lensScale;
  const refraction = typeof options.refraction === 'number' ? options.refraction : DEFAULT_OPT.refraction;
  const knobBounce = typeof options.knobBounce === 'number' ? options.knobBounce : DEFAULT_OPT.knobBounce;
  const accentColorOption = options.color || '';
  const isReadOnlyFn = typeof options.isReadOnly === 'function' ? options.isReadOnly : null;

  const readChecked = typeof options.readChecked === 'function'
    ? () => Boolean(options.readChecked(buttonEl))
    : () => buttonEl.getAttribute('aria-checked') === 'true';

  let domOn = readChecked();
  let optimisticOn = null;
  let optimisticTimer = 0;

  const effectiveOn = () => (optimisticOn !== null ? optimisticOn : domOn);

  const sim = {
    pos: { x: domOn ? 1 : 0, v: 0 },
    press: { x: 0, v: 0 },
    pressed: false,
    dragPos: null
  };

  let drag = null;
  let suppressNextClick = false;
  let disposed = false;
  let solidMode = Boolean(solidMediaQuery?.matches);
  let viewHandle = null;

  const canvas = document.createElement('canvas');
  canvas.className = 'rb-glass-switch-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.position = 'absolute';
  canvas.style.pointerEvents = 'none';
  canvas.style.left = `${(-MARGIN.x * unit).toFixed(3)}px`;
  canvas.style.top = `${(-MARGIN.top * unit).toFixed(3)}px`;
  canvas.style.width = `${((TRACK.w + MARGIN.x * 2) * unit).toFixed(3)}px`;
  canvas.style.height = `${((TRACK.h + MARGIN.top + MARGIN.bottom) * unit).toFixed(3)}px`;

  trackEl.appendChild(canvas);

  const spec = {
    width: (TRACK.w + MARGIN.x * 2) * unit,
    height: (TRACK.h + MARGIN.top + MARGIN.bottom) * unit,
    unit,
    cursorLight: true,
    step(dt, reduced) {
      const target = sim.dragPos ?? (effectiveOn() ? 1 : 0);
      if (reduced || solidMode) {
        sim.pos = { x: target, v: 0 };
        sim.press = { x: sim.pressed ? 1 : 0, v: 0 };
        return false;
      }
      const wasResting = sim.pos.x === target && sim.pos.v === 0
        && sim.press.x === 0 && sim.press.v === 0;
      const travelling = sim.dragPos === null && Math.abs(sim.pos.x - target) > 0.08;
      const a = sim.dragPos !== null
        ? stepSpring(sim.pos, target, 40, 1, dt)
        : stepSpring(sim.pos, target, 15, 1 - knobBounce, dt);
      if (!a && sim.dragPos === null && !sim.pressed) {
        sim.press.x = sim.press.v = 0;
        // Draw the regular knob on the landing frame, then let the view sleep.
        return !wasResting;
      }
      const b = stepSpring(
        sim.press,
        sim.pressed || travelling ? 1 : 0,
        PRESS.omega,
        PRESS.zeta,
        dt
      );
      return a || b;
    },
    draw(bg, _fg, tokens) {
      const resolvedAccent = (typeof accentColorOption === 'function' ? accentColorOption() : accentColorOption) || tokens.accent;
      drawTrack(bg, {
        x: MARGIN.x * unit,
        y: (MARGIN.top + TRACK.h / 2) * unit,
        length: w,
        height: h,
        fillEnd: (MARGIN.x + TRACK.w) * unit,
        track: tokens.track,
        accent: resolvedAccent,
        fillOpacity: saturate(sim.pos.x)
      });
      const k = (KNOB.h * lensScale) / 120;
      const o = { ...scaleOptics(sliderOptics, k), refraction, cornerRadius: 999 };
      const lens = pressedLens(
        sim.press.x,
        KNOB,
        { w: KNOB.w * lensScale, h: KNOB.h * lensScale },
        1,
        o
      );
      return {
        ...lens,
        x: MARGIN.x + PAD + KNOB.w / 2 + sim.pos.x * travel,
        y: MARGIN.top + TRACK.h / 2,
        stretchX: 1,
        stretchY: 1,
        shiftX: 0,
        frostCenter: '#ffffff',
        frostEdge: '#e9ebef'
      };
    }
  };

  function clearOptimistic() {
    if (optimisticTimer) {
      clearTimeout(optimisticTimer);
      optimisticTimer = 0;
    }
    optimisticOn = null;
  }

  function setOptimistic(nextVal, fallbackMs = 1200) {
    clearOptimistic();
    optimisticOn = Boolean(nextVal);
    optimisticTimer = window.setTimeout(() => {
      optimisticTimer = 0;
      if (optimisticOn !== null) {
        optimisticOn = null;
        viewHandle?.invalidate();
      }
    }, fallbackMs);
    viewHandle?.invalidate();
  }

  function syncFromDom() {
    const nextDomOn = readChecked();
    if (nextDomOn === domOn && optimisticOn === null) return;
    domOn = nextDomOn;
    clearOptimistic();
    viewHandle?.invalidate();
  }

  function updateReadyClass() {
    trackEl.classList.toggle('is-glass-switch-ready', Boolean(viewHandle) && !solidMode);
  }

  // Neither switch is on the initial map. Keep native click/drag handling
  // live, but do not start a second WebGL context for a closed popover.
  let visibilityObserver;
  let starting = false;
  function ensureView() {
    if (disposed || solidMode || starting || viewHandle) return;
    starting = true;
    visibilityObserver?.disconnect();
    getGlassRuntime()
      .then((runtime) => {
        if (disposed) return null;
        return runtime.createView(canvas, () => spec);
      })
      .then((handle) => {
        if (!handle) return;
        if (disposed) {
          handle.dispose();
          return;
        }
        viewHandle = handle;
        updateReadyClass();
        viewHandle.invalidate();
      })
      .catch(() => {
        trackEl.classList.remove('is-glass-switch-ready');
      });
  }

  if (typeof IntersectionObserver === 'function' && window.matchMedia('(pointer: coarse)').matches) {
    visibilityObserver = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) ensureView();
    });
    visibilityObserver.observe(trackEl);
  } else {
    ensureView();
  }

  const localX = (e) => e.clientX - trackEl.getBoundingClientRect().left;

  const onPointerDown = (e) => {
    if (disposed || solidMode || buttonEl.disabled || (isReadOnlyFn && isReadOnlyFn()) || e.button !== 0 || drag) return;
    const x = localX(e);
    if (typeof buttonEl.setPointerCapture === 'function') {
      try {
        buttonEl.setPointerCapture(e.pointerId);
      } catch (_) {}
    }
    sim.pressed = true;
    drag = {
      id: e.pointerId,
      startX: x,
      startPos: effectiveOn() ? 1 : 0,
      moved: false,
      trail: [{ x, t: e.timeStamp }]
    };
    triggerHaptic('soft');
    viewHandle?.invalidate();
  };

  const onPointerMove = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const x = localX(e);
    drag.trail.push({ x, t: e.timeStamp });
    while (drag.trail.length > 2 && e.timeStamp - drag.trail[0].t > FLICK.window) {
      drag.trail.shift();
    }
    const dx = x - drag.startX;
    if (!drag.moved && Math.abs(dx) < 3) return;
    drag.moved = true;
    sim.dragPos = saturate(drag.startPos + dx / (travel * unit));
    viewHandle?.invalidate();
  };

  const finishPointer = (e) => {
    if (drag && e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    sim.pressed = false;
    if (!d) {
      viewHandle?.invalidate();
      return;
    }
    if (e.type === 'pointercancel') {
      sim.dragPos = null;
      viewHandle?.invalidate();
      return;
    }

    if (!d.moved) {
      sim.dragPos = null;
      // Plain click/tap: animate optimistically while allowing native `click` handler to run.
      setOptimistic(!domOn, 1200);
      viewHandle?.invalidate();
      return;
    }

    const first = d.trail[0];
    const span = e.timeStamp - first.t;
    const speed = span > 0 && span <= FLICK.window * 2 ? (localX(e) - first.x) / span : 0;
    const dragVal = sim.dragPos ?? d.startPos;
    const next = Math.abs(speed) >= FLICK.speed ? speed > 0 : dragVal > 0.5;
    sim.dragPos = null;
    // Prevent native `click` firing right after a drag on `<button>` from double-toggling.
    suppressNextClick = true;
    window.setTimeout(() => { suppressNextClick = false; }, 160);

    if (next !== domOn) {
      setOptimistic(next, 1800);
      triggerHaptic('light');
      if (typeof options.onToggle === 'function') {
        options.onToggle(next);
      }
    } else {
      viewHandle?.invalidate();
    }
  };

  const onClickCapture = (e) => {
    if (suppressNextClick) {
      suppressNextClick = false;
      e.preventDefault();
      e.stopImmediatePropagation();
      e.stopPropagation();
    }
  };

  buttonEl.addEventListener('pointerdown', onPointerDown, { passive: true });
  buttonEl.addEventListener('pointermove', onPointerMove, { passive: true });
  buttonEl.addEventListener('pointerup', finishPointer, { passive: true });
  buttonEl.addEventListener('pointercancel', finishPointer, { passive: true });
  buttonEl.addEventListener('click', onClickCapture, true);

  const attrObserver = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.attributeName === 'aria-checked' || m.attributeName === 'aria-pressed') {
        syncFromDom();
        break;
      }
      if (m.attributeName === 'disabled' && !buttonEl.disabled) {
        // When async push request settles (accepted, dismissed, or denied), snap back cleanly if unchanged.
        syncFromDom();
        break;
      }
    }
  });
  attrObserver.observe(buttonEl, { attributes: true, attributeFilter: ['aria-checked', 'aria-pressed', 'disabled'] });

  return {
    sync: syncFromDom,
    refreshTheme() {
      viewHandle?.invalidate(true);
    },
    setSolidMode(isSolid) {
      solidMode = Boolean(isSolid);
      if (!solidMode && !viewHandle) {
        if (visibilityObserver) {
          visibilityObserver.disconnect();
          visibilityObserver.observe(trackEl);
        } else ensureView();
      }
      updateReadyClass();
      viewHandle?.invalidate();
    },
    dispose() {
      disposed = true;
      visibilityObserver?.disconnect();
      clearOptimistic();
      attrObserver.disconnect();
      buttonEl.removeEventListener('pointerdown', onPointerDown);
      buttonEl.removeEventListener('pointermove', onPointerMove);
      buttonEl.removeEventListener('pointerup', finishPointer);
      buttonEl.removeEventListener('pointercancel', finishPointer);
      buttonEl.removeEventListener('click', onClickCapture, true);
      trackEl.classList.remove('is-glass-switch-ready');
      canvas.remove();
      if (viewHandle) {
        viewHandle.dispose();
        viewHandle = null;
      }
    }
  };
}
