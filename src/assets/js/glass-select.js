// GlassSelect — 1:1 Vanilla ESM port of https://liquidglass.onemorethink.dev/docs/select
// (`GlassSelect` + `GlassPopup` stretch mode + `GLASS_CSS`), driven directly by
// `./vendor-glass-engine.js` and `./vendor-dom-snapshot.js` (zero React / npm build).
// MIT — https://github.com/bilalgursen/liquid-glass

import { drawAround, drawDom } from './vendor-dom-snapshot.js';
import {
  GLOW,
  GLOW_SMALL,
  GOOEY,
  HANDED_ON,
  QUICK,
  SPRINGS,
  TEMPO_CSS,
  clamp,
  getGlassEngine,
  lerp,
  mixRgb,
  rgbCss,
  smooth,
  stepSpring,
  surfaceColorOf,
  tempoOf,
} from './vendor-glass-engine.js';

const DESIGN_HEIGHT = 120;
/** The control is GlassButton's glass: its tint, no frost, its light and shadow. */
const TINT = 0.6;
/**
 * The surface wears the glass of everything that opens over the page:
 * 60% tint, 10.25 px frost, 1.5x saturation, edge-tight bend.
 */
const CARD = {
  tint: 0.6,
  darkTint: 0.6,
  dark: [0, 0, 0],
  blur: 10.25,
  frostMix: 0.89,
  frostEdge: 1.15,
  saturation: 1.5,
  bendCurve: 12,
  bendDepth: 0.7,
};
/** The surface has no light of its own: this 0.3 px line draws its edge. */
const LINE = { alpha: 0.08, darkAlpha: 0.79, width: 0.3 };
/** Room around the trigger's own canvas, and around the popup's. */
const TRIGGER_PAD = 16;
/** How far (px) the control's canvas reaches past the seam, under the popup's. */
const SEAM_OVERLAP = 1;
const PAD = 28;
const PAD_BOTTOM = 56;
const TUNE = GOOEY;
const ITEMS = ':is([role=option],[role=menuitem],[data-glass-item])';
/** After the eighth option starts to rise, the rest rise with it. */
const LAST_STAGGERED_PLACE = 7;
const itemRevealEnd = (place) => Math.min(place, LAST_STAGGERED_PLACE) * TUNE.itemsGap + Math.max(TUNE.itemsFade, 0.01);
/** What lights the surface where it is pressed. */
const PICKS = ':is([role=option],[role=menuitem],[data-glass-item],[data-glass-pick])';
const LIST = ':is([role=listbox],[role=menu],[data-glass-list])';
/** Closing, a stretching surface's list is gone this long (seconds) ahead of the glass. */
const LIST_OUT = 0.07;
const RIDE = ['--glass-ride-x', '--glass-ride-y', '--glass-zoom', '--glass-clip', '--glass-soft'];
/** The bridge forms fast; once the thread has broken, what is left of the tension lets go at once. */
const ATTACH = { omega: 28, zeta: 1 };
const LET_GO = { omega: 16, zeta: 1 };
/** How far through the opening the near edge has crossed the gap, and the list shows. */
const NEAR_EDGE = 0.3;
/** Closed, the control answers the pointer as GlassButton does (GlassLayer's own values). */
const PRESS_SCALE = 1.08;
const HOVER_SCALE = 1.04;
const HOVER_GROW = 0.08;
const MAX_GROW_PX = 6;
/** Once the popup is back inside it, the control swells as if hovered for this long (seconds), then lets go. */
const SETTLE = 0.16;
/** Each letter of a returning label (kept verbatim for upstream CSS parity). */
const LETTER = { duration: 0.4, gap: 0.01, blur: 10 };

const SETTLE_QUEUE = { after: 120, apart: 50 };
let settleFrom = 0;
let movedAt = 0;

function whenSettled(hold, take) {
  const settle = () => {
    const wait = Math.max(settleFrom, movedAt + SETTLE_QUEUE.after) - performance.now();
    if (wait > 0) return hold(window.setTimeout(settle, wait));
    settleFrom = performance.now() + SETTLE_QUEUE.apart;
    hold(0);
    take();
  };
  hold(window.setTimeout(settle, SETTLE_QUEUE.after));
}

/** Verbatim GLASS_CSS from glass-layer.tsx */
const GLASS_CSS = `
${TEMPO_CSS}
/* Layered, so a utility class on the host (absolute, fixed) still wins over relative. */
@layer components{:where([data-glass-host]){position:relative;isolation:isolate}}
/* Unlayered on purpose: once the glass draws, it must beat the host's own fill utilities. */
/* No grey flash on a tap: the glass answers the press itself. */
[data-glass-host],[data-glass-anchor]{-webkit-tap-highlight-color:transparent}
[data-glass-host][data-glass-ready]{background:transparent!important;border-color:transparent!important;box-shadow:none!important;-webkit-backdrop-filter:none!important;backdrop-filter:none!important}
@keyframes glass-marquee{to{transform:translateX(-50%)}}
[data-glass-marquee]{animation:glass-marquee var(--glass-marquee-duration,5s) linear infinite}
/* Swapped labels and icons rise from a soft blur; a check draws itself in. */
@keyframes glass-in{from{opacity:0;filter:blur(3px);transform:translateY(4px)}}
[data-glass-in]{animation:glass-in var(--glass-swap-time,.38s) var(--glass-swap-ease,cubic-bezier(.2,.8,.2,1)) both}
/* What a button says changes letter by letter, each letter out of a blur and the dark (GlassSwap). */
@keyframes glass-letter{from{opacity:0;filter:blur(10px) brightness(0)}}
[data-glass-letter]{animation:glass-letter var(--glass-letter-time,.4s) var(--glass-letter-ease,ease-out) both;animation-delay:calc(var(--glass-c,0) * .01s)}
@keyframes glass-draw{from{stroke-dashoffset:25}}
[data-glass-draw]{stroke-dasharray:25;animation:glass-draw .42s cubic-bezier(.65,0,.35,1) .12s both}
@keyframes glass-spin{to{transform:rotate(1turn)}}
[data-glass-spin]{animation:glass-spin .8s linear infinite}
[data-glass-ready] [data-glass-fallback]{visibility:hidden}
/* A hidden fallback stops moving too. */
[data-glass-ready] [data-glass-fallback] [data-glass-marquee]{animation:none}
/* Reduced motion keeps what is not movement: a swap fades, a spinner breathes instead of turning. */
@keyframes glass-fade{from{opacity:0}}
@keyframes glass-breathe{50%{opacity:.35}}
@media (prefers-reduced-motion:reduce){[data-glass-marquee],[data-glass-draw]{animation:none}[data-glass-in],[data-glass-letter]{animation:glass-fade .15s ease-out both}[data-glass-spin]{animation:glass-breathe 1.6s ease-in-out infinite}}
`;

