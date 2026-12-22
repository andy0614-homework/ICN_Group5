// Minimal 60Hz pacing and haptic bridge for the WebGL2 Liquid Glass ESM modules.

const HAPTIC_MAP = Object.freeze({
  soft: 'tap',
  light: 'selection',
});

// Compare live timestamps so a display mode change does not retain the startup divisor.
export function shouldSkipFrame60Hz(now, lastPaintedTs) {
  if (!(lastPaintedTs > 0)) return false;
  const elapsed = now - lastPaintedTs;
  if (elapsed >= 15) return false;
  if (elapsed < 10) return true;
  // 90/144 Hz alternate short and long intervals across 60 Hz boundaries.
  return Math.ceil(now * 0.06 - 0.001) === Math.ceil(lastPaintedTs * 0.06 - 0.001);
}

export function triggerHaptic(pattern, options) {
  void options;
  if (typeof window === 'undefined') return;
  const mapped = HAPTIC_MAP[pattern] || pattern || 'selection';
  window.triggerHaptic?.(mapped);
}

export function prefersReducedMotion() {
  return typeof window !== 'undefined' && Boolean(window.prefersReducedMotion ? window.prefersReducedMotion() : (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches));
}

export function setMotionBusy(_token, _busy) {}
