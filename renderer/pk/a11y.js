(function (global) {
  'use strict';

  var LIVE_ID = 'pk-live-region';
  var CLEAR_MS = 1500;
  var STYLE_ATTR = 'data-pk-a11y';

  var clearTimer = null;
  var liveRegion = null;
  var activeRelease = null;

  /* Elements that can legitimately receive keyboard focus. */
  var FOCUSABLE = [
    'a[href]',
    'area[href]',
    'button:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    'iframe',
    'object',
    'embed',
    '[contenteditable]:not([contenteditable="false"])',
    '[tabindex]:not([tabindex="-1"])',
    '[role="button"]',
    '[role="link"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="tab"]',
    '[role="menuitem"]'
  ].join(',');

  var NAMED = {
    white: [255, 255, 255], black: [0, 0, 0], red: [255, 0, 0],
    green: [0, 128, 0], blue: [0, 0, 255], yellow: [255, 255, 0],
    gray: [128, 128, 128], grey: [128, 128, 128],
    silver: [192, 192, 192], orange: [255, 165, 0],
    purple: [128, 0, 128], navy: [0, 0, 128], teal: [0, 128, 128]
  };

  function d() {
    return typeof document !== 'undefined' ? document : null;
  }

  /* ------------------------------------------------------------------ */
  /* announce                                                           */
  /* ------------------------------------------------------------------ */

  function getLiveRegion() {
    var doc = d();
    if (!doc) return null;
    if (liveRegion && liveRegion.parentNode) return liveRegion;

    var found = doc.getElementById(LIVE_ID);
    if (found) {
      liveRegion = found;
      return found;
    }

    var el = doc.createElement('div');
    el.id = LIVE_ID;
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.setAttribute('aria-atomic', 'true');

    /* Visually hidden using the clip-rect technique. */
    el.style.position = 'absolute';
    el.style.width = '1px';
    el.style.height = '1px';
    el.style.padding = '0';
    el.style.margin = '-1px';
    el.style.overflow = 'hidden';
    el.style.clip = 'rect(0 0 0 0)';
    el.style.clipPath = 'inset(50%)';
    el.style.whiteSpace = 'nowrap';
    el.style.border = '0';

    (doc.body || doc.documentElement).appendChild(el);
    liveRegion = el;
    return el;
  }

  function announce(message, politeness) {
    var region = getLiveRegion();
    if (!region) return null;

    region.setAttribute('aria-live', politeness === 'assertive' ? 'assertive' : 'polite');

    var text = String(message === null || message === undefined ? '' : message);
    region.textContent = region.textContent
      ? region.textContent + '\n' + text
      : text;

    /* Re-arm on every call so a burst of messages collapses into one clear. */
    if (clearTimer) clearTimeout(clearTimer);
    clearTimer = setTimeout(function () {
      region.textContent = '';
      clearTimer = null;
    }, CLEAR_MS);

    return region;
  }

  /* ------------------------------------------------------------------ */
  /* trapFocus / releaseFocus                                           */
  /* ------------------------------------------------------------------ */

  function isVisible(el) {
    if (!el) return false;
    var doc = d();
    if (!doc) return false;
    if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return false;
    var rects = el.getClientRects ? el.getClientRects() : null;
    if (rects && rects.length) return true;
    return !!(el.offsetWidth || el.offsetHeight || el === doc.activeElement);
  }

  function focusableList(container) {
    var list = [];
    var nodes = container.querySelectorAll ? container.querySelectorAll(FOCUSABLE) : [];
    for (var i = 0; i < nodes.length; i++) {
      if (isVisible(nodes[i])) list.push(nodes[i]);
    }
    if (container.matches && container.matches(FOCUSABLE) && isVisible(container)) {
      if (list.indexOf(container) === -1) list.unshift(container);
    }
    return list;
  }

  function resolveContainer(container) {
    if (!container) return null;
    if (typeof container === 'string') {
      var doc = d();
      return doc ? doc.querySelector(container) : null;
    }
    return container.nodeType === 1 ? container : null;
  }

  function trapFocus(container) {
    var doc = d();
    var root = resolveContainer(container);
    if (!doc || !root) return function () {};

    /* A dialog can only own the focus loop one at a time. */
    if (activeRelease) activeRelease();

    var previous = doc.activeElement;
    var released = false;

    function onKeydown(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        release();
        return;
      }
      if (event.key !== 'Tab') return;

      var list = focusableList(root);
      if (!list.length) {
        event.preventDefault();
        return;
      }

      var first = list[0];
      var last = list[list.length - 1];
      var active = doc.activeElement;

      if (event.shiftKey) {
        if (active === first || !root.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !root.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    }

    function release() {
      if (released) return;
      released = true;
      doc.removeEventListener('keydown', onKeydown, true);
      if (activeRelease === release) activeRelease = null;
      if (previous && previous.isConnected !== false && typeof previous.focus === 'function') {
        previous.focus();
      }
    }

    activeRelease = release;
    doc.addEventListener('keydown', onKeydown, true);

    var initial = focusableList(root);
    if (initial.length) initial[0].focus();
    else if (typeof root.focus === 'function') root.focus();

    return release;
  }

  function releaseFocus() {
    if (activeRelease) activeRelease();
  }

  /* ------------------------------------------------------------------ */
  /* styles                                                             */
  /* ------------------------------------------------------------------ */

  /*
   * Note: ".pk-*" is not valid CSS. The functional equivalent is the
   * substring attribute selector below, which matches every element whose
   * class list contains a pk- prefix.
   */
  var CSS = [
    '[class*="pk-"]:focus-visible { outline: 2px solid var(--accent, #6aa9ff); outline-offset: 2px }',
    '.pk-sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%); white-space: nowrap; border: 0 }',
    '@media (prefers-reduced-motion: reduce) { [class*="pk-"] { animation: none !important; transition: none !important } }'
  ].join('\n');

  function styles() {
    var doc = d();
    if (!doc) return null;
    var existing = doc.querySelector('style[' + STYLE_ATTR + ']');
    if (existing) return existing;

    var style = doc.createElement('style');
    style.setAttribute(STYLE_ATTR, '');
    style.textContent = CSS;
    (doc.head || doc.documentElement).appendChild(style);
    return style;
  }

  /* ------------------------------------------------------------------ */
  /* audit (read-only)                                                  */
  /* ------------------------------------------------------------------ */

  function parseColor(value) {
    if (!value) return null;
    var v = String(value).trim().toLowerCase();
    if (v === 'transparent' || v === 'currentcolor' || v === 'inherit' || v === 'initial') return null;
    if (/^rgba\([^)]*,\s*0\s*\)$/.test(v)) return null;
    if (NAMED[v]) return NAMED[v].slice();

    var m = /^#([0-9a-f]{3})$/.exec(v);
    if (m) {
      return [
        parseInt(m[1].charAt(0) + m[1].charAt(0), 16),
        parseInt(m[1].charAt(1) + m[1].charAt(1), 16),
        parseInt(m[1].charAt(2) + m[1].charAt(2), 16)
      ];
    }
    m = /^#([0-9a-f]{6})$/.exec(v);
    if (m) {
      return [
        parseInt(m[1].substr(0, 2), 16),
        parseInt(m[1].substr(2, 2), 16),
        parseInt(m[1].substr(4, 2), 16)
      ];
    }
    m = /^rgba?\(\s*([\d.]+)\s*[, ]+\s*([\d.]+)\s*[, ]+\s*([\d.]+)/.exec(v);
    if (m) return [Number(m[1]) | 0, Number(m[2]) | 0, Number(m[3]) | 0];
    return null;
  }

  function luminance(rgb) {
    var c = rgb.map(function (n) {
      var x = n / 255;
      return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }

  function contrastRatio(fg, bg) {
    var a = luminance(fg);
    var b = luminance(bg);
    var hi = Math.max(a, b);
    var lo = Math.min(a, b);
    return (hi + 0.05) / (lo + 0.05);
  }

  function computedStyleOf(el) {
    var doc = d();
    if (!doc || !doc.defaultView || !doc.defaultView.getComputedStyle) return null;
    return doc.defaultView.getComputedStyle(el);
  }

  function backgroundOf(el) {
    var node = el;
    while (node && node.nodeType === 1) {
      var inline = parseColor(node.style && node.style.backgroundColor);
      if (inline) return inline;
      var cs = computedStyleOf(node);
      if (cs) {
        var parsed = parseColor(cs.backgroundColor);
        if (parsed) return parsed;
      }
      node = node.parentElement;
    }
    return [255, 255, 255];
  }

  function accessibleName(el) {
    if (el.labels && el.labels.length) {
      for (var i = 0; i < el.labels.length; i++) {
        var labelText = (el.labels[i].textContent || '').trim();
        if (labelText) return labelText;
      }
    }
    var ariaLabel = el.getAttribute('aria-label');
    if (ariaLabel && ariaLabel.trim()) return ariaLabel.trim();

    var labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      var parts = labelledBy.split(/\s+/);
      var joined = '';
      for (var j = 0; j < parts.length; j++) {
        var doc = d();
        var ref = doc ? doc.getElementById(parts[j]) : null;
        if (ref) joined += ' ' + (ref.textContent || '').trim();
      }
      if (joined.trim()) return joined.trim();
    }

    var title = el.getAttribute('title');
    if (title && title.trim()) return title.trim();

    var text = (el.textContent || '').trim();
    if (text) return text;

    var placeholder = el.getAttribute('placeholder');
    if (placeholder && placeholder.trim()) return placeholder.trim();

    return '';
  }

  function checkContrast(el, results) {
    var style = el.style;
    if (!style) return;

    var fgRaw = style.color;
    var bgRaw = style.backgroundColor;
    var cs = computedStyleOf(el);
    var fontSize = cs ? parseFloat(cs.fontSize) || 16 : 16;
    var weight = cs ? parseInt(cs.fontWeight, 10) || 400 : 400;
    var large = fontSize >= 24 || (weight >= 700 && fontSize >= 18.66);
    var threshold = large ? 3 : 4.5;

    if (fgRaw) {
      var fg = parseColor(fgRaw);
      var bg = parseColor(bgRaw) || backgroundOf(el);
      if (fg && bg) {
        var ratio = contrastRatio(fg, bg);
        if (ratio < threshold) {
          results.push({
            node: el,
            issue: 'Low-contrast inline color: ' + fgRaw + ' on ' + (bgRaw || 'inherited background') + ' (' + ratio.toFixed(2) + ':1, needs ' + threshold + ':1).',
            fix: 'Raise the contrast to at least ' + threshold + ':1 (WCAG 1.4.3); for large text 3:1 is sufficient.'
          });
        }
      }
    } else if (bgRaw) {
      var bgOnly = parseColor(bgRaw);
      var fgComputed = cs ? parseColor(cs.color) : null;
      if (bgOnly && fgComputed) {
        var ratio2 = contrastRatio(fgComputed, bgOnly);
        if (ratio2 < threshold) {
          results.push({
            node: el,
            issue: 'Low-contrast inline background: ' + bgRaw + ' with inherited text (' + ratio2.toFixed(2) + ':1, needs ' + threshold + ':1).',
            fix: 'Raise the contrast to at least ' + threshold + ':1 (WCAG 1.4.3).'
          });
        }
      }
    }
  }

  function audit(root) {
    var doc = d();
    var results = [];
    var scope = root && root.nodeType === 1 ? root : doc;
    if (!scope || !scope.querySelectorAll) return results;

    var hasLive = !!(scope.matches && scope.matches('[aria-live]')) ||
      scope.querySelectorAll('[aria-live]').length > 0;
    if (!hasLive) {
      results.push({
        node: scope,
        issue: 'No element with aria-live found in the audited scope.',
        fix: 'Provide a polite live region (PK_A11Y.announce creates #pk-live-region) so status messages are announced (WCAG 4.1.3).'
      });
    }

    var elements = [];
    if (scope.matches) elements.push(scope);
    var all = scope.querySelectorAll('*');
    for (var i = 0; i < all.length; i++) elements.push(all[i]);

    for (var k = 0; k < elements.length; k++) {
      var el = elements[k];
      var tag = (el.tagName || '').toLowerCase();

      if (tag === 'input' || tag === 'select' || tag === 'textarea') {
        var type = (el.getAttribute('type') || '').toLowerCase();
        if (type !== 'hidden' && type !== 'button' && type !== 'submit' &&
            type !== 'reset' && type !== 'image' && !accessibleName(el)) {
          results.push({
            node: el,
            issue: 'Form control has no accessible name (missing <label>, aria-label, or aria-labelledby).',
            fix: 'Associate a visible <label> via for/id, or add aria-label / aria-labelledby (WCAG 1.3.1, 4.1.2).'
          });
        }
      } else if (tag === 'button' || el.getAttribute('role') === 'button') {
        if (!accessibleName(el)) {
          results.push({
            node: el,
            issue: 'Button has no accessible name.',
            fix: 'Add text content, aria-label, or aria-labelledby so its purpose is announced (WCAG 4.1.2).'
          });
        }
      }

      if (tag === 'canvas' && !el.hasAttribute('role')) {
        results.push({
          node: el,
          issue: '<canvas> has no role; assistive technology treats it as an unlabeled graphic.',
          fix: 'Add role="img" with aria-label/aria-describedby, or role="application" with a text alternative (WCAG 1.1.1, 4.1.2).'
        });
      }

      if ((tag === 'div' || tag === 'span') &&
          !el.hasAttribute('tabindex') && !el.hasAttribute('role')) {
        var clickable = typeof el.onclick === 'function' || el.hasAttribute('onclick') ||
          !!(el.style && el.style.cursor === 'pointer');
        if (clickable) {
          results.push({
            node: el,
            issue: 'Clickable generic element has no tabindex and no role; it is unreachable by keyboard and has no semantics.',
            fix: 'Prefer a native <button>. If not possible, add role="button", tabindex="0", and key handlers for Enter/Space (WCAG 2.1.1, 4.1.2).'
          });
        }
      }

      checkContrast(el, results);
    }

    return results;
  }

  global.PK_A11Y = {
    announce: announce,
    trapFocus: trapFocus,
    releaseFocus: releaseFocus,
    styles: styles,
    audit: audit
  };
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
