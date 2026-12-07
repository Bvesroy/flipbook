/* ============================================================================
   Additive renderer adapter for the Unified Discovery Engine.

   Loaded by renderer/index.html immediately after fde-bundle.js. It creates a
   host container INSIDE the existing Discovery surface and mounts FDE there.
   It never removes, hides, replaces or rebinds any existing view, and exposes
   a small window.UnifiedDiscovery API for the app shell to activate.
   ========================================================================== */
(function () {
  'use strict';

  var root = typeof window !== 'undefined' ? window : null;
  if (!root || !root.FDE || typeof root.FDE.mount !== 'function') return;

  var mounted = null;
  var host = null;
  var academyStrip = null;
  var academyDebounceTimer = null;
  var lastAcademySignature = '';

  function ensureAcademyStyles() {
    var doc = root.document;
    if (!doc || !doc.head || doc.getElementById('unified-discovery-academy-styles')) return;
    var style = doc.createElement('style');
    style.id = 'unified-discovery-academy-styles';
    style.textContent = [
      '.fde-academy-strip { margin: 10px 0 14px; padding: 12px 14px; border-radius: var(--radius-md, 10px); border: 1px solid var(--border-hairline, rgba(128,128,128,0.2)); background: var(--bg-elevated, rgba(255,255,255,0.04)); display: flex; flex-direction: column; gap: 10px; }',
      '.fde-academy-strip[hidden] { display: none; }',
      '.fde-academy-strip__head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }',
      '.fde-academy-strip__title { margin: 0; font-size: 13px; font-weight: 600; color: var(--fg-primary, inherit); letter-spacing: -0.01em; }',
      '.fde-academy-strip__sub { font-size: 11px; color: var(--fg-tertiary, #888); }',
      '.fde-academy-strip__courses { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 8px; }',
      '.fde-academy-strip__card { display: flex; flex-direction: column; gap: 4px; padding: 9px 11px; border-radius: var(--radius-sm, 8px); border: 1px solid var(--border-hairline, rgba(128,128,128,0.2)); background: var(--bg-surface, transparent); color: var(--fg-primary, inherit); text-align: left; cursor: pointer; font-family: inherit; transition: border-color 120ms ease, background 120ms ease; }',
      '.fde-academy-strip__card:hover { background: var(--bg-hover, rgba(128,128,128,0.08)); border-color: var(--border-strong, rgba(128,128,128,0.4)); }',
      '.fde-academy-strip__code { display: inline-block; align-self: flex-start; font-size: 10px; font-weight: 600; padding: 1px 6px; border-radius: 999px; background: var(--accent-subtle, rgba(99,102,241,0.14)); color: var(--accent-fg, #6366f1); }',
      '.fde-academy-strip__name { font-size: 12.5px; font-weight: 600; line-height: 1.3; }',
      '.fde-academy-strip__meta { font-size: 11px; color: var(--fg-secondary, #888); }',
      '.fde-academy-strip__prereqs { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; padding-top: 4px; border-top: 1px solid var(--border-hairline, rgba(128,128,128,0.16)); }',
      '.fde-academy-strip__prereq-label { font-size: 11px; font-weight: 600; color: var(--fg-secondary, #888); margin-right: 2px; }',
      '.fde-academy-strip__prereq { font-size: 11px; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--border-hairline, rgba(128,128,128,0.22)); background: var(--bg-input, transparent); color: var(--fg-primary, inherit); font-family: inherit; }',
      '.fde-academy-strip__prereq--link { cursor: pointer; }',
      '.fde-academy-strip__prereq--link:hover { border-color: var(--border-strong, rgba(128,128,128,0.45)); background: var(--bg-hover, rgba(128,128,128,0.08)); }'
    ].join('\n');
    doc.head.appendChild(style);
  }

  function openCourseInAcademy(courseId) {
    if (root.Store && typeof root.Store.navigate === 'function') {
      root.Store.navigate('academy', { academyCourseId: courseId || null });
    }
    if (courseId && root.AcademyView && typeof root.AcademyView.openCourse === 'function') {
      setTimeout(function () {
        try {
          if (root.AcademyView && typeof root.AcademyView.openCourse === 'function') {
            root.AcademyView.openCourse(courseId);
          }
        } catch (_) {}
      }, 0);
    }
  }

  function ensureAcademyStrip(h) {
    if (!h || !root.document) return null;
    ensureAcademyStyles();
    if (academyStrip && academyStrip.isConnected) return academyStrip;
    academyStrip = root.document.createElement('section');
    academyStrip.id = 'unified-discovery-academy-strip';
    academyStrip.className = 'fde-academy-strip';
    academyStrip.hidden = true;
    h.appendChild(academyStrip);
    return academyStrip;
  }

  function renderAcademyStrip(matches) {
    var h = ensureHost();
    var strip = ensureAcademyStrip(h);
    if (!strip) return;
    var courses = matches && Array.isArray(matches.courses) ? matches.courses : [];
    var prerequisites = matches && Array.isArray(matches.prerequisites) ? matches.prerequisites : [];
    if (courses.length === 0) {
      strip.hidden = true;
      strip.replaceChildren();
      return;
    }

    var doc = root.document;
    var frag = doc.createDocumentFragment();

    var head = doc.createElement('div');
    head.className = 'fde-academy-strip__head';
    var title = doc.createElement('h4');
    title.className = 'fde-academy-strip__title';
    title.textContent = 'Related Academy Courses & Prerequisites';
    var sub = doc.createElement('span');
    sub.className = 'fde-academy-strip__sub';
    sub.textContent = courses.length + (courses.length === 1 ? ' course' : ' courses');
    head.appendChild(title);
    head.appendChild(sub);
    frag.appendChild(head);

    var grid = doc.createElement('div');
    grid.className = 'fde-academy-strip__courses';
    courses.slice(0, 6).forEach(function (c) {
      var card = doc.createElement('button');
      card.type = 'button';
      card.className = 'fde-academy-strip__card';
      card.addEventListener('click', function () { openCourseInAcademy(c.id); });

      var code = doc.createElement('span');
      code.className = 'fde-academy-strip__code';
      code.textContent = c.code || (c.category ? String(c.category).toUpperCase() : 'COURSE');

      var name = doc.createElement('div');
      name.className = 'fde-academy-strip__name';
      name.textContent = c.title || 'Course';

      var meta = doc.createElement('div');
      meta.className = 'fde-academy-strip__meta';
      var parts = [];
      if (c.institution) parts.push(c.institution);
      if (c.difficulty) parts.push(c.difficulty);
      if (c.lectureCount) parts.push(c.lectureCount + ' lectures');
      meta.textContent = parts.join(' · ');

      card.appendChild(code);
      card.appendChild(name);
      card.appendChild(meta);
      grid.appendChild(card);
    });
    frag.appendChild(grid);

    if (prerequisites.length > 0) {
      var prereqBar = doc.createElement('div');
      prereqBar.className = 'fde-academy-strip__prereqs';
      var pLabel = doc.createElement('span');
      pLabel.className = 'fde-academy-strip__prereq-label';
      pLabel.textContent = 'Prerequisites:';
      prereqBar.appendChild(pLabel);

      prerequisites.slice(0, 8).forEach(function (p) {
        if (p.courseId) {
          var btn = doc.createElement('button');
          btn.type = 'button';
          btn.className = 'fde-academy-strip__prereq fde-academy-strip__prereq--link';
          btn.textContent = p.code ? (p.code + ': ' + p.label) : p.label;
          btn.title = 'Open prerequisite course in Academy';
          btn.addEventListener('click', function () { openCourseInAcademy(p.courseId); });
          prereqBar.appendChild(btn);
        } else {
          var pill = doc.createElement('span');
          pill.className = 'fde-academy-strip__prereq';
          pill.textContent = p.label;
          prereqBar.appendChild(pill);
        }
      });
      frag.appendChild(prereqBar);
    }

    strip.replaceChildren(frag);
    strip.hidden = false;
  }

  function refreshAcademyMatches(params) {
    var query = (params && params.query) ? String(params.query).trim() : '';
    var keywords = (params && Array.isArray(params.keywords)) ? params.keywords : [];
    var subject = (params && params.subject) ? String(params.subject).trim() : '';
    var paper = (params && params.paper) ? params.paper : null;
    if (!query && keywords.length === 0 && !subject && !paper) {
      renderAcademyStrip(null);
      return Promise.resolve(null);
    }
    var sig = query + '|' + keywords.slice(0, 6).join(',') + '|' + subject + '|' + (paper && paper.title || '');
    if (sig === lastAcademySignature) return Promise.resolve(null);
    lastAcademySignature = sig;

    var ud = root.flipbook && root.flipbook.unifiedDiscovery;
    if (ud && typeof ud.recommendations === 'function') {
      return Promise.resolve(ud.recommendations({
        query: query,
        keywords: keywords,
        subject: subject,
        paper: paper,
        limit: 6
      })).then(function (res) {
        var matches = res && res.ok && res.data && res.data.academyMatches ? res.data.academyMatches : null;
        if (matches && Array.isArray(matches.courses) && matches.courses.length > 0) {
          renderAcademyStrip(matches);
          return matches;
        }
        renderAcademyStrip(null);
        return matches;
      }).catch(function () {
        renderAcademyStrip(null);
        return null;
      });
    }

    var ac = root.flipbook && root.flipbook.academy;
    if (ac && typeof ac.listCourses === 'function' && query) {
      return Promise.resolve(ac.listCourses({ search: query })).then(function (courses) {
        var list = Array.isArray(courses) ? courses.slice(0, 6) : [];
        var matches = { courses: list, prerequisites: [] };
        renderAcademyStrip(matches);
        return matches;
      }).catch(function () {
        renderAcademyStrip(null);
        return null;
      });
    }
    return Promise.resolve(null);
  }

  function scheduleAcademyMatchFromHost(h, docs) {
    if (academyDebounceTimer) clearTimeout(academyDebounceTimer);
    academyDebounceTimer = setTimeout(function () {
      var input = h && h.querySelector ? h.querySelector('input[type="search"], input[type="text"]') : null;
      var query = input && input.value ? String(input.value).trim() : '';
      if (!query && mounted && mounted.state && mounted.state.query) {
        var mq = mounted.state.query;
        query = String(typeof mq === 'string' ? mq : (mq.text || '')).trim();
      }
      var keywords = [];
      if (Array.isArray(docs)) {
        for (var i = 0; i < Math.min(4, docs.length); i++) {
          var d = docs[i];
          if (d && d.title) keywords.push(d.title);
          if (d && Array.isArray(d.keywords)) {
            for (var j = 0; j < Math.min(3, d.keywords.length); j++) keywords.push(d.keywords[j]);
          }
        }
      }
      void refreshAcademyMatches({ query: query, keywords: keywords });
    }, 180);
  }

  function settingsBridge() {
    var s = root.flipbook && root.flipbook.settings;
    if (!s) return null;
    return {
      get: function (key) {
        return Promise.resolve(s.get ? s.get(key) : null).then(function (r) {
          return r && Object.prototype.hasOwnProperty.call(r, 'value') ? r.value : r;
        });
      },
      set: function (key, value) {
        return s.set ? s.set(key, value) : Promise.resolve({ ok: false });
      },
      getMany: function (keys) { return Promise.resolve(s.getMany ? s.getMany(keys) : {}); },
      setMany: function (values) { return Promise.resolve(s.setMany ? s.setMany(values) : { ok: false }); }
    };
  }

  function bridges() {
    var fb = root.flipbook || {};
    return {
      ipc: fb.unifiedDiscovery || null,
      discoveryHub: fb.discoveryHub || null,
      wikipedia: fb.wikipedia || null,
      ldr: fb.ldr || null,
      annas: fb.annas || null,
      store: root.Store || null,
      reader: root.Reader || null,
      library: root.Library || null,
      settings: settingsBridge(),
      telemetry: {
        track: function (event, fields) {
          if (fb.unifiedDiscovery && fb.unifiedDiscovery.telemetry) {
            return fb.unifiedDiscovery.telemetry(event, fields);
          }
        }
      },
      shell: {
        openExternal: function (url) {
          if (fb.annas && typeof fb.annas.openExternal === 'function') {
            return fb.annas.openExternal(url);
          }
          if (typeof root.open === 'function') {
            return root.open(url, '_blank', 'noopener,noreferrer');
          }
          return null;
        }
      }
    };
  }

  function ensureHost() {
    if (host && host.isConnected !== false) return host;
    var parent = root.document && (root.document.getElementById('content') || root.document.body);
    if (!parent) return null;
    host = root.document.createElement('section');
    host.id = 'unified-discovery-root';
    host.setAttribute('data-fde', 'unified');
    host.hidden = true;
    parent.appendChild(host);
    return host;
  }

  /** Mount graph/hybrid/switcher on top of the standard view. Done after
      FDE.mount because the view factories need the live state/actions. */
  function attachAdvancedViews(h) {
    if (!mounted || mounted.__advancedAttached) return;
    mounted.__advancedAttached = true;
    try {
      if (typeof root.FDE.createGraphView !== 'function'
          || typeof root.FDE.createHybridView !== 'function') return;
      var settings = settingsBridge();
      var current = mounted.state || {};
      var graphView = root.FDE.createGraphView({
        state: { graph: current.graph || null, graphConfig: {} },
        actions: mounted.actions,
        config: { settingsBridge: settings }
      });
      var hybridView = root.FDE.createHybridView({
        state: { results: current.results || [], graph: current.graph || null },
        actions: mounted.actions,
        config: { settingsBridge: settings },
        standardView: mounted.views && mounted.views.standard,
        graphView: graphView
      });
      mounted.attachViews([graphView, hybridView]);
      if (typeof root.FDE.createViewSwitcher === 'function') {
        // The hybrid view adopts the standard view's element as its results
        // pane. Passing both elements to the switcher would hide the parent
        // while showing the child, leaving an empty screen, so visibility is
        // owned here instead and the switcher only reports the chosen mode.
        function showMode(mode) {
          var activeWs = mounted && mounted.state ? mounted.state.workspace : 'feed';
          var effective = activeWs && activeWs !== 'feed' ? 'standard' : mode;
          if (typeof hybridView.setMode === 'function') {
            hybridView.setMode(effective);
            if (hybridView && hybridView.el && hybridView.el.style) hybridView.el.style.display = '';
            return;
          }
          if (graphView && graphView.el && graphView.el.style) {
            graphView.el.style.display = effective === 'graph' ? '' : 'none';
          }
          if (hybridView && hybridView.el && hybridView.el.style) {
            hybridView.el.style.display = effective === 'graph' ? 'none' : '';
          }
        }
        var switcher = root.FDE.createViewSwitcher({
          settingsBridge: settings,
          settingsKey: 'discovery.v2.view',
          onChange: showMode,
          actions: mounted.actions
        });
        showMode(switcher.getActive());
        if (typeof mounted.on === 'function') {
          mounted.on('workspace', function (payload) {
            var ws = payload && payload.workspace ? payload.workspace : payload;
            if (ws && ws !== 'feed') showMode('standard');
            else showMode(switcher.getActive());
          });
          mounted.on('workspaceChanged', function (ws) {
            if (ws && ws !== 'feed') showMode('standard');
            else showMode(switcher.getActive());
          });
          mounted.on('exploreConnections', function () {
            if (switcher.getActive() === 'standard') switcher.setActive('hybrid');
          });
        }
        if (h && h.insertBefore && h.firstChild) h.insertBefore(switcher.el, h.firstChild);
        else if (h && h.appendChild) h.appendChild(switcher.el);
        mounted.__viewSwitcher = switcher;
      }
    } catch (_) { /* advanced views are additive; the standard view survives */ }
  }

  function wireHostAcademyListeners(h) {
    if (!h || h.__academyListenersWired) return;
    h.__academyListenersWired = true;
    ensureAcademyStrip(h);
    h.addEventListener('input', function (e) {
      var target = e && e.target;
      if (target && (target.type === 'search' || target.type === 'text')) {
        scheduleAcademyMatchFromHost(h, mounted && mounted.state && mounted.state.results);
      }
    });
    h.addEventListener('submit', function () {
      scheduleAcademyMatchFromHost(h, mounted && mounted.state && mounted.state.results);
    });
  }

  function activate() {
    var h = ensureHost();
    if (!h) return null;
    if (!mounted) mounted = root.FDE.mount(h, bridges());
    attachAdvancedViews(h);
    wireHostAcademyListeners(h);
    h.hidden = false;
    return mounted;
  }

  function deactivate() {
    if (host) host.hidden = true;
    try {
      var browse = root.flipbook && root.flipbook.discoveryHub && root.flipbook.discoveryHub.browse;
      if (browse && typeof browse.hide === 'function') {
        Promise.resolve(browse.hide()).catch(function () {});
      }
    } catch (_) {}
  }

  function openWorkspace(workspaceId, optionalQuery) {
    if (root.Store && typeof root.Store.navigate === 'function'
        && (!root.Store.state || root.Store.state.view !== 'unified-discovery')) {
      try { root.Store.navigate('unified-discovery'); } catch (_) {}
    }
    var instance = activate();
    if (!instance) return null;
    var target = workspaceId ? String(workspaceId) : 'feed';
    if (instance.actions && typeof instance.actions.setWorkspace === 'function') {
      instance.actions.setWorkspace(target);
    } else if (typeof instance.setState === 'function') {
      instance.setState({ workspace: target });
    }
    if (optionalQuery !== undefined && optionalQuery !== null) {
      var text = String(optionalQuery).trim();
      if (text) {
        if (instance.actions && typeof instance.actions.setQueryText === 'function') {
          instance.actions.setQueryText(text);
        }
        if (instance.actions && typeof instance.actions.search === 'function') {
          void instance.actions.search({ text: text });
        }
      }
    }
    return instance;
  }

  root.UnifiedDiscovery = {
    activate: activate,
    deactivate: deactivate,
    openWorkspace: openWorkspace,
    isMounted: function () { return Boolean(mounted); },
    instance: function () { return mounted; },
    bridge: bridges,
    matchAcademy: refreshAcademyMatches
  };

  // Progressive engine events -> mounted UI. Only subscribes; never replaces.
  try {
    var ipc = root.flipbook && root.flipbook.unifiedDiscovery;
    if (ipc && typeof ipc.subscribe === 'function') {
      ipc.subscribe(function (event) {
        if (mounted && typeof mounted.ingest === 'function') mounted.ingest(event);
        var payload = event && event.data ? event.data : event;
        if (payload && (payload.type === 'results' || payload.type === 'ranked' || payload.type === 'done')) {
          var docs = Array.isArray(payload.documents)
            ? payload.documents
            : (mounted && mounted.state && mounted.state.results) || [];
          scheduleAcademyMatchFromHost(host, docs);
        }
      });
    }
  } catch (_) { /* bridge subscription is best-effort */ }
})();
