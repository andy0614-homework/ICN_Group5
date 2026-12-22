// Dedicated zero-flash GlassCard popover controller.
// Pre-paints the card and any inner glass controls synchronously before Frame 1
// so popovers reveal directly as liquid glass without a plain-CSS flash or snap.

import { attachGlassCard } from './glass-card.js';
import { paintGlassNow } from './glass-layer.js';

const NOOP_POPOVER = {
  open() {},
  close(onClosed) {
    onClosed?.();
  },
  refresh() {},
  destroy() {},
};

/**
 * Creates a zero-flash GlassCard popover controller for `cardEl`.
 * Returns `{ open({ position, items }), close(onClosed), refresh(), destroy() }`.
 */
export function createGlassCardPopover(cardEl, options = {}) {
  if (!cardEl || cardEl.nodeType !== 1) return NOOP_POPOVER;

  const cardCtrl = attachGlassCard(cardEl, {
    except: '#headerPopoverPortal',
    skipAround: true,
    ...options,
  });

  const clearInlinePose = () => {
    cardEl.style.transition = '';
    cardEl.style.opacity = '';
    cardEl.style.transform = '';
  };

  return {
    open({ position, items } = {}) {
      // 1. Disable transitions while positioning and pre-painting.
      cardEl.style.transition = 'none';
      // 2. Mark popover as preparing so checkHidden() allows opacity < 0.02.
      cardEl.setAttribute('data-glass-prepare', '');
      cardEl.dataset.lgSelectState = 'preparing';
      // 3. Apply stagger indices when provided.
      if (Array.isArray(items)) {
        items.forEach((el, idx) => {
          if (el?.style) el.style.setProperty('--glass-i', String(idx));
        });
      }
      // 4. Place card at its exact final resting box with zero transform offset.
      position?.();
      // 5. Force layout before synchronous WebGL2 paint.
      void cardEl.offsetWidth;
      // 6. Synchronously pre-paint the card and inner glass hosts before Frame 1.
      cardCtrl.paintNow();
      for (const btn of cardEl.querySelectorAll('[data-glass-host]')) {
        if (btn !== cardEl) paintGlassNow(btn);
      }
      // 7. Set initial reveal pose and commit style.
      cardEl.style.opacity = '0';
      cardEl.style.transform = 'translate3d(0, -6px, 0)';
      void cardEl.offsetWidth;
      // 8. Clear inline overrides, exit prepare mode, and enter open state.
      clearInlinePose();
      cardEl.removeAttribute('data-glass-prepare');
      cardEl.dataset.lgSelectState = 'open';
    },

    close(onClosed) {
      cardEl.removeAttribute('data-glass-prepare');
      clearInlinePose();
      cardEl.dataset.lgSelectState = 'closed';
      onClosed?.();
    },

    refresh() {
      if (cardEl.dataset.lgSelectState !== 'open') return;
      cardCtrl.refresh();
    },

    destroy() {
      cardCtrl.destroy();
    },
  };
}
