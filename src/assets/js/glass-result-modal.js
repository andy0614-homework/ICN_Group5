// Liquid Glass Result Modal — zero-flash GlassCard overlay for 1A2B round results.
// Lazily creates DOM once, pre-paints card & action pills synchronously before Frame 1,
// and plays a lightweight translucent glass-shard confetti burst on win only.

import { attachGlassCard } from './glass-card.js';
import { attachGlassLayer, paintGlassNow } from './glass-layer.js';

const CONFETTI_COUNT = 44;
const CONFETTI_MAX_MS = 2300;
const CONFETTI_MIN_ALPHA = 0.02;
const CONFETTI_DPR_CAP = 1.5;
const CLOSE_FADE_MS = 200;

const PEARL_PALETTE = ['#34C759', '#8CE3A6', '#7CC4FA', '#C4B5FD', '#F7D774', '#FFFFFF'];
const WARM_PALETTE = ['#E8C27A', '#89B88C', '#F2B48D', '#FFF7E6', '#D4A55B'];

const PRIMARY_TONE_CLASSES = ['lg-tone-emerald', 'lg-tone-cobalt', 'lg-tone-amber'];

const TITLE_KEYS = {
  win: 'result_win_title',
  timeout: 'result_timeout_title',
  ended: 'result_ended_title',
};

const ICON_SVG = {
  win: [
    '<svg class="result-icon result-icon-win" viewBox="0 0 36 36" width="34" height="34" fill="none" aria-hidden="true">',
    '  <path class="result-check-path" d="M8.5 18.8L15 25.2L27.5 11.5" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round" pathLength="1"/>',
    '</svg>',
  ].join(''),
  timeout: [
    '<svg class="result-icon result-icon-timeout" viewBox="0 0 36 36" width="32" height="32" fill="none" aria-hidden="true">',
    '  <path d="M11 7h14M11 29h14" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"/>',
    '  <path d="M13 7c0 6 5 8.5 5 11s-5 5-5 11M23 7c0 6-5 8.5-5 11s5 5 5 11" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>',
    '  <path d="M14.8 26.2h6.4l-3.2-4.6-3.2 4.6z" fill="currentColor" opacity="0.55"/>',
    '</svg>',
  ].join(''),
  ended: [
    '<svg class="result-icon result-icon-ended" viewBox="0 0 36 36" width="32" height="32" fill="none" aria-hidden="true">',
    '  <path d="M11 7v22" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"/>',
    '  <path d="M11 9.5h13.5l-3.4 5 3.4 5H11" fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round"/>',
    '</svg>',
  ].join(''),
};

const FALLBACK_TEXT = {
  result_win_title: 'You got it!',
  result_timeout_title: "Time's up",
  result_ended_title: 'Round ended',
  result_guesses: '{count} guesses',
  result_first_badge: 'First solver',
  result_answer_label: 'Answer',
  result_play_again: 'Play again',
  result_watch_others: 'Watch players',
  result_back_lobby: 'Back to lobby',
};

const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const isWarmTheme = () =>
  typeof document !== 'undefined' &&
  document.documentElement.getAttribute('data-theme') === 'warm';

const normalizeVariant = (value) =>
  value === 'timeout' || value === 'ended' ? value : 'win';

const formatFallback = (key, vars) => {
  let out = FALLBACK_TEXT[key] ?? key;
  if (vars && typeof vars === 'object') {
    for (const [k, v] of Object.entries(vars)) {
      out = out.replaceAll(`{${k}}`, String(v));
    }
  }
  return out;
};

/**
 * Creates a lazily mounted, zero-flash Liquid Glass result modal controller.
 * Returns `{ open(payload), close(immediate), setRoundOngoing(ongoing), refreshTheme(), isOpen(), destroy() }`.
 */
