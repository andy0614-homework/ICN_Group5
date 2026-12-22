// GlassLayer — Vanilla ESM port of bilalgursen/liquid-glass `glass-layer.tsx` (MIT).
// Turns any positioned element (button, link, pill) into WebGL2 liquid glass using the
// shared engine (`./vendor-glass-engine.js`) and DOM snapshotter (`./vendor-dom-snapshot.js`).
//
// Zero build, zero npm runtime dependencies, 0fps at rest.
// Always mounts in `material: 'clear'` mode and reads per-host CSS custom properties:
//   --glass-tint, --glass-tint-alpha, --glass-border, --glass-border-alpha,
//   --glass-refraction, --glass-dispersion
// Per-element data overrides:
//   data-glass-pull="false", data-glass-swell="false", data-glass-tint="<number>"

import { drawAround, drawDom } from './vendor-dom-snapshot.js';
import {
  BUD,
  DESIGN_HEIGHT,
  PULL,
  SPRINGS,
  TEMPO_CSS,
  clamp,
  cohesionSoftness,
  getGlassEngine,
  lerp,
  mixRgb,
  rgbCss,
  smooth,
  stepSpring,
  surfaceColorOf,
} from './vendor-glass-engine.js';

/** Size of the hover/press response. Matches the kit's Button. */
const PRESS_SCALE = 1.08;
const HOVER_SCALE = 1.04;
const HOVER_GROW = 0.08;
const MAX_GROW_PX = 6;
/** Gap between the separated droplet and the body, as a share of the height. */
const DROPLET_GAP = 0.25;
/** A pulse: the glass swells as if hovered and pressed for this long (seconds, unless `pulseHold` says otherwise), then lets go. */
const PULSE = 0.16;
/** A droplet melting in: the glass nods once it is this far in (0–1 of the way out). */
const NOD_AT = 0.15;
/** Already hovered, its hover swell is at rest: the pulse pushes its width and height instead (per second). */
const PULSE_KICK = { x: 24, y: 20 };
/**
 * During a pulse the content stretches with the glass, each way by this much of what the pulse
 * adds to the glass's swell that way (`--glass-bend`). It comes in and fades at these rates (per second).
 * Held swollen, the content does not stay stretched: it evens out at `even`, and as the glass
 * lets go it follows at `back` (per second).
 */
const PULSE_BEND = { amount: 0.5, in: 30, out: 5, even: 4, back: 12 };

/**
 * Glass with room in its picture of the page (`slack`) that has come to rest away from where
 * the picture was taken takes one where it now is, `after` ms after it was last drawn.
 */
const SETTLE = { after: 120, apart: 50 };
/** When the next of those pictures may be taken, and when glass with room in its picture last moved. */
let settleFrom = 0;
let movedAt = 0;

/**
 * Asks for a picture of the page once things have come to rest (SETTLE): `take` runs when no
 * glass with room in its picture still moves and no other glass has just taken its own.
 */
export function whenSettled(hold, take) {
  const settle = () => {
    const wait = Math.max(settleFrom, movedAt + SETTLE.after) - performance.now();
    if (wait > 0) {
      hold(window.setTimeout(settle, wait));
      return;
    }
    settleFrom = performance.now() + SETTLE.apart;
    hold(0);
    take();
  };
  hold(window.setTimeout(settle, SETTLE.after));
}

/** Step size for growing glass canvases (vertical and horizontal). */
const GROW = 24;
const GROW_WIDE = 128;

const CANVAS_STYLE = 'position:absolute;z-index:-1;max-width:none;pointer-events:none;width:0;height:0';

/** Default interactive control selector for auto-mounting. */
const CONTROL_SELECTOR = 'button, [data-glass-control]';
/** Elements strictly excluded from GlassLayer auto-mounting. */
const SKIP_SELECTOR = [
  '[data-no-glass]',
  '[data-glass-skip]',
  '#mobile-seg-track',
  '#mobile-seg-track *',
  '.seg-btn',
  '#mode-select-trigger',
  '#mode-select-menu',
  '#mode-select-menu *',
  '.lg-select-trigger',
  '.lg-select-opt',
  '.lg-popover-backdrop',
  '.mark',
  '.lg-dropdown-item',
  '.name-clear-btn',
  '#enter-sweep-overlay',
  '#enter-sweep-overlay *',
  '#guess-slots',
  '#guess-slots *',
  '.box',
  '#slot-glass-lens',
  '#slot-glass-lens *',
].join(', ');
const SKIP_ANCESTOR_SELECTOR = '[data-no-glass], [data-glass-skip], #mobile-seg-track, #mode-select-menu, #enter-sweep-overlay, #guess-slots, #slot-glass-lens';

/** WeakMaps for idempotent attachment and lightGlass(). */
const instances = new WeakMap();
const lightOf = new WeakMap();
const followed = new WeakSet();

/** Global theme-change listener fan-out so Pearl <-> Warm updates instantaneously. */
const activeThemeHooks = new Set();
let themeListenerAttached = false;

function ensureThemeListener() {
  if (themeListenerAttached || typeof window === 'undefined') return;
  themeListenerAttached = true;
  window.addEventListener('1a2b-theme-change', () => {
    for (const refresh of activeThemeHooks) refresh();
  });
}

/**
 * Lights the glass layer of this host once, at its centre, with no press behind it.
 * Nothing where there is no glass.
 */
export const lightGlass = (host) => lightOf.get(host)?.();

/**
 * The CSS the glass relies on. Injected once per page by `ensureGlassStyles()`.
 * Suppresses host fill, border, shadow, pseudo-elements, and conflicting CSS hover/active
 * transform/filter rules once `data-glass-ready` is set so WebGL2 `scale`/`PULL`/`GLOW`
 * never fights CSS transitions.
 */
