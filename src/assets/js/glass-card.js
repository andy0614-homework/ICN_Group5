// GlassCard — Vanilla ESM port of bilalgursen/liquid-glass `glass-card.tsx` (MIT).
// A card made of liquid glass: frosts and tints whatever lies behind it so text stays
// readable, pulls the rim gently inward radially, draws no border on light surfaces
// (white rim + faint black outline on dark surfaces), stays still under the pointer,
// and casts a two-layer soft CSS drop shadow underneath the glass (`z-index: -2`).

import { attachGlassLayer } from './glass-layer.js';

export const GLASS_CARD_TINT = 0.78;
export const GLASS_CARD_BLUR = 3;
export const GLASS_CARD_SHADOW =
  '0 16.5px 36px rgba(0, 0, 0, 0.08), 0 26.4px 55.9px rgba(0, 0, 0, 0.08)';

export const GLASS_CARD_OPTICS = {
  bendMode: 'radial',
  borderColor: '#ffffff',
  borderAlpha: 0.52,
  borderWidth: 1,
  outlineColor: '#000000',
  outlineAlpha: 0,
  outlineWidth: 0.1,
  frostMix: 1,
  frostEdge: 1,
  saturation: 1.5,
  refraction: 1,
  bendDepth: 0.7,
  bendCurve: 12,
  dispersion: 0,
  magnify: 0,
  light: 0,
  cursorLight: false,
  shadow: 0,
  dark: {
    tintColor: '#282828',
    tint: 0.62,
    borderColor: '#ffffff',
    borderAlpha: 0.45,
    outlineColor: '#000000',
    outlineAlpha: 0.17,
  },
};

const SHADOW_STYLE = `position:absolute;inset:0;border-radius:inherit;pointer-events:none;z-index:-2;box-shadow:${GLASS_CARD_SHADOW}`;
const CARD_SELECTOR = '[data-glass-card]';

const cardInstances = new WeakMap();

const NOOP_HANDLE = {
  destroy() {},
  refresh() {},
  paintNow() {
    return false;
  },
};

const clamp01 = (v) => Math.min(1, Math.max(0, v));

/**
 * Attaches a liquid glass card surface onto `host`.
 * Idempotent via `WeakMap`: calling again on the same host returns its existing handle.
 *
 * Returns `{ destroy(), refresh() }`.
 */
export function attachGlassCard(host, options = {}) {
  if (!host || host.nodeType !== 1) return NOOP_HANDLE;
  const existing = cardInstances.get(host);
  if (existing) return existing;
  if (options.disabled) return NOOP_HANDLE;

  const addedCardAttr = !host.hasAttribute('data-glass-card');
  if (addedCardAttr) host.setAttribute('data-glass-card', '');

  const darkBase = GLASS_CARD_OPTICS.dark;
  const opts = options.optics;
  const tint = options.tint ?? GLASS_CARD_TINT;
  const blur = options.blur ?? GLASS_CARD_BLUR;

  const mergedOptics = {
    ...GLASS_CARD_OPTICS,
    ...opts,
    dark: {
      tintColor: darkBase.tintColor,
      tint: options.tint ?? darkBase.tint,
      borderColor: opts?.borderColor ?? darkBase.borderColor,
      borderAlpha: opts?.borderAlpha ?? darkBase.borderAlpha,
      outlineColor: opts?.outlineColor ?? darkBase.outlineColor,
      outlineAlpha: opts?.outlineAlpha ?? darkBase.outlineAlpha,
      ...opts?.dark,
    },
  };

  host.style.setProperty('--glass-card-tint', `${clamp01(tint) * 100}%`);
  host.style.setProperty('--glass-card-tint-dark', `${clamp01(options.tint ?? darkBase.tint) * 100}%`);
  host.style.setProperty('--glass-card-blur', `${Math.max(0, blur)}px`);

  const layer = attachGlassLayer(host, {
    material: 'clear',
    tint,
    blur,
    live: Boolean(options.live),
    swell: false,
    pull: false,
    optics: mergedOptics,
    except: options.except,
    backdrop: options.backdrop,
    skipAround: options.skipAround ?? true,
  });

  const shadowEl = document.createElement('span');
  shadowEl.setAttribute('aria-hidden', 'true');
  shadowEl.setAttribute('data-glass-card-shadow', '');
  shadowEl.style.cssText = SHADOW_STYLE;

  let destroyed = false;

  const ensureShadowAttached = (force = false) => {
    if (destroyed || (!force && !host.isConnected)) return false;
    const layerCanvas = host.querySelector(':scope > canvas[data-glass-layer]');
    if (layerCanvas) {
      if (shadowEl.isConnected && shadowEl.parentElement === host && layerCanvas.nextSibling === shadowEl) {
        return false;
      }
      host.insertBefore(shadowEl, layerCanvas.nextSibling);
      return true;
    }
    if (shadowEl.isConnected && shadowEl.parentElement === host) return false;
    host.insertBefore(shadowEl, host.firstChild);
    return true;
  };

  ensureShadowAttached(true);

  const handle = {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cardInstances.delete(host);
      layer.destroy();
      shadowEl.remove();
      host.style.removeProperty('--glass-card-tint');
      host.style.removeProperty('--glass-card-tint-dark');
      host.style.removeProperty('--glass-card-blur');
      if (addedCardAttr) host.removeAttribute('data-glass-card');
    },
    refresh() {
      if (destroyed) return;
      layer.refresh();
      ensureShadowAttached();
    },
    paintNow() {
      if (destroyed) return false;
      const ok = layer.paintNow ? layer.paintNow() : false;
      ensureShadowAttached(true);
      return ok;
    },
  };

  cardInstances.set(host, handle);
  return handle;
}

/** Detaches and destroys any glass card mounted on `host`. */
export function detachGlassCard(host) {
  if (!host) return;
  const handle = cardInstances.get(host);
  if (handle) handle.destroy();
}

/** Mounts glass cards on all `[data-glass-card]` elements under `root`. */
export function attachAllGlassCards(root = document) {
  if (!root) return [];
  const mounted = [];
  if (root.nodeType === 1 && root.matches?.(CARD_SELECTOR)) {
    mounted.push(attachGlassCard(root));
  }
  const nodes = root.querySelectorAll ? root.querySelectorAll(CARD_SELECTOR) : [];
  for (const el of nodes) {
    mounted.push(attachGlassCard(el));
  }
  return mounted;
}