/** Verbatim CSS from glass-popup.tsx */
const CSS = `
${TEMPO_CSS}
${[...RIDE, '--glass-list-lit'].map((name) => `@property ${name}{syntax:'*';inherits:false}`).join('\n')}
[data-glass-popup]{isolation:isolate;overflow:visible!important;background:transparent}
[data-glass-popup][data-glass-off]{background:rgb(255 255 255 / .86);border:1px solid rgb(0 0 0 / .1);-webkit-backdrop-filter:blur(16px);backdrop-filter:blur(16px)}
:is(.dark,[data-theme=dark]) [data-glass-popup][data-glass-off]{background:rgb(23 23 23 / .86);border-color:rgb(255 255 255 / .14)}
[data-glass-popup]:not([data-glass-off]) :is([role=listbox],[role=menu],[data-glass-list]){opacity:var(--glass-out,0)}
[data-glass-popup]:not([data-glass-off]) :is([role=option],[role=menuitem],[data-glass-item]){--glass-in:clamp(0,calc((var(--glass-items,0) - min(var(--glass-i,0),${LAST_STAGGERED_PLACE}) * var(--glass-gap)) / var(--glass-fade)),1);opacity:calc(var(--glass-base,1) * var(--glass-in));translate:0 calc((1 - var(--glass-in)) * 6px)}
[data-glass-popup] :is([role=option],[role=menuitem],[data-glass-item])[data-disabled]{--glass-base:.4}
[data-glass-popup][data-glass-arriving] :is([role=listbox],[role=menu],[data-glass-list]){overflow:hidden}
[data-glass-popup][data-glass-off] :is([role=listbox],[role=menu],[data-glass-list]){transition:opacity .16s ease}
[data-glass-popup][data-glass-off]:is([data-starting-style],[data-ending-style]) :is([role=listbox],[role=menu],[data-glass-list]){opacity:0}
[data-glass-anchor]>:not(canvas){translate:0 var(--glass-sway-y,0px);scale:var(--glass-sway-sx,1) var(--glass-sway-sy,1);filter:var(--glass-lit,none)}
[data-glass-popup]:not([data-glass-off]) :is([role=listbox],[role=menu],[data-glass-list]){translate:var(--glass-ride-x,0px) var(--glass-ride-y,0px);scale:var(--glass-zoom,1);clip-path:var(--glass-clip,none);filter:var(--glass-list-lit,) var(--glass-soft,)}
[data-glass-anchor][data-glass-morphing]>:not(canvas){filter:var(--glass-lit,) blur(var(--glass-label-blur,0px)) opacity(var(--glass-label,1))}
[data-glass-hold]{position:absolute;width:0;height:0;opacity:1;pointer-events:none}
[data-glass-card-shadow]{position:absolute;inset:0;z-index:-2;border-radius:inherit;pointer-events:none;opacity:0;box-shadow:0 20px 48px oklch(0 0 0 / .105),0 3px 10px oklch(0 0 0 / .045)}
[data-glass-popup][data-glass-tone=dark]>[data-glass-card-shadow]{box-shadow:0 22px 55px oklch(0 0 0 / .34)}
[data-glass-popup][data-glass-off]>[data-glass-card-shadow]{opacity:1!important}
[data-glass-anchor][data-glass-label=in] :is([data-glass-char],svg){animation:glass-char var(--glass-letter-time,${LETTER.duration}s) var(--glass-letter-ease,ease-out) both;animation-delay:calc(var(--glass-at,0s) + var(--glass-c,0) * ${LETTER.gap}s)}
[data-glass-anchor][data-glass-morphing] :is([data-glass-char],svg){opacity:0}
@keyframes glass-char{from{opacity:0;filter:blur(${LETTER.blur}px) brightness(0)}to{opacity:1;filter:blur(0) brightness(1)}}
@keyframes glass-char-fade{from{opacity:0}}
@keyframes glass-hold{to{opacity:0}}
[data-glass-popup]:not([data-glass-off])[data-ending-style]>[data-glass-hold]{animation:glass-hold 60s linear forwards}
@media (prefers-reduced-motion:reduce){
[data-glass-anchor]:not([data-glass-label=in]) :is([data-glass-char],svg){opacity:1!important;animation:none!important}
[data-glass-anchor][data-glass-label=in] :is([data-glass-char],svg){animation:glass-char-fade .15s ease-out both!important}
[data-glass-popup]:not([data-glass-off])[data-ending-style]>[data-glass-hold]{animation:none}
}
`;

/** Exact GlassSelect trigger, popup content, list and item geometry & colors. */
const SELECT_CSS = `
.lg-select-trigger {
  position: relative;
  isolation: isolate;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 48px;
  width: 100%;
  cursor: pointer;
  border-radius: 9999px;
  border: 1px solid rgba(0, 0, 0, 0.1);
  background: rgba(255, 255, 255, 0.6);
  padding: 0 16px 0 20px;
  font-family: inherit;
  font-size: 15px;
  font-weight: 500;
  line-height: 1.2;
  color: #171717;
  outline: none;
  user-select: none;
  -webkit-user-select: none;
  box-shadow: none;
  transform: none !important;
  filter: none !important;
  transition: none !important;
}
.lg-select-trigger:not(:disabled):hover,
.lg-select-trigger:not(:disabled):active,
.lg-select-trigger[data-pressed="true"] {
  transform: none !important;
  filter: none !important;
  transition: none !important;
}
.lg-select-trigger:focus-visible {
  outline: 2px solid #3291FF;
  outline-offset: 2px;
}
.lg-select-trigger:disabled,
.lg-select-trigger[aria-disabled="true"] {
  cursor: not-allowed;
  opacity: 0.4;
}
.lg-select-trigger[data-glass-tone="dark"] {
  color: #ffffff;
}
.lg-select-trigger[data-glass-tone="light"] {
  color: #171717;
}
:is(.dark, [data-theme="dark"]) .lg-select-trigger:not([data-glass-ready]) {
  border-color: rgba(255, 255, 255, 0.15);
  background: rgba(255, 255, 255, 0.1);
  color: #ffffff;
}
.lg-select-value {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  pointer-events: none;
}
.lg-select-chevron {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  opacity: 0.6;
  pointer-events: none;
}
.lg-select-popup {
  position: fixed;
  z-index: 960;
  box-sizing: border-box;
  border-radius: 24px;
  padding: 6px;
  font-family: var(--font, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
  font-size: 15px;
  line-height: 1.2;
  color: #171717;
  outline: none;
  margin: 0;
}
.lg-select-popup[data-glass-tone="dark"] {
  color: #ffffff;
}
.lg-select-popup[data-glass-tone="light"] {
  color: #171717;
}
.lg-select-list {
  max-height: 288px;
  overflow-y: auto;
  border-radius: 18px;
  outline: none;
  box-sizing: border-box;
}
.lg-select-item {
  position: relative;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  height: 40px;
  padding: 0 14px;
  border-radius: 16px;
  font-weight: 500;
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
  outline: none;
}
.lg-select-item[data-disabled] {
  cursor: not-allowed;
  opacity: 0.4;
}
.lg-select-item[data-highlighted] {
  background: rgba(0, 0, 0, 0.08);
}
:is(.dark, [data-theme="dark"]) .lg-select-item[data-highlighted],
.lg-select-popup[data-glass-tone="dark"] .lg-select-item[data-highlighted] {
  background: rgba(255, 255, 255, 0.12);
}
.lg-select-item[data-selected] {
  font-weight: 600;
}
`;

let stylesInjected = false;
function ensureStyles() {
  if (stylesInjected || typeof document === 'undefined') return;
  if (document.querySelector('style[data-liquid-glass-select]')) {
    stylesInjected = true;
    return;
  }
  const style = document.createElement('style');
  style.setAttribute('data-liquid-glass-select', '');
  style.textContent = `${GLASS_CSS}\n${CSS}\n${SELECT_CSS}`;
  document.head.appendChild(style);
  stylesInjected = true;
}

const CANVAS_STYLE = 'position:absolute;z-index:-1;max-width:none;pointer-events:none;width:0;height:0;';

const newPage = () => ({
  canvas: document.createElement('canvas'),
  ctx: null,
  key: '',
  at: 0,
  stale: true,
  fill: '',
  size: '',
  left: 0,
  top: 0,
  sx: 0,
  sy: 0,
  pinned: [],
  rigid: false,
  scrolled: false,
  timer: 0,
});

const prefersReducedMotionQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-reduced-motion: reduce)')
  : null;

const isReducedMotion = () => Boolean(prefersReducedMotionQuery?.matches);