export const GLASS_CSS = `
${TEMPO_CSS}
/* Layered, so a utility class on the host (absolute, fixed) still wins over relative. */
@layer components{:where([data-glass-host]){position:relative;isolation:isolate}}
/* Unlayered on purpose: once the glass draws, it must beat the host's own fill utilities. */
/* No grey flash on a tap: the glass answers the press itself. */
[data-glass-host],[data-glass-anchor]{-webkit-tap-highlight-color:transparent}
[data-glass-host][data-glass-ready]{overflow:visible!important;background:transparent!important;border-color:transparent!important;box-shadow:none!important;-webkit-backdrop-filter:none!important;backdrop-filter:none!important}
[data-glass-host][data-glass-ready]:not([data-glass-card]),[data-glass-host][data-glass-ready]:not([data-glass-card]):hover,[data-glass-host][data-glass-ready]:not([data-glass-card]):active{transform:none!important;filter:none!important;transition:color .16s ease,opacity .16s ease!important}
[data-glass-host][data-glass-ready]::before,[data-glass-host][data-glass-ready]::after{content:none!important;display:none!important}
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

let stylesInjected = false;

/** Injects `GLASS_CSS` once into `<head>`. Safe to call repeatedly. */
export function ensureGlassStyles() {
  if (stylesInjected || typeof document === 'undefined') return;
  if (document.querySelector('style[data-liquid-glass-layer]')) {
    stylesInjected = true;
    return;
  }
  const style = document.createElement('style');
  style.setAttribute('data-liquid-glass-layer', '');
  style.textContent = GLASS_CSS;
  document.head.appendChild(style);
  stylesInjected = true;
}

/**
 * Glass that CSS moves (a button that grows pushes the ones beside it) is told nothing: for as
 * long as anything under `root` moves, every glass host in it is measured at the start of the
 * engine's frame, before the glass draws, and one that changed is told (`glass-measure`).
 */
export function followGlass(root) {
  const engine = getGlassEngine();
  if (!engine || !root || followed.has(root)) return;
  followed.add(root);
  const placed = new Map();
  let still = 0;
  engine.drive((dt) => {
    let moved = false;
    const hosts = root.querySelectorAll('[data-glass-host]');
    const list = root.matches && root.matches('[data-glass-host]') ? [root, ...hosts] : hosts;
    for (const el of list) {
      const box = el.getBoundingClientRect();
      const at = `${box.left.toFixed(2)}|${box.top.toFixed(2)}|${box.width.toFixed(2)}|${box.height.toFixed(2)}`;
      if (at === placed.get(el)) continue;
      placed.set(el, at);
      el.dispatchEvent(new Event('glass-measure'));
      moved = true;
    }
    still = moved ? 0 : still + dt;
    if (still < 0.25 && root.isConnected) return true;
    followed.delete(root);
    return false;
  });
}

function shouldSkipControl(el) {
  if (!el || el.nodeType !== 1) return true;
  if (el.matches(SKIP_SELECTOR)) return true;
  if (el.closest(SKIP_ANCESTOR_SELECTOR)) return true;
  return false;
}

const NOOP_HANDLE = {
  destroy() {},
  refresh() {},
  pulse() {},
  light() {},
  paintNow() {
    return false;
  },
};

/**
 * Attaches a WebGL2 clear liquid glass layer onto `host`.
 * Idempotent via `WeakMap`: calling again on the same host returns its existing handle.
 *
 * Returns `{ destroy(), refresh(), pulse(hold?), light() }`.
 */
export function attachGlassLayer(host, options = {}) {
  if (!host || host.nodeType !== 1) return NOOP_HANDLE;
  const existing = instances.get(host);
  if (existing) return existing;
  if (options.disabled) return NOOP_HANDLE;

  ensureGlassStyles();
  ensureThemeListener();

  const engine = getGlassEngine();
  if (!engine) return NOOP_HANDLE;

  // Always mount using `material: 'clear'` so CSS gradients never trigger tinted rejection.
  const clear = true;
  const dropletMode = options.droplet ?? 'none';
  const backdrop = options.backdrop;
  const live = Boolean(options.live);
  const slack = options.slack ?? 0;
  const roomX = Math.max(0, typeof slack === 'number' ? slack : (slack.x ?? 0));
  const roomY = Math.max(0, typeof slack === 'number' ? slack : (slack.y ?? 0));
  const fixedWidth = typeof slack === 'object' && !!slack.fixedWidth;
  const except = options.except;
  const trigger = options.trigger;
  const swell = options.swell !== undefined ? Boolean(options.swell) : host.dataset.glassSwell !== 'false';
  const pull = options.pull !== undefined ? Boolean(options.pull) : host.dataset.glassPull !== 'false';
  const pulseHoldOption = options.pulseHold;
  const restHeight = options.restHeight;
  const blur = options.blur ?? 0;
  const optics = options.optics;

  // Mark host and insert backing canvas as FIRST child.
  const addedHostAttr = !host.hasAttribute('data-glass-host');
  if (addedHostAttr) host.setAttribute('data-glass-host', '');

  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  canvas.setAttribute('data-glass-layer', '');
  canvas.style.cssText = CANVAS_STYLE;
  host.insertBefore(canvas, host.firstChild);

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.remove();
    if (addedHostAttr) host.removeAttribute('data-glass-host');
    return NOOP_HANDLE;
  }

  let w = 0;
  let h = 0;
  let hasDroplet = false;
  /** The host's own corner radius in px; null = a pill. */
  let corner = null;
  /** Its four corners where they differ (top left, top right, bottom right, bottom left), in px; null = all `corner`. */
  let corners = null;
  let surface = [1, 1, 1];
  // Tint and border colours cross-fade smoothly via `colorT` when host classes/tones change.
  let color = [
    [1, 1, 1],
    [1, 1, 1],
  ];
  let border = null;
  let borderAlpha = 1;
  let borderWidthNow = 1;
  let outline = null;
  let darkGlass = false;
  let colorT = 1;
  let resolvedTint = 0.54;
  let resolvedRefraction = undefined;
  let resolvedDispersion = undefined;
  let sampled = false;
  let pressed = false;
  let hovered = false;
  let ready = false;
  let destroyed = false;

  const page = {
    canvas: document.createElement('canvas'),
    ctx: null,
    key: '',
    at: 0,
    stale: true,
    fill: '',
    size: '',
    lx: 0,
    ly: 0,
    sx: 0,
    sy: 0,
    pinned: [],
    painted: [],
    pins: [],
    rigid: false,
    ex: 0,
    ey: 0,
    a: 1,
    d: 1,
    e: 0,
    f: 0,
    box: { left: 0, top: 0, right: 0, bottom: 0 },
    read: '',
    scrolled: false,
    timer: 0,
    near: undefined,
  };

  const press = { x: 0, v: 0 };
  const growX = { x: 0, v: 0 };
  const growY = { x: 0, v: 0 };
  const scale = { x: 1, v: 0 };
  const drop = { x: 0, v: 0 };

  let buds = [];
  const rode = [];
  const ride = (i, dx, size, out) => {
    const key = `${dx.toFixed(1)}|${size.toFixed(3)}|${out.toFixed(3)}`;
    if (rode[i] === key) return;
    rode[i] = key;
    const style = buds[i].el.style;
    style.setProperty('--glass-drop-x', `${dx.toFixed(1)}px`);
    style.setProperty('--glass-drop-size', size.toFixed(3));
    style.setProperty('--glass-drop-out', out.toFixed(3));
  };
  let budPull = 0;
  let budRise = 0;
  let budSide = 0;
  let budClock = 0;
  const budSprings = [];
  let closing = 0;
  let settle = 0;
  let nod = 0;
  let nodDue = false;
  const playNod = () => {
    nodDue = false;
    if (hovered) {
      growX.v += PULSE_KICK.x;
      growY.v += PULSE_KICK.y;
    } else {
      nod = PULSE;
    }
  };
  let bend = 0;
  let bendFrom = 0;
  let bent = '';
  let unstretched = '';
  let unstretchedAt = '';

  const setBend = (next) => {
    if (bent === next) return;
    bent = next;
    if (next) host.style.setProperty('--glass-bend', next);
    else host.style.removeProperty('--glass-bend');
  };

  const maxScale = () => 1 + (2 * MAX_GROW_PX) / Math.max(w, 1);

  const ensureCanvasAttached = () => {
    if (destroyed || !host.isConnected || canvas.isConnected) return false;
    host.insertBefore(canvas, host.firstChild);
    page.stale = true;
    view.dirty = true;
    view.repaint = true;
    // Force vendor-glass-engine to re-size the canvas, wipe `on.sent`, and upload a fresh frame.
    if (canvas.width > 2) canvas.width = canvas.width - 1;
    else canvas.width = 0;
    return true;
  };

  const inPortal = Boolean(host.closest('#headerPopoverPortal'));
  const skipAround =
    options.skipAround !== undefined ? Boolean(options.skipAround) : host.matches('.key, .icon-btn, .lang-btn, .theme-btn');
  const isExcluded = (el) => !!except && (el.matches?.(except) || Boolean(el.closest?.(except)));
  let hostHidden = false;
  const checkHidden = () => {
    const hs = getComputedStyle(host);
    const inActivePopover =
      host.hasAttribute('data-glass-prepare') ||
      Boolean(host.closest('[data-glass-prepare], [data-lg-select-state="open"]'));
    hostHidden =
      hs.visibility === 'hidden' ||
      (!inActivePopover && parseFloat(hs.opacity) < 0.02) ||
      Boolean(host.closest('[data-lg-select-state="closed"], [hidden], [inert]'));
  };

  const view = {
    canvas,
    ctx,
    dirty: true,
    visible: false,
    button: swell && !inPortal,
    cohere: Boolean(options.cohere),
    pull: pull && swell,
    grow: 1,
    step: (dt, still) => {
      if (still) {
        press.x = growX.x = growY.x = press.v = growX.v = growY.v = 0;
        drop.x = hasDroplet && dropletMode === 'apart' ? 1 : 0;
        drop.v = 0;
        for (const b of budSprings) {
          b.x = drop.x;
          b.v = 0;
        }
        closing = drop.x ? 0 : 1;
        bendFrom = hovered ? 1 : 0;
        settle = nod = bend = 0;
        nodDue = false;
        setBend('');
        scale.x = 1;
        view.grow = 1;
        if (colorT !== 1) view.dirty = true;
        colorT = 1;
        return false;
      }
      const greeting = settle > 0;
      settle = Math.max(0, settle - dt);
      const nodding = nod > 0;
      nod = Math.max(0, nod - dt);
      const hov = hovered || greeting || nodding ? 1 : 0;
      const down = pressed || (swell && view.held === true) || greeting;
      const target = down ? Math.min(PRESS_SCALE, maxScale()) : hov ? Math.min(HOVER_SCALE, maxScale()) : 1;
      const a = stepSpring(press, down ? 1 : 0, SPRINGS.press, dt);
      const b = stepSpring(growX, hov, SPRINGS.hoverX, dt);
      const c = stepSpring(growY, hov, SPRINGS.hoverY, dt);
      const d = stepSpring(scale, target, SPRINGS.press, dt);
      const apart = dropletMode === 'apart' && view.visible && !pressed;
      const row = buds.length > 0;
      let e = hasDroplet
        ? stepSpring(
            drop,
            apart ? 1 : 0,
            row ? (apart ? SPRINGS.budBody : SPRINGS.budIn) : apart ? SPRINGS.dropletOut : SPRINGS.dropletIn,
            dt,
          )
        : false;
      budClock = row && apart ? budClock + dt : 0;
      for (let i = 0; i < buds.length; i++) {
        const out = apart && budClock >= BUD.wait + (i ? BUD.lead + (i - 1) * BUD.stagger : 0);
        const s = budSprings[i] ?? (budSprings[i] = { x: 0, v: 0 });
        if (stepSpring(s, out ? 1 : 0, out ? SPRINGS.budOut : SPRINGS.budIn, dt) || (apart && !out)) e = true;
      }
      closing = clamp(closing + (apart ? -1 : 1) * dt * 12);
      if (nodDue && (apart || drop.x < NOD_AT)) playNod();
      bend = clamp(bend + ((greeting ? 1 : 0) - bend) * Math.min(1, dt * (greeting ? PULSE_BEND.in : PULSE_BEND.out)));
      if (!greeting && bend < 0.004) bend = 0;
      bendFrom = clamp(bendFrom + (hov - bendFrom) * Math.min(1, dt * (hov > bendFrom ? PULSE_BEND.even : PULSE_BEND.back)));
      const by = bend * PULSE_BEND.amount * 2 * HOVER_GROW;
      setBend(
        bend
          ? `${(1 + (by * (growX.x - bendFrom) * h) / Math.max(w, 1)).toFixed(4)} ${(1 + by * (growY.x - bendFrom)).toFixed(4)}`
          : '',
      );
      view.grow = scale.x;
      const fading = 1 - colorT > 0.004;
      colorT = fading ? colorT + (1 - colorT) * Math.min(1, dt * 14) : 1;
      return a || b || c || d || e || greeting || nodding || nodDue || bend > 0 || fading || (clear && live && view.visible);
    },
    lens: (refresh) => {
      const reattached = ensureCanvasAttached();
      if (refresh || reattached) {
        w = host.offsetWidth;
        h = host.offsetHeight;
        const style = getComputedStyle(host);
        const pxOf = (rounding) =>
          rounding.endsWith('%') ? (Math.min(w, h) * parseFloat(rounding)) / 100 : parseFloat(rounding) || 0;
        const px = pxOf(style.borderTopLeftRadius);
        corner = px >= Math.min(w, h) / 2 - 0.5 ? null : px;
        const four = [
          px,
          pxOf(style.borderTopRightRadius),
          pxOf(style.borderBottomRightRadius),
          pxOf(style.borderBottomLeftRadius),
        ];
        corners = corner !== null && four.some((r) => Math.abs(r - px) > 0.01) ? four : null;

        // Optional gooey droplet children marked `data-glass-drop`.
        const had = hasDroplet;
        const marked = dropletMode === 'none' ? [] : [...host.children].filter((c) => c.hasAttribute('data-glass-drop'));
        hasDroplet = marked.length > 0;
        const lone = marked.length === 1 ? marked[0].dataset.glassDrop : '';
        const over = lone === 'above' || lone === 'beside';
        buds =
          marked.length > 1 || over
            ? marked
                .map((el) => ({
                  x: el.offsetLeft + host.clientLeft + el.offsetWidth / 2 - w / 2,
                  y: el.offsetTop + host.clientTop + el.offsetHeight / 2 - h / 2,
                  r: el.offsetWidth / 2,
                  el,
                }))
                .sort((a, b) => a.x - b.x)
                .slice(0, 4)
            : [];
        rode.length = 0;
        budPull =
          buds.length > 1
            ? Math.max(0, w / 2 - (buds[0].x - buds[0].r - Math.max(0, buds[1].x - buds[1].r - buds[0].x - buds[0].r)))
            : 0;
        budRise = lone === 'above' ? Math.max(0, -h / 2 - (buds[0].y - buds[0].r)) : 0;
        budSide =
          lone !== 'beside'
            ? 0
            : buds[0].x < 0
              ? -Math.max(0, -w / 2 - (buds[0].x - buds[0].r))
              : Math.max(0, buds[0].x + buds[0].r - w / 2);
        if (hasDroplet !== had) engine.wake();

        const s = engine.resolveColor(surfaceColorOf(host.parentElement));
        surface = [s[0], s[1], s[2]];
        const o = optics;
        const luminance = 0.2126 * surface[0] + 0.7152 * surface[1] + 0.0722 * surface[2];
        const isLightPage = luminance > 0.5;
        const isWarm = document.documentElement.getAttribute('data-theme') === 'warm';

        // Read host CSS custom properties for colored & neutral liquid glass optics.
        const cssTint = style.getPropertyValue('--glass-tint').trim();
        const cssTintAlpha = style.getPropertyValue('--glass-tint-alpha').trim();
        const cssBorder = style.getPropertyValue('--glass-border').trim();
        const cssBorderAlpha = style.getPropertyValue('--glass-border-alpha').trim();
        const cssRefraction = style.getPropertyValue('--glass-refraction').trim();
        const cssDispersion = style.getPropertyValue('--glass-dispersion').trim();

        const parsedRefraction = cssRefraction !== '' ? parseFloat(cssRefraction) : NaN;
        resolvedRefraction = Number.isFinite(parsedRefraction) ? parsedRefraction : undefined;
        const parsedDispersion = cssDispersion !== '' ? parseFloat(cssDispersion) : NaN;
        resolvedDispersion = Number.isFinite(parsedDispersion) ? parsedDispersion : undefined;

        // Tint opacity priority: data-glass-tint > options.tint > --glass-tint-alpha > default.
        const attrTintRaw = host.dataset.glassTint;
        const attrTint = attrTintRaw !== undefined && attrTintRaw !== '' ? parseFloat(attrTintRaw) : NaN;
        const cssAlphaNum = cssTintAlpha !== '' ? parseFloat(cssTintAlpha) : NaN;
        if (Number.isFinite(attrTint)) {
          resolvedTint = attrTint;
        } else if (typeof options.tint === 'number' && Number.isFinite(options.tint)) {
          resolvedTint = options.tint;
        } else if (Number.isFinite(cssAlphaNum)) {
          resolvedTint = cssAlphaNum;
        } else {
          resolvedTint = cssTint ? 0.56 : 0.54;
        }

        const hasCustomTint = Boolean(o?.tintColor || cssTint);
        const custom = o?.tintColor || cssTint || (isLightPage ? '' : (o?.dark?.tintColor ?? ''));
        const t = custom ? engine.resolveColor(custom) : null;
        const nextColor = t ? [t[0], t[1], t[2]] : isLightPage ? [1, 1, 1] : [0, 0, 0];
        const tone = 0.2126 * nextColor[0] + 0.7152 * nextColor[1] + 0.0722 * nextColor[2] > 0.5 ? 'light' : 'dark';
        if (host.dataset.glassTone !== tone) host.dataset.glassTone = tone;
        darkGlass = tone === 'dark';

        const line = darkGlass ? { ...o, ...o?.dark } : o;
        let nextBorder = null;
        let nextBorderAlpha = 1;
        let nextBorderWidth = o?.borderWidth ?? 1;

        if (line?.borderColor && (line.borderAlpha ?? 0) > 0) {
          const bc = engine.resolveColor(line.borderColor);
          if (bc) {
            nextBorder = [bc[0], bc[1], bc[2]];
            nextBorderAlpha = clamp((line.borderAlpha ?? 0) * bc[3]);
          }
        } else if (cssBorder) {
          const bc = engine.resolveColor(cssBorder);
          if (bc) {
            nextBorder = [bc[0], bc[1], bc[2]];
            const baNum = cssBorderAlpha !== '' ? parseFloat(cssBorderAlpha) : NaN;
            if (Number.isFinite(baNum)) {
              nextBorderAlpha = clamp(baNum * bc[3]);
            } else {
              nextBorderAlpha = clamp(bc[3] < 0.999 ? bc[3] : 0.36);
            }
            nextBorderWidth = o?.borderWidth ?? 1;
          }
        } else if (line?.borderAlpha === undefined && !hasCustomTint && isLightPage) {
          const neutralRim = isWarm ? 'rgba(128, 102, 72, 0.24)' : 'rgba(110, 118, 134, 0.24)';
          const bc = engine.resolveColor(neutralRim);
          if (bc) {
            nextBorder = [bc[0], bc[1], bc[2]];
            nextBorderAlpha = clamp(bc[3]);
            nextBorderWidth = o?.borderWidth ?? 1;
          }
        }
        borderWidthNow = nextBorderWidth;

        // Smooth cross-fade when tint or border changes (e.g. .lg-tone-emerald -> .lg-tone-amber).
        const nowColor = sampled ? mixRgb(color[0], color[1], colorT) : nextColor;
        const nowBorder = sampled && border ? mixRgb(border[0], border[1], colorT) : (nextBorder ?? nextColor);
        const changed =
          sampled &&
          (nowColor.some((v, i) => Math.abs(v - nextColor[i]) > 0.004) ||
            !!border !== !!nextBorder ||
            (border && nextBorder && nowBorder.some((v, i) => Math.abs(v - nextBorder[i]) > 0.004)));
        color = [nowColor, nextColor];
        border = nextBorder ? [nowBorder, nextBorder] : null;
        borderAlpha = nextBorder ? nextBorderAlpha : 1;
        colorT = changed ? 0 : 1;
        if (changed) engine.wake();

        const oc = (line?.outlineAlpha ?? 0) > 0 ? engine.resolveColor(line?.outlineColor || '#000000') : null;
        outline = oc ? { color: [oc[0], oc[1], oc[2]], alpha: clamp((line?.outlineAlpha ?? 0) * oc[3]) } : null;
        sampled = true;
        checkHidden();
      }

      if (w < 2 || h < 2) return null;

      // Skip hosts hidden via visibility/opacity/closed-popover/hidden/inert so
      // IntersectionObserver-visible hidden buttons (e.g. `#rules .rules-close`)
      // never enter vendor-glass-engine `cohere()` and carve neighbors.
      if (hostHidden) return null;

      // The host itself is scaled; the glass inside the canvas is divided by that scale.
      const p = clamp(press.x, -0.12, 1.15);
      const s = Math.max(0.5, scale.x);
      const k = lerp(1, Math.min(PRESS_SCALE, maxScale()), p) / s;
      const grow = (h * HOVER_GROW) / s;
      const row = buds.length > 0;
      const t = hasDroplet ? clamp(drop.x, 0, row ? 1.2 : 1.06) : 0;
      const pullGap = row ? budPull * t : h * (1 + DROPLET_GAP) * t;
      const rise = budRise * (1 - t);
      const aside = Math.abs(budSide) * (1 - t);
      const sideways = Math.sign(budSide);
      const sh = Math.max(1, restHeight ?? h);
      const hy = (h / 2) * k + grow * growY.x;
      const dropX = (w / 2 - h / 2) * k + grow * lerp(growX.x - growY.x, growX.x * 0.5, smooth(0, 0.15, t));
      const swing = row ? Math.ceil((buds[buds.length - 1].x - (w / 2 - budPull)) * BUD.overshoot) + 2 : 0;
      const reach = Math.max((w / 2) * k + grow * growX.x, !row && t > 0.001 ? dropX + hy : 0);

      // Undo pull stretch on the canvas so the glass stays a true rounded pill.
      const px = view.pulled?.sx ?? 1;
      const py = view.pulled?.sy ?? 1;
      const most = px === 1 && py === 1 ? 0 : Math.max(w, h) <= PULL.smallUntil ? PULL.smallStretchMax : PULL.stretchMax;
      const melt = swell ? Math.ceil(cohesionSoftness(h) / 4) + 3 : 0;
      const tuned = optics;
      const cast = (tuned?.shadow ?? 1) > 0;
      const softly = (swell ? 34 : 34 * 0.6) * Math.max(0.05, tuned?.shadowSoftness ?? 1) * 1.5;
      const below = ((swell ? 22 : 22 * 0.5) * Math.max(0, tuned?.shadowOffset ?? 1) * 1.6 + softly) / DESIGN_HEIGHT;
      const beside = cast && (tuned?.shadowSoftness ?? 1) > 1 ? Math.ceil((sh * softly) / DESIGN_HEIGHT) + 8 : 0;
      const bevelWidth =
        tuned?.bendMode !== 'bezel'
          ? 0
          : tuned.bendDepth === undefined
            ? Math.min(0.3 * Math.min(w, h), 36)
            : (clamp(tuned.bendDepth) * Math.min(w, h)) / 2;
      const bezel =
        bevelWidth > 0
          ? {
              depth: bevelWidth,
              bend: (tuned?.refraction ?? resolvedRefraction ?? 2) * 0.5 * bevelWidth,
              zoom: tuned?.zoom,
              split: 0.2 * Math.max(0, tuned?.dispersion ?? resolvedDispersion ?? 0.6),
              shine: tuned?.rimShine,
            }
          : undefined;
      const outward = bezel && bezel.bend < 0 ? Math.ceil(-bezel.bend) + 2 : 0;
      const besideFor = (stretch) =>
        Math.max(
          8,
          Math.ceil(reach * (1 + stretch) - w / 2 + 2),
          melt,
          swing,
          beside,
          outward,
          budSide ? Math.ceil(Math.abs(budSide)) + 10 : 0,
        );
      const aboveFor = (stretch) =>
        Math.max(
          10,
          Math.ceil(hy * (1 + stretch) - h / 2 + 2),
          melt,
          Math.ceil(beside / 3),
          outward,
          budRise ? Math.ceil(budRise) + 10 : 0,
        );
      const padX = besideFor(most);
      const above = aboveFor(most);
      const padBottom = Math.max(
        !cast ? above : Math.round(sh * Math.max(0.8, below + 0.08) + 4) + (beside ? 8 : 0),
        outward,
      );
      const padTop = above + (roomX > 0 || roomY > 0 ? (GROW - ((Math.ceil(h) + above + padBottom) % GROW)) % GROW : 0);
      const pullRoom = most ? { x: padX - besideFor(0), top: above - aboveFor(0) } : undefined;
      const spare = roomX > 0 && !fixedWidth ? (GROW_WIDE - ((Math.ceil(w) + 2 * padX) % GROW_WIDE)) % GROW_WIDE : 0;
      const origin = `${padX + w / 2}px ${padTop + h / 2}px`;
      const undo = px === 1 && py === 1 ? '' : `${(1 / px).toFixed(6)} ${(1 / py).toFixed(6)}`;
      if (undo !== unstretched || (undo && origin !== unstretchedAt)) {
        canvas.style.transformOrigin = unstretchedAt = origin;
        canvas.style.scale = unstretched = undo;
      }

      const rect = host.getBoundingClientRect();
      const pc = clamp(press.x);
      const unit = sh / DESIGN_HEIGHT;
      const bevel = lerp(DESIGN_HEIGHT * 0.42, 62, pc);
      const radius = corner === null ? 999 : corner * (hy / (h / 2));
      const each = corners ? corners.map((r) => r * (hy / (h / 2))) : undefined;
      const o = optics;
      const strength = Math.max(clamp(o?.light ?? 1, 0, 3), 1e-4);
      const bridge = h * 0.34 * py * smooth(0, 0.15, t) * (1 - smooth(0.8, 1, t));
      const dip = Math.hypot(hy * py, (pullGap * k * px) / 2) - hy * py;
      const droplets = !row
        ? undefined
        : buds.flatMap((b, i) => {
            const d = Math.min(budSprings[i]?.x ?? 0, 1 + BUD.overshoot);
            const size = lerp(BUD.seed, 1, smooth(0, Math.min(1, BUD.grown + i * BUD.grownStep), d));
            const x = lerp(lerp(buds[0].x, b.x, clamp(BUD.from)), b.x, d);
            ride(i, x - b.x, size, clamp(d));
            if (d <= 0.001) return [];
            const soft = sh * BUD.softness * smooth(0, 0.15, d) * (1 - smooth(0.8, 1, d));
            return [{ x, y: b.y + rise / 2, r: b.r * size, k: soft * (1 - 0.6 * closing) }];
          });

      const refractMul = Math.max(0, o?.refraction ?? resolvedRefraction ?? 1);
      const dispersionVal = Math.max(0, o?.dispersion ?? resolvedDispersion ?? 0.12);

      return {
        left: -padX - host.clientLeft,
        top: -padTop - host.clientTop,
        width: w + 2 * padX + spare,
        height: h + padTop + padBottom,
        room: pullRoom,
        unit,
        cx: padX + w / 2,
        cy: padTop + h / 2 - rise / 2,
        hx: ((w / 2 - pullGap / 2) * k + grow * growX.x) * px + aside / 2,
        hy: hy * py + rise / 2,
        radius,
        corners: each,
        bodyX: (-pullGap / 2) * k * px + (sideways * aside) / 2,
        droplets,
        droplet:
          !row && t > 0.001
            ? {
                x: dropX * px,
                r: hy * py,
                k: lerp(bridge, Math.min(bridge, 4 * dip), closing),
              }
            : undefined,
        bevel: (corner === null ? bevel : Math.min(bevel, (radius / unit) * 1.2)) * Math.max(0.05, o?.bevel ?? 1),
        band: corner === null || hasDroplet ? undefined : bevel * 0.35 * Math.max(0.05, o?.bendDepth ?? 1),
        shadow: (0.12 * lerp(0.55, 1, pc) * Math.max(0, o?.shadow ?? 1)) / strength,
        shadowSoftness: 34 * lerp(0.6, 1, pc) * Math.max(0.05, o?.shadowSoftness ?? 1),
        shadowOffset: 22 * lerp(0.5, 1, pc) * Math.max(0, o?.shadowOffset ?? 1),
        shadowFlush: o?.shadowFlush,
        strength,
        tune: o
          ? {
              rim: o.rim,
              rimWidth: o.rimWidth,
              fresnel: o.fresnel,
              inner: o.inner,
              reflection: o.reflection,
              caustic: o.caustic,
              mirror: o.mirror,
              bendCurve: o.bendCurve,
              bendDepth: o.bendDepth,
              saturation: o.saturation,
              frostEdge: o.frostEdge,
            }
          : undefined,
        color: mixRgb(color[0], color[1], colorT),
        border: border ? mixRgb(border[0], border[1], colorT) : undefined,
        borderAlpha: border ? borderAlpha : undefined,
        borderWidth: border ? borderWidthNow : undefined,
        outline: outline ? { ...outline, width: Math.max(0, o?.outlineWidth ?? 1) } : undefined,
        surface,
        edgeClear: 0.2,
        cursorLight: o?.cursorLight ?? true,
        pointerLight: (o?.light ?? 1) > 0,
        reflection: skipAround ? undefined : {
          height: sh,
          live,
          paint: (around, reach) => {
            const r = host.getBoundingClientRect();
            const box = {
              left: r.left + (r.width - w) / 2 - padX,
              top: r.top + (r.height - h) / 2 - padTop,
              width: w + 2 * padX + spare,
              height: h + padTop + padBottom,
            };
            drawAround(around, (backdrop ? host.closest(backdrop) : null) ?? document.body, box, reach, {
              skip: (el) => el === host || el.hasAttribute('data-glass-skip') || isExcluded(el),
              onStale: dirty,
            });
          },
        },
        refraction: {
          paint: (back) => {
            back.translate(padX, padTop);
            const fill = rgbCss(surface);
            const recoloured = fill !== page.fill;
            page.fill = fill;
            back.fillStyle = fill;
            back.fillRect(-padX, -padTop, w + 2 * padX + spare, h + padTop + padBottom);
            const root = (backdrop ? host.closest(backdrop) : null) ?? document.body;
            const r = host.getBoundingClientRect();
            const lx = r.left + (r.width - w) / 2;
            const ly = r.top + (r.height - h) / 2;
            const target = back.canvas;
            const sx = window.scrollX;
            const sy = window.scrollY;
            const key = `${target.width}:${target.height}:${Math.round(lx * 2)}:${Math.round(ly * 2)}:${Math.round(sx)}:${Math.round(sy)}`;
            const now = performance.now();
            if (!page.ctx) page.ctx = page.canvas.getContext('2d');
            const region = { left: lx - padX, top: ly - padTop, right: lx + w + padX, bottom: ly + h + padBottom };
            const dx = lx - page.lx + sx - page.sx;
            const dy = ly - page.ly + sy - page.sy;
            const touching = page.pinned.filter((el) => {
              const b = el.getBoundingClientRect();
              return b.width > 0 && b.height > 0 && b.right > region.left && b.left < region.right && b.bottom > region.top && b.top < region.bottom;
            });
            const still =
              sx === page.sx && sy === page.sy
                ? touching.every((el) => page.painted.includes(el))
                : page.rigid &&
                  !touching.length &&
                  !page.pins.some((b) => b.right > dx - padX && b.left < dx + w + padX && b.bottom > dy - padTop && b.top < dy + h + padBottom);
            const rides = !live && still && page.size === `${target.width}:${target.height}` && Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05;
            const at = back.getTransform();
            const moved = key !== page.key;
            const holds =
              !live &&
              page.ex + page.ey > 0 &&
              still &&
              at.a === page.a &&
              at.d === page.d &&
              dx - padX > page.box.left - 0.05 &&
              dy - padTop > page.box.top - 0.05 &&
              dx + w + padX < page.box.right + 0.05 &&
              dy + h + padBottom < page.box.bottom + 0.05;
            const byScroll = page.scrolled;
            page.scrolled = false;
            if (page.near !== view.near) {
              page.near = view.near;
              page.stale = true;
            }
            const aged = now - page.at > (live ? 120 : 3000);
            const carried = rides && byScroll;
            const again = !!page.ctx && (page.stale || (holds ? recoloured : (moved && !rides) || (aged && !carried)));
            clearTimeout(page.timer);
            page.timer = 0;
            if (page.ctx && again) {
              page.stale = false;
              page.key = key;
              page.at = now;
              page.size = `${target.width}:${target.height}`;
              page.lx = lx;
              page.ly = ly;
              page.sx = sx;
              page.sy = sy;
              const rx = live ? 0 : roomX;
              const ry = live ? 0 : roomY;
              const ex = Math.round(rx * at.a);
              const ey = Math.round(ry * at.d);
              page.ex = ex;
              page.ey = ey;
              page.a = at.a;
              page.d = at.d;
              page.e = at.e;
              page.f = at.f;
              page.box = { left: -padX - rx, top: -padTop - ry, right: w + padX + rx, bottom: h + padBottom + ry };
              const reach = { left: region.left - rx, top: region.top - ry, right: region.right + rx, bottom: region.bottom + ry };
              if (page.canvas.width !== target.width + 2 * ex || page.canvas.height !== target.height + 2 * ey) {
                page.canvas.width = target.width + 2 * ex;
                page.canvas.height = target.height + 2 * ey;
              }
              const pc2 = page.ctx;
              pc2.setTransform(1, 0, 0, 1, 0, 0);
              pc2.clearRect(0, 0, page.canvas.width, page.canvas.height);
              pc2.setTransform(at.a, at.b, at.c, at.d, at.e + ex, at.f + ey);
              const found = { pinned: [], touched: false, loose: false };
              drawDom(pc2, root, {
                origin: { left: lx, top: ly },
                region: reach,
                pinnedIn: region,
                skip: (el) => el === host || el.hasAttribute('data-glass-skip') || !!view.near?.includes(el) || isExcluded(el),
                onStale: () => {
                  page.stale = true;
                  view.dirty = true;
                  engine.wake();
                },
                found,
              });
              page.pinned = found.pinned;
              page.rigid = !found.loose;
              page.painted = [];
              page.pins = [];
              for (const el of found.touched ? found.pinned : []) {
                const b = el.getBoundingClientRect();
                if (!(b.width > 0 && b.height > 0 && b.right > region.left && b.left < region.right && b.bottom > region.top && b.top < region.bottom)) continue;
                page.painted.push(el);
                page.pins.push({ left: b.left - lx, top: b.top - ly, right: b.right - lx, bottom: b.bottom - ly });
              }
            }
            back.save();
            back.setTransform(1, 0, 0, 1, 0, 0);
            const kept = holds && !again;
            const ox = kept ? -Math.round(page.ex + page.a * dx + page.e - at.e) : -page.ex;
            const oy = kept ? -Math.round(page.ey + page.d * dy + page.f - at.f) : -page.ey;
            back.drawImage(page.canvas, ox, oy);
            back.restore();
            if (kept ? !rides || (!byScroll && now - page.at > SETTLE.after) : carried && aged && !again) {
              whenSettled(
                (timer) => (page.timer = timer),
                () => {
                  page.stale = true;
                  view.repaint = true;
                  engine.wake();
                },
              );
            }
            const read = `${target.width}:${target.height}:${ox}:${oy}`;
            const shifted = read !== page.read;
            page.read = read;
            if (kept && shifted) movedAt = now;
            return again || recoloured || shifted;
          },
          refract: lerp(44, 37, pc) * refractMul,
          magnify: Math.max(0, o?.magnify ?? 0),
          dispersion: dispersionVal,
          blurCenter: Math.max(0, o?.clearBlur ?? 0.35),
          blurEdge: Math.max(0, o?.clearBlurEdge ?? 2.2),
          frost: clamp(darkGlass ? (o?.dark?.tint ?? resolvedTint) : resolvedTint),
          blur,
          blurMix: o?.frostMix,
          radial: o?.bendMode === 'radial' ? 0.065 * refractMul : undefined,
          bezel,
        },
        screenX: rect.left + rect.width / 2,
        screenY: rect.top + rect.height / 2,
        scale: rect.width / Math.max(w * px, 1e-3),
      };
    },
    drawn: () => {
      if (ready || destroyed) return;
      ready = true;
      host.dataset.glassReady = '';
    },
    lost: () => {
      ready = false;
      delete host.dataset.glassReady;
      view.grow = 1;
    },
  };

  const isDisabled = () => host.matches(":disabled, [aria-disabled='true']");
  const dirty = () => {
    if (destroyed) return;
    view.dirty = true;
    engine.wake();
  };
  const forceRefresh = () => {
    if (destroyed) return;
    ensureCanvasAttached();
    checkHidden();
    page.stale = true;
    view.dirty = true;
    view.repaint = true;
    engine.wake();
  };
  const triggerPulse = (hold) => {
    if (destroyed || !swell || isDisabled()) return;
    if (hovered) {
      growX.v += PULSE_KICK.x;
      growY.v += PULSE_KICK.y;
    }
    settle = Math.max(0, hold ?? pulseHoldOption ?? PULSE);
    engine.light(view);
    dirty();
  };
  const triggerLight = () => {
    if (destroyed) return;
    engine.light(view);
    dirty();
  };

  lightOf.set(host, triggerLight);
  activeThemeHooks.add(forceRefresh);

  const onDown = () => {
    if (!swell || isDisabled()) return;
    pressed = true;
    engine.wake();
  };
  const onUp = () => {
    pressed = false;
    engine.wake();
  };
  const onEnter = (e) => {
    if (!swell || e.pointerType !== 'mouse' || isDisabled()) return;
    hovered = true;
    dirty();
  };
  const onLeave = () => {
    pressed = false;
    hovered = false;
    dirty();
  };

  const target = (trigger ? host.closest(trigger) : null) ?? host;
  if (target !== host) view.pressArea = target;
  target.addEventListener('pointerdown', onDown);
  target.addEventListener('pointerup', onUp);
  target.addEventListener('pointercancel', onUp);
  target.addEventListener('pointerenter', onEnter);
  target.addEventListener('pointerleave', onLeave);

  const io = new IntersectionObserver(([entry]) => {
    view.visible = entry.isIntersecting;
    checkHidden();
    dirty();
  });
  io.observe(host);

  const ro = new ResizeObserver(dirty);
  ro.observe(host);

  host.addEventListener('glass-measure', dirty);

  const onMutate = (mutations) => {
    if (destroyed) return;
    checkHidden();
    if (ensureCanvasAttached()) {
      engine.wake();
      return;
    }
    for (const m of mutations) {
      if (m.type === 'childList') {
        page.stale = true;
        view.repaint = true;
        break;
      }
    }
    dirty();
  };
  const mo = new MutationObserver(onMutate);
  mo.observe(host, {
    childList: true,
    attributes: true,
    attributeFilter: [
      'class',
      'disabled',
      'aria-pressed',
      'aria-checked',
      'aria-selected',
      'aria-expanded',
      'data-state',
      'data-glass-tint',
    ],
  });

  const onScroll = (e) => {
    const box = e.target instanceof Element ? e.target : null;
    if (!box) page.scrolled = true;
    else if (box.contains(host)) page.stale = true;
    else {
      const a = box.getBoundingClientRect();
      const b = canvas.getBoundingClientRect();
      if (!(a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom)) return;
    }
    view.repaint = true;
    engine.wake();
  };
  window.addEventListener('scroll', onScroll, { passive: true, capture: true });

  engine.add(view);

  const handle = {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      activeThemeHooks.delete(forceRefresh);
      instances.delete(host);
      lightOf.delete(host);
      engine.remove(view);
      clearTimeout(page.timer);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      io.disconnect();
      ro.disconnect();
      mo.disconnect();
      host.removeEventListener('glass-measure', dirty);
      window.removeEventListener('scroll', onScroll, { capture: true });
      target.removeEventListener('pointerdown', onDown);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
      target.removeEventListener('pointerenter', onEnter);
      target.removeEventListener('pointerleave', onLeave);
      canvas.remove();
      delete host.dataset.glassReady;
      delete host.dataset.glassTone;
      if (addedHostAttr) host.removeAttribute('data-glass-host');
      host.style.removeProperty('--glass-bend');
      for (const b of buds) {
        for (const name of ['--glass-drop-x', '--glass-drop-size', '--glass-drop-out']) {
          b.el.style.removeProperty(name);
        }
      }
    },
    refresh: forceRefresh,
    pulse: triggerPulse,
    light: triggerLight,
    paintNow() {
      if (destroyed) return false;
      ensureCanvasAttached();
      checkHidden();
      page.stale = true;
      engine.paintNow(view);
      return ready;
    },
  };

  instances.set(host, handle);
  return handle;
}