export function createResultModal({ t, onPlayAgain, onWatchOthers, onClose } = {}) {
  let mounted = false;
  let destroyed = false;
  let openState = false;
  let currentVariant = 'win';
  let currentRoundOngoing = false;
  let closeTimer = 0;
  let confettiRaf = 0;
  let confettiParticles = [];
  let confettiStartAt = 0;
  let confettiLastAt = 0;
  let confettiW = 0;
  let confettiH = 0;
  let keyListenerActive = false;
  let resizeListenerActive = false;
  let previouslyFocused = null;

  let overlay = null;
  let backdropBtn = null;
  let confettiCanvas = null;
  let confettiCtx = null;
  let cardEl = null;
  let medallionEl = null;
  let titleEl = null;
  let answerLabelEl = null;
  let answerDigitsEl = null;
  let metaRowEl = null;
  let primaryBtn = null;
  let primaryLabelEl = null;
  let secondaryBtn = null;
  let secondaryLabelEl = null;

  let cardCtrl = null;
  let primaryLayer = null;
  let secondaryLayer = null;

  const translate = (key, vars) => {
    if (typeof t === 'function') {
      const value = t(key, vars);
      if (value !== undefined && value !== null && value !== '') return String(value);
    }
    return formatFallback(key, vars);
  };

  const clearInlineCardPose = () => {
    if (!cardEl) return;
    cardEl.style.transition = '';
    cardEl.style.opacity = '';
    cardEl.style.transform = '';
  };

  const setKeyListener = (active) => {
    if (active === keyListenerActive || typeof document === 'undefined') return;
    keyListenerActive = active;
    if (active) document.addEventListener('keydown', onKeyDown, true);
    else document.removeEventListener('keydown', onKeyDown, true);
  };

  const setResizeListener = (active) => {
    if (active === resizeListenerActive || typeof window === 'undefined') return;
    resizeListenerActive = active;
    if (active) window.addEventListener('resize', onConfettiResize, { passive: true });
    else window.removeEventListener('resize', onConfettiResize);
  };

  const sizeConfettiCanvas = () => {
    if (!confettiCanvas || !confettiCtx || typeof window === 'undefined') return;
    const dpr = Math.min(window.devicePixelRatio || 1, CONFETTI_DPR_CAP);
    confettiW = Math.max(1, window.innerWidth || 0);
    confettiH = Math.max(1, window.innerHeight || 0);
    confettiCanvas.width = Math.round(confettiW * dpr);
    confettiCanvas.height = Math.round(confettiH * dpr);
    confettiCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  const onConfettiResize = () => {
    if (!confettiRaf) return;
    sizeConfettiCanvas();
  };

  const stopConfetti = () => {
    if (confettiRaf) {
      cancelAnimationFrame(confettiRaf);
      confettiRaf = 0;
    }
    setResizeListener(false);
    confettiParticles = [];
    if (confettiCtx && confettiCanvas) {
      confettiCtx.save();
      confettiCtx.setTransform(1, 0, 0, 1, 0, 0);
      confettiCtx.clearRect(0, 0, confettiCanvas.width, confettiCanvas.height);
      confettiCtx.restore();
    }
  };

  const drawShard = (ctx, p) => {
    const w = p.size;
    const h = p.size * p.aspect;
    const r = Math.min(w, h) * 0.42;

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.angle);
    ctx.scale(p.tiltX, p.tiltY);
    ctx.globalAlpha = Math.max(0, Math.min(1, p.alpha));

    ctx.beginPath();
    if (p.shape === 0) {
      // Soft Liquid Glass diamond shard
      ctx.moveTo(0, -h * 0.62);
      ctx.quadraticCurveTo(w * 0.56, 0, 0, h * 0.62);
      ctx.quadraticCurveTo(-w * 0.56, 0, 0, -h * 0.62);
    } else if (p.shape === 1) {
      // Translucent rounded petal
      ctx.moveTo(-w * 0.5, 0);
      ctx.quadraticCurveTo(-w * 0.5, -h * 0.55, 0, -h * 0.55);
      ctx.quadraticCurveTo(w * 0.5, -h * 0.55, w * 0.5, 0);
      ctx.quadraticCurveTo(w * 0.5, h * 0.55, 0, h * 0.55);
      ctx.quadraticCurveTo(-w * 0.5, h * 0.55, -w * 0.5, 0);
    } else {
      // Slim curved ribbon / glass sliver
      ctx.moveTo(-w * 0.5 + r, -h * 0.35);
      ctx.lineTo(w * 0.5 - r, -h * 0.35);
      ctx.quadraticCurveTo(w * 0.5, -h * 0.35, w * 0.5, 0);
      ctx.quadraticCurveTo(w * 0.5, h * 0.35, w * 0.5 - r, h * 0.35);
      ctx.lineTo(-w * 0.5 + r, h * 0.35);
      ctx.quadraticCurveTo(-w * 0.5, h * 0.35, -w * 0.5, 0);
      ctx.quadraticCurveTo(-w * 0.5, -h * 0.35, -w * 0.5 + r, -h * 0.35);
    }
    ctx.closePath();

    ctx.fillStyle = p.color;
    ctx.fill();

    // Faint specular rim highlight to read like soft frosted glass.
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.lineWidth = 0.9;
    ctx.stroke();

    ctx.restore();
  };

  const stepConfetti = (now) => {
    if (!confettiCtx || !confettiCanvas || destroyed || !openState) {
      stopConfetti();
      return;
    }

    const elapsed = now - confettiStartAt;
    const rawDt = (now - confettiLastAt) / 1000;
    const dt = Math.min(0.05, Math.max(0.001, rawDt));
    confettiLastAt = now;

    confettiCtx.clearRect(0, 0, confettiW, confettiH);

    const fadeProgress = Math.max(0, (elapsed - CONFETTI_MAX_MS * 0.42) / (CONFETTI_MAX_MS * 0.58));
    let anyVisible = false;

    for (let i = 0; i < confettiParticles.length; i++) {
      const p = confettiParticles[i];
      const dragFactor = Math.pow(p.drag, dt * 60);
      p.vx *= dragFactor;
      p.vy = p.vy * dragFactor + p.gravity * dt;
      p.swayPhase += p.swaySpeed * dt;
      p.x += (p.vx + Math.sin(p.swayPhase) * p.swayAmp) * dt;
      p.y += p.vy * dt;
      p.angle += p.spin * dt;
      p.tumblePhase += p.tumbleSpeed * dt;
      p.tiltX = 0.42 + 0.58 * Math.abs(Math.cos(p.tumblePhase));
      p.tiltY = 0.74 + 0.26 * Math.abs(Math.sin(p.tumblePhase * 0.7));

      const ageFade = Math.max(0, 1 - Math.pow(fadeProgress, p.fadePower));
      p.alpha = p.baseAlpha * ageFade;

      if (p.alpha >= CONFETTI_MIN_ALPHA && p.y < confettiH + 40) {
        anyVisible = true;
        drawShard(confettiCtx, p);
      }
    }

    if (elapsed >= CONFETTI_MAX_MS || !anyVisible) {
      stopConfetti();
      return;
    }

    confettiRaf = requestAnimationFrame(stepConfetti);
  };

  const launchConfetti = () => {
    stopConfetti();
    if (!confettiCanvas || !confettiCtx || currentVariant !== 'win' || prefersReducedMotion()) return;

    sizeConfettiCanvas();
    const rect = cardEl?.getBoundingClientRect();
    const originX = rect && rect.width > 0 ? rect.left + rect.width / 2 : confettiW / 2;
    const originY = rect && rect.height > 0 ? rect.top + rect.height * 0.42 : confettiH * 0.45;
    const palette = isWarmTheme() ? WARM_PALETTE : PEARL_PALETTE;

    confettiParticles = [];
    for (let i = 0; i < CONFETTI_COUNT; i++) {
      // Fan upward and outward around the card center with slight layered arcs.
      const spread = (i / Math.max(1, CONFETTI_COUNT - 1) - 0.5) * 2;
      const angle = -Math.PI / 2 + spread * 1.12 + (Math.random() - 0.5) * 0.34;
      const speed = 260 + Math.random() * 340;
      const spawnOffset = (Math.random() - 0.5) * Math.min(180, (rect?.width || 240) * 0.58);
      const color = palette[Math.floor(Math.random() * palette.length)];
      const isWhite = color === '#FFFFFF' || color === '#FFF7E6';

      confettiParticles.push({
        x: originX + spawnOffset * 0.55,
        y: originY + (Math.random() - 0.5) * 24,
        vx: Math.cos(angle) * speed + (Math.random() - 0.5) * 70,
        vy: Math.sin(angle) * speed - Math.random() * 60,
        gravity: 360 + Math.random() * 190,
        drag: 0.955 + Math.random() * 0.022,
        swayPhase: Math.random() * Math.PI * 2,
        swaySpeed: 2.2 + Math.random() * 3.1,
        swayAmp: 12 + Math.random() * 26,
        size: 7.5 + Math.random() * 7.5,
        aspect: 0.65 + Math.random() * 0.85,
        shape: i % 3,
        angle: Math.random() * Math.PI * 2,
        spin: (Math.random() - 0.5) * 5.2,
        tumblePhase: Math.random() * Math.PI * 2,
        tumbleSpeed: 2.4 + Math.random() * 4.2,
        tiltX: 1,
        tiltY: 1,
        color,
        baseAlpha: isWhite ? 0.72 + Math.random() * 0.2 : 0.66 + Math.random() * 0.26,
        alpha: 0.82,
        fadePower: 1.05 + Math.random() * 0.65,
      });
    }

    confettiStartAt = performance.now();
    confettiLastAt = confettiStartAt;
    setResizeListener(true);
    confettiRaf = requestAnimationFrame(stepConfetti);
  };

  const updatePrimaryButton = ({ refreshLayer = false } = {}) => {
    if (!primaryBtn) return;
    primaryBtn.classList.remove(...PRIMARY_TONE_CLASSES);
    if (currentRoundOngoing) {
      primaryBtn.classList.add('lg-tone-cobalt');
      if (primaryLabelEl) primaryLabelEl.textContent = translate('result_watch_others');
    } else if (currentVariant === 'win') {
      primaryBtn.classList.add('lg-tone-emerald');
      if (primaryLabelEl) primaryLabelEl.textContent = translate('result_play_again');
    } else {
      primaryBtn.classList.add('lg-tone-amber');
      if (primaryLabelEl) primaryLabelEl.textContent = translate('result_play_again');
    }
    if (refreshLayer) primaryLayer?.refresh?.();
  };

  const renderMedallion = (variant) => {
    if (!medallionEl) return;
    const svg = ICON_SVG[variant] || ICON_SVG.win;
    medallionEl.innerHTML =
      '<span class="result-medallion-halo is-outer"></span>' +
      '<span class="result-medallion-halo is-inner"></span>' +
      svg;
  };

  const renderDigits = (answer, length) => {
    if (!answerDigitsEl) return;
    const totalLen = Math.max(1, Number(length) || 4);
    const chars = Array.from(String(answer ?? '').trim());
    answerDigitsEl.textContent = '';
    for (let i = 0; i < totalLen; i++) {
      const tile = document.createElement('span');
      tile.className = 'result-digit-tile';
      tile.style.setProperty('--digit-i', String(i));
      tile.textContent = chars[i] ?? '—';
      answerDigitsEl.appendChild(tile);
    }
  };

  const renderMetaPills = ({ variant, length, guesses, isMultiplayer, isFirst }) => {
    if (!metaRowEl) return;
    metaRowEl.textContent = '';

    if (variant === 'win') {
      const scorePill = document.createElement('span');
      scorePill.className = 'result-meta-pill is-emerald';
      scorePill.textContent = `${length}A0B`;
      metaRowEl.appendChild(scorePill);
    }

    const guessesPill = document.createElement('span');
    guessesPill.className = 'result-meta-pill';
    guessesPill.textContent = translate('result_guesses', { count: guesses });
    metaRowEl.appendChild(guessesPill);

    if (isFirst && isMultiplayer) {
      const firstPill = document.createElement('span');
      firstPill.className = 'result-meta-pill is-gold';
      firstPill.textContent = translate('result_first_badge');
      metaRowEl.appendChild(firstPill);
    }
  };

  const onBackdropClick = () => {
    if (!openState) return;
    close(false, { restoreFocus: false });
    onClose?.();
  };

  const onPrimaryClick = () => {
    if (!openState) return;
    const goWatch = currentRoundOngoing;
    close(false, { restoreFocus: false });
    if (goWatch) onWatchOthers?.();
    else onPlayAgain?.();
  };

  const onSecondaryClick = () => {
    if (!openState) return;
    close(false, { restoreFocus: false });
    onClose?.();
  };

  const onKeyDown = (e) => {
    if (!openState || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    close(false, { restoreFocus: false });
    onClose?.();
  };

  const ensureMounted = () => {
    if (mounted || destroyed || typeof document === 'undefined' || !document.body) return mounted;

    overlay = document.createElement('div');
    overlay.id = 'result-modal-overlay';
    overlay.className = 'result-modal-overlay';
    overlay.hidden = true;
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'result-modal-title');

    backdropBtn = document.createElement('button');
    backdropBtn.type = 'button';
    backdropBtn.className = 'result-modal-backdrop';
    backdropBtn.setAttribute('data-glass-skip', '');
    backdropBtn.tabIndex = -1;
    backdropBtn.setAttribute('aria-label', 'Close');

    confettiCanvas = document.createElement('canvas');
    confettiCanvas.id = 'result-confetti-canvas';
    confettiCanvas.className = 'result-confetti-canvas';
    confettiCanvas.setAttribute('data-glass-skip', '');
    confettiCanvas.setAttribute('aria-hidden', 'true');
    confettiCtx = confettiCanvas.getContext('2d');

    cardEl = document.createElement('div');
    cardEl.id = 'result-modal-card';
    cardEl.className = 'result-modal-card';
    cardEl.setAttribute('data-glass-card', '');
    cardEl.dataset.lgSelectState = 'closed';

    medallionEl = document.createElement('div');
    medallionEl.id = 'result-medallion';
    medallionEl.className = 'result-medallion';
    medallionEl.setAttribute('aria-hidden', 'true');

    titleEl = document.createElement('h2');
    titleEl.id = 'result-modal-title';
    titleEl.className = 'result-modal-title';

    answerLabelEl = document.createElement('div');
    answerLabelEl.id = 'result-answer-label';
    answerLabelEl.className = 'result-answer-label';

    answerDigitsEl = document.createElement('div');
    answerDigitsEl.id = 'result-answer-digits';
    answerDigitsEl.className = 'result-answer-digits';

    metaRowEl = document.createElement('div');
    metaRowEl.id = 'result-meta-row';
    metaRowEl.className = 'result-meta-row';

    const actionsEl = document.createElement('div');
    actionsEl.className = 'result-modal-actions';

    primaryBtn = document.createElement('button');
    primaryBtn.type = 'button';
    primaryBtn.id = 'result-btn-primary';
    primaryBtn.className = 'result-btn-primary lg-glass-btn lg-tone-emerald';
    primaryBtn.setAttribute('data-glass-tint', '0.88');
    primaryLabelEl = document.createElement('span');
    primaryLabelEl.className = 'result-btn-label';
    primaryBtn.appendChild(primaryLabelEl);

    secondaryBtn = document.createElement('button');
    secondaryBtn.type = 'button';
    secondaryBtn.id = 'result-btn-secondary';
    secondaryBtn.className = 'result-btn-secondary lg-glass-btn lg-tone-neutral';
    secondaryBtn.setAttribute('data-glass-tint', '0.88');
    secondaryLabelEl = document.createElement('span');
    secondaryLabelEl.className = 'result-btn-label';
    secondaryBtn.appendChild(secondaryLabelEl);

    actionsEl.append(primaryBtn, secondaryBtn);
    cardEl.append(medallionEl, titleEl, answerLabelEl, answerDigitsEl, metaRowEl, actionsEl);
    overlay.append(backdropBtn, confettiCanvas, cardEl);
    document.body.appendChild(overlay);

    // Mount synchronously right after appendChild so our `except`/`skipAround` options win
    // before any document-level MutationObserver processes the new controls.
    cardCtrl = attachGlassCard(cardEl, {
      except: '#result-modal-overlay',
      skipAround: true,
      tint: 0.80,
    });
    primaryLayer = attachGlassLayer(primaryBtn, {
      except: '#result-modal-overlay',
      skipAround: true,
    });
    secondaryLayer = attachGlassLayer(secondaryBtn, {
      except: '#result-modal-overlay',
      skipAround: true,
    });

    backdropBtn.addEventListener('click', onBackdropClick);
    primaryBtn.addEventListener('click', onPrimaryClick);
    secondaryBtn.addEventListener('click', onSecondaryClick);

    mounted = true;
    return true;
  };

  function open({
    variant = 'win',
    answer = '',
    guesses = 0,
    length = 4,
    isMultiplayer = false,
    isFirst = false,
    roundOngoing = false,
  } = {}) {
    if (destroyed || !ensureMounted()) return;

    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = 0;
    }

    const nextVariant = normalizeVariant(variant);
    const safeLength = Math.max(1, Number(length) || 4);
    const safeGuesses = Math.max(0, Number.isFinite(Number(guesses)) ? Math.floor(Number(guesses)) : 0);

    if (!openState && typeof document !== 'undefined') {
      previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }

    currentVariant = nextVariant;
    currentRoundOngoing = Boolean(roundOngoing);
    openState = true;

    overlay.dataset.variant = nextVariant;
    renderMedallion(nextVariant);
    titleEl.textContent = translate(TITLE_KEYS[nextVariant]);
    answerLabelEl.textContent = translate('result_answer_label');
    renderDigits(answer, safeLength);
    renderMetaPills({
      variant: nextVariant,
      length: safeLength,
      guesses: safeGuesses,
      isMultiplayer: Boolean(isMultiplayer),
      isFirst: Boolean(isFirst),
    });
    updatePrimaryButton({ refreshLayer: false });
    if (secondaryLabelEl) secondaryLabelEl.textContent = translate('result_back_lobby');

    // Zero-flash synchronous pre-paint at the final resting box before Frame 1.
    overlay.hidden = false;
    overlay.classList.remove('is-open');
    cardEl.style.transition = 'none';
    cardEl.setAttribute('data-glass-prepare', '');
    cardEl.dataset.lgSelectState = 'preparing';
    void cardEl.offsetWidth;

    cardCtrl?.paintNow?.();
    paintGlassNow(primaryBtn);
    paintGlassNow(secondaryBtn);

    if (!prefersReducedMotion()) {
      cardEl.style.opacity = '0';
      cardEl.style.transform = 'translate3d(0, 10px, 0)';
      void cardEl.offsetWidth;
    }

    clearInlineCardPose();
    // Enter `open` state before dropping `data-glass-prepare` so checkHidden() never sees a gap.
    cardEl.dataset.lgSelectState = 'open';
    cardEl.removeAttribute('data-glass-prepare');
    overlay.classList.add('is-open');

    setKeyListener(true);

    if (nextVariant === 'win') launchConfetti();
    else stopConfetti();

    try {
      primaryBtn?.focus?.({ preventScroll: true });
    } catch (_) {}
  }

  function close(immediate = false, { restoreFocus = true } = {}) {
    stopConfetti();
    setKeyListener(false);

    if (!mounted || !overlay) {
      openState = false;
      return;
    }
    if (!openState && overlay.hidden) return;

    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = 0;
    }

    openState = false;
    cardEl.removeAttribute('data-glass-prepare');
    clearInlineCardPose();
    overlay.classList.remove('is-open');
    cardEl.dataset.lgSelectState = 'closed';

    if (immediate || prefersReducedMotion()) {
      overlay.hidden = true;
    } else {
      closeTimer = window.setTimeout(() => {
        closeTimer = 0;
        if (!openState && overlay) overlay.hidden = true;
      }, CLOSE_FADE_MS);
    }

    if (restoreFocus && !immediate && previouslyFocused && previouslyFocused.isConnected) {
      try {
        previouslyFocused.focus({ preventScroll: true });
      } catch (_) {}
    }
    previouslyFocused = null;
  }

  function setRoundOngoing(ongoing) {
    const next = Boolean(ongoing);
    const changed = next !== currentRoundOngoing;
    currentRoundOngoing = next;
    if (mounted && openState && changed) {
      updatePrimaryButton({ refreshLayer: true });
    }
  }

  function refreshTheme() {
    if (!mounted || destroyed) return;
    cardCtrl?.refresh?.();
    primaryLayer?.refresh?.();
    secondaryLayer?.refresh?.();
  }

  function isOpen() {
    return openState;
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    openState = false;
    stopConfetti();
    setKeyListener(false);
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = 0;
    }

    if (mounted) {
      backdropBtn?.removeEventListener('click', onBackdropClick);
      primaryBtn?.removeEventListener('click', onPrimaryClick);
      secondaryBtn?.removeEventListener('click', onSecondaryClick);
      primaryLayer?.destroy?.();
      secondaryLayer?.destroy?.();
      cardCtrl?.destroy?.();
      overlay?.remove();
    }

    overlay = null;
    backdropBtn = null;
    confettiCanvas = null;
    confettiCtx = null;
    cardEl = null;
    medallionEl = null;
    titleEl = null;
    answerLabelEl = null;
    answerDigitsEl = null;
    metaRowEl = null;
    primaryBtn = null;
    primaryLabelEl = null;
    secondaryBtn = null;
    secondaryLabelEl = null;
    cardCtrl = null;
    primaryLayer = null;
    secondaryLayer = null;
    previouslyFocused = null;
    mounted = false;
  }

  return {
    open,
    close,
    setRoundOngoing,
    refreshTheme,
    isOpen,
    destroy,
  };
}