/** Verbatim port of `createMorph` (`opening: 'stretch'`, `matchWidth: true`) from glass-popup.tsx. */
function createMorph(matchWidth = true) {
  let tempo;
  const quick = () => tempoOf(tempo) === 'quick';
  let engine = null;
  let host = null;
  let content = null;
  let holdEl = null;
  let triggerView = null;
  let panelView = null;
  let panelPage = null;

  const open = { x: 0, v: 0 };
  const bridge = { x: 0, v: 0 };
  const recoil = { x: 0, v: 0 };
  // The control's own swell under the pointer, while the popup is shut.
  const swPress = { x: 0, v: 0 };
  const swX = { x: 0, v: 0 };
  const swY = { x: 0, v: 0 };
  const swScale = { x: 1, v: 0 };
  // The light a press lets in.
  const glow = { x: 0, v: 0 };
  const glowSpread = { x: 0, v: 0 };
  const glowAt = { x: 0, y: 0 };
  let glowHold = 0;
  let glowWide = false;
  let glowList = false;
  let glowSmall = 0;
  const smallness = (width, height) => 1 - smooth(2, 2.4, width / Math.max(height, 1));
  const glowTune = () => {
    if (glowSmall <= 0) return GLOW;
    if (glowSmall >= 1) return GLOW_SMALL;
    const mixed = { ...GLOW };
    for (const key of Object.keys(mixed)) mixed[key] = lerp(GLOW[key], GLOW_SMALL[key], glowSmall);
    return mixed;
  };
  let glowLevel = 0;
  let hovered = false;
  let pressed = false;
  let byKey = false;
  let wasOpen = false;
  let settle = 0;
  let wasShut = true;
  let moving = false;
  let joined = false;
  let wasJoined = false;
  let pushed = false;
  let snapped = false;
  let rec = [];
  let recT = 0;
  let rewind = null;
  let panelDrawn = false;
  let ready = false;
  let dir = 1;
  let surface = [1, 1, 1];
  let tint = [1, 1, 1];
  let cover = TINT;
  let cardCover = CARD.tint;
  let cardTint = [1, 1, 1];
  let lightTone = true;
  let panelRadius = 24;

  let onReleased = null;

  const isOpen = () => !!content && content.hasAttribute('data-open') && !content.hasAttribute('data-ending-style');
  const release = () => {
    holdEl?.getAnimations?.().forEach((a) => {
      try { a.finish(); } catch (_) {}
    });
    if (onReleased && content?.hasAttribute('data-ending-style')) onReleased();
  };

  let reveal = 0;
  let out = 0;
  let lastPlace = -1;
  let placed = -1;

  const stepItems = (goal, dt, still, fixed) => {
    if (!content) return false;
    if (fixed !== undefined) {
      reveal = fixed;
      out = Math.max(0, out - dt / LIST_OUT);
    } else if (still) {
      reveal = goal ? 99 : 0;
      out = goal;
    } else if (goal) {
      out = 1;
      if (open.x > TUNE.itemsAt) reveal = Math.min(reveal + dt, 99);
    } else {
      out = Math.max(0, out - dt / LIST_OUT);
      if (!out) reveal = 0;
    }
    const st = content.style;
    const put = (name, value) => {
      if (st.getPropertyValue(name) !== value) st.setProperty(name, value);
    };
    const items = content.querySelectorAll(ITEMS);
    const count = items.length;
    if (reveal === 0) lastPlace = -1;
    else if (lastPlace < 0 || count !== placed) {
      lastPlace = 0;
      placed = count;
      for (const el of items) {
        lastPlace = Math.max(
          lastPlace,
          parseFloat(el.style.getPropertyValue('--glass-i') || getComputedStyle(el).getPropertyValue('--glass-i')) || 0,
        );
      }
    }
    const fade = Math.max(TUNE.itemsFade, 0.01);
    const revealEnd = itemRevealEnd(Math.max(lastPlace, count));
    put('--glass-items', (lastPlace < 0 ? reveal : Math.min(reveal, revealEnd)).toFixed(3));
    put('--glass-out', out.toFixed(3));
    put('--glass-gap', String(TUNE.itemsGap));
    put('--glass-fade', String(fade));
    const arriving = (!!goal || fixed !== undefined) && reveal < revealEnd;
    if (arriving !== ('glassArriving' in content.dataset)) {
      if (arriving) content.dataset.glassArriving = '';
      else delete content.dataset.glassArriving;
    }
    return goal ? arriving : out > 0;
  };

  const written = new WeakMap();
  const write = (el, name, value) => {
    let last = written.get(el);
    if (!last) written.set(el, (last = {}));
    if (last[name] === value) return;
    last[name] = value;
    el.style.setProperty(name, value);
  };

  let listEl = null;
  const listOf = () => (listEl?.isConnected && content?.contains(listEl) ? listEl : (listEl = content?.querySelector(LIST) ?? null));
  const panelRect = () => {
    const c = content?.getBoundingClientRect();
    return c && c.width > 2 && c.height > 2 ? c : null;
  };

  const dirty = () => {
    if (triggerView) triggerView.dirty = true;
    if (panelView) panelView.dirty = true;
    engine?.wake();
  };

  const light = (x, y, gain = 1, inList = false, wide = !inList && !isOpen()) => {
    if (!host) return;
    const r = host.getBoundingClientRect();
    if (glow.x < 0.08) glowSpread.x = glowSpread.v = 0;
    const reach = inList ? Infinity : 0.5;
    glowAt.x = x === undefined ? 0 : clamp(x - (r.left + r.width / 2), -r.width * reach, r.width * reach);
    glowAt.y = y === undefined ? 0 : clamp(y - (r.top + r.height / 2), -r.height * reach, r.height * reach);
    glowSmall = smallness(host.offsetWidth, host.offsetHeight);
    const tune = glowTune();
    glowLevel = Math.min(Math.max(glow.x, 0) + gain * (inList ? tune.select : 1), tune.stack);
    glowWide = wide;
    glowList = inList;
    glowHold = tune.hold;
  };

  const stepGlow = (dt) => {
    const opening = glowWide && isOpen();
    const tune = glowTune();
    const on = opening ? open.x < tune.coverUntil : pressed || triggerView?.held === true || glowHold > 0;
    glowHold = Math.max(0, glowHold - dt);
    const a = stepSpring(glow, on ? glowLevel : 0, { omega: on ? tune.riseSpeed : opening ? tune.coverFadeSpeed : tune.fadeSpeed, zeta: 1 }, dt);
    const b = stepSpring(glowSpread, on || glow.x > 0.004 ? 1 : 0, { omega: tune.spreadSpeed, zeta: 1 }, dt);
    return glowHold > 0 || a || (b && glow.x > 0.004);
  };

  const maxScale = () => 1 + (2 * MAX_GROW_PX) / Math.max(host?.offsetWidth ?? 1, 1);

  const stepSwell = (dt, still) => {
    if (!host) return false;
    const shut = !isOpen() && open.x < 0.004;
    if (still) {
      swPress.x = swX.x = swY.x = swPress.v = swX.v = swY.v = swScale.v = 0;
      swScale.x = 1;
      glow.x = glow.v = glowSpread.x = glowSpread.v = glowHold = 0;
      if (triggerView) triggerView.grow = 1;
      settle = 0;
      wasShut = shut;
      return false;
    }
    if (shut && !wasShut) settle = SETTLE;
    wasShut = shut;
    const greeting = settle > 0;
    settle = Math.max(0, settle - dt);
    const hov = (hovered || greeting) && shut ? 1 : 0;
    if (triggerView) triggerView.pull = shut;
    const down = (pressed || triggerView?.held === true) && shut;
    const target = down ? Math.min(PRESS_SCALE, maxScale()) : hov ? Math.min(HOVER_SCALE, maxScale()) : 1;
    const a = stepSpring(swPress, down ? 1 : 0, SPRINGS.press, dt);
    const b = stepSpring(swX, hov, SPRINGS.hoverX, dt);
    const c = stepSpring(swY, hov, SPRINGS.hoverY, dt);
    const d = stepSpring(swScale, target, SPRINGS.press, dt);
    if (triggerView) triggerView.grow = swScale.x;
    const e = stepGlow(dt);
    return a || b || c || d || e || greeting;
  };

  const surfaceGlass = () => ({
    frost: cardCover,
    blur: CARD.blur,
    bendCurve: CARD.bendCurve,
    bendDepth: CARD.bendDepth,
    borderAlpha: lightTone ? LINE.alpha : LINE.darkAlpha,
    borderWidth: LINE.width,
    color: cardTint,
    saturation: CARD.saturation,
    borderShade: lightTone ? 0 : 1,
  });

  const measure = () => {
    if (!host) return null;
    const r = host.getBoundingClientRect();
    const sc = Math.max(0.5, Number(swScale.x.toFixed(4)));
    const stretch = { x: triggerView?.pulled?.sx ?? 1, y: triggerView?.pulled?.sy ?? 1 };
    const a = sc === 1 && stretch.x === 1 && stretch.y === 1
      ? r
      : new DOMRect(
          r.left + (r.width - host.offsetWidth) / 2,
          r.top + (r.height - host.offsetHeight) / 2,
          host.offsetWidth,
          host.offsetHeight,
        );
    if (a.width < 2 || a.height < 2) return null;
    glowSmall = smallness(a.width, a.height);
    const sk = lerp(1, Math.min(PRESS_SCALE, maxScale()), clamp(swPress.x, -0.12, 1.15));
    const grow = a.height * HOVER_GROW;
    const c = panelRect();
    const b = clamp(bridge.x, 0, 1.1);
    const rc = Math.round(recoil.x * 128) / 128;
    if (c) dir = c.top < a.top ? -1 : 1;
    const hold = c ? b * smooth(0, 0.6, clamp(open.x)) : 0;
    const body = {
      cx: a.left + a.width / 2,
      cy: a.top + a.height / 2 + dir * (TUNE.triggerSag * hold - TUNE.triggerJolt * rc),
      hx: ((a.width / 2) * sk + grow * swX.x) * stretch.x - 1.5 * hold + 3.2 * rc,
      hy: ((a.height / 2) * sk + grow * swY.x) * stretch.y + hold - 2 * rc,
    };
    let blob;
    let outVal = 0;
    joined = false;
    if (c) {
      const y = clamp(open.x, -0.04, 1.08);
      const t = clamp(y);
      const edge = dir < 0 ? a.top : a.bottom;
      const panelNear = dir < 0 ? c.bottom : c.top;
      const panelFar = dir < 0 ? c.top : c.bottom;
      const jolt = dir * TUNE.panelJolt * rc * smooth(0, 0.35, t);
      const near = lerp(edge - dir * 6, panelNear - dir * TUNE.neckPull * b, smooth(0, NEAR_EDGE, t)) + jolt;
      const far = lerp(edge - dir, panelFar, y) + jolt * 0.5;
      const hx = lerp(a.width * 0.3, c.width / 2, y) * (1 - 0.012 * rc);
      const hy = Math.max(Math.abs(far - near) / 2, 0.5);
      outVal = smooth(0, 48, dir * (far - edge));
      const small = 1 - smooth(2, 2.4, a.width / a.height);
      const k = Math.max(lerp(TUNE.neckSoftness, TUNE.smallNeckSoftness, small) * b * smooth(0, 90, dir * (far - edge)), 0.05);
      joined = k > 2 * Math.max(dir * (near - (body.cy + dir * body.hy)), 0);
      blob = {
        x: lerp(body.cx, c.left + c.width / 2, t) - body.cx,
        y: (near + far) / 2 - body.cy,
        hx,
        hy,
        r: Math.min(lerp(panelRadius, panelRadius * 1.8, b), hx, hy),
        k,
        neck: {
          x: 0,
          w: Math.max(
            a.width * lerp(0.2, 0.6, clamp(b)),
            small * a.height * lerp(TUNE.smallNeck, TUNE.smallNeckWide, clamp(b)),
          ),
        },
        fade: { amount: clamp(TUNE.smallEdgeFade) * small, reach: TUNE.smallEdgeReach },
        material: surfaceGlass(),
      };
    }
    const t = clamp(open.x);
    const card = !c ? 0 : (1 - smooth(0, 0.35, clamp(b))) * smooth(0.35, 0.8, t);
    const sway = {
      y: body.cy - (a.top + a.height / 2),
      sx: 1 + (3.2 * rc - 1.5 * hold) / (a.width / 2),
      sy: 1 + (hold - 2 * rc) / (a.height / 2),
    };
    const ride = c ? 0.75 * dir * TUNE.panelJolt * rc * smooth(0, 0.35, clamp(open.x)) : 0;
    const tune = glowTune();
    const wide = glowWide && blob && tune.cover > 0 ? smooth(0, 1, t) : 0;
    const spreading = clamp(glowSpread.x);
    const reach = a.height * sc * (glowList ? tune.selectReach + tune.selectSpread * spreading : tune.reach + tune.spread * spreading);
    const lit = glow.x > 0.004
      ? {
          x: lerp(glowAt.x, blob?.x ?? 0, wide),
          y: lerp(glowAt.y - sway.y, blob?.y ?? 0, wide),
          r: lerp(reach, Math.max(reach, 2 * tune.cover * Math.hypot(blob?.hx ?? 0, blob?.hy ?? 0)), wide),
          amount: Math.max(0, glow.x) * tune.amount * (glowList ? smooth(Math.min(tune.selectLeave, 0.99), 1, t) : 1),
          blob: glowWide || glowList ? 1 : 0,
          spill: tune.halo,
        }
      : undefined;
    const edge = { hostLeft: host.clientLeft, hostTop: host.clientTop, left: content?.clientLeft ?? 0, top: content?.clientTop ?? 0 };
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const snap = (v) => Math.round(v * dpr) / dpr;
    const seam = { left: snap(a.left), top: snap(a.top), right: snap(a.right), bottom: snap(a.bottom) };
    return { a, c, sc, stretch, seam, body, blob, t, card, out: outVal, sway, ride, lit, edge, parted: card > 0 && !joined };
  };

  let measured = null;
  let fresh = false;
  const shape = () => {
    if (!fresh) {
      fresh = true;
      measured = measure();
      queueMicrotask(() => (fresh = false));
    }
    return measured;
  };

  const carry = (s) => {
    const set = (el, name, value, rest) => {
      if (!el) return;
      if (value === rest) el.style.removeProperty(name);
      else if (el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value);
    };
    const list = listOf();
    set(host, '--glass-sway-y', `${s.sway.y.toFixed(2)}px`, '0.00px');
    set(host, '--glass-sway-sx', s.sway.sx.toFixed(4), '1.0000');
    set(host, '--glass-sway-sy', s.sway.sy.toFixed(4), '1.0000');
    set(list, '--glass-ride-y', `${s.ride.toFixed(2)}px`, '0.00px');
  };

  const lensFor = (box, s, page, repaint, card = 0) => {
    const unit = (s.a.height * s.sc) / DESIGN_HEIGHT;
    return {
      width: box.W,
      height: box.H,
      unit,
      cx: s.body.cx - box.L,
      cy: s.body.cy - box.T,
      hx: s.body.hx,
      hy: s.body.hy,
      radius: 999,
      bodyX: 0,
      blob: s.blob,
      bevel: DESIGN_HEIGHT * 0.42,
      shadow: 0.12 * lerp(0.55, 1, s.t),
      shadowSoftness: 34 * lerp(0.6, 1, s.t),
      shadowOffset: 22 * lerp(0.5, 1, s.t),
      strength: 1 - card,
      tune: {
        bendCurve: lerp(1.6, CARD.bendCurve, card),
        bendDepth: lerp(1, CARD.bendDepth, card),
        saturation: lerp(1, CARD.saturation, card),
        frostEdge: CARD.frostEdge,
        fresnel: 1 - card,
      },
      color: card > 0 ? mixRgb(tint, cardTint, card) : tint,
      border: card > 0 ? (lightTone ? [0, 0, 0] : [1, 1, 1]) : undefined,
      borderAlpha: card > 0 ? card * (lightTone ? LINE.alpha : LINE.darkAlpha) : undefined,
      borderWidth: card > 0 ? LINE.width : undefined,
      surface,
      edgeClear: 0.2,
      cursorLight: card < 0.5,
      glow: s.lit && (s.blob && !s.parted && s.lit.blob
        ? { ...s.lit, halo: { around: 'blob', amount: s.out * s.lit.spill } }
        : s.lit),
      refraction: {
        paint: (back) => {
          const fill = rgbCss(surface);
          const recoloured = fill !== page.fill;
          page.fill = fill;
          back.fillStyle = fill;
          back.fillRect(0, 0, box.W, box.H);
          const target = back.canvas;
          const key = `${target.width}:${target.height}:${box.L}:${box.T}:${Math.round(scrollX)}:${Math.round(scrollY)}`;
          const now = performance.now();
          if (!page.ctx) page.ctx = page.canvas.getContext('2d');
          const region = { left: box.L, top: box.T, right: box.L + box.W, bottom: box.T + box.H };
          const rides =
            page.rigid &&
            page.size === `${target.width}:${target.height}` &&
            Math.abs(box.L - page.left + scrollX - page.sx) < 0.05 &&
            Math.abs(box.T - page.top + scrollY - page.sy) < 0.05 &&
            !page.pinned.some((el) => {
              const b = el.getBoundingClientRect();
              return b.width > 0 && b.height > 0 && b.right > region.left && b.left < region.right && b.bottom > region.top && b.top < region.bottom;
            });
          const aged = now - page.at > 120;
          const carried = rides && page.scrolled;
          page.scrolled = false;
          const again = !!page.ctx && (page.stale || (key !== page.key && !rides && !(moving && page.at > 0)) || (!moving && aged && !carried));
          clearTimeout(page.timer);
          page.timer = 0;
          if (carried && aged && !again && !moving) {
            whenSettled(
              (timer) => (page.timer = timer),
              () => {
                page.stale = true;
                if (triggerView) triggerView.repaint = true;
                if (panelView) panelView.repaint = true;
                engine?.wake();
              },
            );
          }
          if (page.ctx && again) {
            page.stale = false;
            page.key = key;
            page.at = now;
            page.size = `${target.width}:${target.height}`;
            page.left = box.L;
            page.top = box.T;
            page.sx = scrollX;
            page.sy = scrollY;
            if (page.canvas.width !== target.width || page.canvas.height !== target.height) {
              page.canvas.width = target.width;
              page.canvas.height = target.height;
            }
            page.ctx.setTransform(1, 0, 0, 1, 0, 0);
            page.ctx.clearRect(0, 0, target.width, target.height);
            page.ctx.setTransform(back.getTransform());
            const found = { pinned: [], touched: false, loose: false };
            try {
              drawDom(page.ctx, document.body, {
                origin: { left: box.L, top: box.T },
                region,
                skip: (el) => el === host || el === content || el.hasAttribute?.('data-glass-skip'),
                onStale: () => {
                  page.stale = true;
                  repaint();
                },
                found,
              });
            } catch (_) {}
            page.pinned = Array.isArray(found.pinned) ? found.pinned : [];
            page.rigid = !found.loose && !found.touched;
          }
          back.save();
          back.setTransform(1, 0, 0, 1, 0, 0);
          back.drawImage(page.canvas, 0, 0);
          back.restore();
          return again || recoloured;
        },
        refract: 44,
        magnify: 0,
        dispersion: lerp(0.12, 0, card),
        blurCenter: 0.35,
        blurEdge: 2.2,
        frost: lerp(cover, cardCover, card),
        blur: CARD.blur * card,
        blurMix: CARD.frostMix,
      },
      screenX: s.body.cx,
      screenY: s.body.cy,
    };
  };

  const mirrorOf = (box, height) => ({
    height,
    paint: (around, reach) => {
      try {
        drawAround(around, document.body, { left: box.L, top: box.T, width: box.W, height: box.H }, reach, {
          skip: (el) => el === host || el === content || el.hasAttribute?.('data-glass-skip'),
          onStale: dirty,
        });
      } catch (_) {}
    },
  });

  const readColours = () => {
    if (!host || !engine) return;
    const s = engine.resolveColor(surfaceColorOf(host.parentElement));
    surface = [s[0], s[1], s[2]];
    const light = 0.2126 * s[0] + 0.7152 * s[1] + 0.0722 * s[2] > 0.5;
    tint = light ? [1, 1, 1] : [0, 0, 0];
    cover = TINT;
    cardCover = light ? CARD.tint : CARD.darkTint;
    cardTint = light ? [1, 1, 1] : CARD.dark;
    lightTone = light;
    const tone = light ? 'light' : 'dark';
    if (host.dataset.glassTone !== tone) host.dataset.glassTone = tone;
    if (content) {
      if (content.dataset.glassTone !== tone) content.dataset.glassTone = tone;
      panelRadius = parseFloat(getComputedStyle(content).borderTopLeftRadius) || 24;
      const width = `${host.offsetWidth}px`;
      if (matchWidth && content.style.width !== width) content.style.width = width;
    }
  };

  let triggerPage = null;

  const setTrigger = (canvas) => {
    const el = canvas?.parentElement;
    const ctx = canvas?.getContext('2d');
    engine = getGlassEngine();
    if (!canvas || !el || !ctx || !engine) return () => {};
    const e = engine;
    host = el;
    el.dataset.glassAnchor = '';
    if (tempo) el.dataset.glassTempo = tempo;
    const page = (triggerPage = newPage());
    const pages = [page];

    const advance = (dt, still) => {
      const goal = isOpen() ? 1 : 0;
      const live = !!panelRect();
      if (still) {
        open.x = bridge.x = bridge.v = recoil.x = recoil.v = 0;
        open.x = goal;
        open.v = 0;
        stepItems(goal, dt, true);
        rec = [];
        rewind = null;
        if (!goal) release();
        return (moving = false);
      }
      if (goal && open.x === 0 && !pushed) {
        if (!pressed && !glowHold && glow.x < 0.08) light(undefined, undefined, 1, false, true);
        for (const p of [...pages, panelPage]) if (p) p.stale = true;
        rec = [];
        recT = 0;
      }
      if (quick()) {
        const pace = QUICK.stretch;
        dt *= goal ? pace.open : pace.close;
      }
      if (!goal && rewind === null && rec.length > 1 && open.x > 0.004) {
        const shown = itemRevealEnd(Math.max(lastPlace, content?.querySelectorAll(ITEMS).length ?? 0));
        let i = rec.length - 1;
        const rested = (f) => f.open >= 0.995 && f.bridge <= 0.02 && f.reveal >= shown;
        while (i > 0 && rested(rec[i])) i--;
        rewind = rec[Math.min(i + 1, rec.length - 1)].t;
      }
      if (goal && rewind !== null) {
        const at = rewind;
        rec = rec.filter((f) => f.t <= at);
        recT = at;
        rewind = null;
        open.v = bridge.v = recoil.v = 0;
        pushed = open.x > 0.02;
      }
      if (rewind !== null) {
        rewind -= dt * (TUNE.closeSpeed / Math.max(TUNE.openSpeed, 0.1));
        if (rewind <= 0) {
          rewind = null;
          rec = [];
          open.x = open.v = bridge.x = bridge.v = recoil.x = recoil.v = 0;
          pushed = snapped = wasJoined = false;
          stepItems(0, dt, true);
          release();
          dirty();
          return (moving = false);
        }
        let j = rec.length - 2;
        while (j > 0 && rec[j].t > rewind) j--;
        const f0 = rec[j];
        const f1 = rec[j + 1];
        const u = clamp((rewind - f0.t) / Math.max(f1.t - f0.t, 1e-4));
        open.x = lerp(f0.open, f1.open, u);
        bridge.x = lerp(f0.bridge, f1.bridge, u);
        recoil.x = lerp(f0.rc, f1.rc, u);
        open.v = bridge.v = recoil.v = 0;
        snapped = f0.snapped;
        wasJoined = joined;
        stepItems(0, dt, false, lerp(f0.reveal, f1.reveal, u));
        return (moving = true);
      }
      const weight = Math.max(TUNE.weight, 0.1);
      const kick = TUNE.kick / weight;
      const m1 = stepSpring(open, goal, goal ? { omega: TUNE.openSpeed, zeta: TUNE.openDamping } : { omega: TUNE.closeSpeed, zeta: 0.7 }, dt);
      const attached = live && (goal ? open.x < TUNE.detachAt : true);
      const m2 = stepSpring(bridge, attached ? 1 : 0, attached || !goal ? ATTACH : snapped ? LET_GO : { omega: TUNE.snapSpeed, zeta: 1 }, dt);
      if (goal && !pushed && open.x > 0.02) {
        pushed = true;
        recoil.v += kick * 0.5;
      }
      if (!goal) pushed = snapped = false;
      if (wasJoined && !joined && goal && !snapped) {
        snapped = true;
        recoil.v += kick;
      }
      if (!wasJoined && joined && !goal) recoil.v += kick * 0.5;
      wasJoined = joined;
      let m3 = stepSpring(recoil, 0, { omega: TUNE.recoilSpeed / Math.sqrt(weight), zeta: Math.min(TUNE.recoilDamping, 0.999) }, dt);
      if (m3 && Math.abs(recoil.x) < 0.006 && Math.abs(recoil.v) < 0.02) {
        recoil.x = recoil.v = 0;
        m3 = false;
      }
      const m4 = stepItems(goal, dt, false);
      if (!goal && open.x < 0.004) release();
      moving = m1 || m2 || m3 || m4;
      if (goal && moving && rec.length < 1500) {
        recT += dt;
        rec.push({ t: recT, open: open.x, bridge: bridge.x, rc: recoil.x, reveal, snapped });
      }
      return moving;
    };

    const view = {
      canvas,
      ctx,
      dirty: true,
      visible: false,
      choices: false,
      pull: true,
      grow: 1,
      step: (dt, still) => {
        const now = isOpen();
        const snap = still || (now !== wasOpen && byKey);
        wasOpen = now;
        const morphing = advance(dt, snap);
        return stepSwell(dt, snap) || morphing;
      },
      lens: (refresh) => {
        if (refresh) readColours();
        const s = shape();
        if (!s) return null;
        carry(s);
        const { a } = s;
        const longX = Math.ceil(Math.max(0, s.stretch.x - 1) * a.width * 0.5);
        const longY = Math.ceil(Math.max(0, s.stretch.y - 1) * a.height * 0.5);
        const box = {
          L: Math.floor(a.left - TRIGGER_PAD - longX),
          T: Math.floor(a.top - TRIGGER_PAD - longY),
          W: Math.ceil(a.width + 2 * (TRIGGER_PAD + longX)) + 1,
          H: Math.ceil(a.height * 1.8 + 2 * (TRIGGER_PAD + longY)) + 1,
        };
        const kx = s.sc * s.stretch.x;
        const ky = s.sc * s.stretch.y;
        write(canvas, 'transform-origin', `${a.left + a.width / 2 - box.L}px ${a.top + a.height / 2 - box.T}px`);
        write(canvas, 'scale', kx === 1 && ky === 1 ? '' : kx === ky ? (1 / kx).toFixed(6) : `${(1 / kx).toFixed(6)} ${(1 / ky).toFixed(6)}`);
        const o = SEAM_OVERLAP;
        write(
          canvas,
          'clip-path',
          s.c && panelDrawn && !s.parted
            ? `inset(${s.seam.top - box.T - o}px ${box.L + box.W - s.seam.right - o}px ${box.T + box.H - s.seam.bottom - o}px ${s.seam.left - box.L - o}px)`
            : '',
        );
        return {
          ...lensFor(box, s, page, dirty, 0),
          reflection: mirrorOf(box, a.height),
          blob: s.parted ? undefined : s.blob,
          left: box.L - a.left - s.edge.hostLeft,
          top: box.T - a.top - s.edge.hostTop,
        };
      },
      drawn: () => {
        if (ready) return;
        ready = true;
        el.dataset.glassReady = '';
      },
      lost: () => {
        ready = false;
        delete el.dataset.glassReady;
        view.grow = 1;
        if (content) content.dataset.glassOff = '';
        release();
      },
    };
    triggerView = view;

    const off = () => el.matches(":disabled, [aria-disabled='true']");
    const onDown = (ev) => {
      if (off() || ev.button > 0 || HANDED_ON.has(ev)) return;
      pressed = true;
      light(ev.clientX, ev.clientY);
      dirty();
    };
    const onUp = () => {
      pressed = false;
      dirty();
    };
    let waiting = null;
    const onGate = (ev) => {
      if (HANDED_ON.has(ev) || ev.button !== 0 || ev.pointerType === 'touch' || !(ev.target instanceof Element)) return;
      const control = ev.target.closest('[aria-haspopup]');
      if (!control || !el.contains(control) || control.matches(":disabled, [data-disabled], [aria-disabled='true']")) return;
      if (control.getAttribute('aria-expanded') === 'true' || isOpen()) return;
      ev.stopPropagation();
      waiting = { id: ev.pointerId, control };
      onDown(ev);
    };
    const onRelease = (ev) => {
      const held = waiting;
      if (!held || ev.pointerId !== held.id) return;
      waiting = null;
      pressed = false;
      dirty();
      if (ev.type !== 'pointerup' || !(ev.target instanceof Node) || !held.control.contains(ev.target)) return;
      const press = new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        pointerId: ev.pointerId,
        pointerType: ev.pointerType,
        isPrimary: ev.isPrimary,
        button: 0,
        buttons: 1,
        pressure: 0.5,
        width: ev.width,
        height: ev.height,
        clientX: ev.clientX,
        clientY: ev.clientY,
        screenX: ev.screenX,
        screenY: ev.screenY,
        ctrlKey: ev.ctrlKey,
        shiftKey: ev.shiftKey,
        altKey: ev.altKey,
        metaKey: ev.metaKey,
      });
      HANDED_ON.add(press);
      held.control.dispatchEvent(press);
      dirty();
    };
    const onEnter = (ev) => {
      if (ev.pointerType !== 'mouse' || off()) return;
      hovered = true;
      dirty();
    };
    const onLeave = () => {
      pressed = hovered = false;
      dirty();
    };
    const onKey = () => { byKey = true; };
    const onPointer = () => { byKey = false; };
    addEventListener('keydown', onKey, { capture: true });
    addEventListener('pointerdown', onPointer, { capture: true });
    el.addEventListener('pointerdown', onGate, { capture: true });
    addEventListener('pointerup', onRelease, { capture: true });
    addEventListener('pointercancel', onRelease, { capture: true });
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
    el.addEventListener('pointerenter', onEnter);
    el.addEventListener('pointerleave', onLeave);

    const io = new IntersectionObserver(([entry]) => {
      view.visible = entry.isIntersecting;
      dirty();
    });
    io.observe(el);
    const ro = new ResizeObserver(dirty);
    ro.observe(el);

    const onScroll = (ev) => {
      if (!(ev.target instanceof Element)) for (const p of [...pages, panelPage]) if (p) p.scrolled = true;
      if (triggerView) triggerView.repaint = true;
      if (panelView) panelView.repaint = true;
      e.wake();
    };
    addEventListener('scroll', onScroll, { passive: true, capture: true });

    e.add(view);
    dirty();

    return () => {
      removeEventListener('keydown', onKey, { capture: true });
      removeEventListener('pointerdown', onPointer, { capture: true });
      el.removeEventListener('pointerdown', onGate, { capture: true });
      removeEventListener('pointerup', onRelease, { capture: true });
      removeEventListener('pointercancel', onRelease, { capture: true });
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      el.removeEventListener('pointerenter', onEnter);
      el.removeEventListener('pointerleave', onLeave);
      for (const name of ['--glass-sway-y', '--glass-sway-sx', '--glass-sway-sy', '--glass-lit']) {
        el.style.removeProperty(name);
      }
      delete el.dataset.glassAnchor;
      pressed = hovered = false;
      e.remove(view);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      io.disconnect();
      ro.disconnect();
      removeEventListener('scroll', onScroll, { capture: true });
      for (const p of pages) clearTimeout(p.timer);
      delete el.dataset.glassReady;
      delete el.dataset.glassTone;
      triggerPage = null;
      triggerView = null;
      host = null;
    };
  };

  const setPanel = (canvas, hold, cardShadow) => {
    const el = canvas?.parentElement;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !el || !ctx) return () => {};
    const e = getGlassEngine();
    if (!e) {
      el.dataset.glassOff = '';
      return () => {};
    }
    engine = e;
    content = el;
    holdEl = hold;
    const page = (panelPage = newPage());

    const view = {
      canvas,
      ctx,
      dirty: true,
      visible: el.hasAttribute('data-open'),
      choices: false,
      step: () => moving,
      lens: (refresh) => {
        if (refresh) readColours();
        const s = shape();
        if (!s?.c || (s.t < 0.004 && !isOpen())) {
          panelDrawn = false;
          return null;
        }
        const { a, c } = s;
        const L = Math.floor(Math.min(a.left, c.left) - PAD);
        const T = Math.floor(Math.min(a.top, c.top) - PAD);
        const box = {
          L,
          T,
          W: Math.ceil(Math.max(a.right, c.right) + PAD - L),
          H: Math.ceil(Math.max(a.bottom, c.bottom) + PAD_BOTTOM - T),
        };
        const x0 = s.seam.left - L;
        const y0 = s.seam.top - T;
        write(
          canvas,
          'clip-path',
          s.parted ? '' : `path(evenodd,"M0 0H${box.W}V${box.H}H0Z M${x0} ${y0}H${s.seam.right - L}V${s.seam.bottom - T}H${x0}Z")`,
        );
        if (cardShadow && s.blob) {
          const bx = s.body.cx + s.blob.x;
          const by = s.body.cy + s.blob.y;
          write(
            cardShadow,
            'inset',
            `${(by - s.blob.hy - c.top - s.edge.top).toFixed(1)}px ${(c.right - bx - s.blob.hx - s.edge.left).toFixed(1)}px ${(c.bottom - by - s.blob.hy - s.edge.top).toFixed(1)}px ${(bx - s.blob.hx - c.left - s.edge.left).toFixed(1)}px`,
          );
          write(cardShadow, 'border-radius', `${s.blob.r.toFixed(1)}px`);
          write(cardShadow, 'opacity', s.out.toFixed(3));
        }
        const alone = s.parted && s.blob
          ? {
              cx: s.body.cx + s.blob.x - box.L,
              cy: s.body.cy + s.blob.y - box.T,
              hx: s.blob.hx,
              hy: s.blob.hy,
              radius: s.blob.r,
              blob: undefined,
              glow: s.lit && s.lit.blob
                ? { ...s.lit, x: s.lit.x - s.blob.x, y: s.lit.y - s.blob.y, halo: { around: 'body', amount: s.out * s.lit.spill } }
                : undefined,
              screenX: s.body.cx + s.blob.x,
              screenY: s.body.cy + s.blob.y,
            }
          : {};
        const lightOf = !s.parted && triggerView ? triggerView : undefined;
        return {
          ...lensFor(box, s, page, dirty, s.parted ? 1 : 0),
          ...alone,
          lightOf,
          left: L - c.left - s.edge.left,
          top: T - c.top - s.edge.top,
        };
      },
      drawn: () => {
        if (panelDrawn) return;
        panelDrawn = true;
        if (triggerView) triggerView.dirty = true;
      },
      lost: () => {
        el.dataset.glassOff = '';
      },
    };
    panelView = view;

    const chosen = (item) => !!item && !item.matches("[data-disabled], [aria-disabled='true']");
    const onPick = (ev) => {
      if (ev.button > 0 || !(ev.target instanceof Element) || !chosen(ev.target.closest(PICKS))) return;
      light(ev.clientX, ev.clientY, 1, true);
      dirty();
    };
    const onKey = (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      const item = document.activeElement?.closest(PICKS) ?? el.querySelector(`${ITEMS}[data-highlighted]`);
      if (!chosen(item) || !el.contains(item)) return;
      const r = item.getBoundingClientRect();
      light(r.left + r.width / 2, r.top + r.height / 2, 1, true);
      dirty();
    };
    el.addEventListener('pointerdown', onPick);
    el.addEventListener('keydown', onKey);

    const own = /--glass-(?:items|out|gap|fade|ride-x|ride-y|zoom|clip|soft)\s*:[^;]*;?\s*/g;
    const mo = new MutationObserver((records) => {
      const now = (el.getAttribute('style') ?? '').replace(own, '');
      if (records.every((r) => r.attributeName === 'style')) {
        if (records.some((r) => (r.oldValue ?? '').replace(own, '') !== now)) {
          if (triggerView) triggerView.repaint = true;
          view.repaint = true;
          e.wake();
        }
        return;
      }
      if (isOpen()) view.visible = true;
      dirty();
    });
    mo.observe(el, { attributes: true, attributeOldValue: true, attributeFilter: ['data-open', 'data-closed', 'data-ending-style', 'data-side', 'style'] });

    const ro = new ResizeObserver(dirty);
    ro.observe(el);
    const io = new IntersectionObserver(([entry]) => {
      view.visible = entry.isIntersecting;
      dirty();
    });
    io.observe(el);

    e.add(view);
    dirty();

    return () => {
      e.remove(view);
      el.removeEventListener('pointerdown', onPick);
      el.removeEventListener('keydown', onKey);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      mo.disconnect();
      ro.disconnect();
      io.disconnect();
      delete el.dataset.glassTone;
      panelView = null;
      clearTimeout(page.timer);
      panelPage = null;
      panelDrawn = false;
      content = null;
      holdEl = null;
      dirty();
    };
  };

  const setTempo = (next) => {
    tempo = next;
    if (!host) return;
    if (next) host.dataset.glassTempo = next;
    else delete host.dataset.glassTempo;
  };

  const refreshTheme = () => {
    readColours();
    if (triggerPage) triggerPage.stale = true;
    if (panelPage) panelPage.stale = true;
    dirty();
  };

  const setOnReleased = (fn) => {
    onReleased = fn;
  };

  const notifyMeasure = () => {
    if (triggerView) triggerView.repaint = true;
    if (panelView) panelView.repaint = true;
    dirty();
  };

  return {
    setTrigger,
    setPanel,
    setTempo,
    setOnReleased,
    refreshTheme,
    notifyMeasure,
    isByKey: () => byKey,
    setByKey: (val) => { byKey = Boolean(val); },
  };
}