/** Synchronously paints an existing glass layer attached to `host`. */
export function paintGlassNow(host) {
  return instances.get(host)?.paintNow?.() ?? false;
}

/** Detaches and destroys any glass layer mounted on `host`. */
export function detachGlassLayer(host) {
  if (!host) return;
  const handle = instances.get(host);
  if (handle) handle.destroy();
}

/** Mounts glass layers on all matching non-skipped interactive controls under `root`. */
export function attachAllGlassControls(root = document) {
  if (!root) return [];
  ensureGlassStyles();
  const mounted = [];
  if (root.nodeType === 1 && root.matches(CONTROL_SELECTOR) && !shouldSkipControl(root)) {
    mounted.push(attachGlassLayer(root));
  }
  const nodes = root.querySelectorAll ? root.querySelectorAll(CONTROL_SELECTOR) : [];
  for (const el of nodes) {
    if (shouldSkipControl(el)) continue;
    mounted.push(attachGlassLayer(el));
  }
  return mounted;
}

/**
 * Mounts glass layers on all existing eligible interactive controls under `root`
 * and watches DOM mutations to auto-mount newly added ones (e.g. `.watch-player`, `.kick`)
 * and auto-destroy removed ones.
 */
export function observeGlassControls(root = document.body) {
  const target = root || document.body || document.documentElement;
  if (!target) return { disconnect() {}, refresh() {} };

  attachAllGlassControls(target);

  const mountSubtree = (node) => {
    if (!node || node.nodeType !== 1) return;
    if (node.matches(CONTROL_SELECTOR) && !shouldSkipControl(node)) {
      attachGlassLayer(node);
    }
    const descendants = node.querySelectorAll(CONTROL_SELECTOR);
    for (const el of descendants) {
      if (!shouldSkipControl(el)) attachGlassLayer(el);
    }
  };

  const unmountSubtree = (node) => {
    if (!node || node.nodeType !== 1) return;
    if (!node.isConnected && instances.has(node)) {
      detachGlassLayer(node);
    }
    const descendants = node.querySelectorAll('[data-glass-host]');
    for (const el of descendants) {
      if (!el.isConnected && instances.has(el)) {
        detachGlassLayer(el);
      }
    }
  };

  const refreshSubtree = (node) => {
    if (!node || node.nodeType !== 1) return;
    const own = instances.get(node);
    if (own) own.refresh();
    const descendants = node.querySelectorAll('[data-glass-host]');
    for (const el of descendants) {
      const h = instances.get(el);
      if (h) h.refresh();
    }
  };

  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.type === 'attributes') {
        refreshSubtree(m.target);
        continue;
      }
      for (const node of m.removedNodes) unmountSubtree(node);
      for (const node of m.addedNodes) mountSubtree(node);
    }
  });

  observer.observe(target, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['data-lg-select-state', 'hidden', 'inert'],
  });

  return {
    disconnect() {
      observer.disconnect();
    },
    refresh() {
      attachAllGlassControls(target);
    },
  };
}
