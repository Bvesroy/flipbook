(function () {
  'use strict';

  var win = window;
  var flipbook = win.flipbook || (win.flipbook = {});
  var api = flipbook.pk || (flipbook.pk = {});

  function identity(v) {
    return v === undefined || v === null ? '' : String(v);
  }

  /* ---- i18n: PK_I18N lookup, identity fallback ---- */
  var i18n = win.PK_I18N || {};
  function t(key, fallback) {
    var raw = Object.prototype.hasOwnProperty.call(i18n, key) ? i18n[key] : undefined;
    if (typeof raw === 'function') {
      try {
        return identity(raw.apply(null, Array.prototype.slice.call(arguments, 1)));
      } catch (e) {
        /* fall through */
      }
    }
    if (raw !== undefined) return identity(raw);
    if (fallback !== undefined) return identity(fallback);
    return identity(key);
  }

  /* ---- accessibility adapter ---- */
  var a11ySource = win.PK_A11Y || {};
  var a11y = {
    announce: function (message) {
      try {
        if (typeof a11ySource.announce === 'function') a11ySource.announce(identity(message));
      } catch (e) {
        /* adapter failures never break navigation */
      }
    },
    trapFocus: function (node) {
      try {
        if (typeof a11ySource.trapFocus === 'function') {
          var release = a11ySource.trapFocus(node);
          if (typeof release === 'function') return release;
        }
      } catch (e) {
        /* fall through to no-op */
      }
      return function () {};
    }
  };

  /* ---- DOM helpers. All user data goes through textContent / text nodes. ---- */
  function el(tag, cls, textValue) {
    var node = document.createElement(tag || 'div');
    if (cls) node.className = identity(cls);
    if (textValue !== undefined && textValue !== null) node.textContent = identity(textValue);
    return node;
  }

  function clear(node) {
    if (!node) return node;
    while (node.firstChild) node.removeChild(node.firstChild);
    return node;
  }

  function text(v) {
    return document.createTextNode(identity(v));
  }

  function button(label, cls, onClick) {
    var b = el('button', 'pk-btn' + (cls ? ' ' + identity(cls) : ''), label);
    b.type = 'button';
    if (typeof onClick === 'function') {
      b.addEventListener('click', function (ev) {
        onClick(ev);
      });
    }
    return b;
  }

  function card(title, body) {
    var c = el('article', 'pk-card');
    if (title !== undefined && title !== null) c.appendChild(el('h3', 'pk-card__title', title));
    var b = el('div', 'pk-card__body');
    if (Array.isArray(body)) {
      body.forEach(function (part) {
        if (part && part.nodeType) b.appendChild(part);
        else if (part !== undefined && part !== null) b.appendChild(text(part));
      });
    } else if (body && body.nodeType) {
      b.appendChild(body);
    } else if (body !== undefined && body !== null) {
      b.appendChild(text(body));
    }
    c.appendChild(b);
    return c;
  }

  function section(title) {
    var s = el('section', 'pk-section');
    s.appendChild(el('h2', 'pk-section__title', title));
    s.body = el('div', 'pk-section__body');
    s.appendChild(s.body);
    return s;
  }

  var ICONS = {
    dashboard: '\u25A6',
    books: '\u25A4',
    pages: '\u25A7',
    concepts: '\u25C8',
    notes: '\u2630',
    research: '\u2315',
    graph: '\u2933',
    refresh: '\u21BB',
    close: '\u00D7',
    back: '\u2190',
    search: '\u2315',
    plus: '+',
    book: '\u25A4',
    page: '\u25A7',
    concept: '\u25C8',
    note: '\u2630'
  };

  function icon(name) {
    var key = identity(name);
    var s = el('span', 'pk-icon', ICONS[key] || '\u2022');
    s.setAttribute('aria-hidden', 'true');
    s.setAttribute('data-icon', key);
    return s;
  }

  function empty(title, body) {
    var e = el('div', 'pk-empty');
    e.appendChild(el('h3', 'pk-empty__title', title));
    if (body !== undefined && body !== null) e.appendChild(el('p', 'pk-empty__body', body));
    return e;
  }

  function error(err) {
    var e = el('div', 'pk-error');
    e.setAttribute('role', 'alert');
    e.appendChild(el('strong', 'pk-error__title', t('pk.error', 'Something went wrong')));
    e.appendChild(el('span', 'pk-error__body', err && err.message ? err.message : identity(err)));
    return e;
  }

  function loading() {
    var l = el('div', 'pk-loading');
    l.setAttribute('role', 'status');
    l.appendChild(el('span', 'pk-loading__spinner'));
    l.appendChild(el('span', 'pk-loading__label', t('pk.loading', 'Loading\u2026')));
    return l;
  }

  var h = {
    el: el,
    clear: clear,
    text: text,
    button: button,
    card: card,
    section: section,
    icon: icon,
    empty: empty,
    error: error,
    loading: loading
  };

  /* ---- state ---- */
  var state = { view: 'dashboard', selection: null, filters: {} };
  var current = { name: null, instance: null };

  /* ---- 2D canvas graph renderer ---- */
  function endpointId(v) {
    if (v === undefined || v === null) return '';
    if (typeof v === 'object') return identity(v.id);
    return identity(v);
  }

  function nodeId(n, index) {
    if (n && n.id !== undefined && n.id !== null) return identity(n.id);
    return 'idx:' + index;
  }

  function kindOf(n) {
    return identity((n && n.kind) || 'node');
  }

  function kindToView(kind) {
    var k = identity(kind).toLowerCase();
    if (k === 'book' || k === 'books') return 'book';
    if (k === 'page' || k === 'pages') return 'page';
    if (k === 'concept' || k === 'concepts') return 'concept';
    if (k === 'note' || k === 'notes') return 'note';
    if (k === 'research') return 'research';
    return 'graph';
  }

  var PALETTE = [
    '#4f7cff', '#d9605a', '#2f9e78', '#bc8636',
    '#8a63d2', '#27889f', '#c45d95', '#6f8056'
  ];

  var graph2d = {
    mount: function (host, options) {
      options = options || {};
      if (!host) throw new Error('graph2d.mount requires a host element');

      var root = el('div', 'pk-graph');
      var canvas = el('canvas', 'pk-graph__canvas');
      canvas.tabIndex = 0;
      canvas.setAttribute('aria-label', t('pk.graph.label', 'Knowledge graph. Drag to pan, scroll to zoom, arrow keys to move.'));
      var note = el('div', 'pk-graph__note');
      note.hidden = true;
      root.appendChild(canvas);
      root.appendChild(note);
      host.appendChild(root);

      var ctx = canvas.getContext && canvas.getContext('2d');
      if (!ctx) {
        root.appendChild(error(new Error(t('pk.graph.noCanvas', 'Canvas 2D is unavailable'))));
        return {
          draw: function () {}, fit: function () {}, focus: function () {},
          zoomBy: function () {}, update: function () {}, destroy: function () {
            if (root.parentNode) root.parentNode.removeChild(root);
          }
        };
      }

      var nodes = [];
      var edges = [];
      var visible = [];
      var pos = {};
      var w = 300;
      var h = 300;
      var scale = 1;
      var pan = { x: 0, y: 0 };
      var selectedId = null;
      var drag = null;
      var raf = 0;
      var disposed = false;
      var ro = null;

      var motionQuery = win.matchMedia ? win.matchMedia('(prefers-reduced-motion: reduce)') : null;
      var reduced = !!(motionQuery && motionQuery.matches);
      function onMotionChange() {
        reduced = !!(motionQuery && motionQuery.matches);
        schedule();
      }
      if (motionQuery && motionQuery.addEventListener) motionQuery.addEventListener('change', onMotionChange);
      else if (motionQuery && motionQuery.addListener) motionQuery.addListener(onMotionChange);

      function cssVar(name, fallback) {
        try {
          var v = getComputedStyle(root).getPropertyValue(name);
          return v && v.trim() ? v.trim() : fallback;
        } catch (e) {
          return fallback;
        }
      }

      function theme() {
        return {
          bg: cssVar('--pk-graph-bg', '#f6f7f9'),
          panel: cssVar('--pk-graph-panel', '#ffffff'),
          fg: cssVar('--fg-0', '#1b1f27'),
          muted: cssVar('--fg-2', '#5b6472'),
          line: cssVar('--pk-graph-line', 'rgba(90,100,120,0.55)'),
          font: cssVar('--font-ui', 'system-ui, sans-serif')
        };
      }

      function colorFor(kind, index) {
        var k = identity(kind || 'node');
        var hash = 0;
        for (var i = 0; i < k.length; i += 1) hash = (hash * 31 + k.charCodeAt(i)) >>> 0;
        return PALETTE[(hash + (index || 0)) % PALETTE.length];
      }

      function measure() {
        var rect = root.getBoundingClientRect ? root.getBoundingClientRect() : null;
        var cw = rect && rect.width ? rect.width : host.clientWidth;
        var ch = rect && rect.height ? rect.height : host.clientHeight;
        w = Math.max(1, Math.round(cw || 300));
        h = Math.max(1, Math.round(ch || 320));
      }

      /* Force-free layout: one angular sector + ring per node kind. */
      function layout() {
        pos = {};
        visible = nodes.slice(0, 600);
        var kinds = [];
        visible.forEach(function (n, i) {
          var k = kindOf(n);
          if (kinds.indexOf(k) < 0) kinds.push(k);
          pos[nodeId(n, i)] = null;
        });
        if (!kinds.length) kinds.push('node');

        var base = Math.max(64, Math.min(w, h) * 0.32);
        var ringStep = Math.min(34, base * 0.22);
        var dotStep = Math.min(18, base * 0.12);

        kinds.forEach(function (kind, ki) {
          var group = [];
          visible.forEach(function (n, i) {
            if (kindOf(n) === kind) group.push({ node: n, index: i });
          });
          var sector = (Math.PI * 2) / kinds.length;
          var centerAngle = ki * sector;
          var spread = Math.min(sector * 0.82, Math.PI * 1.6);
          var ring = base + (ki % 3) * ringStep;

          group.forEach(function (entry, gi) {
            var fraction = group.length === 1 ? 0 : gi / (group.length - 1) - 0.5;
            var angle = centerAngle + fraction * spread;
            var radius = ring + (gi % 2) * dotStep;
            pos[nodeId(entry.node, entry.index)] = {
              x: Math.cos(angle) * radius,
              y: Math.sin(angle) * radius,
              node: entry.node,
              kind: kind,
              color: colorFor(kind, ki)
            };
          });
        });

        if (nodes.length > 600) {
          note.hidden = false;
          note.textContent = t(
            'pk.graph.truncated',
            'Showing {0} of {1} nodes'
          ).replace('{0}', String(visible.length)).replace('{1}', String(nodes.length));
        } else {
          note.hidden = true;
          note.textContent = '';
        }
      }

      function schedule() {
        if (disposed) return;
        if (reduced) {
          if (raf) {
            try { win.cancelAnimationFrame(raf); } catch (e) { /* noop */ }
            raf = 0;
          }
          draw();
          return;
        }
        if (raf) return;
        raf = win.requestAnimationFrame
          ? win.requestAnimationFrame(function () { raf = 0; draw(); })
          : 0;
        if (!raf) draw();
      }

      function draw() {
        if (disposed || !ctx) return;
        measure();
        var dpr = Math.max(1, Math.min(3, win.devicePixelRatio || 1));
        var pw = Math.max(1, Math.round(w * dpr));
        var ph = Math.max(1, Math.round(h * dpr));
        if (canvas.width !== pw || canvas.height !== ph) {
          canvas.width = pw;
          canvas.height = ph;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);
        var th = theme();
        ctx.fillStyle = th.bg;
        ctx.fillRect(0, 0, w, h);

        ctx.save();
        ctx.translate(w / 2 + pan.x, h / 2 + pan.y);
        ctx.scale(scale, scale);

        ctx.lineWidth = 1.4 / Math.max(0.4, scale);
        ctx.strokeStyle = th.line;
        ctx.fillStyle = th.line;
        ctx.globalAlpha = 0.62;
        edges.forEach(function (e) {
          var a = pos[endpointId(e && (e.source !== undefined ? e.source : (e.from !== undefined ? e.from : e.a)))];
          var b = pos[endpointId(e && (e.target !== undefined ? e.target : (e.to !== undefined ? e.to : e.b)))];
          if (!a || !b) return;
          var dx = b.x - a.x;
          var dy = b.y - a.y;
          var len = Math.sqrt(dx * dx + dy * dy) || 1;
          if (len < 24) return;
          var ux = dx / len;
          var uy = dy / len;
          var x1 = a.x + ux * 12;
          var y1 = a.y + uy * 12;
          var x2 = b.x - ux * 16;
          var y2 = b.y - uy * 16;
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
          var directed = e && e.directed !== undefined ? !!e.directed : true;
          if (directed) {
            var ah = 8;
            var wing = 4;
            ctx.beginPath();
            ctx.moveTo(x2, y2);
            ctx.lineTo(x2 - ux * ah - uy * wing, y2 - uy * ah + ux * wing);
            ctx.lineTo(x2 - ux * ah + uy * wing, y2 - uy * ah - ux * wing);
            ctx.closePath();
            ctx.fill();
          }
        });
        ctx.globalAlpha = 1;

        visible.forEach(function (n, i) {
          var key = nodeId(n, i);
          var p = pos[key];
          if (!p) return;
          var isSelected = selectedId === key;
          var r = 11;

          ctx.beginPath();
          ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
          ctx.fillStyle = p.color;
          ctx.fill();
          ctx.lineWidth = isSelected ? 3 : 1.5;
          ctx.strokeStyle = isSelected ? th.fg : th.panel;
          ctx.stroke();

          if (isSelected) {
            ctx.beginPath();
            ctx.arc(p.x, p.y, r + 6 / Math.max(0.5, scale), 0, Math.PI * 2);
            ctx.lineWidth = 1.5 / Math.max(0.5, scale);
            ctx.strokeStyle = th.fg;
            ctx.globalAlpha = 0.55;
            ctx.stroke();
            ctx.globalAlpha = 1;
          }

          var label = n && (n.label || n.title || n.name);
          if (label) {
            var str = identity(label);
            if (str.length > 26) str = str.slice(0, 25) + '\u2026';
            ctx.font = '11px ' + th.font;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'top';
            ctx.fillStyle = th.fg;
            ctx.fillText(str, p.x, p.y + r + 4 / Math.max(0.5, scale));
          }
        });

        ctx.restore();
      }

      function fit() {
        measure();
        var xs = [];
        var ys = [];
        visible.forEach(function (n, i) {
          var p = pos[nodeId(n, i)];
          if (p) { xs.push(p.x); ys.push(p.y); }
        });
        if (!xs.length) {
          scale = 1;
          pan.x = 0;
          pan.y = 0;
          schedule();
          return;
        }
        var minX = Math.min.apply(null, xs);
        var maxX = Math.max.apply(null, xs);
        var minY = Math.min.apply(null, ys);
        var maxY = Math.max.apply(null, ys);
        var bw = Math.max(40, maxX - minX);
        var bh = Math.max(40, maxY - minY);
        scale = Math.max(0.15, Math.min(2.2, Math.min((w - 72) / bw, (h - 72) / bh)));
        pan.x = -((minX + maxX) / 2) * scale;
        pan.y = -((minY + maxY) / 2) * scale;
        schedule();
      }

      function focus(id) {
        var key = identity(id);
        visible.forEach(function (n, i) {
          var k = nodeId(n, i);
          if (k === key || identity(n && n.id) === key) {
            var p = pos[k];
            if (p) {
              pan.x = -p.x * scale;
              pan.y = -p.y * scale;
            }
          }
        });
        schedule();
      }

      function zoomAround(mx, my, factor) {
        var old = scale;
        var next = Math.max(0.15, Math.min(6, old * factor));
        if (next === old) return;
        var wx = (mx - (w / 2 + pan.x)) / old;
        var wy = (my - (h / 2 + pan.y)) / old;
        scale = next;
        pan.x = mx - w / 2 - wx * scale;
        pan.y = my - h / 2 - wy * scale;
        schedule();
      }

      function zoomBy(f) {
        var factor = Number(f);
        if (!isFinite(factor) || factor <= 0) return;
        zoomAround(w / 2, h / 2, factor);
      }

      function update(payload) {
        payload = payload || {};
        nodes = Array.isArray(payload.nodes) ? payload.nodes : [];
        edges = Array.isArray(payload.edges) ? payload.edges : [];
        layout();
        schedule();
      }

      function point(ev) {
        var rect = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : { left: 0, top: 0 };
        return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
      }

      function hit(mx, my) {
        var wx = (mx - (w / 2 + pan.x)) / scale;
        var wy = (my - (h / 2 + pan.y)) / scale;
        var best = null;
        var bestDist = Infinity;
        visible.forEach(function (n, i) {
          var p = pos[nodeId(n, i)];
          if (!p) return;
          var dx = p.x - wx;
          var dy = p.y - wy;
          var d2 = dx * dx + dy * dy;
          if (d2 <= 15 * 15 && d2 < bestDist) { best = n; bestDist = d2; }
        });
        return best;
      }

      function select(node) {
        var key = nodeId(node, visible.indexOf(node));
        selectedId = key;
        var selection = {
          view: kindToView(node && node.kind),
          id: node && node.id !== undefined ? node.id : key,
          node: node
        };
        state.selection = selection;
        schedule();
        if (typeof options.onSelect === 'function') {
          try { options.onSelect(selection); } catch (e) { /* callback isolation */ }
        }
      }

      function onPointerDown(ev) {
        try { canvas.focus({ preventScroll: true }); } catch (e) { /* older browsers */ }
        var m = point(ev);
        var node = hit(m.x, m.y);
        if (node) { select(node); return; }
        drag = { x: m.x, y: m.y, px: pan.x, py: pan.y, id: ev.pointerId };
        try { if (canvas.setPointerCapture) canvas.setPointerCapture(ev.pointerId); } catch (e) { /* noop */ }
      }

      function onPointerMove(ev) {
        if (!drag) return;
        var m = point(ev);
        pan.x = drag.px + (m.x - drag.x);
        pan.y = drag.py + (m.y - drag.y);
        schedule();
      }

      function onPointerUp(ev) {
        if (!drag) return;
        try { if (canvas.releasePointerCapture) canvas.releasePointerCapture(ev.pointerId); } catch (e) { /* noop */ }
        drag = null;
      }

      function onWheel(ev) {
        ev.preventDefault();
        var m = point(ev);
        zoomAround(m.x, m.y, Math.exp(-ev.deltaY * 0.0015));
      }

      function onKeyDown(ev) {
        var step = 28;
        var key = ev.key;
        if (key === 'ArrowLeft') pan.x += step;
        else if (key === 'ArrowRight') pan.x -= step;
        else if (key === 'ArrowUp') pan.y += step;
        else if (key === 'ArrowDown') pan.y -= step;
        else if (key === '+' || key === '=') { zoomBy(1.18); return; }
        else if (key === '-' || key === '_') { zoomBy(1 / 1.18); return; }
        else if (key === '0') { fit(); return; }
        else return;
        ev.preventDefault();
        schedule();
      }

      function onResize() {
        measure();
        schedule();
      }

      canvas.addEventListener('pointerdown', onPointerDown);
      canvas.addEventListener('pointermove', onPointerMove);
      canvas.addEventListener('pointerup', onPointerUp);
      canvas.addEventListener('pointercancel', onPointerUp);
      canvas.addEventListener('wheel', onWheel, { passive: false });
      canvas.addEventListener('keydown', onKeyDown);
      if (win.ResizeObserver) {
        ro = new win.ResizeObserver(onResize);
        ro.observe(root);
      } else {
        win.addEventListener('resize', onResize);
      }

      function destroy() {
        if (disposed) return;
        disposed = true;
        if (raf) {
          try { win.cancelAnimationFrame(raf); } catch (e) { /* noop */ }
          raf = 0;
        }
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointermove', onPointerMove);
        canvas.removeEventListener('pointerup', onPointerUp);
        canvas.removeEventListener('pointercancel', onPointerUp);
        canvas.removeEventListener('wheel', onWheel);
        canvas.removeEventListener('keydown', onKeyDown);
        if (ro) ro.disconnect();
        else win.removeEventListener('resize', onResize);
        if (motionQuery && motionQuery.removeEventListener) motionQuery.removeEventListener('change', onMotionChange);
        else if (motionQuery && motionQuery.removeListener) motionQuery.removeListener(onMotionChange);
        if (root.parentNode) root.parentNode.removeChild(root);
      }

      update(options);
      fit();
      schedule();

      return {
        draw: draw,
        fit: fit,
        focus: focus,
        zoomBy: zoomBy,
        update: update,
        destroy: destroy,
        element: root,
        canvas: canvas
      };
    }
  };

  /* ---- openSource: hand a graph selection off to the owning subsystem ---- */
  function openSource(nav) {
    if (!nav || !nav.view || nav.id === undefined || nav.id === null) return false;
    var id = nav.id;
    try {
      if (nav.view === 'book' || nav.view === 'books') {
        if (typeof win.flipbook.openBook === 'function') win.flipbook.openBook(id);
        var record = nav.record ||
          (typeof api.getBook === 'function' ? api.getBook(id) : null) ||
          { id: id };
        if (win.Library && typeof win.Library.openBook === 'function') win.Library.openBook(record);
      } else if (nav.view === 'page' || nav.view === 'pages') {
        if (nav.bookId !== undefined && nav.bookId !== null && typeof win.flipbook.openBook === 'function') {
          win.flipbook.openBook(nav.bookId);
        }
        if (win.Reader && typeof win.Reader.goToPageNumber === 'function') {
          win.Reader.goToPageNumber(nav.page !== undefined && nav.page !== null ? nav.page : id);
        }
      } else if (nav.view === 'concept' || nav.view === 'concepts' || nav.view === 'graph') {
        if (typeof api.graphInspect === 'function') api.graphInspect(id);
        else if (win.flipbook.graph && typeof win.flipbook.graph.inspect === 'function') win.flipbook.graph.inspect(id);
      } else if (nav.view === 'note' || nav.view === 'notes' || nav.view === 'research') {
        if (win.flipbook.notes && typeof win.flipbook.notes.list === 'function') {
          win.flipbook.notes.list(id);
        } else if (win.flipbook.ingest && typeof win.flipbook.ingest.openBook === 'function') {
          win.flipbook.ingest.openBook(nav.bookId !== undefined && nav.bookId !== null ? nav.bookId : id);
        }
      } else {
        a11y.announce(t('pk.openSource.unknown', 'No opener for {0}').replace('{0}', identity(nav.view)));
        return false;
      }
      a11y.announce(t('pk.opened', 'Opened {0}').replace('{0}', identity(id)));
      return true;
    } catch (err) {
      a11y.announce(t('pk.openSource.failed', 'Could not open {0}: {1}')
        .replace('{0}', identity(id))
        .replace('{1}', err && err.message ? err.message : identity(err)));
      return false;
    }
  }

  /* ---- view orchestration ---- */
  function invokeView(factory, host, params) {
    if (typeof factory === 'function') return factory(host, params) || null;
    if (factory && typeof factory.mount === 'function') return factory.mount(host, params) || null;
    return null;
  }

  function destroyCurrent() {
    if (current && current.instance && typeof current.instance.destroy === 'function') {
      try { current.instance.destroy(); } catch (e) { /* isolated */ }
    }
    current = { name: null, instance: null };
  }

  function navigate(view, params) {
    params = params || {};
    state.view = view;

    if (typeof win.CustomEvent === 'function') {
      try {
        win.dispatchEvent(new win.CustomEvent('pk:navigate', { detail: { view: view, params: params } }));
      } catch (e) { /* listener isolation is not guaranteed; dispatch still completes */ }
    }

    if (current && current.instance) destroyCurrent();
    current = { name: view, instance: null };

    var host = PK._host;
    if (host) {
      clear(host);
      var factory = PK.Views[view];
      if (factory) {
        try {
          current.instance = invokeView(factory, host, params);
        } catch (err) {
          host.appendChild(error(err));
        }
      } else {
        host.appendChild(empty(
          t('pk.notAvailable', 'Not available'),
          t('pk.viewMissing', 'No view is registered for {0}').replace('{0}', identity(view))
        ));
      }
    }

    a11y.announce(t('pk.navigated', 'Navigated to {0}').replace('{0}', identity(view)));
    return current.instance;
  }

  function refresh() {
    if (current && current.instance && typeof current.instance.refresh === 'function') {
      try { return current.instance.refresh(); } catch (err) {
        a11y.announce(t('pk.refresh.failed', 'Refresh failed: {0}')
          .replace('{0}', err && err.message ? err.message : identity(err)));
      }
    }
    return undefined;
  }

  /* ---- shell ---- */
  var NAV_ITEMS = [
    { view: 'dashboard', label: 'Dashboard', glyph: 'dashboard' },
    { view: 'books', label: 'Books', glyph: 'books' },
    { view: 'pages', label: 'Pages', glyph: 'pages' },
    { view: 'concepts', label: 'Concepts', glyph: 'concepts' },
    { view: 'notes', label: 'Notes', glyph: 'notes' },
    { view: 'research', label: 'Research', glyph: 'research' },
    { view: 'graph', label: 'Graph', glyph: 'graph' }
  ];

  var navListener = null;

  function updateActive(view) {
    if (!PK._shell) return;
    var tiles = PK._shell.querySelectorAll('.pk-tile');
    for (var i = 0; i < tiles.length; i += 1) {
      var active = tiles[i].getAttribute('data-view') === view;
      tiles[i].classList.toggle('is-active', active);
      if (active) tiles[i].setAttribute('aria-current', 'page');
      else tiles[i].removeAttribute('aria-current');
    }
  }

  function onNavigateEvent(ev) {
    updateActive(ev && ev.detail ? ev.detail.view : state.view);
  }

  function mount(root) {
    if (!root) return null;
    destroy();

    var shell = el('div', 'pk-shell');
    var toolbar = el('div', 'pk-toolbar');
    var sidebar = el('nav', 'pk-sidebar');
    sidebar.setAttribute('aria-label', t('pk.sections', 'Sections'));
    var content = el('div', 'pk-content');
    content.setAttribute('role', 'region');
    content.setAttribute('aria-label', t('pk.content', 'Content'));

    toolbar.appendChild(el('h1', 'pk-toolbar__title', t('pk.title', 'Personal Knowledge')));
    var actions = el('div', 'pk-toolbar__actions');
    var refreshBtn = button('', 'pk-toolbar__refresh pk-btn--icon', refresh);
    clear(refreshBtn);
    refreshBtn.appendChild(icon('refresh'));
    refreshBtn.appendChild(el('span', 'pk-btn__label', t('pk.refresh', 'Refresh')));
    refreshBtn.setAttribute('aria-label', t('pk.refresh', 'Refresh'));
    actions.appendChild(refreshBtn);
    toolbar.appendChild(actions);

    NAV_ITEMS.forEach(function (item) {
      var tile = button('', 'pk-tile', function () { navigate(item.view, {}); });
      clear(tile);
      tile.appendChild(icon(item.glyph));
      tile.appendChild(el('span', 'pk-tile__label', t('pk.nav.' + item.view, item.label)));
      tile.setAttribute('data-view', item.view);
      sidebar.appendChild(tile);
    });

    shell.appendChild(toolbar);
    shell.appendChild(sidebar);
    shell.appendChild(content);
    root.appendChild(shell);

    PK._root = root;
    PK._shell = shell;
    PK._host = content;

    navListener = onNavigateEvent;
    win.addEventListener('pk:navigate', navListener);

    if (PK.Views && PK.Views.dashboard) navigate('dashboard', {});
    else updateActive(state.view);

    return shell;
  }

  function destroy() {
    destroyCurrent();
    if (navListener) {
      win.removeEventListener('pk:navigate', navListener);
      navListener = null;
    }
    if (PK._shell && PK._shell.parentNode) PK._shell.parentNode.removeChild(PK._shell);
    PK._shell = null;
    PK._host = null;
    PK._root = null;
  }

  var PK = {
    api: api,
    t: t,
    a11y: a11y,
    state: state,
    h: h,
    graph2d: graph2d,
    navigate: navigate,
    refresh: refresh,
    openSource: openSource,
    Views: {},
    _host: null,
    _shell: null,
    _root: null
  };

  // Batch 6: a single, additive capture entry point. Any surface (PDF
  // selection, book annotation, journal entry, research report, graph node or
  // search result) can save an idea by passing its own text and source ref.
  // The original content is never modified — only a new pk_idea row is made.
  PK.captureIdea = function captureIdea(input) {
    var source = input && typeof input === 'object' ? input : {};
    var title = identity(source.title || (typeof source.text === 'string' ? source.text.slice(0, 80) : ''));
    var payload = {
      title: title || 'Untitled idea',
      description: identity(source.description || source.text || ''),
      tags: Array.isArray(source.tags) ? source.tags.slice(0, 20).map(identity) : [],
      status: 'captured',
      origin: source.origin || 'user',
      sourceLinks: Array.isArray(source.sourceLinks) ? source.sourceLinks.slice(0, 20) :
        (source.source ? [source.source] : []),
      relatedConcepts: Array.isArray(source.relatedConcepts) ? source.relatedConcepts.slice(0, 20) : []
    };
    if (!payload.description) return Promise.resolve({ ok: false, code: 'invalid', message: 'An idea needs some text.' });
    var call = api && typeof api.ideasSave === 'function' ? api.ideasSave(payload) : null;
    var result = call && typeof call.then === 'function' ? call : Promise.resolve(call);
    return result.then(function (saved) {
      if (saved && saved.ok) {
        a11y.announce('Idea captured to your Second Brain.');
        if (typeof win.toast === 'function') win.toast('Idea captured');
      }
      return saved;
    }).catch(function (err) {
      return { ok: false, code: 'capture-failed', message: String(err && err.message || err) };
    });
  };

  win.PK = PK;
  win.PersonalKnowledge = {
    mount: mount,
    destroy: destroy,
    refresh: function () { return PK.refresh(); }
  };
}());
