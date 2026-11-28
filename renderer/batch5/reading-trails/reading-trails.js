/* ============================================================================
   Batch 5 / Feature 50 — Research Reading Trails (renderer UI).

   Self-contained browser IIFE. No build step, no dependencies. Every DOM node
   is scoped under [data-b5="reading-trails"] and prefixed b5-rt-.

   The in-memory model is the source of truth for the UI; each mutation is also
   mirrored to the backend on a best-effort basis through ctx.bridge.call().
   Per CONTRACT §4 every call is treated as potentially rejected and degrades
   quietly to the local model, so the panel remains usable while the main
   process module is still being written by the parallel swarm.

   Public API: window.Batch5['reading-trails'] = { name, init(ctx), destroy() }
   ========================================================================== */
(() => {
  'use strict';

  const KEY = 'reading-trails';
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const OP = Object.freeze({
    list: 'batch5:reading-trails:list',
    upsert: 'batch5:reading-trails:upsert',
    graph: 'batch5:reading-trails:graph',
    createFromQuestion: 'batch5:reading-trails:createFromQuestion',
    suggest: 'batch5:reading-trails:suggest',
    confirmSuggestion: 'batch5:reading-trails:confirmSuggestion',
    rejectSuggestion: 'batch5:reading-trails:rejectSuggestion',
    saveAsLearningPath: 'batch5:reading-trails:saveAsLearningPath',
    convertToCourse: 'batch5:reading-trails:convertToCourse',
    openAt: 'batch5:workspace-tabs:openAt'
  });

  const STEP_TYPES = Object.freeze(['book', 'page', 'passage', 'concept', 'reference']);

  // Single module-level session. init() is idempotent; destroy() tears it down.
  let S = null;
  let seq = 0;

  /* ---------------------------------------------------------------- helpers */

  function util() { return window.Batch5Util || null; }

  function uid(prefix) {
    seq = (seq + 1) % 100000;
    const u = util();
    if (u && typeof u.uid === 'function') return u.uid(prefix || 'b5rt');
    return `${prefix || 'b5rt'}_${Date.now().toString(36)}${seq.toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  }

  /** Create an HTML or SVG node. `text` uses textContent (never innerHTML). */
  function make(tag, attrs, children, ns) {
    const n = ns ? document.createElementNS(ns, tag) : document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === 'class') n.setAttribute('class', String(v));
        else if (k === 'text') n.textContent = String(v);
        else if (k === 'style' && !ns && typeof v === 'object') Object.assign(n.style, v);
        else if (k.slice(0, 2) === 'on' && typeof v === 'function') n.addEventListener(k.slice(2).toLowerCase(), v);
        else n.setAttribute(k, String(v));
      }
    }
    if (Array.isArray(children)) {
      for (const c of children) {
        if (c == null) continue;
        n.appendChild(typeof c === 'string' || typeof c === 'number'
          ? document.createTextNode(String(c)) : c);
      }
    } else if (children != null) {
      n.appendChild(typeof children === 'string' || typeof children === 'number'
        ? document.createTextNode(String(children)) : children);
    }
    return n;
  }

  function svg(tag, attrs, children) { return make(tag, attrs, children, SVG_NS); }

  function listen(target, type, handler, opts) {
    if (!target || typeof target.addEventListener !== 'function') return;
    const u = util();
    let dispose;
    if (u && typeof u.on === 'function') dispose = u.on(target, type, handler, opts);
    else {
      target.addEventListener(type, handler, opts);
      dispose = () => target.removeEventListener(type, handler, opts);
    }
    S.disposers.push(dispose);
  }

  function clear(node) { while (node && node.firstChild) node.removeChild(node.firstChild); }

  /** Accept both {ok:true,data} envelopes and raw returns from the bridge. */
  function unwrap(result) {
    if (result && typeof result === 'object' && Object.prototype.hasOwnProperty.call(result, 'ok')) {
      return result.data;
    }
    return result;
  }

  async function call(op, payload, fallback) {
    const bridge = S && S.bridge;
    if (!bridge || typeof bridge.call !== 'function') return fallback;
    try {
      const raw = await bridge.call(op, payload || {});
      const value = unwrap(raw);
      return value == null ? fallback : value;
    } catch (_) {
      return fallback; // app closing / unknown op / modal error — degrade quietly
    }
  }

  function setStatus(text, tone) {
    if (!S || !S.refs.status) return;
    clear(S.refs.status);
    if (tone) S.refs.status.setAttribute('data-tone', tone);
    else S.refs.status.removeAttribute('data-tone');
    S.refs.status.appendChild(make('span', { text: String(text || '') }));
  }

  /* ------------------------------------------------------------ data model */

  function normalizeStep(raw, tentative) {
    const s = raw && typeof raw === 'object' ? raw : {};
    const type = STEP_TYPES.indexOf(s.type) >= 0 ? s.type : 'passage';
    const page = Number(s.page);
    return {
      id: s.id != null ? String(s.id) : uid('step'),
      type,
      title: typeof s.title === 'string' && s.title.trim() ? s.title.trim() : `Untitled ${type} step`,
      bookId: s.bookId != null && s.bookId !== '' ? s.bookId : null,
      page: Number.isFinite(page) && page >= 1 ? Math.round(page) : null,
      chapter: typeof s.chapter === 'string' ? s.chapter : '',
      section: typeof s.section === 'string' ? s.section : '',
      quote: typeof s.quote === 'string' ? s.quote : '',
      note: typeof s.note === 'string' ? s.note : '',
      rect: s.rect && typeof s.rect === 'object' ? s.rect : null,
      complete: !!s.complete,
      confirmed: tentative ? false : (s.confirmed !== false),
      reason: typeof s.reason === 'string' ? s.reason : ''
    };
  }

  function normalizeTrail(raw) {
    const t = raw && typeof raw === 'object' ? raw : {};
    const steps = Array.isArray(t.steps) ? t.steps.map(s => normalizeStep(s, false)) : [];
    const suggestions = Array.isArray(t.suggestions) ? t.suggestions.map(s => normalizeStep(s, true)) : [];
    const ids = new Set(steps.map(s => s.id));
    const edges = (Array.isArray(t.edges) ? t.edges : [])
      .filter(e => e && ids.has(String(e.from)) && ids.has(String(e.to)) && String(e.from) !== String(e.to))
      .map(e => ({ from: String(e.from), to: String(e.to), type: typeof e.type === 'string' ? e.type : 'follows' }));
    return {
      id: t.id != null ? String(t.id) : uid('trail'),
      title: typeof t.title === 'string' && t.title.trim() ? t.title.trim() : 'Untitled trail',
      question: typeof t.question === 'string' ? t.question : '',
      kind: ['trail', 'learning-path', 'course'].indexOf(t.kind) >= 0 ? t.kind : 'trail',
      createdAt: t.createdAt || null,
      updatedAt: t.updatedAt || null,
      steps,
      edges,
      suggestions
    };
  }

  function activeTrail() { return S && S.trails.find(t => t.id === S.activeId) || null; }
  function selectedStep(trail) {
    if (!trail) return null;
    return trail.steps.find(s => s.id === S.selectedStepId) || null;
  }
  function stepById(trail, id) { return trail && trail.steps.find(s => s.id === id) || null; }

  function persist() {
    const t = activeTrail();
    if (!t) return;
    const snapshot = JSON.parse(JSON.stringify(t));
    call(OP.upsert, { trail: snapshot }, null).then(value => {
      if (value && value.id != null && String(value.id) !== t.id) {
        t.id = String(value.id);
        S.activeId = t.id;
      }
      // A failed upsert leaves the in-memory trail authoritative; no error noise.
    });
  }

  /* ------------------------------------------------------------- graph DAG */

  /** Longest-path layering (Kahn) with a cycle-safe fallback. Multi-parent OK. */
  function layerGraph(steps, edges) {
    const ids = steps.map(s => s.id);
    const set = new Set(ids);
    const indeg = new Map(ids.map(id => [id, 0]));
    const out = new Map(ids.map(id => [id, []]));
    for (const e of edges) {
      if (!set.has(e.from) || !set.has(e.to) || e.from === e.to) continue;
      out.get(e.from).push(e.to);
      indeg.set(e.to, indeg.get(e.to) + 1);
    }
    const level = new Map(ids.map(id => [id, 0]));
    const queue = ids.filter(id => indeg.get(id) === 0);
    const settled = new Set();
    while (queue.length) {
      const id = queue.shift();
      if (settled.has(id)) continue;
      settled.add(id);
      for (const to of out.get(id)) {
        level.set(to, Math.max(level.get(to), level.get(id) + 1));
        indeg.set(to, indeg.get(to) - 1);
        if (indeg.get(to) === 0) queue.push(to);
      }
    }
    // Defensive: any node left in a cycle is placed after the settled layers.
    const settledMax = settled.size ? Math.max(...Array.from(settled, id => level.get(id))) : -1;
    for (const id of ids) if (!settled.has(id)) level.set(id, settledMax + 1);
    return level;
  }

  /* --------------------------------------------------------------- shell UI */

  function ensureRoot(host) {
    let root = null;
    try { root = (host || document.body).querySelector('[data-b5="reading-trails"]'); } catch (_) { /* noop */ }
    let created = false;
    if (!root) {
      const u = util();
      if (u && typeof u.featureRoot === 'function') root = u.featureRoot(KEY, host);
      else {
        root = document.createElement('div');
        root.setAttribute('data-b5', KEY);
        root.className = 'b5-root b5-reading-trails';
        (host || document.body).appendChild(root);
      }
      created = true;
    }
    root.classList.add('b5-rt');
    return { root, created };
  }

  function buildShell(root) {
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', 'Research reading trails');
    clear(root);

    const question = make('input', {
      class: 'b5-rt-input', type: 'text', 'data-field': 'question',
      placeholder: 'Ask a question to start a trail…', 'aria-label': 'Question for a new reading trail'
    });

    const header = make('div', { class: 'b5-rt-header' }, [
      make('div', { class: 'b5-rt-heading' }, [
        make('h2', { class: 'b5-rt-title', text: 'Reading Trails' }),
        make('p', { class: 'b5-rt-subtitle', text: 'Follow a question across books — branch, verify, and keep the source.' })
      ]),
      make('div', { class: 'b5-rt-header-actions' }, [
        make('button', { class: 'b5-rt-btn b5-rt-btn--primary', type: 'button', 'data-act': 'create-trail', text: 'New from question' })
      ])
    ]);

    const list = make('div', { class: 'b5-rt-list', role: 'listbox', 'aria-label': 'Reading trails' });
    const sidebar = make('aside', { class: 'b5-rt-sidebar' }, [
      make('div', { class: 'b5-rt-sidebar-label', text: 'Create a trail' }),
      make('div', { class: 'b5-rt-create' }, [
        question,
        make('button', { class: 'b5-rt-btn', type: 'button', 'data-act': 'create-trail', 'aria-label': 'Create trail from question', text: '＋' })
      ]),
      make('div', { class: 'b5-rt-sidebar-label', text: 'Your trails' }),
      list
    ]);

    const trailTitle = make('input', {
      class: 'b5-rt-trail-title', type: 'text', 'data-field': 'trail-title', 'aria-label': 'Trail title'
    });
    const kindBadge = make('span', { class: 'b5-rt-badge', 'data-role': 'kind', text: 'Trail' });
    const status = make('div', { class: 'b5-rt-status', role: 'status', 'aria-live': 'polite' });

    const toolbar = make('div', { class: 'b5-rt-toolbar' }, [
      make('div', { class: 'b5-rt-toolbar-row' }, [
        trailTitle, kindBadge,
        make('div', { class: 'b5-rt-spacer' }),
        make('div', { class: 'b5-rt-seg', role: 'group', 'aria-label': 'View' }, [
          make('button', { class: 'b5-rt-seg-btn', type: 'button', 'data-act': 'set-view', 'data-view': 'steps', text: 'Steps' }),
          make('button', { class: 'b5-rt-seg-btn', type: 'button', 'data-act': 'set-view', 'data-view': 'graph', text: 'Graph' }),
          make('button', { class: 'b5-rt-seg-btn', type: 'button', 'data-act': 'set-view', 'data-view': 'both', text: 'Both' })
        ])
      ]),
      make('div', { class: 'b5-rt-toolbar-row b5-rt-toolbar-row--actions' }, [
        make('button', { class: 'b5-rt-btn', type: 'button', 'data-act': 'save-path', text: 'Save as learning path' }),
        make('button', { class: 'b5-rt-btn', type: 'button', 'data-act': 'convert-course', text: 'Convert to course' }),
        make('button', { class: 'b5-rt-btn', type: 'button', 'data-act': 'export-json', text: 'Export / share JSON' }),
        make('div', { class: 'b5-rt-spacer' }),
        status
      ])
    ]);

    const editor = make('section', { class: 'b5-rt-editor', 'aria-label': 'Step editor' });
    const graph = make('section', { class: 'b5-rt-graph', 'aria-label': 'Trail graph' });
    const content = make('div', { class: 'b5-rt-content' }, [editor, graph]);

    const suggestions = make('section', { class: 'b5-rt-suggest', 'aria-label': 'Suggested steps' });
    const main = make('main', { class: 'b5-rt-main' }, [toolbar, content, suggestions]);

    const body = make('div', { class: 'b5-rt-body' }, [sidebar, main]);
    root.appendChild(header);
    root.appendChild(body);

    S.refs = { question, list, trailTitle, kindBadge, status, editor, graph, content, suggestions };
  }

  /* ------------------------------------------------------------- rendering */

  function renderList() {
    const host = S.refs.list;
    clear(host);
    if (!S.trails.length) {
      host.appendChild(make('p', { class: 'b5-rt-empty', text: 'No trails yet. Type a question above to begin.' }));
      return;
    }
    for (const t of S.trails) {
      const active = t.id === S.activeId;
      const row = make('div', {
        class: 'b5-rt-trail-row', role: 'option', tabindex: '0',
        'aria-selected': active ? 'true' : 'false',
        'data-act': 'select-trail', 'data-id': t.id
      }, [
        make('div', { class: 'b5-rt-trail-row-top' }, [
          make('span', { class: 'b5-rt-trail-name', text: t.title }),
          make('span', { class: 'b5-rt-count', text: String(t.steps.length) })
        ]),
        make('div', { class: 'b5-rt-trail-row-sub', text: t.question || 'Manually created trail' })
      ]);
      host.appendChild(row);
    }
  }

  function fieldRow(label, control) {
    return make('label', { class: 'b5-rt-field' }, [
      make('span', { class: 'b5-rt-field-label', text: label }), control
    ]);
  }

  function textInput(value, field, extra) {
    return make('input', Object.assign({
      class: 'b5-rt-input', type: 'text', 'data-field': field, value: value == null ? '' : value
    }, extra || {}));
  }

  function renderEditor() {
    const host = S.refs.editor;
    clear(host);
    const trail = activeTrail();
    if (!trail) {
      host.appendChild(make('p', { class: 'b5-rt-empty', text: 'Select or create a trail to edit its steps.' }));
      return;
    }
    const step = selectedStep(trail);
    host.appendChild(make('div', { class: 'b5-rt-section-head' }, [
      make('h3', { class: 'b5-rt-section-title', text: 'Steps' }),
      make('span', { class: 'b5-rt-count', text: `${trail.steps.length} steps · ${trail.edges.length} links` })
    ]));

    // Ordered step list — reorder is meaningful even though the graph is a DAG.
    const ordered = make('ol', { class: 'b5-rt-steps' });
    trail.steps.forEach((s, index) => {
      const parents = trail.edges.filter(e => e.to === s.id).map(e => e.from);
      const children = trail.edges.filter(e => e.from === s.id).map(e => e.to);
      const card = make('li', {
        class: 'b5-rt-step' + (step && step.id === s.id ? ' is-selected' : '') + (s.complete ? ' is-complete' : ''),
        'data-act': 'select-step', 'data-id': s.id, tabindex: '0', role: 'button',
        'aria-label': `Select step ${index + 1}: ${s.title}`
      }, [
        make('div', { class: 'b5-rt-step-top' }, [
          make('span', { class: `b5-rt-chip b5-rt-chip--${s.type}`, text: s.type }),
          make('span', { class: 'b5-rt-step-title', text: s.title }),
          make('span', { class: 'b5-rt-step-loc', text: s.bookId != null ? `Book ${s.bookId}${s.page ? ' · p' + s.page : ''}` : (s.page ? 'p' + s.page : '—') })
        ]),
        (s.quote ? make('blockquote', { class: 'b5-rt-quote', text: s.quote }) : null),
        (s.note ? make('p', { class: 'b5-rt-note', text: s.note }) : null),
        (parents.length || children.length
          ? make('div', { class: 'b5-rt-links' }, [
              ...parents.map(id => make('span', { class: 'b5-rt-link-chip', text: `← ${shortTitle(trail, id)}` })),
              ...children.map(id => make('span', { class: 'b5-rt-link-chip', text: `→ ${shortTitle(trail, id)}` }))
            ])
          : null),
        make('div', { class: 'b5-rt-step-actions' }, [
          make('button', { class: 'b5-rt-mini', type: 'button', 'data-act': 'toggle-complete', 'data-id': s.id, 'aria-pressed': s.complete ? 'true' : 'false', text: s.complete ? '✓ Complete' : '○ Complete' }),
          make('button', { class: 'b5-rt-mini', type: 'button', 'data-act': 'move-step', 'data-id': s.id, 'data-dir': 'up', 'aria-label': `Move ${s.title} up`, text: '↑' }),
          make('button', { class: 'b5-rt-mini', type: 'button', 'data-act': 'move-step', 'data-id': s.id, 'data-dir': 'down', 'aria-label': `Move ${s.title} down`, text: '↓' }),
          make('button', { class: 'b5-rt-mini', type: 'button', 'data-act': 'add-branch', 'data-id': s.id, 'aria-label': `Branch a new step from ${s.title}`, text: '⑂ Branch' }),
          make('button', { class: 'b5-rt-mini', type: 'button', 'data-act': 'open-source', 'data-id': s.id, 'aria-label': `Open source of ${s.title}`, text: 'Open source' }),
          make('button', { class: 'b5-rt-mini b5-rt-mini--danger', type: 'button', 'data-act': 'delete-step', 'data-id': s.id, 'aria-label': `Delete ${s.title}`, text: '✕' })
        ])
      ]);
      ordered.appendChild(card);
    });
    host.appendChild(ordered);

    // Add-step row.
    const typeSelect = make('select', { class: 'b5-rt-select', 'data-field': 'new-type', 'aria-label': 'New step type' },
      STEP_TYPES.map(t => make('option', { value: t, text: t[0].toUpperCase() + t.slice(1) })));
    host.appendChild(make('div', { class: 'b5-rt-addrow' }, [
      typeSelect,
      make('button', { class: 'b5-rt-btn', type: 'button', 'data-act': 'new-step', text: '＋ Add step' })
    ]));

    if (!step) {
      host.appendChild(make('p', { class: 'b5-rt-hint', text: 'Select a step above to edit its details and links.' }));
      return;
    }

    // Detail editor for the selected step.
    const detail = make('div', { class: 'b5-rt-detail' });
    detail.appendChild(make('div', { class: 'b5-rt-detail-head' }, [
      make('h4', { class: 'b5-rt-detail-title', text: 'Edit step' }),
      make('span', { class: 'b5-rt-count', text: step.id })
    ]));

    const typeSel = make('select', { class: 'b5-rt-select', 'data-field': 'type', 'data-id': step.id, 'aria-label': 'Step type' },
      STEP_TYPES.map(t => make('option', { value: t, selected: t === step.type ? 'selected' : null, text: t[0].toUpperCase() + t.slice(1) })));
    detail.appendChild(fieldRow('Type', typeSel));
    detail.appendChild(fieldRow('Title', textInput(step.title, 'title', { 'data-id': step.id })));
    detail.appendChild(fieldRow('Book ID', textInput(step.bookId, 'bookId', { 'data-id': step.id, placeholder: 'e.g. 42' })));
    detail.appendChild(fieldRow('Page', make('input', {
      class: 'b5-rt-input', type: 'number', min: '1', 'data-field': 'page', 'data-id': step.id,
      value: step.page == null ? '' : step.page
    })));
    detail.appendChild(fieldRow('Chapter', textInput(step.chapter, 'chapter', { 'data-id': step.id })));
    detail.appendChild(fieldRow('Section', textInput(step.section, 'section', { 'data-id': step.id })));
    detail.appendChild(fieldRow('Passage / quote', make('textarea', {
      class: 'b5-rt-textarea', rows: '3', 'data-field': 'quote', 'data-id': step.id,
      placeholder: 'Verbatim text from the source…', text: step.quote
    })));
    detail.appendChild(fieldRow('Note', make('textarea', {
      class: 'b5-rt-textarea', rows: '3', 'data-field': 'note', 'data-id': step.id,
      placeholder: 'Your own notes…', text: step.note
    })));

    // Multi-parent linking — this is what makes the trail a DAG, not a chain.
    const others = trail.steps.filter(s => s.id !== step.id);
    const parentSel = make('select', { class: 'b5-rt-select', 'data-field': 'link-parent', 'data-id': step.id, 'aria-label': 'Link a parent step' }, [
      make('option', { value: '', text: 'Link a parent step…' }),
      ...others.map(s => make('option', { value: s.id, text: s.title }))
    ]);
    detail.appendChild(fieldRow('Add parent link', parentSel));

    const linkList = make('div', { class: 'b5-rt-link-editor' });
    const parents = trail.edges.filter(e => e.to === step.id);
    const children = trail.edges.filter(e => e.from === step.id);
    for (const e of parents) {
      linkList.appendChild(make('span', { class: 'b5-rt-link-chip' },[
        `Parent: ${shortTitle(trail, e.from)} `,
        make('button', { class: 'b5-rt-mini', type: 'button', 'data-act': 'remove-edge', 'data-from': e.from, 'data-to': e.to, 'aria-label': 'Remove parent link', text: '✕' })
      ]));
    }
    for (const e of children) {
      linkList.appendChild(make('span', { class: 'b5-rt-link-chip' },[
        `Child: ${shortTitle(trail, e.to)} `,
        make('button', { class: 'b5-rt-mini', type: 'button', 'data-act': 'remove-edge', 'data-from': e.from, 'data-to': e.to, 'aria-label': 'Remove child link', text: '✕' })
      ]));
    }
    detail.appendChild(linkList);
    host.appendChild(detail);
  }

  function shortTitle(trail, id) {
    const s = stepById(trail, id);
    if (!s) return 'unknown';
    return s.title.length > 18 ? s.title.slice(0, 17) + '…' : s.title;
  }

  function renderGraph() {
    const host = S.refs.graph;
    clear(host);
    host.appendChild(make('div', { class: 'b5-rt-section-head' }, [
      make('h3', { class: 'b5-rt-section-title', text: 'Branching graph' }),
      make('span', { class: 'b5-rt-count', text: 'Enter / Space to open · arrows to move' })
    ]));
    const trail = activeTrail();
    // Tentative suggestions are nodes too: an unconfirmed trail still has a
    // graph. Returning early here hid every dashed "suggested" node.
    if (!trail || (!trail.steps.length && !trail.suggestions.length)) {
      host.appendChild(make('p', { class: 'b5-rt-empty', text: 'Add steps to see the trail graph. Branches and shared parents are drawn here.' }));
      return;
    }

    const level = layerGraph(trail.steps, trail.edges);
    const byLevel = new Map();
    for (const s of trail.steps) {
      const l = level.get(s.id) || 0;
      if (!byLevel.has(l)) byLevel.set(l, []);
      byLevel.get(l).push(s);
    }
    const levels = Array.from(byLevel.keys()).sort((a, b) => a - b);
    const positions = new Map();
    const NODE_W = 168, NODE_H = 56, COL = 224, ROW = 84, PAD_X = 28, PAD_Y = 40;
    let maxRows = 0;
    for (const l of levels) maxRows = Math.max(maxRows, byLevel.get(l).length);
    for (const l of levels) {
      const group = byLevel.get(l);
      group.forEach((s, i) => {
        const offset = ((maxRows - group.length) * ROW) / 2;
        positions.set(s.id, {
          x: PAD_X + l * COL,
          y: PAD_Y + offset + i * ROW,
          cx: PAD_X + l * COL + NODE_W,
          cy: PAD_Y + offset + i * ROW + NODE_H / 2
        });
      });
    }

    const width = Math.max(620, PAD_X * 2 + (levels.length ? Math.max(...levels) : 0) * COL + NODE_W);
    const totalRows = maxRows + trail.suggestions.length;
    const height = Math.max(300, PAD_Y * 2 + totalRows * ROW);
    const markerId = `b5rt-arrow-${uid('m')}`;

    const svgRoot = svg('svg', {
      class: 'b5-rt-svg', viewBox: `0 0 ${width} ${height}`, width: String(width), height: String(height),
      role: 'group', 'aria-label': `Branching graph of ${trail.title}`
    });
    svgRoot.appendChild(svg('title', { text: `Reading trail graph: ${trail.title}` }));
    svgRoot.appendChild(svg('desc', { text: 'Interactive nodes. Use arrow keys to move, Enter or Space to open the source.' }));
    const defs = svg('defs');
    defs.appendChild(svg('marker', {
      id: markerId, viewBox: '0 0 10 10', refX: '9', refY: '5',
      markerWidth: '6', markerHeight: '6', orient: 'auto-start-reverse'
    }, [svg('path', { d: 'M 0 0 L 10 5 L 0 10 z', class: 'b5-rt-arrowhead' })]));
    svgRoot.appendChild(defs);

    // Edges first so nodes paint on top.
    for (const e of trail.edges) {
      const a = positions.get(e.from), b = positions.get(e.to);
      if (!a || !b) continue;
      const mid = (a.cx + b.x) / 2;
      svgRoot.appendChild(svg('path', {
        class: 'b5-rt-edge', d: `M ${a.cx} ${a.cy} C ${mid} ${a.cy}, ${mid} ${b.y + NODE_H / 2}, ${b.x} ${b.y + NODE_H / 2}`,
        'marker-end': `url(#${markerId})`, 'aria-hidden': 'true'
      }));
    }

    const nodeEls = [];
    let tentativeIndex = 0;
    const drawNode = (s, tentative) => {
      const p = tentative
        ? {
            // Tentative nodes form a dashed column below the last layer; each
            // one gets its own row so they never overlap.
            x: PAD_X + (levels.length ? Math.max(...levels) : 0) * COL,
            y: PAD_Y + (maxRows + tentativeIndex++) * ROW
          }
        : positions.get(s.id);
      if (!p) return;
      const g = svg('g', {
        class: 'b5-rt-node' + (tentative ? ' is-tentative' : '') + (s.complete ? ' is-complete' : '') + (S.selectedStepId === s.id ? ' is-selected' : ''),
        tabindex: '0', role: 'button', 'data-act': 'graph-node', 'data-id': s.id, 'data-tentative': tentative ? 'true' : 'false',
        'aria-label': tentative
          ? `Suggested step: ${s.title}. Press Enter to review.`
          : (s.bookId != null || s.page ? `Open ${s.title} in the reader` : `Select ${s.title}`)
      });
      g.appendChild(svg('rect', { class: 'b5-rt-node-box', x: String(p.x), y: String(p.y), width: String(NODE_W), height: String(NODE_H), rx: '8' }));
      g.appendChild(svg('text', { class: 'b5-rt-node-type', x: String(p.x + 10), y: String(p.y + 18) }, [s.type]));
      const label = s.title.length > 22 ? s.title.slice(0, 21) + '…' : s.title;
      g.appendChild(svg('text', { class: 'b5-rt-node-title', x: String(p.x + 10), y: String(p.y + 42) }, [label]));
      if (s.complete) g.appendChild(svg('text', { class: 'b5-rt-node-check', x: String(p.x + NODE_W - 20), y: String(p.y + 18) }, ['✓']));
      if (tentative) g.appendChild(svg('text', { class: 'b5-rt-node-tentative', x: String(p.x + NODE_W - 22), y: String(p.y + NODE_H - 8) }, ['suggested']));
      svgRoot.appendChild(g);
      nodeEls.push(g);
    };

    for (const s of trail.steps) drawNode(s, false);
    for (const s of trail.suggestions) drawNode(s, true);

    const wrap = make('div', { class: 'b5-rt-graph-scroll' }, [svgRoot]);
    host.appendChild(wrap);

    // Screen-reader text alternative: keeps every node in the accessibility tree.
    const sr = make('div', { class: 'b5-rt-sr-only' });
    for (const s of trail.steps) {
      sr.appendChild(make('button', { type: 'button', 'data-act': 'graph-node', 'data-id': s.id, text: `Open or select ${s.title}` }));
    }
    for (const s of trail.suggestions) {
      sr.appendChild(make('button', { type: 'button', 'data-act': 'graph-node', 'data-id': s.id, 'data-tentative': 'true', text: `Review suggested step ${s.title}` }));
    }
    host.appendChild(sr);
    S.graphNodes = nodeEls;
  }

  function renderSuggestions() {
    const host = S.refs.suggestions;
    clear(host);
    const trail = activeTrail();
    host.appendChild(make('div', { class: 'b5-rt-section-head' }, [
      make('h3', { class: 'b5-rt-section-title', text: 'Suggested steps' }),
      make('span', { class: 'b5-rt-count', text: trail ? `${trail.suggestions.length} tentative` : '0 tentative' })
    ]));
    if (!trail) {
      host.appendChild(make('p', { class: 'b5-rt-empty', text: 'Suggestions appear here when the assistant proposes steps.' }));
      return;
    }
    if (!trail.suggestions.length) {
      host.appendChild(make('p', { class: 'b5-rt-empty', text: 'No pending suggestions. Add a tentative step to review it here before it joins the trail.' }));
      host.appendChild(make('button', { class: 'b5-rt-btn', type: 'button', 'data-act': 'add-tentative', text: '＋ Add tentative step' }));
      return;
    }
    const list = make('div', { class: 'b5-rt-suggest-list' });
    for (const s of trail.suggestions) {
      list.appendChild(make('div', { class: 'b5-rt-suggest-card' }, [
        make('div', { class: 'b5-rt-suggest-top' }, [
          make('span', { class: `b5-rt-chip b5-rt-chip--${s.type}`, text: s.type }),
          make('span', { class: 'b5-rt-suggest-title', text: s.title })
        ]),
        (s.reason ? make('p', { class: 'b5-rt-suggest-reason', text: s.reason }) : null),
        (s.quote ? make('blockquote', { class: 'b5-rt-quote', text: s.quote }) : null),
        make('div', { class: 'b5-rt-suggest-actions' }, [
          make('button', { class: 'b5-rt-btn b5-rt-btn--primary', type: 'button', 'data-act': 'confirm-suggestion', 'data-id': s.id, text: 'Confirm' }),
          make('button', { class: 'b5-rt-btn', type: 'button', 'data-act': 'reject-suggestion', 'data-id': s.id, text: 'Reject' })
        ])
      ]));
    }
    host.appendChild(list);
    host.appendChild(make('button', { class: 'b5-rt-btn', type: 'button', 'data-act': 'add-tentative', text: '＋ Add tentative step' }));
  }

  function render() {
    if (!S || !S.refs) return;
    const trail = activeTrail();
    S.refs.trailTitle.value = trail ? trail.title : '';
    S.refs.trailTitle.disabled = !trail;
    S.refs.kindBadge.textContent = trail
      ? (trail.kind === 'learning-path' ? 'Learning path' : trail.kind === 'course' ? 'Course' : 'Trail')
      : 'No trail';
    S.refs.kindBadge.setAttribute('data-kind', trail ? trail.kind : 'none');

    const view = S.view;
    S.refs.editor.hidden = view === 'graph';
    S.refs.graph.hidden = view === 'steps';
    S.refs.content.setAttribute('data-view', view);
    for (const btn of S.root.querySelectorAll('[data-act="set-view"]')) {
      btn.setAttribute('aria-pressed', btn.getAttribute('data-view') === view ? 'true' : 'false');
    }

    renderList();
    renderEditor();
    renderGraph();
    renderSuggestions();
  }

  /* --------------------------------------------------------------- actions */

  async function load() {
    const list = await call(OP.list, {}, []);
    let trails = Array.isArray(list) ? list : (list && Array.isArray(list.trails) ? list.trails : []);
    trails = trails.map(normalizeTrail);
    if (!trails.length) {
      // No backend data yet — the UI stays usable with an empty local model.
      setStatus('Local mode — trails are kept in this panel until the service is available.', 'muted');
    } else {
      setStatus(`${trails.length} trail${trails.length === 1 ? '' : 's'} loaded.`, 'ok');
    }
    S.trails = trails;
    S.activeId = trails.length ? trails[0].id : null;
    S.selectedStepId = null;
    render();
  }

  async function createTrail() {
    const question = (S.refs.question.value || '').trim();
    if (!question) { setStatus('Type a question first.', 'warn'); S.refs.question.focus(); return; }
    let created = null;
    const res = await call(OP.createFromQuestion, { question }, null);
    if (res) created = normalizeTrail(unwrap(res));
    if (!created) {
      // Honest local fallback: the question is the trail's prompt; steps are not
      // fabricated — the assistant proposes them through :suggest when present.
      created = normalizeTrail({ title: question.slice(0, 60), question, steps: [], edges: [], suggestions: [] });
      created._local = true;
    }
    S.trails.unshift(created);
    S.activeId = created.id;
    S.selectedStepId = null;
    S.refs.question.value = '';
    setStatus(created._local ? 'Trail created locally. Add steps or request suggestions.' : 'Trail created from question.', 'ok');
    render();
    persist();

    // Ask the assistant for tentative steps; never invent them locally.
    const proposed = await call(OP.suggest, { trailId: created.id, question }, null);
    const arr = Array.isArray(proposed) ? proposed : (proposed && Array.isArray(proposed.suggestions) ? proposed.suggestions : []);
    if (arr.length && activeTrail() && activeTrail().id === created.id) {
      created.suggestions = arr.map(s => normalizeStep(s, true));
      setStatus(`${created.suggestions.length} suggested steps — confirm or reject each.`, 'ok');
      render();
      persist();
    }
  }

  function addStep(type, parentId) {
    const trail = activeTrail();
    if (!trail) { setStatus('Create a trail first.', 'warn'); return; }
    const step = normalizeStep({
      type: type || 'passage',
      title: `Untitled ${(type || 'passage')} step`
    }, false);
    trail.steps.push(step);
    if (parentId && stepById(trail, parentId)) {
      trail.edges.push({ from: parentId, to: step.id, type: 'branch' });
    }
    S.selectedStepId = step.id;
    setStatus(`Added ${step.type} step.`, 'ok');
    render();
    persist();
  }

  function addTentative() {
    const trail = activeTrail();
    if (!trail) { setStatus('Create a trail first.', 'warn'); return; }
    trail.suggestions.push(normalizeStep({
      type: 'passage', title: 'Review this step', note: 'Add a source, then confirm it.', reason: 'Added by you — awaiting confirmation'
    }, true));
    setStatus('Tentative step added — confirm or reject it.', 'ok');
    render();
    persist();
  }

  function updateField(id, field, value) {
    const trail = activeTrail();
    if (!trail) return;
    if (field === 'trail-title') {
      trail.title = String(value || '').trim() || 'Untitled trail';
      persist();
      renderList();
      return;
    }
    const s = stepById(trail, id);
    if (!s) return;
    if (field === 'page') {
      const n = parseInt(value, 10);
      s.page = Number.isFinite(n) && n >= 1 ? n : null;
    } else if (field === 'link-parent') {
      if (value && value !== s.id && stepById(trail, value)) {
        if (!trail.edges.some(e => e.from === value && e.to === s.id)) {
          trail.edges.push({ from: value, to: s.id, type: 'link' });
          setStatus('Parent link added — the graph now branches.', 'ok');
        }
      }
      render();
      persist();
      return;
    } else if (field === 'type') {
      s.type = STEP_TYPES.indexOf(value) >= 0 ? value : s.type;
    } else {
      s[field] = typeof value === 'string' ? value : String(value == null ? '' : value);
    }
    trail.updatedAt = new Date().toISOString();
    persist();
    // Keep the graph title in sync without rebuilding the editor (avoids
    // dropping focus while the user is still typing on blur/change).
    renderGraph();
    renderList();
  }

  function toggleComplete(id) {
    const trail = activeTrail();
    const s = trail && stepById(trail, id);
    if (!s) return;
    s.complete = !s.complete;
    render();
    persist();
  }

  function moveStep(id, dir) {
    const trail = activeTrail();
    if (!trail) return;
    const i = trail.steps.findIndex(s => s.id === id);
    const j = i + (dir === 'up' ? -1 : 1);
    if (i < 0 || j < 0 || j >= trail.steps.length) return;
    const tmp = trail.steps[i];
    trail.steps[i] = trail.steps[j];
    trail.steps[j] = tmp;
    render();
    persist();
  }

  function deleteStep(id) {
    const trail = activeTrail();
    if (!trail) return;
    trail.steps = trail.steps.filter(s => s.id !== id);
    trail.edges = trail.edges.filter(e => e.from !== id && e.to !== id);
    if (S.selectedStepId === id) S.selectedStepId = null;
    setStatus('Step removed.', 'ok');
    render();
    persist();
  }

  function removeEdge(from, to) {
    const trail = activeTrail();
    if (!trail) return;
    trail.edges = trail.edges.filter(e => !(e.from === from && e.to === to));
    render();
    persist();
  }

  function confirmSuggestion(id) {
    const trail = activeTrail();
    if (!trail) return;
    const i = trail.suggestions.findIndex(s => s.id === id);
    if (i < 0) return;
    const s = trail.suggestions.splice(i, 1)[0];
    s.confirmed = true;
    trail.steps.push(s);
    // Do not fabricate a parent from the previously last step: that turns
    // every confirmed suggestion into one linear chain. A confirmed node joins
    // as a root until the user explicitly links it as a branch/rejoin.
    S.selectedStepId = s.id;
    setStatus(`Confirmed “${s.title}”.`, 'ok');
    call(OP.confirmSuggestion, { trailId: trail.id, stepId: id }, null);
    render();
    persist();
  }

  function rejectSuggestion(id) {
    const trail = activeTrail();
    if (!trail) return;
    const s = trail.suggestions.find(x => x.id === id);
    trail.suggestions = trail.suggestions.filter(x => x.id !== id);
    setStatus(s ? `Rejected “${s.title}”.` : 'Suggestion removed.', 'ok');
    call(OP.rejectSuggestion, { trailId: trail.id, stepId: id }, null);
    render();
    persist();
  }

  function saveAs(path) {
    const trail = activeTrail();
    if (!trail) { setStatus('Create a trail first.', 'warn'); return; }
    trail.kind = path;
    const op = path === 'learning-path' ? OP.saveAsLearningPath : OP.convertToCourse;
    call(op, { trailId: trail.id, trail: JSON.parse(JSON.stringify(trail)) }, null)
      .then(res => {
        if (res && res.id != null) trail.id = String(res.id);
      });
    setStatus(path === 'learning-path' ? 'Saved as a learning path.' : 'Converted to a course outline.', 'ok');
    render();
    persist();
  }

  function exportJson() {
    const payload = {
      format: 'reading-trails/v1',
      exportedAt: new Date().toISOString(),
      trails: S.trails.map(t => JSON.parse(JSON.stringify(t)))
    };
    const text = JSON.stringify(payload, null, 2);
    let url = null;
    try {
      const blob = new Blob([text], { type: 'application/json' });
      url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'reading-trails.json';
      // Keep every DOM node under the feature root; never reach into <body>.
      const mount = (S && S.root) || document.body;
      mount.appendChild(a);
      a.click();
      mount.removeChild(a);
    } catch (_) {
      url = null;
    } finally {
      if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(text).then(
        () => setStatus('JSON downloaded and copied to clipboard.', 'ok'),
        () => setStatus('JSON downloaded (clipboard unavailable).', 'muted')
      );
    } else {
      setStatus('JSON downloaded.', 'ok');
    }
  }

  function navigate(step) {
    if (!step) return;
    if (step.bookId == null && step.page == null) {
      setStatus('This step has no book/page reference to open.', 'warn');
      return;
    }
    const ref = {
      bookId: step.bookId,
      page: step.page,
      chapter: step.chapter || undefined,
      section: step.section || undefined,
      quote: step.quote || undefined,
      rect: step.rect || undefined,
      pane: 'active'
    };
    call(OP.openAt, ref, null).then(res => {
      if (res === null) setStatus('Reader unavailable — could not open source.', 'warn');
      else setStatus(`Opened “${step.title}” in the reader.`, 'ok');
    });
  }

  function openStep(id, tentative) {
    const trail = activeTrail();
    if (!trail) return;
    if (tentative === true) {
      setStatus('Suggested step — confirm or reject it in the tray below.', 'muted');
      const card = S.refs.suggestions.querySelector(`[data-act="confirm-suggestion"][data-id="${id}"]`);
      if (card) card.focus();
      return;
    }
    const s = stepById(trail, id);
    if (!s) return;
    S.selectedStepId = id;
    render();
    navigate(s);
  }

  /* ------------------------------------------------------- event delegation */

  // Read data-id from the resolved action element, not from e.target: a click
  // on a row's <span> or an SVG node's <rect> lands on a child without data-id.
  function actionId(t) { return t && typeof t.getAttribute === 'function' ? t.getAttribute('data-id') : null; }

  function onClick(e) {
    const t = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!t || !S.root.contains(t)) return;
    const act = t.getAttribute('data-act');
    const id = actionId(t);

    switch (act) {
      case 'create-trail': createTrail(); break;
      case 'select-trail':
        S.activeId = id;
        S.selectedStepId = null;
        if (t.tagName === 'BUTTON') e.preventDefault();
        render();
        break;
      case 'set-view': S.view = t.getAttribute('data-view') || 'both'; render(); break;
      case 'new-step': {
        const sel = S.refs.editor.querySelector('[data-field="new-type"]');
        addStep(sel ? sel.value : 'passage', null);
        break;
      }
      case 'select-step':
        S.selectedStepId = id;
        render();
        break;
      case 'toggle-complete': e.stopPropagation(); toggleComplete(id); break;
      case 'move-step': e.stopPropagation(); moveStep(id, t.getAttribute('data-dir')); break;
      case 'add-branch': e.stopPropagation(); addStep('passage', id); break;
      case 'delete-step': e.stopPropagation(); deleteStep(id); break;
      case 'open-source': e.stopPropagation(); navigate(stepById(activeTrail(), id)); break;
      case 'remove-edge': e.stopPropagation(); removeEdge(t.getAttribute('data-from'), t.getAttribute('data-to')); break;
      case 'confirm-suggestion': confirmSuggestion(id); break;
      case 'reject-suggestion': rejectSuggestion(id); break;
      case 'add-tentative': addTentative(); break;
      case 'save-path': saveAs('learning-path'); break;
      case 'convert-course': saveAs('course'); break;
      case 'export-json': exportJson(); break;
      case 'graph-node': openStep(id, t.getAttribute('data-tentative') === 'true'); break;
      default: break;
    }
  }

  function onChange(e) {
    const t = e.target;
    if (!t || !t.getAttribute || !S.root.contains(t)) return;
    const field = t.getAttribute('data-field');
    if (!field) return;
    if (field === 'question') return; // consumed by create-trail
    const value = t.type === 'checkbox' ? t.checked : t.value;
    updateField(t.getAttribute('data-id'), field, value);
  }

  function onKeydown(e) {
    const t = e.target;
    if (!S || !t || typeof t.getAttribute !== 'function' || !S.root.contains(t)) return;
    const act = t.getAttribute('data-act');
    if (act === 'create-trail' || act === 'graph-node' || act === 'select-trail' || act === 'select-step') {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (act === 'create-trail') createTrail();
        else onClick({ target: t, preventDefault() {}, stopPropagation() {} });
        return;
      }
    }
    if (act === 'graph-node') {
      const nodes = S.graphNodes || [];
      const i = nodes.indexOf(t);
      if (i < 0) return;
      let j = i;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') j = Math.min(nodes.length - 1, i + 1);
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') j = Math.max(0, i - 1);
      else if (e.key === 'Home') j = 0;
      else if (e.key === 'End') j = nodes.length - 1;
      else return;
      e.preventDefault();
      if (nodes[j] && nodes[j] !== t) nodes[j].focus();
    }
    if (e.key === 'Escape' && S.refs.question === t) {
      S.refs.question.value = '';
      setStatus('', null);
    }
  }

  /* ------------------------------------------------------------ public API */

  const api = {
    name: KEY,

    init(ctx) {
      if (S) return api; // idempotent
      ctx = ctx || {};
      const made = ensureRoot(ctx.host);
      const root = made.root;
      S = {
        root, created: made.created,
        bridge: ctx.bridge || window.batch5 || null,
        host: ctx.host || null,
        trails: [], activeId: null, selectedStepId: null,
        view: 'both', refs: {}, graphNodes: [], disposers: []
      };
      buildShell(root);
      listen(root, 'click', onClick);
      listen(root, 'change', onChange);
      listen(root, 'keydown', onKeydown);
      load();
      return api;
    },

    destroy() {
      if (!S) return;
      for (const dispose of S.disposers.slice()) {
        try { dispose(); } catch (_) { /* noop */ }
      }
      S.disposers.length = 0;
      clear(S.root);
      if (S.created && S.root.parentNode) {
        try { S.root.parentNode.removeChild(S.root); } catch (_) { /* noop */ }
      }
      S = null;
    }
  };

  window.Batch5 = window.Batch5 || {};
  window.Batch5[KEY] = api;
})();
