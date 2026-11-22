/* ============================================================================
   Open effect — the book grows out of its own cover.

   Contract (interface lock):
     window.OpenEffect.captureFrom(el)   -> remember an origin element
     window.OpenEffect.reveal(host)      -> Promise<boolean>
     window.OpenEffect.conceal(host, el) -> Promise|null
     window.OpenEffect.clear(host)       -> void

   Guarantees
     * reveal() animates the host's clip-path from the captured rect to the
       full viewport over 1050ms. On completion the host carries no inline
       clip-path, so the owning stylesheet is back in charge.
     * A capture older than STALE_MS, or a rect with no area, is ignored:
       a slow IPC round trip must not tear the reader out of a stale cover.
     * With prefers-reduced-motion the host is revealed instantly and no
       animation is created.
     * conceal() resolves to null when it cannot measure an origin; callers
       then hide the host on the spot instead of waiting.

   The effect is deliberately not a fade. Nothing here animates opacity.
   ========================================================================== */
(() => {
  'use strict';

  const DUR_OPEN = 1050;
  const DUR_CLOSE = 850;
  const EASE = 'cubic-bezier(.76,0,.18,1)';
  const RADIUS = 3;
  const STALE_MS = 3000;
  const FULL = `inset(0px 0px 0px 0px round 0px)`;

  /** @type {{rect: DOMRect, el: Element|null, ts: number}|null} */
  let source = null;
  /** @type {Animation|null} */
  let anim = null;

  const reduced = () =>
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function cancel() {
    if (!anim) return;
    try { anim.cancel(); } catch (err) { /* already finished */ }
    anim = null;
  }

  /** Clamp a rect to the viewport so an off-screen origin cannot produce a
   *  negative inset, which is an invalid clip-path. */
  function insetFrom(rect) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const top = Math.max(0, Math.min(vh, rect.top));
    const left = Math.max(0, Math.min(vw, rect.left));
    const right = Math.max(0, vw - Math.max(0, Math.min(vw, rect.right)));
    const bottom = Math.max(0, vh - Math.max(0, Math.min(vh, rect.bottom)));
    return `inset(${top.toFixed(1)}px ${right.toFixed(1)}px ${bottom.toFixed(1)}px ${left.toFixed(1)}px round ${RADIUS}px)`;
  }

  function captureFrom(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') {
      source = null;
      return null;
    }
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      source = null;
      return null;
    }
    source = {
      rect: {
        top: rect.top,
        left: rect.left,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height
      },
      el,
      ts: performance.now()
    };
    return source;
  }

  function clear(host) {
    if (!host) return;
    cancel();
    host.style.clipPath = '';
    delete host.dataset.opening;
  }

  function reveal(host) {
    if (!host) return Promise.resolve(false);

    const src = source;
    source = null;
    cancel();

    // Nothing captured, too old, or motion is not wanted: show the host the
    // way the app always has.
    if (!src || reduced() || performance.now() - src.ts > STALE_MS) {
      clear(host);
      return Promise.resolve(false);
    }

    const from = insetFrom(src.rect);
    host.dataset.opening = '1';
    host.style.clipPath = from;
    // Flush the start frame: without this the first frame is already the end
    // state on a warm pipeline and the reveal appears as a cut.
    void host.offsetWidth;

    anim = host.animate(
      [{ clipPath: from }, { clipPath: FULL }],
      { duration: DUR_OPEN, easing: EASE, fill: 'both' }
    );

    return anim.finished
      .then(() => { clear(host); return true; })
      .catch(() => { clear(host); return false; });
  }

  function conceal(host, el) {
    if (!host || reduced()) return null;

    const target = el && el.isConnected
      ? el
      : source && source.el && source.el.isConnected
        ? source.el
        : null;
    if (!target) return null;

    const rect = target.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;

    cancel();
    host.dataset.closing = '1';
    anim = host.animate(
      [{ clipPath: FULL }, { clipPath: insetFrom(rect) }],
      { duration: DUR_CLOSE, easing: EASE, fill: 'both' }
    );

    return anim.finished
      .then(() => { cancel(); delete host.dataset.closing; })
      .catch(() => { delete host.dataset.closing; });
  }

  window.OpenEffect = {
    captureFrom,
    reveal,
    conceal,
    clear,
    durationOpen: DUR_OPEN,
    durationClose: DUR_CLOSE
  };
})();
