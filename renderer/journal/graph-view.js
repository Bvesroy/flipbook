/* ============================================================================
   Journal Knowledge Graph & Backlinks View.

   Interactive workspace for exploring connections across journals, journal
   pages, library books/PDFs, Discovery papers, and concepts/tags.

   Exports:
     window.JournalGraphView = { create(opts) }
   ========================================================================== */
(() => {
  'use strict';

  const STYLE_ID = 'journal-graph-view-styles';

  const NODE_TYPES = {
    journal: { label: 'Journal', color: '#6366f1', radius: 14 },
    journal_page: { label: 'Page', color: '#0ea5e9', radius: 9 },
    book: { label: 'Book / PDF', color: '#d97706', radius: 12 },
    paper: { label: 'Paper', color: '#10b981', radius: 11 },
    course: { label: 'Course', color: '#14b8a6', radius: 12 },
    lecture: { label: 'Lecture', color: '#38bdf8', radius: 9 },
    concept: { label: 'Concept / Tag', color: '#a855f7', radius: 8 }
  };

  function ensureStyles() {
    if (typeof document === 'undefined') return;
    if (document.getElementById(STYLE_ID)) return;

    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .jgraph {
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
        min-height: 460px;
        background: var(--bg-base, #111318);
        color: var(--fg-primary, #eef0f4);
        font-family: inherit;
        overflow: hidden;
        position: relative;
      }

      .jgraph__bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        padding: 10px 14px;
        background: var(--bg-raised, #181b22);
        border-bottom: 1px solid var(--border-hairline, rgba(255,255,255,0.08));
        z-index: 2;
      }

      .jgraph__toggles {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }

      .jgraph__pill {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: var(--control-sm, 28px);
        padding: 0 10px;
        border-radius: 999px;
        border: 1px solid var(--border-input, rgba(255,255,255,0.14));
        background: var(--bg-input, rgba(255,255,255,0.04));
        color: var(--fg-secondary, #a7b0c0);
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
      }

      .jgraph__pill:hover {
        background: var(--bg-hover, rgba(255,255,255,0.08));
        color: var(--fg-primary, #eef0f4);
      }

      .jgraph__pill.is-active {
        background: var(--bg-elevated, rgba(99,102,241,0.16));
        border-color: var(--accent, #6366f1);
        color: var(--fg-primary, #eef0f4);
      }

      .jgraph__dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        flex-shrink: 0;
      }

      .jgraph__controls {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }

      .jgraph__search {
        width: 210px;
        height: var(--control-sm, 28px);
        padding: 0 10px;
        border-radius: 7px;
        border: 1px solid var(--border-input, rgba(255,255,255,0.14));
        background: var(--bg-input, rgba(255,255,255,0.05));
        color: var(--fg-primary, #eef0f4);
        font: inherit;
        font-size: 12.5px;
      }

      .jgraph__search:focus {
        outline: none;
        border-color: var(--accent, #6366f1);
      }

      .jgraph__stat {
        font-size: 11.5px;
        color: var(--fg-tertiary, #848d9f);
        font-variant-numeric: tabular-nums;
        padding: 0 4px;
      }

      .jgraph__body {
        display: flex;
        flex: 1;
        min-height: 0;
        position: relative;
      }

      .jgraph__stage {
        flex: 1;
        min-width: 0;
        position: relative;
        overflow: hidden;
        background:
          radial-gradient(circle at 50% 45%, rgba(99, 102, 241, 0.06), transparent 65%),
          var(--bg-base, #111318);
      }

      .jgraph__canvas {
        display: block;
        width: 100%;
        height: 100%;
        cursor: grab;
      }

      .jgraph__canvas.is-dragging {
        cursor: grabbing;
      }

      .jgraph__canvas.is-hovering {
        cursor: pointer;
      }

      .jgraph__zoom {
        position: absolute;
        left: 12px;
        bottom: 12px;
        display: flex;
        align-items: center;
        gap: 4px;
        padding: 4px;
        border-radius: 8px;
        background: var(--bg-raised, rgba(24,27,34,0.9));
        border: 1px solid var(--border-hairline, rgba(255,255,255,0.1));
        backdrop-filter: blur(6px);
      }

      .jgraph__legend {
        position: absolute;
        left: 12px;
        top: 12px;
        display: flex;
        align-items: center;
        gap: 10px;
        flex-wrap: wrap;
        padding: 5px 10px;
        border-radius: 8px;
        background: var(--bg-raised, rgba(24,27,34,0.82));
        border: 1px solid var(--border-hairline, rgba(255,255,255,0.08));
        font-size: 11px;
        color: var(--fg-secondary, #a7b0c0);
        pointer-events: none;
      }

      .jgraph__legend-item {
        display: inline-flex;
        align-items: center;
        gap: 5px;
      }

      .jgraph__tooltip {
        position: absolute;
        z-index: 10;
        pointer-events: none;
        max-width: 260px;
        padding: 8px 10px;
        border-radius: 8px;
        background: var(--bg-elevated, #1e222b);
        border: 1px solid var(--border-strong, rgba(255,255,255,0.16));
        box-shadow: 0 10px 24px rgba(0, 0, 0, 0.4);
        font-size: 12px;
        line-height: 1.4;
        color: var(--fg-primary, #eef0f4);
        display: none;
      }

      .jgraph__tooltip-type {
        font-size: 10px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--fg-tertiary, #848d9f);
        margin-bottom: 2px;
      }

      .jgraph__tooltip-title {
        font-weight: 600;
        word-break: break-word;
      }

      .jgraph__tooltip-hint {
        margin-top: 4px;
        font-size: 10.5px;
        color: var(--fg-tertiary, #848d9f);
      }

      .jgraph__empty-overlay {
        position: absolute;
        inset: 0;
        display: none;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 8px;
        padding: 24px;
        text-align: center;
        color: var(--fg-secondary, #a7b0c0);
        pointer-events: none;
      }

      .jgraph__empty-overlay.is-visible {
        display: flex;
      }

      /* Right Inspector & Backlinks Sidebar */
      .jgraph__inspector {
        width: 320px;
        flex-shrink: 0;
        display: flex;
        flex-direction: column;
        background: var(--bg-raised, #181b22);
        border-left: 1px solid var(--border-hairline, rgba(255,255,255,0.08));
        overflow-y: auto;
        padding: 14px;
        gap: 16px;
      }

      .jgraph__sec {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      .jgraph__sec-title {
        margin: 0;
        font-size: 11px;
        font-weight: 600;
        letter-spacing: 0.05em;
        text-transform: uppercase;
        color: var(--fg-tertiary, #848d9f);
        display: flex;
        align-items: center;
        justify-content: space-between;
      }

      .jgraph__node-head {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding-bottom: 12px;
        border-bottom: 1px solid var(--border-hairline, rgba(255,255,255,0.08));
      }

      .jgraph__badge {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        align-self: flex-start;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 10.5px;
        font-weight: 600;
        letter-spacing: 0.03em;
        text-transform: uppercase;
        background: var(--bg-input, rgba(255,255,255,0.06));
        color: var(--fg-secondary, #a7b0c0);
      }

      .jgraph__node-title {
        margin: 0;
        font-size: 15px;
        font-weight: 600;
        line-height: 1.35;
        word-break: break-word;
      }

      .jgraph__node-id {
        font-size: 11.5px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        color: var(--fg-tertiary, #848d9f);
        word-break: break-all;
      }

      .jgraph__tags {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
      }

      .jgraph__tag {
        padding: 2px 7px;
        border-radius: 5px;
        background: var(--bg-input, rgba(255,255,255,0.06));
        border: 1px solid var(--border-hairline, rgba(255,255,255,0.08));
        font-size: 11px;
        color: var(--fg-secondary, #a7b0c0);
      }

      .jgraph__excerpt {
        margin: 0;
        padding: 8px 10px;
        border-radius: 7px;
        background: var(--bg-input, rgba(255,255,255,0.04));
        border-left: 2px solid var(--accent, #6366f1);
        font-size: 12px;
        line-height: 1.45;
        color: var(--fg-secondary, #a7b0c0);
      }

      .jgraph__ref-list {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }

      .jgraph__ref-item {
        display: flex;
        flex-direction: column;
        gap: 3px;
        padding: 8px 10px;
        border-radius: 8px;
        background: var(--bg-input, rgba(255,255,255,0.04));
        border: 1px solid var(--border-hairline, rgba(255,255,255,0.08));
        text-align: left;
        cursor: pointer;
        color: inherit;
        font: inherit;
        transition: border-color 120ms ease, background 120ms ease;
      }

      .jgraph__ref-item:hover {
        border-color: var(--accent, #6366f1);
        background: var(--bg-hover, rgba(255,255,255,0.07));
      }

      .jgraph__ref-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
      }

      .jgraph__ref-title {
        font-size: 12.5px;
        font-weight: 500;
        color: var(--fg-primary, #eef0f4);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .jgraph__ref-rel {
        font-size: 10px;
        padding: 1px 6px;
        border-radius: 4px;
        background: rgba(99, 102, 241, 0.16);
        color: var(--fg-secondary, #c7cbe0);
        flex-shrink: 0;
      }

      .jgraph__ref-loc {
        font-size: 11px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        color: var(--accent, #818cf8);
      }

      .jgraph__ref-excerpt {
        font-size: 11.5px;
        color: var(--fg-tertiary, #848d9f);
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }

      .jgraph__muted {
        font-size: 12px;
        color: var(--fg-tertiary, #848d9f);
        margin: 0;
      }

      .jgraph__form {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 10px;
        border-radius: 10px;
        background: var(--bg-input, rgba(255,255,255,0.03));
        border: 1px solid var(--border-hairline, rgba(255,255,255,0.08));
      }

      .jgraph__form-row {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 6px;
      }

      .jgraph__input, .jgraph__select {
        width: 100%;
        box-sizing: border-box;
        height: 28px;
        padding: 0 8px;
        border-radius: 6px;
        border: 1px solid var(--border-input, rgba(255,255,255,0.14));
        background: var(--bg-base, #111318);
        color: var(--fg-primary, #eef0f4);
        font: inherit;
        font-size: 12px;
      }

      .jgraph__input:focus, .jgraph__select:focus {
        outline: none;
        border-color: var(--accent, #6366f1);
      }

      .jgraph__form-msg {
        font-size: 11.5px;
        min-height: 16px;
        color: var(--fg-secondary, #a7b0c0);
      }

      @media (max-width: 820px) {
        .jgraph__body {
          flex-direction: column;
        }
        .jgraph__inspector {
          width: 100%;
          max-height: 45%;
          border-left: 0;
          border-top: 1px solid var(--border-hairline, rgba(255,255,255,0.08));
        }
      }
    `;
    document.head.appendChild(style);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function btn(label, className, onClick) {
    const b = el('button', className || 'jbtn jbtn--small', label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  function normalizeNodeType(raw) {
    const t = String(raw || '').toLowerCase().trim();
    if (t === 'journal' || t === 'notebook') return 'journal';
    if (t === 'journal_page' || t === 'page') return 'journal_page';
    if (t === 'book' || t === 'pdf') return 'book';
    if (t === 'paper' || t === 'discovery' || t === 'research_paper') return 'paper';
    if (t === 'course' || t === 'academy' || t === 'corsoe') return 'course';
    if (t === 'lecture' || t === 'lesson' || t === 'module') return 'lecture';
    if (t === 'concept' || t === 'tag' || t === 'topic') return 'concept';
    return 'concept';
  }

  function formatSourceLoc(item) {
    if (!item) return '';
    const type = normalizeNodeType(item.type || item.targetType || item.sourceType);
    if (type === 'journal' || type === 'journal_page') {
      const jId = item.journalId || item.targetId || item.sourceId || item.id || '';
      const cleanId = String(jId).replace(/^journal:/, '').replace(/#.*$/, '');
      return item.page ? `${cleanId}#${item.page}` : cleanId;
    }
    if (type === 'book') {
      const bId = item.bookId || item.targetId || item.sourceId || item.id || '';
      const cleanId = String(bId).replace(/^book:/, '').replace(/#.*$/, '');
      return item.page ? `${cleanId}#${item.page}` : cleanId;
    }
    if (type === 'course') {
      const cId = item.courseId || item.targetId || item.sourceId || item.id || '';
      return String(cId).replace(/^course:/, '').replace(/#.*$/, '');
    }
    if (type === 'lecture') {
      const cId = item.courseId || item.targetId || item.sourceId || item.id || '';
      const clean = String(cId).replace(/^lecture:/, '').replace(/#.*$/, '');
      const lesson = item.lessonId != null ? item.lessonId : item.page;
      return lesson != null ? `${clean}#${lesson}` : clean;
    }
    if (type === 'paper') {
      return item.paperKey || item.targetId || item.sourceId || item.id || '';
    }
    return item.id || item.targetId || '';
  }

  function buildNavigationPayload(node) {
    if (!node) return null;
    const type = normalizeNodeType(node.type);
    if (type === 'journal' || type === 'journal_page') {
      return {
        type,
        journalId: node.journalId || String(node.id || '').replace(/^journal:/, '').replace(/#.*$/, ''),
        page: node.page || 1,
        bookId: null,
        paperKey: null
      };
    }
    if (type === 'book') {
      return {
        type: 'book',
        journalId: null,
        page: node.page || 1,
        bookId: node.bookId || String(node.id || '').replace(/^book:/, '').replace(/#.*$/, ''),
        paperKey: null
      };
    }
    if (type === 'course') {
      return {
        type: 'course',
        journalId: null,
        page: null,
        bookId: null,
        paperKey: null,
        courseId: node.courseId || String(node.id || '').replace(/^course:/, '').replace(/#.*$/, ''),
        lessonId: node.lessonId != null ? Number(node.lessonId) : null
      };
    }
    if (type === 'lecture') {
      const raw = String(node.id || '').replace(/^lecture:/, '');
      const [rawCourse, rawLesson] = raw.includes('#') ? raw.split('#') : raw.split(':');
      const courseId = node.courseId || rawCourse || '';
      const lessonRaw = node.lessonId != null ? node.lessonId : (node.page != null ? node.page : rawLesson);
      const lessonId = lessonRaw != null && lessonRaw !== '' ? Number(lessonRaw) : null;
      return {
        type: 'lecture',
        journalId: null,
        page: null,
        bookId: null,
        paperKey: null,
        courseId,
        lessonId: Number.isFinite(lessonId) ? lessonId : null
      };
    }
    if (type === 'paper') {
      return {
        type: 'paper',
        journalId: null,
        page: null,
        bookId: null,
        paperKey: node.paperKey || String(node.id || '').replace(/^paper:/, '')
      };
    }
    return {
      type: 'concept',
      journalId: null,
      page: null,
      bookId: null,
      paperKey: null,
      concept: node.label || node.id
    };
  }

  /**
   * Client-side fallback graph builder when backend knowledgeGraph IPC is not
   * yet wired on window.flipbook.journal.
   */
  async function buildFallbackGraph(apiObj, opts) {
    if (!apiObj || typeof apiObj.list !== 'function') {
      return { nodes: [], edges: [] };
    }
    const summaries = await apiObj.list({ limit: 30 });
    const list = Array.isArray(summaries) ? summaries.slice(0, 25) : [];
    const nodesMap = new Map();
    const edges = [];

    const addNode = (n) => {
      if (!n || !n.id) return;
      if (!nodesMap.has(n.id)) nodesMap.set(n.id, n);
    };

    for (const s of list) {
      let doc = s;
      if (typeof apiObj.get === 'function') {
        try {
          const full = await apiObj.get(s.id);
          if (full) doc = full;
        } catch (_) {
          /* ignore */
        }
      }
      const jNodeId = `journal:${doc.id}`;
      addNode({
        id: jNodeId,
        type: 'journal',
        label: doc.title || 'Untitled Journal',
        journalId: doc.id,
        tags: Array.isArray(doc.tags) ? doc.tags : []
      });

      if (opts.includeConcepts && Array.isArray(doc.tags)) {
        for (const tag of doc.tags) {
          const cId = `concept:${String(tag).toLowerCase()}`;
          addNode({ id: cId, type: 'concept', label: `#${tag}` });
          edges.push({ source: jNodeId, target: cId, relation: 'tagged' });
        }
      }

      const pages = Array.isArray(doc.pages) ? doc.pages : [];
      for (const p of pages) {
        const pNum = p.pageNumber || p.page || 1;
        const pLinks = Array.isArray(p.links) ? p.links : [];
        const pTags = Array.isArray(p.tags) ? p.tags : [];
        const pBlocks = Array.isArray(p.text) ? p.text : [];
        const hasWikilink = pBlocks.some((b) => /\[\[[^\]]+\]\]/.test(String(b?.text || '')));
        if (pLinks.length === 0 && pTags.length === 0 && !hasWikilink) continue;

        const pNodeId = `journal:${doc.id}#${pNum}`;
        addNode({
          id: pNodeId,
          type: 'journal_page',
          label: `${doc.title || 'Journal'} p.${pNum}`,
          journalId: doc.id,
          page: pNum,
          tags: pTags,
          excerpt: pBlocks.map((b) => b.text || '').join(' ').slice(0, 140)
        });
        edges.push({ source: jNodeId, target: pNodeId, relation: 'contains' });

        if (opts.includeConcepts) {
          for (const tag of pTags) {
            const cId = `concept:${String(tag).toLowerCase()}`;
            addNode({ id: cId, type: 'concept', label: `#${tag}` });
            edges.push({ source: pNodeId, target: cId, relation: 'tagged' });
          }
        }

        for (const link of pLinks) {
          const tType = normalizeNodeType(link.targetType);
          if (tType === 'book' && !opts.includeBooks) continue;
          if (tType === 'paper' && !opts.includePapers) continue;
          if (tType === 'concept' && !opts.includeConcepts) continue;
          const tId = `${tType}:${link.targetId}${link.page ? `#${link.page}` : ''}`;
          addNode({
            id: tId,
            type: tType,
            label: link.label || link.targetId,
            bookId: tType === 'book' ? link.targetId : null,
            paperKey: tType === 'paper' ? link.targetId : null,
            journalId: tType === 'journal' || tType === 'journal_page' ? link.targetId : null,
            courseId: tType === 'course' || tType === 'lecture' ? link.targetId : null,
            lessonId: tType === 'lecture' && link.page != null ? Number(link.page) : null,
            page: link.page || null
          });
          edges.push({ source: pNodeId, target: tId, relation: link.relation || 'references' });
        }
      }
    }

    return { nodes: Array.from(nodesMap.values()), edges };
  }

  function create(opts = {}) {
    if (!opts || !opts.container) {
      throw new Error('JournalGraphView.create requires a container element');
    }
    ensureStyles();

    const container = opts.container;
    const getApi = typeof opts.api === 'function' ? opts.api : () => opts.api || (window.flipbook && window.flipbook.journal);
    const onNavigate = typeof opts.onNavigate === 'function' ? opts.onNavigate : () => {};
    const getContext = typeof opts.getContext === 'function' ? opts.getContext : () => ({});

    const state = {
      includeBooks: true,
      includePapers: true,
      includeConcepts: true,
      query: '',
      nodes: [],
      edges: [],
      visibleNodes: [],
      visibleEdges: [],
      selectedId: null,
      hoveredId: null,
      draggingNodeId: null,
      isPanning: false,
      panStart: { x: 0, y: 0 },
      movedDuringDrag: false,
      transform: { x: 0, y: 0, scale: 1 },
      width: 640,
      height: 480,
      alpha: 0,
      rafId: null,
      destroyed: false
    };

    // Build DOM
    container.innerHTML = '';
    const root = el('div', 'jgraph');

    // 1. Filter bar
    const bar = el('div', 'jgraph__bar');
    const toggles = el('div', 'jgraph__toggles');

    const makeToggle = (label, color, key) => {
      const pill = el('button', `jgraph__pill${state[key] ? ' is-active' : ''}`);
      pill.type = 'button';
      const dot = el('span', 'jgraph__dot');
      dot.style.background = color;
      pill.appendChild(dot);
      pill.appendChild(el('span', null, label));
      pill.addEventListener('click', () => {
        state[key] = !state[key];
        pill.classList.toggle('is-active', state[key]);
        void refresh();
      });
      return pill;
    };

    toggles.appendChild(makeToggle('Books / PDFs', NODE_TYPES.book.color, 'includeBooks'));
    toggles.appendChild(makeToggle('Discovery Papers', NODE_TYPES.paper.color, 'includePapers'));
    toggles.appendChild(makeToggle('Concepts / Tags', NODE_TYPES.concept.color, 'includeConcepts'));

    const controls = el('div', 'jgraph__controls');
    const searchInput = el('input', 'jgraph__search');
    searchInput.type = 'search';
    searchInput.placeholder = 'Filter nodes, tags, titles…';
    searchInput.addEventListener('input', () => {
      state.query = searchInput.value.trim().toLowerCase();
      applyFilter();
      draw();
    });

    const statLabel = el('span', 'jgraph__stat', '0 nodes');
    const refreshBtn = btn('Refresh', 'jbtn jbtn--small', () => {
      void refresh();
    });

    controls.appendChild(searchInput);
    controls.appendChild(statLabel);
    controls.appendChild(refreshBtn);

    bar.appendChild(toggles);
    bar.appendChild(controls);
    root.appendChild(bar);

    // 2. Body: Canvas Stage + Right Inspector
    const body = el('div', 'jgraph__body');
    const stage = el('div', 'jgraph__stage');
    const canvas = el('canvas', 'jgraph__canvas');
    stage.appendChild(canvas);

    // Legend
    const legend = el('div', 'jgraph__legend');
    Object.values(NODE_TYPES).forEach((meta) => {
      const item = el('span', 'jgraph__legend-item');
      const dot = el('span', 'jgraph__dot');
      dot.style.background = meta.color;
      item.appendChild(dot);
      item.appendChild(el('span', null, meta.label));
      legend.appendChild(item);
    });
    stage.appendChild(legend);

    // Zoom controls
    const zoomBar = el('div', 'jgraph__zoom');
    const zoomPct = el('span', 'jgraph__stat', '100%');
    const setZoom = (nextScale) => {
      const clamped = Math.max(0.25, Math.min(3.5, nextScale));
      const cx = state.width / 2;
      const cy = state.height / 2;
      const ratio = clamped / state.transform.scale;
      state.transform.x = cx - (cx - state.transform.x) * ratio;
      state.transform.y = cy - (cy - state.transform.y) * ratio;
      state.transform.scale = clamped;
      zoomPct.textContent = `${Math.round(clamped * 100)}%`;
      draw();
    };
    const fitView = () => {
      state.transform = { x: 0, y: 0, scale: 1 };
      zoomPct.textContent = '100%';
      draw();
    };
    zoomBar.appendChild(btn('−', 'jbtn jbtn--small jbtn--quiet', () => setZoom(state.transform.scale * 0.82)));
    zoomBar.appendChild(zoomPct);
    zoomBar.appendChild(btn('+', 'jbtn jbtn--small jbtn--quiet', () => setZoom(state.transform.scale * 1.22)));
    zoomBar.appendChild(btn('Fit', 'jbtn jbtn--small jbtn--quiet', fitView));
    stage.appendChild(zoomBar);

    // Tooltip
    const tooltip = el('div', 'jgraph__tooltip');
    stage.appendChild(tooltip);

    // Empty overlay
    const emptyOverlay = el('div', 'jgraph__empty-overlay');
    emptyOverlay.appendChild(el('strong', null, 'No graph connections yet'));
    emptyOverlay.appendChild(
      el('span', null, 'Add [[wikilinks]], #tags, or link a PDF/paper from the Inspector to grow your knowledge graph.')
    );
    stage.appendChild(emptyOverlay);

    // Inspector Sidebar
    const inspector = el('aside', 'jgraph__inspector');
    body.appendChild(stage);
    body.appendChild(inspector);
    root.appendChild(body);
    container.appendChild(root);

    // ------------------------- Graph Layout & Drawing -------------------------

    function screenToWorld(sx, sy) {
      return {
        x: (sx - state.transform.x) / state.transform.scale,
        y: (sy - state.transform.y) / state.transform.scale
      };
    }

    function nodeAt(sx, sy) {
      const pt = screenToWorld(sx, sy);
      for (let i = state.visibleNodes.length - 1; i >= 0; i--) {
        const n = state.visibleNodes[i];
        const r = (NODE_TYPES[n.type]?.radius || 10) + 5 / state.transform.scale;
        const dx = pt.x - n.x;
        const dy = pt.y - n.y;
        if (dx * dx + dy * dy <= r * r) return n;
      }
      return null;
    }

    function applyFilter() {
      const q = state.query;
      const typeAllowed = (n) => {
        if (n.type === 'book' && !state.includeBooks) return false;
        if (n.type === 'paper' && !state.includePapers) return false;
        if (n.type === 'concept' && !state.includeConcepts) return false;
        return true;
      };

      const baseNodes = state.nodes.filter(typeAllowed);
      const baseIds = new Set(baseNodes.map((n) => n.id));
      const baseEdges = state.edges.filter((e) => baseIds.has(e.source) && baseIds.has(e.target));

      if (!q) {
        state.visibleNodes = baseNodes;
        state.visibleEdges = baseEdges;
      } else {
        const directIds = new Set();
        for (const n of baseNodes) {
          const hay = `${n.label || ''} ${n.id || ''} ${(n.tags || []).join(' ')}`.toLowerCase();
          if (hay.includes(q)) directIds.add(n.id);
        }
        const neighborIds = new Set(directIds);
        for (const e of baseEdges) {
          if (directIds.has(e.source)) neighborIds.add(e.target);
          if (directIds.has(e.target)) neighborIds.add(e.source);
        }
        state.visibleNodes = baseNodes.filter((n) => neighborIds.has(n.id));
        state.visibleEdges = baseEdges.filter((e) => neighborIds.has(e.source) && neighborIds.has(e.target));
      }

      statLabel.textContent = `${state.visibleNodes.length} nodes · ${state.visibleEdges.length} links`;
      emptyOverlay.classList.toggle('is-visible', state.visibleNodes.length === 0);
    }

    function seedPositions() {
      const cx = state.width / 2;
      const cy = state.height / 2;
      const count = state.nodes.length || 1;
      const radius = Math.min(state.width, state.height) * 0.34;
      state.nodes.forEach((n, idx) => {
        if (Number.isFinite(n.x) && Number.isFinite(n.y)) return;
        const angle = (idx / count) * Math.PI * 2;
        const ring = n.type === 'journal' ? 0.45 : n.type === 'concept' ? 1.05 : 0.8;
        n.x = cx + Math.cos(angle) * radius * ring + (Math.random() - 0.5) * 24;
        n.y = cy + Math.sin(angle) * radius * ring + (Math.random() - 0.5) * 24;
        n.vx = 0;
        n.vy = 0;
      });
    }

    function startSimulation(alpha = 0.9) {
      state.alpha = Math.max(state.alpha, alpha);
      if (state.rafId != null) return;
      const tick = () => {
        if (state.destroyed) return;
        if (state.alpha <= 0.008) {
          state.rafId = null;
          draw();
          return;
        }
        stepSimulation();
        draw();
        state.rafId = requestAnimationFrame(tick);
      };
      state.rafId = requestAnimationFrame(tick);
    }

    function stepSimulation() {
      const nodes = state.visibleNodes;
      const edges = state.visibleEdges;
      const nCount = nodes.length;
      if (nCount === 0) {
        state.alpha = 0;
        return;
      }

      const cx = state.width / 2;
      const cy = state.height / 2;
      const nodeById = new Map(nodes.map((n) => [n.id, n]));
      const alpha = state.alpha;

      // Repulsion
      const repulsion = 2400;
      for (let i = 0; i < nCount; i++) {
        const a = nodes[i];
        for (let j = i + 1; j < nCount; j++) {
          const b = nodes[j];
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let distSq = dx * dx + dy * dy;
          if (distSq < 1) {
            dx = (Math.random() - 0.5) * 2;
            dy = (Math.random() - 0.5) * 2;
            distSq = 4;
          }
          if (distSq > 90000) continue;
          const force = (repulsion * alpha) / distSq;
          const dist = Math.sqrt(distSq);
          const fx = (dx / dist) * force;
          const fy = (dy / dist) * force;
          a.vx -= fx;
          a.vy -= fy;
          b.vx += fx;
          b.vy += fy;
        }
      }

      // Spring attraction along edges
      const targetLen = 105;
      for (const e of edges) {
        const s = nodeById.get(e.source);
        const t = nodeById.get(e.target);
        if (!s || !t) continue;
        const dx = t.x - s.x;
        const dy = t.y - s.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const force = (dist - targetLen) * 0.045 * alpha;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        s.vx += fx;
        s.vy += fy;
        t.vx -= fx;
        t.vy -= fy;
      }

      // Center gravity & integration
      for (const n of nodes) {
        if (n.id === state.draggingNodeId) {
          n.vx = 0;
          n.vy = 0;
          continue;
        }
        n.vx += (cx - n.x) * 0.015 * alpha;
        n.vy += (cy - n.y) * 0.015 * alpha;
        n.vx *= 0.82;
        n.vy *= 0.82;
        n.x += n.vx;
        n.y += n.vy;
      }

      state.alpha *= 0.965;
    }

    function draw() {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = state.width;
      const h = state.height;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);

      ctx.translate(state.transform.x, state.transform.y);
      ctx.scale(state.transform.scale, state.transform.scale);

      const nodeById = new Map(state.visibleNodes.map((n) => [n.id, n]));
      const activeId = state.selectedId || state.hoveredId;
      const connectedIds = new Set();
      if (activeId) {
        connectedIds.add(activeId);
        for (const e of state.visibleEdges) {
          if (e.source === activeId) connectedIds.add(e.target);
          if (e.target === activeId) connectedIds.add(e.source);
        }
      }

      // Draw edges
      for (const e of state.visibleEdges) {
        const s = nodeById.get(e.source);
        const t = nodeById.get(e.target);
        if (!s || !t) continue;
        const isHighlighted = activeId && (e.source === activeId || e.target === activeId);
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(t.x, t.y);
        ctx.strokeStyle = isHighlighted
          ? 'rgba(129, 140, 248, 0.85)'
          : activeId
            ? 'rgba(148, 163, 184, 0.12)'
            : 'rgba(148, 163, 184, 0.28)';
        ctx.lineWidth = isHighlighted ? 2 / state.transform.scale : 1 / state.transform.scale;
        ctx.stroke();

        // Edge relation label when highlighted
        if (isHighlighted && e.relation && state.transform.scale >= 0.7) {
          const mx = (s.x + t.x) / 2;
          const my = (s.y + t.y) / 2;
          ctx.font = `500 ${Math.max(9, 10 / state.transform.scale)}px system-ui, sans-serif`;
          ctx.fillStyle = 'rgba(203, 213, 225, 0.85)';
          ctx.textAlign = 'center';
          ctx.fillText(e.relation, mx, my - 4);
        }
      }

      // Draw nodes
      for (const n of state.visibleNodes) {
        const meta = NODE_TYPES[n.type] || NODE_TYPES.concept;
        const r = meta.radius;
        const isSelected = n.id === state.selectedId;
        const isHovered = n.id === state.hoveredId;
        const dimmed = activeId && !connectedIds.has(n.id);

        ctx.globalAlpha = dimmed ? 0.25 : 1;

        if (isSelected || isHovered) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, r + 5, 0, Math.PI * 2);
          ctx.fillStyle = isSelected ? 'rgba(99, 102, 241, 0.32)' : 'rgba(255, 255, 255, 0.14)';
          ctx.fill();
        }

        ctx.beginPath();
        ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
        ctx.fillStyle = meta.color;
        ctx.fill();
        ctx.lineWidth = isSelected ? 2.5 : 1.5;
        ctx.strokeStyle = isSelected ? '#ffffff' : 'rgba(15, 18, 25, 0.75)';
        ctx.stroke();

        // Label
        if (state.transform.scale >= 0.55 || isSelected || isHovered || n.type === 'journal') {
          const label = String(n.label || n.id || '').slice(0, 28);
          ctx.font = `${isSelected || n.type === 'journal' ? '600' : '500'} 11px system-ui, -apple-system, sans-serif`;
          ctx.fillStyle = 'rgba(238, 240, 244, 0.92)';
          ctx.textAlign = 'center';
          ctx.fillText(label, n.x, n.y + r + 13);
        }
      }

      ctx.globalAlpha = 1;
      ctx.restore();
    }

    // ------------------------- Canvas Interactions -------------------------

    function updateTooltip(node, sx, sy) {
      if (!node) {
        tooltip.style.display = 'none';
        return;
      }
      const meta = NODE_TYPES[node.type] || NODE_TYPES.concept;
      tooltip.innerHTML = '';
      tooltip.appendChild(el('div', 'jgraph__tooltip-type', meta.label));
      tooltip.appendChild(el('div', 'jgraph__tooltip-title', node.label || node.id));
      const loc = formatSourceLoc(node);
      if (loc && loc !== node.label) {
        tooltip.appendChild(el('div', 'jgraph__tooltip-hint', loc));
      }
      tooltip.appendChild(el('div', 'jgraph__tooltip-hint', 'Click to inspect · Double-click to open'));

      const left = Math.min(state.width - 220, Math.max(8, sx + 14));
      const top = Math.min(state.height - 90, Math.max(8, sy + 14));
      tooltip.style.left = `${left}px`;
      tooltip.style.top = `${top}px`;
      tooltip.style.display = 'block';
    }

    canvas.addEventListener('mousedown', (ev) => {
      const rect = canvas.getBoundingClientRect();
      const sx = ev.clientX - rect.left;
      const sy = ev.clientY - rect.top;
      const hit = nodeAt(sx, sy);
      state.movedDuringDrag = false;
      state.panStart = { x: sx, y: sy };
      if (hit) {
        state.draggingNodeId = hit.id;
        canvas.classList.add('is-dragging');
      } else {
        state.isPanning = true;
        canvas.classList.add('is-dragging');
      }
    });

    const onWindowMove = (ev) => {
      if (!state.draggingNodeId && !state.isPanning) return;
      const rect = canvas.getBoundingClientRect();
      const sx = ev.clientX - rect.left;
      const sy = ev.clientY - rect.top;
      const dx = sx - state.panStart.x;
      const dy = sy - state.panStart.y;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) state.movedDuringDrag = true;
      state.panStart = { x: sx, y: sy };

      if (state.draggingNodeId) {
        const node = state.visibleNodes.find((n) => n.id === state.draggingNodeId);
        if (node) {
          node.x += dx / state.transform.scale;
          node.y += dy / state.transform.scale;
          state.alpha = Math.max(state.alpha, 0.25);
          startSimulation(0.25);
        }
      } else if (state.isPanning) {
        state.transform.x += dx;
        state.transform.y += dy;
        draw();
      }
    };

    const onWindowUp = () => {
      if (state.draggingNodeId || state.isPanning) {
        state.draggingNodeId = null;
        state.isPanning = false;
        canvas.classList.remove('is-dragging');
      }
    };

    window.addEventListener('mousemove', onWindowMove);
    window.addEventListener('mouseup', onWindowUp);

    canvas.addEventListener('mousemove', (ev) => {
      if (state.draggingNodeId || state.isPanning) return;
      const rect = canvas.getBoundingClientRect();
      const sx = ev.clientX - rect.left;
      const sy = ev.clientY - rect.top;
      const hit = nodeAt(sx, sy);
      const nextHover = hit ? hit.id : null;
      canvas.classList.toggle('is-hovering', Boolean(hit));
      updateTooltip(hit, sx, sy);
      if (nextHover !== state.hoveredId) {
        state.hoveredId = nextHover;
        draw();
      }
    });

    canvas.addEventListener('mouseleave', () => {
      tooltip.style.display = 'none';
      if (state.hoveredId) {
        state.hoveredId = null;
        draw();
      }
    });

    canvas.addEventListener('click', (ev) => {
      if (state.movedDuringDrag) return;
      const rect = canvas.getBoundingClientRect();
      const hit = nodeAt(ev.clientX - rect.left, ev.clientY - rect.top);
      void selectNode(hit ? hit.id : null);
    });

    canvas.addEventListener('dblclick', (ev) => {
      const rect = canvas.getBoundingClientRect();
      const hit = nodeAt(ev.clientX - rect.left, ev.clientY - rect.top);
      if (hit) {
        const nav = buildNavigationPayload(hit);
        if (nav) onNavigate(nav);
      }
    });

    canvas.addEventListener(
      'wheel',
      (ev) => {
        ev.preventDefault();
        const rect = canvas.getBoundingClientRect();
        const sx = ev.clientX - rect.left;
        const sy = ev.clientY - rect.top;
        const factor = ev.deltaY < 0 ? 1.1 : 0.9;
        const nextScale = Math.max(0.25, Math.min(3.5, state.transform.scale * factor));
        const ratio = nextScale / state.transform.scale;
        state.transform.x = sx - (sx - state.transform.x) * ratio;
        state.transform.y = sy - (sy - state.transform.y) * ratio;
        state.transform.scale = nextScale;
        zoomPct.textContent = `${Math.round(nextScale * 100)}%`;
        draw();
      },
      { passive: false }
    );

    // ------------------------- Inspector & Backlinks -------------------------

    async function fetchBacklinksFor(node) {
      const apiObj = getApi();
      const targetId =
        node.journalId ||
        node.bookId ||
        node.paperKey ||
        node.courseId ||
        String(node.id || '').replace(/^(journal|book|paper|course|lecture|concept):/, '').replace(/#.*$/, '');
      const targetType = node.type === 'journal_page' ? 'journal' : node.type;

      const fn =
        (apiObj && typeof apiObj.getBacklinks === 'function' && apiObj.getBacklinks.bind(apiObj)) ||
        (apiObj && apiObj.knowledgeGraph && typeof apiObj.knowledgeGraph.getBacklinks === 'function' && apiObj.knowledgeGraph.getBacklinks.bind(apiObj.knowledgeGraph));

      if (fn) {
        try {
          const res = await fn({ targetType, targetId, page: node.page || null });
          if (res && (Array.isArray(res.incoming) || Array.isArray(res.outgoing))) {
            return {
              incoming: res.incoming || [],
              outgoing: res.outgoing || []
            };
          }
        } catch (_) {
          /* fall back to local graph edges */
        }
      }

      const nodeById = new Map(state.nodes.map((n) => [n.id, n]));
      const incoming = [];
      const outgoing = [];
      for (const e of state.edges) {
        if (e.target === node.id) {
          const src = nodeById.get(e.source);
          if (src) {
            incoming.push({
              ...src,
              relation: e.relation || 'references'
            });
          }
        }
        if (e.source === node.id) {
          const tgt = nodeById.get(e.target);
          if (tgt) {
            outgoing.push({
              ...tgt,
              relation: e.relation || 'references'
            });
          }
        }
      }
      return { incoming, outgoing };
    }

    function renderRefList(list, emptyText) {
      if (!list || list.length === 0) {
        return el('p', 'jgraph__muted', emptyText);
      }
      const wrap = el('div', 'jgraph__ref-list');
      for (const item of list) {
        const card = el('button', 'jgraph__ref-item');
        card.type = 'button';

        const top = el('div', 'jgraph__ref-top');
        top.appendChild(el('span', 'jgraph__ref-title', item.title || item.label || item.targetId || item.journalId || 'Source'));
        top.appendChild(el('span', 'jgraph__ref-rel', item.relation || 'references'));
        card.appendChild(top);

        const loc = formatSourceLoc(item);
        if (loc) {
          card.appendChild(el('span', 'jgraph__ref-loc', loc));
        }
        if (item.excerpt || item.quote) {
          card.appendChild(el('span', 'jgraph__ref-excerpt', item.excerpt || item.quote));
        }

        card.addEventListener('click', () => {
          const tType = item.type || item.targetType || item.sourceType || (item.bookId ? 'book' : item.paperKey ? 'paper' : item.courseId ? 'course' : 'journal_page');
          const nav = buildNavigationPayload({
            id: item.nodeId || item.id || loc,
            type: tType,
            journalId: item.journalId || (item.targetType === 'journal' ? item.targetId : null),
            page: item.page || item.targetPage || 1,
            bookId: item.bookId || (item.targetType === 'book' ? item.targetId : null),
            paperKey: item.paperKey || (item.targetType === 'paper' ? item.targetId : null),
            courseId: item.courseId || ((item.targetType === 'course' || item.targetType === 'lecture') ? item.targetId : null),
            lessonId: item.lessonId != null ? item.lessonId : (item.targetType === 'lecture' ? (item.targetPage ?? item.page ?? null) : null),
            label: item.title || item.label
          });
          if (nav) onNavigate(nav);
        });
        wrap.appendChild(card);
      }
      return wrap;
    }

    function renderLinkForm(selectedNode) {
      const sec = el('div', 'jgraph__sec');
      sec.appendChild(el('h4', 'jgraph__sec-title', 'Link to Source'));

      const form = el('form', 'jgraph__form');
      const ctx = getContext() || {};
      const defaultJournalId =
        (ctx.journal && ctx.journal.id) ||
        (selectedNode && selectedNode.journalId) ||
        (state.nodes.find((n) => n.type === 'journal')?.journalId) ||
        '';
      const defaultPage =
        ctx.pageNumber ||
        (selectedNode && selectedNode.page) ||
        1;

      const srcRow = el('div', 'jgraph__form-row');
      const srcJournalInput = el('input', 'jgraph__input');
      srcJournalInput.placeholder = 'From journal ID';
      srcJournalInput.value = defaultJournalId;
      const srcPageInput = el('input', 'jgraph__input');
      srcPageInput.type = 'number';
      srcPageInput.min = '1';
      srcPageInput.placeholder = 'Page';
      srcPageInput.value = String(defaultPage);
      srcRow.appendChild(srcJournalInput);
      srcRow.appendChild(srcPageInput);

      const tgtRow = el('div', 'jgraph__form-row');
      const tgtTypeSelect = el('select', 'jgraph__select');
      [
        ['journal', 'Journal'],
        ['book', 'Book / PDF'],
        ['paper', 'Discovery Paper'],
        ['course', 'Course (Corsoe)'],
        ['lecture', 'Lecture (Corsoe)'],
        ['concept', 'Concept / Tag']
      ].forEach(([val, lbl]) => {
        const opt = el('option', null, lbl);
        opt.value = val;
        tgtTypeSelect.appendChild(opt);
      });
      if (selectedNode && selectedNode.type !== 'journal_page') {
        tgtTypeSelect.value = selectedNode.type;
      }

      const relSelect = el('select', 'jgraph__select');
      ['references', 'cites', 'extends', 'related_to', 'contradicts'].forEach((r) => {
        const opt = el('option', null, r);
        opt.value = r;
        relSelect.appendChild(opt);
      });
      tgtRow.appendChild(tgtTypeSelect);
      tgtRow.appendChild(relSelect);

      const idRow = el('div', 'jgraph__form-row');
      const tgtIdInput = el('input', 'jgraph__input');
      tgtIdInput.placeholder = 'Target ID / courseId / paperKey / tag';
      if (selectedNode) {
        tgtIdInput.value =
          selectedNode.bookId ||
          selectedNode.paperKey ||
          selectedNode.courseId ||
          selectedNode.journalId ||
          String(selectedNode.id || '').replace(/^(journal|book|paper|course|lecture|concept):/, '').replace(/#.*$/, '');
      }
      const tgtPageInput = el('input', 'jgraph__input');
      tgtPageInput.type = 'number';
      tgtPageInput.min = '1';
      tgtPageInput.placeholder = 'Target page / lesson (opt)';
      if (selectedNode && (selectedNode.page || selectedNode.lessonId != null)) {
        tgtPageInput.value = String(selectedNode.page || selectedNode.lessonId);
      }
      idRow.appendChild(tgtIdInput);
      idRow.appendChild(tgtPageInput);

      const labelInput = el('input', 'jgraph__input');
      labelInput.placeholder = 'Label (optional)';
      if (selectedNode && selectedNode.label) labelInput.value = selectedNode.label;

      const submitBtn = btn('Add Link', 'jbtn jbtn--primary jbtn--small', () => {});
      submitBtn.type = 'submit';
      const statusMsg = el('div', 'jgraph__form-msg', '');

      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const jId = srcJournalInput.value.trim();
        const pg = Math.max(1, Number(srcPageInput.value) || 1);
        const targetId = tgtIdInput.value.trim();
        if (!jId || !targetId) {
          statusMsg.textContent = 'Source journal ID and target ID are required.';
          return;
        }
        const apiObj = getApi();
        const linkFn =
          (apiObj && typeof apiObj.linkSource === 'function' && apiObj.linkSource.bind(apiObj)) ||
          (apiObj && apiObj.knowledgeGraph && typeof apiObj.knowledgeGraph.linkSource === 'function' && apiObj.knowledgeGraph.linkSource.bind(apiObj.knowledgeGraph));

        submitBtn.disabled = true;
        statusMsg.textContent = 'Linking…';
        try {
          const payload = {
            journalId: jId,
            page: pg,
            targetType: tgtTypeSelect.value,
            targetId,
            targetPage: tgtPageInput.value ? Math.max(1, Number(tgtPageInput.value)) : null,
            label: labelInput.value.trim(),
            relation: relSelect.value
          };
          if (linkFn) {
            await linkFn(payload);
          } else if (apiObj && typeof apiObj.get === 'function' && typeof apiObj.updatePage === 'function') {
            const doc = await apiObj.get(jId);
            const pageObj = doc && Array.isArray(doc.pages) ? doc.pages.find((p) => p.pageNumber === pg) : null;
            const links = Array.isArray(pageObj?.links) ? pageObj.links.slice() : [];
            links.push({
              targetType: payload.targetType,
              targetId: payload.targetId,
              page: payload.targetPage,
              label: payload.label,
              relation: payload.relation
            });
            await apiObj.updatePage(jId, pg, { links });
          } else {
            throw new Error('linkSource API is not available');
          }
          statusMsg.textContent = 'Link added.';
          await refresh();
        } catch (err) {
          statusMsg.textContent = `Error: ${err.message || err}`;
        } finally {
          submitBtn.disabled = false;
        }
      });

      form.appendChild(srcRow);
      form.appendChild(tgtRow);
      form.appendChild(idRow);
      form.appendChild(labelInput);
      form.appendChild(submitBtn);
      form.appendChild(statusMsg);
      sec.appendChild(form);
      return sec;
    }

    async function renderInspector() {
      inspector.innerHTML = '';
      const selected = state.nodes.find((n) => n.id === state.selectedId) || null;

      if (!selected) {
        const overview = el('div', 'jgraph__sec');
        overview.appendChild(el('h4', 'jgraph__sec-title', 'Knowledge Graph'));
        overview.appendChild(
          el(
            'p',
            'jgraph__muted',
            'Click any node to inspect its details, incoming backlinks, and outgoing references. Double-click a node to open its source.'
          )
        );
        inspector.appendChild(overview);

        if (state.visibleNodes.length > 0) {
          const quickSec = el('div', 'jgraph__sec');
          quickSec.appendChild(el('h4', 'jgraph__sec-title', 'Nodes in View'));
          const list = el('div', 'jgraph__ref-list');
          state.visibleNodes.slice(0, 8).forEach((n) => {
            const item = el('button', 'jgraph__ref-item');
            item.type = 'button';
            const top = el('div', 'jgraph__ref-top');
            top.appendChild(el('span', 'jgraph__ref-title', n.label || n.id));
            top.appendChild(el('span', 'jgraph__ref-rel', NODE_TYPES[n.type]?.label || n.type));
            item.appendChild(top);
            item.addEventListener('click', () => {
              void selectNode(n.id);
            });
            list.appendChild(item);
          });
          quickSec.appendChild(list);
          inspector.appendChild(quickSec);
        }

        inspector.appendChild(renderLinkForm(null));
        return;
      }

      const meta = NODE_TYPES[selected.type] || NODE_TYPES.concept;
      const head = el('div', 'jgraph__node-head');
      const badge = el('span', 'jgraph__badge');
      const dot = el('span', 'jgraph__dot');
      dot.style.background = meta.color;
      badge.appendChild(dot);
      badge.appendChild(el('span', null, meta.label));
      head.appendChild(badge);
      head.appendChild(el('h3', 'jgraph__node-title', selected.label || selected.id));

      const loc = formatSourceLoc(selected);
      if (loc) head.appendChild(el('div', 'jgraph__node-id', loc));
      if (selected.relation) {
        head.appendChild(el('div', 'jgraph__muted', `Relation: ${selected.relation}`));
      }

      if (selected.type !== 'concept') {
        const openBtn = btn('Open Source', 'jbtn jbtn--primary jbtn--small', () => {
          const nav = buildNavigationPayload(selected);
          if (nav) onNavigate(nav);
        });
        head.appendChild(openBtn);
      }
      inspector.appendChild(head);

      if (Array.isArray(selected.tags) && selected.tags.length > 0) {
        const tagSec = el('div', 'jgraph__sec');
        tagSec.appendChild(el('h4', 'jgraph__sec-title', 'Tags'));
        const tagsWrap = el('div', 'jgraph__tags');
        selected.tags.forEach((t) => tagsWrap.appendChild(el('span', 'jgraph__tag', `#${t}`)));
        tagSec.appendChild(tagsWrap);
        inspector.appendChild(tagSec);
      }

      if (selected.excerpt) {
        const ex = el('p', 'jgraph__excerpt', selected.excerpt);
        inspector.appendChild(ex);
      }

      const refs = await fetchBacklinksFor(selected);
      if (state.selectedId !== selected.id || state.destroyed) return;

      const inSec = el('div', 'jgraph__sec');
      const inTitle = el('h4', 'jgraph__sec-title', 'Incoming Backlinks');
      inTitle.appendChild(el('span', null, String(refs.incoming.length)));
      inSec.appendChild(inTitle);
      inSec.appendChild(renderRefList(refs.incoming, 'No incoming references yet.'));
      inspector.appendChild(inSec);

      const outSec = el('div', 'jgraph__sec');
      const outTitle = el('h4', 'jgraph__sec-title', 'Outgoing References');
      outTitle.appendChild(el('span', null, String(refs.outgoing.length)));
      outSec.appendChild(outTitle);
      outSec.appendChild(renderRefList(refs.outgoing, 'No outgoing references.'));
      inspector.appendChild(outSec);

      inspector.appendChild(renderLinkForm(selected));
    }

    async function selectNode(nodeId) {
      state.selectedId = nodeId || null;
      draw();
      await renderInspector();
    }

    // ------------------------- Data Loading -------------------------

    async function refresh() {
      const apiObj = getApi();
      const buildFn =
        (apiObj && typeof apiObj.buildGraph === 'function' && apiObj.buildGraph.bind(apiObj)) ||
        (apiObj && typeof apiObj.graphBuild === 'function' && apiObj.graphBuild.bind(apiObj)) ||
        (apiObj && apiObj.knowledgeGraph && typeof apiObj.knowledgeGraph.buildGraph === 'function' && apiObj.knowledgeGraph.buildGraph.bind(apiObj.knowledgeGraph));

      let raw = { nodes: [], edges: [] };
      try {
        if (buildFn) {
          raw = await buildFn({
            includeBooks: state.includeBooks,
            includePapers: state.includePapers,
            includeConcepts: state.includeConcepts
          });
        } else {
          raw = await buildFallbackGraph(apiObj, {
            includeBooks: state.includeBooks,
            includePapers: state.includePapers,
            includeConcepts: state.includeConcepts
          });
        }
      } catch (_) {
        raw = { nodes: [], edges: [] };
      }

      const prevPos = new Map(state.nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
      const rawNodes = Array.isArray(raw?.nodes) ? raw.nodes : [];
      const rawEdges = Array.isArray(raw?.edges) ? raw.edges : [];

      state.nodes = rawNodes.map((n) => {
        const old = prevPos.get(n.id);
        return {
          ...n,
          type: normalizeNodeType(n.type),
          label: n.label || n.title || n.id,
          tags: Array.isArray(n.tags) ? n.tags : [],
          x: old ? old.x : undefined,
          y: old ? old.y : undefined,
          vx: 0,
          vy: 0
        };
      });

      state.edges = rawEdges
        .map((e) => ({
          ...e,
          source: e.source || e.from,
          target: e.target || e.to,
          relation: e.relation || e.type || e.label || 'references'
        }))
        .filter((e) => e.source && e.target);

      seedPositions();
      applyFilter();
      startSimulation(0.85);
      await renderInspector();
    }

    // Resize observer
    const updateSize = () => {
      const rect = stage.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        state.width = rect.width;
        state.height = rect.height;
        draw();
      }
    };

    let ro = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(updateSize);
      ro.observe(stage);
    }

    updateSize();
    void refresh();

    return {
      refresh,
      selectNode,
      focusJournal(journalId) {
        const id = `journal:${journalId}`;
        if (state.nodes.some((n) => n.id === id)) {
          void selectNode(id);
        }
      },
      destroy() {
        state.destroyed = true;
        if (state.rafId != null) cancelAnimationFrame(state.rafId);
        if (ro) ro.disconnect();
        window.removeEventListener('mousemove', onWindowMove);
        window.removeEventListener('mouseup', onWindowUp);
        container.innerHTML = '';
      }
    };
  }

  window.JournalGraphView = { create };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { create };
  }
})();