let uidCounter = 0;

/**
 * Attaches a 1:1 GlassSelect (with stretch-mode liquid glass popup portal in `document.body`)
 * to `triggerEl`.
 */
export function attachGlassSelect(triggerEl, opts = {}) {
  if (!triggerEl) return null;
  ensureStyles();

  let itemsData = Array.isArray(opts.options) ? opts.options.slice() : [];
  const onValueChange = typeof opts.onValueChange === 'function' ? opts.onValueChange : null;
  const onOpenChange = typeof opts.onOpenChange === 'function' ? opts.onOpenChange : null;
  const sideOffset = Number.isFinite(opts.sideOffset) ? opts.sideOffset : 12;

  const uid = ++uidCounter;
  const listboxId = `lg-select-list-${uid}`;

  // Prepare trigger element
  triggerEl.setAttribute('data-glass-host', '');
  triggerEl.setAttribute('role', 'combobox');
  triggerEl.setAttribute('aria-haspopup', 'listbox');
  triggerEl.setAttribute('aria-expanded', 'false');
  triggerEl.setAttribute('aria-controls', listboxId);
  if (!triggerEl.classList.contains('lg-select-trigger')) {
    triggerEl.classList.add('lg-select-trigger');
  }

  let valueEl = triggerEl.querySelector('.lg-select-value');
  if (!valueEl) {
    valueEl = document.createElement('span');
    valueEl.className = 'lg-select-value';
    triggerEl.insertBefore(valueEl, triggerEl.firstChild);
  }

  let chevronEl = triggerEl.querySelector('.lg-select-chevron');
  if (!chevronEl) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('class', 'lg-select-chevron');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'm6 9 6 6 6-6');
    svg.appendChild(path);
    triggerEl.appendChild(svg);
    chevronEl = svg;
  }

  // Trigger canvas as FIRST child
  const triggerCanvas = document.createElement('canvas');
  triggerCanvas.setAttribute('aria-hidden', 'true');
  triggerCanvas.setAttribute('style', CANVAS_STYLE);
  triggerEl.insertBefore(triggerCanvas, triggerEl.firstChild);

  // Build portal popup in document.body (escapes any ancestor backdrop-filter / overflow)
  const portalEl = document.createElement('div');
  portalEl.setAttribute('data-glass-popup', '');
  portalEl.setAttribute('data-glass-skip', '');
  portalEl.setAttribute('data-closed', '');
  portalEl.className = 'lg-select-popup';
  portalEl.style.display = 'none';

  const panelCanvas = document.createElement('canvas');
  panelCanvas.setAttribute('aria-hidden', 'true');
  panelCanvas.setAttribute('style', CANVAS_STYLE);

  const holdEl = document.createElement('span');
  holdEl.setAttribute('aria-hidden', 'true');
  holdEl.setAttribute('data-glass-hold', '');

  const shadowEl = document.createElement('span');
  shadowEl.setAttribute('aria-hidden', 'true');
  shadowEl.setAttribute('data-glass-card-shadow', '');

  const listEl = document.createElement('div');
  listEl.setAttribute('role', 'listbox');
  listEl.id = listboxId;
  listEl.className = 'lg-select-list';
  listEl.tabIndex = -1;

  portalEl.appendChild(panelCanvas);
  portalEl.appendChild(holdEl);
  portalEl.appendChild(shadowEl);
  portalEl.appendChild(listEl);
  document.body.appendChild(portalEl);

  // State
  let selectedValue = opts.value !== undefined ? opts.value : (itemsData[0]?.value ?? null);
  let open = false;
  let closing = false;
  let highlightedIndex = -1;
  let suppressNextClick = false;
  let closeFallbackTimer = 0;
  let typeaheadBuf = '';
  let typeaheadTimer = 0;
  let destroyed = false;

  const buildOptionEl = (item, i) => {
    const el = document.createElement('div');
    el.setAttribute('role', 'option');
    el.id = `${listboxId}-opt-${i}`;
    el.className = 'lg-select-item';
    el.style.setProperty('--glass-i', String(i));
    el.dataset.value = String(item.value);
    if (item.disabled) {
      el.setAttribute('data-disabled', '');
      el.setAttribute('aria-disabled', 'true');
    }
    el.textContent = String(item.label ?? item.value);
    el.setAttribute('aria-selected', 'false');
    listEl.appendChild(el);
    return el;
  };
  let optionEls = itemsData.map(buildOptionEl);

  const labelFor = (val) => {
    const found = itemsData.find((it) => it.value === val);
    return found ? String(found.label ?? found.value) : (val == null ? '' : String(val));
  };

  const syncValueUI = () => {
    valueEl.textContent = labelFor(selectedValue);
    optionEls.forEach((el, i) => {
      const isSel = itemsData[i].value === selectedValue;
      el.setAttribute('aria-selected', String(isSel));
      if (isSel) el.setAttribute('data-selected', '');
      else el.removeAttribute('data-selected');
    });
  };
  syncValueUI();

  const setHighlighted = (index) => {
    if (index < 0 || index >= optionEls.length || itemsData[index]?.disabled) {
      highlightedIndex = -1;
      optionEls.forEach((el) => el.removeAttribute('data-highlighted'));
      triggerEl.removeAttribute('aria-activedescendant');
      return;
    }
    highlightedIndex = index;
    optionEls.forEach((el, i) => {
      if (i === index) {
        el.setAttribute('data-highlighted', '');
        triggerEl.setAttribute('aria-activedescendant', el.id);
        el.scrollIntoView?.({ block: 'nearest' });
      } else {
        el.removeAttribute('data-highlighted');
      }
    });
  };

  const firstEnabled = () => itemsData.findIndex((it) => !it.disabled);
  const lastEnabled = () => {
    for (let i = itemsData.length - 1; i >= 0; i--) {
      if (!itemsData[i].disabled) return i;
    }
    return -1;
  };
  const nextEnabled = (from, step) => {
    if (!itemsData.length) return -1;
    let i = from;
    for (let n = 0; n < itemsData.length; n++) {
      i = (i + step + itemsData.length) % itemsData.length;
      if (!itemsData[i].disabled) return i;
    }
    return -1;
  };

  const positionPopup = () => {
    if (!open && !closing) return;
    const rect = triggerEl.getBoundingClientRect();
    const width = Math.max(0, Math.round(rect.width));
    portalEl.style.width = `${width}px`;
    portalEl.style.setProperty('--anchor-width', `${rect.width}px`);
    portalEl.style.setProperty('--anchor-height', `${rect.height}px`);
    const naturalH = portalEl.offsetHeight || (listEl.scrollHeight + 12);
    const vpW = window.innerWidth;
    const vpH = window.innerHeight;
    const spaceBelow = vpH - rect.bottom - sideOffset - 8;
    const spaceAbove = rect.top - sideOffset - 8;
    const side = spaceBelow >= naturalH || spaceBelow >= spaceAbove ? 'bottom' : 'top';
    const left = clamp(rect.left, 8, Math.max(8, vpW - width - 8));
    const top = side === 'bottom'
      ? rect.bottom + sideOffset
      : Math.max(8, rect.top - sideOffset - naturalH);
    portalEl.dataset.side = side;
    portalEl.style.left = `${left}px`;
    portalEl.style.top = `${top}px`;
    morph.notifyMeasure();
  };

  const morph = createMorph(true);
  if (opts.tempo) morph.setTempo(opts.tempo);
  const cleanupTrigger = morph.setTrigger(triggerCanvas);
  const cleanupPanel = morph.setPanel(panelCanvas, holdEl, shadowEl);

  const finalizeClose = () => {
    clearTimeout(closeFallbackTimer);
    closeFallbackTimer = 0;
    if (open) return; // Reopened mid-close
    closing = false;
    portalEl.removeAttribute('data-open');
    portalEl.removeAttribute('data-ending-style');
    portalEl.setAttribute('data-closed', '');
    portalEl.style.display = 'none';
    setHighlighted(-1);
  };

  morph.setOnReleased(() => {
    if (!open && closing) finalizeClose();
  });

  const onHoldAnimationEnd = (ev) => {
    if (ev.target === holdEl && !open && closing) finalizeClose();
  };
  holdEl.addEventListener('animationend', onHoldAnimationEnd);
  holdEl.addEventListener('animationcancel', onHoldAnimationEnd);

  const openPopup = (byKeyboard = false) => {
    if (destroyed || triggerEl.disabled || triggerEl.getAttribute('aria-disabled') === 'true') return;
    if (open && !closing) return;
    clearTimeout(closeFallbackTimer);
    closeFallbackTimer = 0;
    if (byKeyboard) morph.setByKey(true);
    const reopening = closing;
    closing = false;
    open = true;

    portalEl.style.display = 'block';
    portalEl.removeAttribute('data-closed');
    portalEl.removeAttribute('data-ending-style');
    positionPopup();
    portalEl.setAttribute('data-open', '');

    triggerEl.setAttribute('aria-expanded', 'true');
    const selIdx = itemsData.findIndex((it) => it.value === selectedValue && !it.disabled);
    setHighlighted(selIdx >= 0 ? selIdx : firstEnabled());

    if (!reopening) morph.refreshTheme();
    morph.notifyMeasure();
    onOpenChange?.(true);
  };

  const closePopup = (returnFocus = false) => {
    if (destroyed || (!open && !closing)) return;
    open = false;
    closing = true;
    triggerEl.setAttribute('aria-expanded', 'false');
    triggerEl.removeAttribute('aria-activedescendant');
    onOpenChange?.(false);

    if (returnFocus) {
      try { triggerEl.focus({ preventScroll: true }); } catch (_) { triggerEl.focus(); }
    }

    const immediate = isReducedMotion() || portalEl.hasAttribute('data-glass-off') || !getGlassEngine() || morph.isByKey();
    portalEl.setAttribute('data-ending-style', '');
    if (immediate) {
      morph.notifyMeasure();
      finalizeClose();
      return;
    }

    // Force style calc so glass-hold animation starts if CSS animations are active.
    void holdEl.offsetWidth;
    morph.notifyMeasure();

    const anims = typeof holdEl.getAnimations === 'function' ? holdEl.getAnimations() : [];
    if (!anims.length) {
      finalizeClose();
      return;
    }
    anims.forEach((a) => {
      a.finished.then(() => {
        if (!open && closing) finalizeClose();
      }).catch(() => {});
    });
    clearTimeout(closeFallbackTimer);
    closeFallbackTimer = window.setTimeout(() => {
      if (!open && closing) finalizeClose();
    }, 1500);
  };

  const selectIndex = (idx, returnFocus = true) => {
    const item = itemsData[idx];
    if (!item || item.disabled) return;
    const prev = selectedValue;
    selectedValue = item.value;
    syncValueUI();
    closePopup(returnFocus);
    if (item.value !== prev) onValueChange?.(item.value);
  };

  // Pointer interactions on trigger (works with onGate / HANDED_ON press-release gel pull).
  const onTriggerPointerDown = (ev) => {
    if (destroyed || triggerEl.disabled || ev.button > 0) return;
    if (ev.pointerType === 'touch') return; // Touch opens cleanly on click/tap.
    if (HANDED_ON.has(ev)) {
      suppressNextClick = true;
      window.setTimeout(() => { suppressNextClick = false; }, 120);
      openPopup(false);
      return;
    }
    if (open) {
      suppressNextClick = true;
      window.setTimeout(() => { suppressNextClick = false; }, 120);
      closePopup(false);
    }
  };

  const onTriggerClick = () => {
    if (destroyed || triggerEl.disabled) return;
    if (suppressNextClick) {
      suppressNextClick = false;
      return;
    }
    if (open) closePopup(false);
    else openPopup(false);
  };

  const onTypeahead = (ch) => {
    if (!ch || ch.length !== 1 || /\s/.test(ch)) return;
    clearTimeout(typeaheadTimer);
    typeaheadBuf += ch.toLowerCase();
    typeaheadTimer = window.setTimeout(() => { typeaheadBuf = ''; }, 500);
    const start = highlightedIndex >= 0 ? highlightedIndex : 0;
    const match = (needle) => {
      for (let step = 0; step < itemsData.length; step++) {
        const idx = (start + step + (needle.length === 1 ? 1 : 0)) % itemsData.length;
        const it = itemsData[idx];
        if (!it.disabled && String(it.label ?? it.value).toLowerCase().startsWith(needle)) return idx;
      }
      return -1;
    };
    const hit = match(typeaheadBuf);
    if (hit >= 0) {
      if (open) setHighlighted(hit);
      else selectIndex(hit, false);
    }
  };

  const onTriggerKeyDown = (ev) => {
    if (destroyed || triggerEl.disabled) return;
    if (!open) {
      if (ev.key === 'Enter' || ev.key === ' ' || ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        openPopup(true);
        if (ev.key === 'ArrowUp') {
          const selIdx = itemsData.findIndex((it) => it.value === selectedValue && !it.disabled);
          setHighlighted(selIdx >= 0 ? selIdx : lastEnabled());
        }
      } else if (ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        onTypeahead(ev.key);
      }
      return;
    }
    switch (ev.key) {
      case 'ArrowDown':
        ev.preventDefault();
        setHighlighted(nextEnabled(highlightedIndex, 1));
        break;
      case 'ArrowUp':
        ev.preventDefault();
        setHighlighted(nextEnabled(highlightedIndex < 0 ? 0 : highlightedIndex, -1));
        break;
      case 'Home':
        ev.preventDefault();
        setHighlighted(firstEnabled());
        break;
      case 'End':
        ev.preventDefault();
        setHighlighted(lastEnabled());
        break;
      case 'Enter':
      case ' ':
        ev.preventDefault();
        if (highlightedIndex >= 0) selectIndex(highlightedIndex, true);
        else closePopup(true);
        break;
      case 'Escape':
        ev.preventDefault();
        ev.stopPropagation();
        closePopup(true);
        break;
      case 'Tab':
        closePopup(false);
        break;
      default:
        if (ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
          onTypeahead(ev.key);
        }
    }
  };

  // Option pointer interactions
  const optionFromEvent = (ev) => {
    if (!(ev.target instanceof Element)) return -1;
    const opt = ev.target.closest('[role="option"]');
    if (!opt || !listEl.contains(opt)) return -1;
    return optionEls.indexOf(opt);
  };

  const onListPointerMove = (ev) => {
    const idx = optionFromEvent(ev);
    if (idx >= 0 && !itemsData[idx].disabled && idx !== highlightedIndex) {
      setHighlighted(idx);
    }
  };

  const onListClick = (ev) => {
    const idx = optionFromEvent(ev);
    if (idx >= 0) selectIndex(idx, true);
  };

  const onOutsidePointerDown = (ev) => {
    if (!open || !(ev.target instanceof Node)) return;
    if (triggerEl.contains(ev.target) || portalEl.contains(ev.target)) return;
    closePopup(false);
  };

  const onViewportChange = () => {
    if (open || closing) positionPopup();
  };

  triggerEl.addEventListener('pointerdown', onTriggerPointerDown);
  triggerEl.addEventListener('click', onTriggerClick);
  triggerEl.addEventListener('keydown', onTriggerKeyDown);
  listEl.addEventListener('pointermove', onListPointerMove);
  listEl.addEventListener('click', onListClick);
  document.addEventListener('pointerdown', onOutsidePointerDown, { capture: true });
  window.addEventListener('resize', onViewportChange, { passive: true });
  window.addEventListener('scroll', onViewportChange, { passive: true, capture: true });

  return {
    setValue(val) {
      selectedValue = val;
      syncValueUI();
    },
    setOptions(nextOptions) {
      if (destroyed || !Array.isArray(nextOptions) || !nextOptions.length) return;
      const next = nextOptions.map((o) => ({ ...o, value: String(o.value), label: o.label ?? o.value }));
      optionEls.forEach((el) => el.remove());
      itemsData = next;
      optionEls = itemsData.map(buildOptionEl);
      if (!itemsData.some((it) => String(it.value) === String(selectedValue))) selectedValue = itemsData[0].value;
      else selectedValue = itemsData.find((it) => String(it.value) === String(selectedValue)).value;
      setHighlighted(-1);
      syncValueUI();
      if (open || closing) positionPopup();
    },
    refreshTheme() {
      morph.refreshTheme();
    },
    close() {
      closePopup(false);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearTimeout(closeFallbackTimer);
      clearTimeout(typeaheadTimer);
      triggerEl.removeEventListener('pointerdown', onTriggerPointerDown);
      triggerEl.removeEventListener('click', onTriggerClick);
      triggerEl.removeEventListener('keydown', onTriggerKeyDown);
      listEl.removeEventListener('pointermove', onListPointerMove);
      listEl.removeEventListener('click', onListClick);
      holdEl.removeEventListener('animationend', onHoldAnimationEnd);
      holdEl.removeEventListener('animationcancel', onHoldAnimationEnd);
      document.removeEventListener('pointerdown', onOutsidePointerDown, { capture: true });
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, { capture: true });
      cleanupPanel?.();
      cleanupTrigger?.();
      portalEl.remove();
      triggerCanvas.remove();
      triggerEl.removeAttribute('data-glass-host');
      triggerEl.removeAttribute('role');
      triggerEl.removeAttribute('aria-haspopup');
      triggerEl.removeAttribute('aria-expanded');
      triggerEl.removeAttribute('aria-controls');
      triggerEl.removeAttribute('aria-activedescendant');
    },
  };
}

export default attachGlassSelect;
