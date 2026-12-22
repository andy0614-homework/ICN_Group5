import { drawDom } from './vendor-dom-snapshot.js';
import { LIGHT_PALETTES, defaultStyle, duration, lightStyle, newFront, rimLumps, waveFront } from './glass-wave-model.js';
import { WaveRenderer } from './glass-wave-renderer.js';

const ID = 'enter-sweep-overlay';

const shouldSkip = (el) =>
  el.id === ID || !!el.closest?.('#' + ID) || !!el.hasAttribute?.('data-glass-skip');

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

function captureSnapshot(W, H, dpr, PW, PH, fill) {
  const snap = document.createElement('canvas');
  snap.width = PW;
  snap.height = PH;
  const ctx = snap.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = fill;
  ctx.fillRect(0, 0, W, H);
  drawDom(ctx, document.body, {
    origin: { left: 0, top: 0 },
    region: { left: 0, top: 0, right: W, bottom: H },
    skip: shouldSkip,
  });
  return snap;
}

export async function playCurtainFreeSweep({ originEl, onSwap, isWarm = false } = {}) {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    await onSwap?.();
    return;
  }

  const W = window.innerWidth;
  const H = window.innerHeight;
  const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
  const PW = Math.max(2, Math.round(W * dpr));
  const PH = Math.max(2, Math.round(H * dpr));
  const fill = isWarm ? '#F5EFE6' : '#F2F4F2';

  const rect = originEl?.getBoundingClientRect?.();
  const src = rect && rect.width > 0
    ? { x: rect.left, y: rect.top, w: rect.width, h: rect.height }
    : { x: W / 2 - 90, y: H / 2 - 27, w: 180, h: 54 };

  // Snapshot 1: lobby view captured once before DOM swap
  const lobbyCanvas = captureSnapshot(W, H, dpr, PW, PH, fill);

  const stale = document.getElementById(ID);
  if (stale) stale.remove();

  const canvas = document.createElement('canvas');
  canvas.id = ID;
  canvas.setAttribute('data-glass-skip', '');
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:1050;pointer-events:auto;display:block;';
  canvas.width = PW;
  canvas.height = PH;
  document.body.appendChild(canvas);

  const r = new WaveRenderer(canvas, { alpha: false });
  if (!r.ok) {
    try { r.dispose(); } catch {}
    canvas.remove();
    await onSwap?.();
    return;
  }

  const style = lightStyle({ ...defaultStyle('center'), palette: LIGHT_PALETTES.mono });
  style.anticipation = 0.06;
  style.travel = 0.94;
  style.amplitude = 40;
  style.lensWidth = 155;
  style.aberration = 0.65;
  style.blur = 14;
  style.gatherDots = 0;
  style.gatherGlow = 0;
  // Remove unused rim/hairline/particle tail durations since noLightCurtain hides them.
  style.rimFade = 0;
  style.hairlineLinger = 0;
  style.hairlineFade = 0;
  style.particleLife = 0;

  try {
    // Freeze lobby frame seamlessly while DOM swaps underneath
    r.setScreen(lobbyCanvas, W, H, style.blur, 'content');
    r.setSize(W, H);
    r.setBlur(style.blur);
    r.render(null, style, null, null, { same: true, noLightCurtain: true });

    // Swap DOM underneath the still frame
    await onSwap?.();

    // Let browser lay out #game-view and paint its WebGL2 keypad buttons
    await nextFrame();
    await nextFrame();

    // Snapshot 2: game view captured once after DOM swap
    const gameCanvas = captureSnapshot(W, H, dpr, PW, PH, fill);
    r.setScreen(gameCanvas, W, H, style.blur, 'revealed');

    // Pure crystal curtain-free optical distortion sweep
    const total = duration(style);
    const front = newFront();
    const start = performance.now();

    await new Promise((resolve, reject) => {
      const frame = (now) => {
        try {
          const sec = Math.max(0, (now - start) / 1000);
          const p = Math.min(sec / total, 1);
          waveFront(p, src, W, H, style, null, front);
          r.render(front, style, rimLumps(sec, W, H, 0, 0), null, {
            floor: 1,
            gain: 1,
            round: true,
            same: false,
            light: true,
            release: 0,
            noLightCurtain: true,
          });
          if (p >= 1) {
            resolve();
            return;
          }
          requestAnimationFrame(frame);
        } catch (err) {
          reject(err);
        }
      };
      requestAnimationFrame(frame);
    });
  } finally {
    try { r.dispose(); } catch {}
    canvas.remove();
  }
}
