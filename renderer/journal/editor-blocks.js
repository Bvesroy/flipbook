/* ============================================================================
   Journal interactive block editor engine.

   Self-contained IIFE module (`window.JournalEditorBlocks`) providing:
     1. Rich block editing over `page.text[]` and `page.tables[]`
        - 12 block types, 7 font families, size/color/align/rotation
        - Interactive table editor (add/remove row/col, header toggle, inline cells)
        - Slash-command (`/`) quick-insert menu & live markdown shortcuts
     2. Bounded Undo/Redo manager (`createHistory`, 100 steps, typing burst coalescing)
     3. Debounced non-blocking Auto-Save coordinator (`createAutoSaver`)
     4. Draggable / resizable / rotatable block frames in normalized 0..1 coords
        with z-index layering (`bringForward`, `sendBackward`)
     5. Keyboard navigation (`Cmd/Ctrl+Z`, `Cmd/Ctrl+Shift+Z`, arrows, Esc)
   ========================================================================== */
(() => {
  'use strict';

  const MAX_HISTORY_STEPS = 100;
  const DEFAULT_COALESCE_MS = 500;
  const DEFAULT_SAVE_DELAY_MS = 450;

  const HANDWRITING_FONTS = Object.freeze({
    serif: Object.freeze({
      id: 'serif',
      label: 'Serif',
      css: '"Iowan Old Style", "Palatino Linotype", "Book Antiqua", Georgia, serif'
    }),
    sans: Object.freeze({
      id: 'sans',
      label: 'Sans',
      css: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'
    }),
    mono: Object.freeze({
      id: 'mono',
      label: 'Mono',
      css: '"SF Mono", ui-monospace, Menlo, Consolas, monospace'
    }),
    'handwriting-caveat': Object.freeze({
      id: 'handwriting-caveat',
      label: 'Caveat',
      css: '"Caveat", "Bradley Hand", cursive'
    }),
    'handwriting-kalam': Object.freeze({
      id: 'handwriting-kalam',
      label: 'Kalam',
      css: '"Kalam", "Marker Felt", cursive'
    }),
    'handwriting-patrick': Object.freeze({
      id: 'handwriting-patrick',
      label: 'Patrick Hand',
      css: '"Patrick Hand", "Chalkboard SE", cursive'
    }),
    'handwriting-architect': Object.freeze({
      id: 'handwriting-architect',
      label: 'Architect',
      css: '"Architects Daughter", "Noteworthy", cursive'
    })
  });

  const BLOCK_TYPES = Object.freeze({
    title: Object.freeze({ id: 'title', label: 'Title', shortcut: '# ', defaultSize: 28, defaultFont: 'serif', defaultH: 0.09, weight: '600', italic: false }),
    subtitle: Object.freeze({ id: 'subtitle', label: 'Subtitle', shortcut: '### ', defaultSize: 18, defaultFont: 'serif', defaultH: 0.07, weight: '400', italic: true }),
    heading: Object.freeze({ id: 'heading', label: 'Heading', shortcut: '## ', defaultSize: 21, defaultFont: 'serif', defaultH: 0.08, weight: '600', italic: false }),
    body: Object.freeze({ id: 'body', label: 'Body', shortcut: '', defaultSize: 14, defaultFont: 'serif', defaultH: 0.12, weight: '400', italic: false }),
    list: Object.freeze({ id: 'list', label: 'List', shortcut: '- ', defaultSize: 14, defaultFont: 'serif', defaultH: 0.08, weight: '400', italic: false }),
    quote: Object.freeze({ id: 'quote', label: 'Quote', shortcut: '> ', defaultSize: 15, defaultFont: 'serif', defaultH: 0.1, weight: '400', italic: true }),
    callout: Object.freeze({ id: 'callout', label: 'Callout', shortcut: '', defaultSize: 13.5, defaultFont: 'sans', defaultH: 0.11, weight: '400', italic: false }),
    code: Object.freeze({ id: 'code', label: 'Code', shortcut: '``` ', defaultSize: 12.5, defaultFont: 'mono', defaultH: 0.14, weight: '400', italic: false }),
    math: Object.freeze({ id: 'math', label: 'Math', shortcut: '', defaultSize: 15, defaultFont: 'mono', defaultH: 0.09, weight: '400', italic: true }),
    date: Object.freeze({ id: 'date', label: 'Date', shortcut: '', defaultSize: 11.5, defaultFont: 'sans', defaultH: 0.05, weight: '500', italic: false }),
    caption: Object.freeze({ id: 'caption', label: 'Caption', shortcut: '', defaultSize: 11.5, defaultFont: 'sans', defaultH: 0.06, weight: '400', italic: false }),
    handwriting: Object.freeze({ id: 'handwriting', label: 'Handwriting', shortcut: '', defaultSize: 18, defaultFont: 'handwriting-caveat', defaultH: 0.12, weight: '400', italic: false })
  });

  const CALLOUT_TONES = Object.freeze({
    note: Object.freeze({ id: 'note', label: 'Note', accent: '#3b82f6', bg: 'rgba(59, 130, 246, 0.08)', border: 'rgba(59, 130, 246, 0.35)', icon: 'i' }),
    tip: Object.freeze({ id: 'tip', label: 'Tip', accent: '#10b981', bg: 'rgba(16, 185, 129, 0.08)', border: 'rgba(16, 185, 129, 0.35)', icon: '✦' }),
    warn: Object.freeze({ id: 'warn', label: 'Warn', accent: '#f59e0b', bg: 'rgba(245, 158, 11, 0.1)', border: 'rgba(245, 158, 11, 0.4)', icon: '!' }),
    important: Object.freeze({ id: 'important', label: 'Important', accent: '#ef4444', bg: 'rgba(239, 68, 68, 0.08)', border: 'rgba(239, 68, 68, 0.35)', icon: '‼' })
  });

  const LIST_KINDS = Object.freeze(['bullet', 'numbered', 'check']);
  const ALIGNMENTS = Object.freeze(['left', 'center', 'right']);
  const TABLE_STYLES = Object.freeze(['bordered', 'minimal', 'striped']);
  const SAVE_STATUSES = Object.freeze(['saved', 'saving', 'dirty', 'error']);

  // ------------------------------- utilities -------------------------------

  function clone(value) {
    if (value == null || typeof value !== 'object') return value;
    return JSON.parse(JSON.stringify(value));
  }

  function clamp(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function clamp01(value, fallback = 0) {
    return clamp(value, 0, 1, fallback);
  }

  function newId(prefix = 'blk') {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    }
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function normalizeColor(value, fallback = null) {
    if (typeof value !== 'string') return fallback;
    const trimmed = value.trim();
    return /^#[0-9a-f]{6}$/i.test(trimmed) ? trimmed.toLowerCase() : fallback;
  }

  function normalizeTextBlock(raw, index = 0) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const style = BLOCK_TYPES[src.style] ? src.style : 'body';
    const spec = BLOCK_TYPES[style];
    const x = clamp01(src.x, 0.08);
    const y = clamp01(src.y, clamp(0.1 + index * 0.11, 0.05, 0.85, 0.1));
    const w = clamp(src.w != null ? src.w : src.width, 0.08, 1, 0.84);
    const h = clamp(src.h, 0.04, 1, spec.defaultH);
    const fontFamily = HANDWRITING_FONTS[src.fontFamily]
      ? src.fontFamily
      : (HANDWRITING_FONTS[src.font] ? src.font : spec.defaultFont);
    const listKind = style === 'list'
      ? (LIST_KINDS.includes(src.listKind) ? src.listKind : 'bullet')
      : null;

    return {
      id: src.id ? String(src.id).slice(0, 64) : newId('txt'),
      style,
      text: src.text == null ? '' : String(src.text).slice(0, 20000),
      x: Math.min(x, Math.max(0, 1 - w)),
      y: Math.min(y, Math.max(0, 1 - h)),
      w,
      h,
      size: clamp(src.size, 6, 96, spec.defaultSize),
      align: ALIGNMENTS.includes(src.align) ? src.align : 'left',
      color: normalizeColor(src.color, null),
      fontFamily,
      rotation: clamp(src.rotation, -180, 180, 0),
      zIndex: Math.round(clamp(src.zIndex, 0, 1000, 10)),
      calloutTone: CALLOUT_TONES[src.calloutTone] ? src.calloutTone : 'note',
      listKind,
      checked: Boolean(src.checked)
    };
  }

  function normalizeTable(raw, index = 0) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const rawRows = Array.isArray(src.rows) && src.rows.length ? src.rows : [['', '', ''], ['', '', ''], ['', '', '']];
    const colCount = Math.max(1, Math.min(20, rawRows.reduce((max, r) => Math.max(max, Array.isArray(r) ? r.length : 1), 1)));
    const rows = rawRows.slice(0, 50).map((row) => {
      const arr = Array.isArray(row) ? row : [];
      const out = [];
      for (let c = 0; c < colCount; c++) {
        out.push(arr[c] == null ? '' : String(arr[c]).slice(0, 2000));
      }
      return out;
    });
    const w = clamp(src.w, 0.12, 1, 0.84);
    const h = clamp(src.h, 0.08, 1, Math.min(0.6, Math.max(0.14, rows.length * 0.055)));
    const x = clamp01(src.x, 0.08);
    const y = clamp01(src.y, clamp(0.12 + index * 0.14, 0.05, 0.78, 0.12));

    return {
      id: src.id ? String(src.id).slice(0, 64) : newId('tbl'),
      x: Math.min(x, Math.max(0, 1 - w)),
      y: Math.min(y, Math.max(0, 1 - h)),
      w,
      h,
      rows,
      headerRow: src.headerRow !== false,
      rotation: clamp(src.rotation, -180, 180, 0),
      zIndex: Math.round(clamp(src.zIndex, 0, 1000, 10)),
      style: TABLE_STYLES.includes(src.style) ? src.style : 'bordered'
    };
  }

  function normalizePage(page) {
    const base = page && typeof page === 'object' ? clone(page) : {};
    base.text = (Array.isArray(base.text) ? base.text : []).map((b, i) => normalizeTextBlock(b, i));
    base.tables = (Array.isArray(base.tables) ? base.tables : []).map((t, i) => normalizeTable(t, i));
    return base;
  }

  // ------------------------------- history ---------------------------------

  function createHistory(initialPage, options = {}) {
    const maxSteps = clamp(options.maxSteps, 2, 500, MAX_HISTORY_STEPS);
    const coalesceMs = clamp(options.coalesceMs, 50, 5000, DEFAULT_COALESCE_MS);
    let stack = [clone(initialPage || {})];
    let index = 0;
    let lastPushAt = 0;
    let lastCoalesceKey = null;

    function canUndo() {
      return index > 0;
    }

    function canRedo() {
      return index < stack.length - 1;
    }

    function current() {
      return clone(stack[index]);
    }

    function push(snapshot, pushOptions = {}) {
      const next = clone(snapshot);
      const nextJson = JSON.stringify(next);
      if (nextJson === JSON.stringify(stack[index])) {
        return false;
      }

      const now = Date.now();
      const canCoalesce = Boolean(
        pushOptions.coalesce &&
        index > 0 &&
        pushOptions.coalesceKey &&
        pushOptions.coalesceKey === lastCoalesceKey &&
        now - lastPushAt <= coalesceMs
      );

      if (canCoalesce) {
        stack.length = index + 1;
        stack[index] = next;
        lastPushAt = now;
        return true;
      }

      stack.length = index + 1;
      stack.push(next);
      if (stack.length > maxSteps) {
        stack.shift();
      }
      index = stack.length - 1;
      lastPushAt = now;
      lastCoalesceKey = pushOptions.coalesce ? (pushOptions.coalesceKey || '__default__') : null;
      return true;
    }

    function undo() {
      if (!canUndo()) return null;
      index -= 1;
      lastCoalesceKey = null;
      return clone(stack[index]);
    }

    function redo() {
      if (!canRedo()) return null;
      index += 1;
      lastCoalesceKey = null;
      return clone(stack[index]);
    }

    function reset(nextInitial) {
      stack = [clone(nextInitial || {})];
      index = 0;
      lastPushAt = 0;
      lastCoalesceKey = null;
    }

    return {
      push,
      undo,
      redo,
      canUndo,
      canRedo,
      current,
      reset,
      get length() { return stack.length; },
      get index() { return index; }
    };
  }

  // ------------------------------ auto-saver -------------------------------

  function createAutoSaver(saveFn, delayMs = DEFAULT_SAVE_DELAY_MS, options = {}) {
    const delay = clamp(delayMs, 0, 30000, DEFAULT_SAVE_DELAY_MS);
    const onStatusChange = typeof options.onStatusChange === 'function' ? options.onStatusChange : null;

    let status = 'saved';
    let dirty = false;
    let timer = null;
    let pendingPayload = undefined;
    let hasPayload = false;
    let inFlight = null;
    let dirtyDuringFlight = false;
    let lastError = null;

    function setStatus(next, err = null) {
      if (!SAVE_STATUSES.includes(next)) return;
      status = next;
      lastError = err || null;
      if (onStatusChange) {
        try { onStatusChange(status, lastError); } catch (_) { /* listener safety */ }
      }
    }

    function isDirty() {
      return dirty;
    }

    function cancel() {
      if (timer != null) {
        clearTimeout(timer);
        timer = null;
      }
    }

    async function flush() {
      cancel();
      if (inFlight) {
        await inFlight;
        cancel();
        if (!dirty) return { ok: status !== 'error', status, error: lastError };
      }
      if (!dirty) {
        return { ok: true, status };
      }

      const payloadToSave = hasPayload ? clone(pendingPayload) : undefined;
      dirtyDuringFlight = false;
      setStatus('saving');

      const run = (async () => {
        try {
          if (typeof saveFn === 'function') {
            await saveFn(payloadToSave);
          }
          if (dirtyDuringFlight) {
            dirty = true;
            setStatus('dirty');
            scheduleTimer();
          } else {
            dirty = false;
            setStatus('saved');
          }
          return { ok: true, status };
        } catch (err) {
          dirty = true;
          setStatus('error', err);
          return { ok: false, status: 'error', error: err };
        } finally {
          inFlight = null;
        }
      })();

      inFlight = run;
      return run;
    }

    function scheduleTimer() {
      cancel();
      timer = setTimeout(() => {
        timer = null;
        flush();
      }, delay);
    }

    function markDirty(payload) {
      if (arguments.length > 0) {
        pendingPayload = payload;
        hasPayload = true;
      }
      dirty = true;
      if (inFlight) {
        dirtyDuringFlight = true;
      }
      setStatus('dirty');
      scheduleTimer();
    }

    const saver = {
      markDirty,
      schedule: markDirty,
      flush,
      cancel,
      isDirty,
      destroy: cancel,
      get lastError() { return lastError; }
    };

    Object.defineProperty(saver, 'status', {
      enumerable: true,
      get() { return status; }
    });

    return saver;
  }

  // ----------------------- markdown & slash commands -----------------------

  function detectMarkdownShortcut(text) {
    const raw = String(text || '');
    if (raw.startsWith('### ')) return { style: 'subtitle', stripLen: 4 };
    if (raw.startsWith('## ')) return { style: 'heading', stripLen: 3 };
    if (raw.startsWith('# ')) return { style: 'title', stripLen: 2 };
    if (raw.startsWith('> ')) return { style: 'quote', stripLen: 2 };
    if (raw.startsWith('- ') || raw.startsWith('* ')) return { style: 'list', listKind: 'bullet', stripLen: 2 };
    if (raw.startsWith('1. ')) return { style: 'list', listKind: 'numbered', stripLen: 3 };
    if (raw.startsWith('[] ')) return { style: 'list', listKind: 'check', checked: false, stripLen: 3 };
    if (raw.startsWith('[ ] ')) return { style: 'list', listKind: 'check', checked: false, stripLen: 4 };
    if (raw.startsWith('[x] ') || raw.startsWith('[X] ')) return { style: 'list', listKind: 'check', checked: true, stripLen: 4 };
    if (raw === '---') return { style: 'caption', text: '────────────────────────', align: 'center', isDivider: true };
    if (raw.startsWith('``` ')) return { style: 'code', stripLen: 4 };
    if (raw === '```\n') return { style: 'code', stripLen: 4 };
    return null;
  }

  const SLASH_COMMANDS = Object.freeze([
    { id: 'title', label: 'Title', hint: '# Large title (H1)', keywords: ['h1', 'header'], action: 'block', patch: { style: 'title', fontFamily: 'serif', size: 28 } },
    { id: 'heading', label: 'Heading', hint: '## Section heading (H2)', keywords: ['h2', 'header'], action: 'block', patch: { style: 'heading', fontFamily: 'serif', size: 21 } },
    { id: 'subtitle', label: 'Subtitle', hint: '### Secondary heading (H3)', keywords: ['h3', 'subheading'], action: 'block', patch: { style: 'subtitle', fontFamily: 'serif', size: 18 } },
    { id: 'body', label: 'Body Text', hint: 'Standard paragraph', keywords: ['p', 'paragraph', 'text'], action: 'block', patch: { style: 'body', fontFamily: 'serif', size: 14 } },
    { id: 'list-bullet', label: 'Bulleted List', hint: '- Bullet item', keywords: ['ul', 'bullets'], action: 'block', patch: { style: 'list', listKind: 'bullet', size: 14 } },
    { id: 'list-numbered', label: 'Numbered List', hint: '1. Ordered item', keywords: ['ol', 'ordered'], action: 'block', patch: { style: 'list', listKind: 'numbered', size: 14 } },
    { id: 'list-check', label: 'Checklist', hint: '[] Toggleable task', keywords: ['todo', 'task', 'checkbox'], action: 'block', patch: { style: 'list', listKind: 'check', checked: false, size: 14 } },
    { id: 'quote', label: 'Quote', hint: '> Blockquote', keywords: ['blockquote', 'cite'], action: 'block', patch: { style: 'quote', fontFamily: 'serif', size: 15 } },
    { id: 'callout-note', label: 'Callout (Note)', hint: 'Info callout box', keywords: ['info', 'callout'], action: 'block', patch: { style: 'callout', calloutTone: 'note', fontFamily: 'sans', size: 13.5 } },
    { id: 'callout-tip', label: 'Callout (Tip)', hint: 'Helpful tip box', keywords: ['tip', 'callout'], action: 'block', patch: { style: 'callout', calloutTone: 'tip', fontFamily: 'sans', size: 13.5 } },
    { id: 'callout-warn', label: 'Callout (Warning)', hint: 'Caution box', keywords: ['warning', 'callout'], action: 'block', patch: { style: 'callout', calloutTone: 'warn', fontFamily: 'sans', size: 13.5 } },
    { id: 'callout-important', label: 'Callout (Important)', hint: 'Critical callout', keywords: ['alert', 'important', 'callout'], action: 'block', patch: { style: 'callout', calloutTone: 'important', fontFamily: 'sans', size: 13.5 } },
    { id: 'code', label: 'Code Block', hint: '``` Monospace code', keywords: ['pre', 'snippet'], action: 'block', patch: { style: 'code', fontFamily: 'mono', size: 12.5 } },
    { id: 'math', label: 'Math Block', hint: 'Equation / formula', keywords: ['latex', 'equation'], action: 'block', patch: { style: 'math', fontFamily: 'mono', size: 15 } },
    { id: 'handwriting', label: 'Handwriting', hint: 'Cursive script block', keywords: ['cursive', 'script', 'caveat', 'kalam', 'patrick'], action: 'block', patch: { style: 'handwriting', fontFamily: 'handwriting-caveat', size: 18 } },
    { id: 'date', label: 'Date Stamp', hint: 'Formatted date', keywords: ['today', 'time'], action: 'block', patch: { style: 'date', fontFamily: 'sans', size: 11.5 } },
    { id: 'caption', label: 'Caption', hint: 'Small note or label', keywords: ['footnote', 'label'], action: 'block', patch: { style: 'caption', fontFamily: 'sans', size: 11.5 } },
    { id: 'table', label: 'Table (3×3)', hint: 'Editable data grid', keywords: ['grid', 'spreadsheet'], action: 'table', rows: 3, cols: 3 }
  ]);

  function filterSlashCommands(query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return SLASH_COMMANDS.slice();
    return SLASH_COMMANDS.filter((item) =>
      item.id.includes(q) ||
      item.label.toLowerCase().includes(q) ||
      item.hint.toLowerCase().includes(q) ||
      (Array.isArray(item.keywords) && item.keywords.some((kw) => kw.includes(q)))
    );
  }

  // ------------------------------ DOM styles -------------------------------

  function ensureStyles() {
    if (typeof document === 'undefined' || !document.head) return;
    if (document.getElementById('journal-editor-blocks-styles')) return;
    const style = document.createElement('style');
    style.id = 'journal-editor-blocks-styles';
    style.textContent = `
      .jeb-surface {
        position: relative;
        width: 100%;
        height: 100%;
        user-select: none;
        outline: none;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      }
      .jeb-frame {
        position: absolute;
        box-sizing: border-box;
        border: 1px solid transparent;
        border-radius: 6px;
        transition: border-color 120ms ease, box-shadow 120ms ease;
      }
      .jeb-frame:hover {
        border-color: rgba(59, 130, 246, 0.35);
      }
      .jeb-frame--selected {
        border-color: #3b82f6;
        box-shadow: 0 0 0 1px rgba(59, 130, 246, 0.25);
      }
      .jeb-drag-bar {
        position: absolute;
        top: -12px;
        left: 8px;
        height: 12px;
        padding: 0 6px;
        border-radius: 4px 4px 0 0;
        background: #3b82f6;
        color: #fff;
        font-size: 9px;
        line-height: 12px;
        letter-spacing: 0.04em;
        cursor: grab;
        opacity: 0;
        pointer-events: none;
      }
      .jeb-frame--selected .jeb-drag-bar,
      .jeb-frame:hover .jeb-drag-bar {
        opacity: 1;
        pointer-events: auto;
      }
      .jeb-handle {
        position: absolute;
        width: 9px;
        height: 9px;
        background: #fff;
        border: 1.5px solid #3b82f6;
        border-radius: 2px;
        display: none;
        z-index: 4;
      }
      .jeb-frame--selected .jeb-handle { display: block; }
      .jeb-handle--nw { top: -5px; left: -5px; cursor: nwse-resize; }
      .jeb-handle--ne { top: -5px; right: -5px; cursor: nesw-resize; }
      .jeb-handle--sw { bottom: -5px; left: -5px; cursor: nesw-resize; }
      .jeb-handle--se { bottom: -5px; right: -5px; cursor: nwse-resize; }
      .jeb-handle--e { top: 50%; right: -5px; margin-top: -4.5px; cursor: ew-resize; }
      .jeb-handle--w { top: 50%; left: -5px; margin-top: -4.5px; cursor: ew-resize; }
      .jeb-handle--s { bottom: -5px; left: 50%; margin-left: -4.5px; cursor: ns-resize; }
      .jeb-rotate-handle {
        position: absolute;
        top: -24px;
        left: 50%;
        width: 12px;
        height: 12px;
        margin-left: -6px;
        border-radius: 50%;
        background: #fff;
        border: 1.5px solid #3b82f6;
        cursor: grab;
        display: none;
        z-index: 4;
      }
      .jeb-frame--selected .jeb-rotate-handle { display: block; }
      .jeb-block-inner {
        width: 100%;
        height: 100%;
        display: flex;
        align-items: flex-start;
        gap: 6px;
        padding: 4px 6px;
        box-sizing: border-box;
        border-radius: 5px;
      }
      .jeb-block--quote .jeb-block-inner {
        border-left: 3px solid rgba(138, 106, 63, 0.55);
        padding-left: 10px;
      }
      .jeb-block--code .jeb-block-inner {
        background: rgba(15, 23, 42, 0.06);
        border: 1px solid rgba(15, 23, 42, 0.12);
      }
      .jeb-block--math .jeb-block-inner {
        background: rgba(99, 102, 241, 0.05);
        border: 1px dashed rgba(99, 102, 241, 0.35);
      }
      .jeb-list-prefix {
        flex: 0 0 auto;
        padding-top: 2px;
        font-size: 13px;
        line-height: 1.4;
        color: inherit;
        user-select: none;
      }
      .jeb-checkbox {
        margin-top: 4px;
        cursor: pointer;
        accent-color: #3b82f6;
      }
      .jeb-callout-badge {
        flex: 0 0 auto;
        width: 18px;
        height: 18px;
        margin-top: 2px;
        border-radius: 50%;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        color: #fff;
        font-size: 11px;
        font-weight: 700;
      }
      .jeb-textarea {
        flex: 1 1 auto;
        width: 100%;
        height: 100%;
        border: 0;
        outline: none;
        resize: none;
        background: transparent;
        padding: 0;
        margin: 0;
        overflow: hidden;
        line-height: 1.45;
      }
      .jeb-table-wrap {
        width: 100%;
        height: 100%;
        overflow: auto;
        padding: 2px;
        box-sizing: border-box;
      }
      .jeb-table {
        width: 100%;
        height: 100%;
        border-collapse: collapse;
        table-layout: fixed;
        font-size: 12.5px;
      }
      .jeb-table td, .jeb-table th {
        border: 1px solid rgba(35, 32, 28, 0.22);
        padding: 3px 5px;
        vertical-align: top;
      }
      .jeb-table--minimal td, .jeb-table--minimal th {
        border: 0;
        border-bottom: 1px solid rgba(35, 32, 28, 0.16);
      }
      .jeb-table--striped tr:nth-child(even) td {
        background: rgba(35, 32, 28, 0.035);
      }
      .jeb-table th {
        background: rgba(35, 32, 28, 0.07);
        font-weight: 600;
      }
      .jeb-cell-input {
        width: 100%;
        border: 0;
        outline: none;
        background: transparent;
        font: inherit;
        color: inherit;
        padding: 1px 2px;
        box-sizing: border-box;
      }
      .jeb-toolbar {
        position: absolute;
        left: 8px;
        right: 8px;
        top: 8px;
        z-index: 1200;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px;
        padding: 5px 8px;
        border-radius: 8px;
        background: rgba(24, 24, 27, 0.94);
        color: #f4f4f5;
        font-size: 11.5px;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.22);
      }
      .jeb-toolbar select,
      .jeb-toolbar input,
      .jeb-toolbar button {
        font: inherit;
        color: #f4f4f5;
        background: rgba(255, 255, 255, 0.1);
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 5px;
        padding: 3px 6px;
        cursor: pointer;
      }
      .jeb-toolbar button:hover {
        background: rgba(255, 255, 255, 0.2);
      }
      .jeb-toolbar button.is-active {
        background: #3b82f6;
        border-color: #3b82f6;
      }
      .jeb-toolbar input[type="color"] {
        padding: 0 2px;
        width: 24px;
        height: 22px;
      }
      .jeb-toolbar input[type="number"] {
        width: 46px;
        cursor: text;
      }
      .jeb-slash-menu {
        position: absolute;
        z-index: 1300;
        width: 240px;
        max-height: 260px;
        overflow-y: auto;
        background: #18181b;
        color: #f4f4f5;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 8px;
        padding: 4px;
        box-shadow: 0 12px 28px rgba(0, 0, 0, 0.28);
      }
      .jeb-slash-item {
        display: flex;
        justify-content: space-between;
        align-items: center;
        width: 100%;
        border: 0;
        background: transparent;
        color: inherit;
        text-align: left;
        padding: 6px 8px;
        border-radius: 5px;
        cursor: pointer;
        font-size: 12px;
      }
      .jeb-slash-item:hover,
      .jeb-slash-item.is-active {
        background: #3b82f6;
      }
      .jeb-slash-hint {
        font-size: 10.5px;
        opacity: 0.7;
      }
    `;
    document.head.appendChild(style);
  }

  // ------------------------------- session ---------------------------------

  function createSession(options = {}) {
    let page = normalizePage(options.page || {});
    let readOnly = Boolean(options.readOnly);
    const showToolbar = options.showToolbar !== false;
    const onChange = typeof options.onChange === 'function' ? options.onChange : null;

    const history = createHistory(page, {
      maxSteps: options.maxHistory || MAX_HISTORY_STEPS,
      coalesceMs: options.coalesceMs || DEFAULT_COALESCE_MS
    });

    const autoSaver = createAutoSaver(
      options.onSave || null,
      options.saveDelayMs != null ? options.saveDelayMs : DEFAULT_SAVE_DELAY_MS,
      { onStatusChange: options.onSaveStatusChange }
    );

    let selectedId = null;
    let selectedKind = null; // 'text' | 'table'
    let container = null;
    let surfaceEl = null;
    let slashState = null; // { blockId, query, activeIndex }
    let dragState = null;
    let keyListener = null;

    function findBlockIndex(id) {
      return page.text.findIndex((b) => b.id === id);
    }

    function findTableIndex(id) {
      return page.tables.findIndex((t) => t.id === id);
    }

    function findItem(id) {
      const bi = findBlockIndex(id);
      if (bi !== -1) return { kind: 'text', index: bi, item: page.text[bi] };
      const ti = findTableIndex(id);
      if (ti !== -1) return { kind: 'table', index: ti, item: page.tables[ti] };
      return null;
    }

    function commit(historyOpts = {}, renderOpts = {}) {
      history.push(page, historyOpts);
      autoSaver.markDirty(clone(page));
      if (onChange) {
        try { onChange(clone(page)); } catch (_) { /* listener safety */ }
      }
      if (!renderOpts.skipRender && surfaceEl) render();
    }

    function getPage() {
      return clone(page);
    }

    function setPage(nextPage, opts = {}) {
      page = normalizePage(nextPage);
      if (opts.recordHistory !== false) {
        history.push(page);
      } else {
        history.reset(page);
      }
      if (opts.markDirty) {
        autoSaver.markDirty(clone(page));
      }
      if (selectedId && !findItem(selectedId)) {
        selectedId = null;
        selectedKind = null;
      }
      if (surfaceEl) render();
      return getPage();
    }

    function select(id, kind = null) {
      const found = id ? findItem(id) : null;
      if (!found) {
        selectedId = null;
        selectedKind = null;
      } else {
        selectedId = found.item.id;
        selectedKind = kind || found.kind;
      }
      if (surfaceEl) render();
      return getSelection();
    }

    function deselect() {
      selectedId = null;
      selectedKind = null;
      slashState = null;
      if (surfaceEl) render();
    }

    function getSelection() {
      if (!selectedId) return null;
      const found = findItem(selectedId);
      return found ? { id: found.item.id, kind: found.kind, item: clone(found.item) } : null;
    }

    // ----------------------------- block CRUD ------------------------------

    function addBlock(overrides = {}) {
      const maxZ = Math.max(10, ...page.text.map((b) => b.zIndex), ...page.tables.map((t) => t.zIndex));
      const block = normalizeTextBlock({ zIndex: maxZ + 1, ...overrides }, page.text.length);
      page.text.push(block);
      selectedId = block.id;
      selectedKind = 'text';
      commit();
      return clone(block);
    }

    function updateBlock(id, patch = {}, historyOpts = {}) {
      const idx = findBlockIndex(id);
      if (idx === -1) return null;
      const current = page.text[idx];
      const merged = normalizeTextBlock({ ...current, ...patch, id: current.id }, idx);
      page.text[idx] = merged;
      commit(historyOpts, { skipRender: Boolean(historyOpts.skipRender) });
      return clone(merged);
    }

    function deleteBlock(id) {
      const idx = findBlockIndex(id);
      if (idx === -1) return false;
      page.text.splice(idx, 1);
      if (selectedId === id) {
        selectedId = null;
        selectedKind = null;
      }
      commit();
      return true;
    }

    function duplicateBlock(id) {
      const idx = findBlockIndex(id);
      if (idx === -1) return null;
      const src = page.text[idx];
      return addBlock({
        ...clone(src),
        id: newId('txt'),
        x: clamp01(src.x + 0.02, src.x),
        y: clamp01(src.y + 0.03, src.y)
      });
    }

    function toggleCheck(id) {
      const idx = findBlockIndex(id);
      if (idx === -1) return null;
      const blk = page.text[idx];
      if (blk.style !== 'list' || blk.listKind !== 'check') return null;
      return updateBlock(id, { checked: !blk.checked });
    }

    // ----------------------------- table CRUD ------------------------------

    function createEmptyGrid(rows, cols) {
      const rCount = Math.max(1, Math.min(30, Math.round(rows || 3)));
      const cCount = Math.max(1, Math.min(20, Math.round(cols || 3)));
      return Array.from({ length: rCount }, () => Array.from({ length: cCount }, () => ''));
    }

    function addTable(opts = {}) {
      const maxZ = Math.max(10, ...page.text.map((b) => b.zIndex), ...page.tables.map((t) => t.zIndex));
      const rows = Array.isArray(opts.rows)
        ? opts.rows
        : createEmptyGrid(opts.rows || 3, opts.cols || 3);
      const table = normalizeTable({ zIndex: maxZ + 1, ...opts, rows }, page.tables.length);
      page.tables.push(table);
      selectedId = table.id;
      selectedKind = 'table';
      commit();
      return clone(table);
    }

    function updateTable(id, patch = {}, historyOpts = {}) {
      const idx = findTableIndex(id);
      if (idx === -1) return null;
      const current = page.tables[idx];
      const merged = normalizeTable({ ...current, ...patch, id: current.id }, idx);
      page.tables[idx] = merged;
      commit(historyOpts, { skipRender: Boolean(historyOpts.skipRender) });
      return clone(merged);
    }

    function updateTableCell(id, rowIndex, colIndex, value, historyOpts = {}) {
      const idx = findTableIndex(id);
      if (idx === -1) return null;
      const tbl = clone(page.tables[idx]);
      if (!tbl.rows[rowIndex] || colIndex < 0 || colIndex >= tbl.rows[rowIndex].length) return null;
      tbl.rows[rowIndex][colIndex] = value == null ? '' : String(value).slice(0, 2000);
      page.tables[idx] = tbl;
      commit({
        coalesce: true,
        coalesceKey: `cell:${id}:${rowIndex}:${colIndex}`,
        ...historyOpts
      }, { skipRender: Boolean(historyOpts.skipRender) });
      return clone(tbl);
    }

    function addTableRow(id, atIndex = null) {
      const idx = findTableIndex(id);
      if (idx === -1) return null;
      const tbl = clone(page.tables[idx]);
      const cols = tbl.rows[0] ? tbl.rows[0].length : 1;
      const newRow = Array.from({ length: cols }, () => '');
      const insertAt = atIndex == null ? tbl.rows.length : Math.max(0, Math.min(tbl.rows.length, atIndex));
      tbl.rows.splice(insertAt, 0, newRow);
      return updateTable(id, { rows: tbl.rows });
    }

    function removeTableRow(id, rowIndex = null) {
      const idx = findTableIndex(id);
      if (idx === -1) return null;
      const tbl = clone(page.tables[idx]);
      if (tbl.rows.length <= 1) return clone(tbl);
      const target = rowIndex == null ? tbl.rows.length - 1 : Math.max(0, Math.min(tbl.rows.length - 1, rowIndex));
      tbl.rows.splice(target, 1);
      return updateTable(id, { rows: tbl.rows });
    }

    function addTableCol(id, atIndex = null) {
      const idx = findTableIndex(id);
      if (idx === -1) return null;
      const tbl = clone(page.tables[idx]);
      const colCount = tbl.rows[0] ? tbl.rows[0].length : 0;
      if (colCount >= 20) return clone(tbl);
      const insertAt = atIndex == null ? colCount : Math.max(0, Math.min(colCount, atIndex));
      tbl.rows = tbl.rows.map((r) => {
        const copy = r.slice();
        copy.splice(insertAt, 0, '');
        return copy;
      });
      return updateTable(id, { rows: tbl.rows });
    }

    function removeTableCol(id, colIndex = null) {
      const idx = findTableIndex(id);
      if (idx === -1) return null;
      const tbl = clone(page.tables[idx]);
      const colCount = tbl.rows[0] ? tbl.rows[0].length : 1;
      if (colCount <= 1) return clone(tbl);
      const target = colIndex == null ? colCount - 1 : Math.max(0, Math.min(colCount - 1, colIndex));
      tbl.rows = tbl.rows.map((r) => {
        const copy = r.slice();
        copy.splice(target, 1);
        return copy;
      });
      return updateTable(id, { rows: tbl.rows });
    }

    function toggleTableHeader(id) {
      const idx = findTableIndex(id);
      if (idx === -1) return null;
      return updateTable(id, { headerRow: !page.tables[idx].headerRow });
    }

    function deleteTable(id) {
      const idx = findTableIndex(id);
      if (idx === -1) return false;
      page.tables.splice(idx, 1);
      if (selectedId === id) {
        selectedId = null;
        selectedKind = null;
      }
      commit();
      return true;
    }

    // ------------------------ transform & layering -------------------------

    function moveItem(id, x, y, historyOpts = {}) {
      const found = findItem(id);
      if (!found) return null;
      const nextX = Math.min(clamp01(x, found.item.x), Math.max(0, 1 - found.item.w));
      const nextY = Math.min(clamp01(y, found.item.y), Math.max(0, 1 - found.item.h));
      return found.kind === 'text'
        ? updateBlock(id, { x: nextX, y: nextY }, historyOpts)
        : updateTable(id, { x: nextX, y: nextY }, historyOpts);
    }

    function resizeItem(id, w, h, x = null, y = null, historyOpts = {}) {
      const found = findItem(id);
      if (!found) return null;
      const minW = found.kind === 'table' ? 0.12 : 0.08;
      const minH = found.kind === 'table' ? 0.08 : 0.04;
      const nextX = x == null ? found.item.x : clamp01(x, found.item.x);
      const nextY = y == null ? found.item.y : clamp01(y, found.item.y);
      const nextW = clamp(w, minW, 1 - nextX, found.item.w);
      const nextH = clamp(h, minH, 1 - nextY, found.item.h);
      return found.kind === 'text'
        ? updateBlock(id, { x: nextX, y: nextY, w: nextW, h: nextH }, historyOpts)
        : updateTable(id, { x: nextX, y: nextY, w: nextW, h: nextH }, historyOpts);
    }

    function rotateItem(id, rotation, historyOpts = {}) {
      const found = findItem(id);
      if (!found) return null;
      const nextRot = clamp(rotation, -180, 180, 0);
      return found.kind === 'text'
        ? updateBlock(id, { rotation: nextRot }, historyOpts)
        : updateTable(id, { rotation: nextRot }, historyOpts);
    }

    function bringForward(id) {
      const found = findItem(id);
      if (!found) return null;
      const nextZ = Math.min(1000, found.item.zIndex + 1);
      return found.kind === 'text'
        ? updateBlock(id, { zIndex: nextZ })
        : updateTable(id, { zIndex: nextZ });
    }

    function sendBackward(id) {
      const found = findItem(id);
      if (!found) return null;
      const nextZ = Math.max(0, found.item.zIndex - 1);
      return found.kind === 'text'
        ? updateBlock(id, { zIndex: nextZ })
        : updateTable(id, { zIndex: nextZ });
    }

    // --------------------------- undo / redo -------------------------------

    function undo() {
      const prev = history.undo();
      if (!prev) return false;
      page = normalizePage(prev);
      if (selectedId && !findItem(selectedId)) {
        selectedId = null;
        selectedKind = null;
      }
      autoSaver.markDirty(clone(page));
      if (onChange) {
        try { onChange(clone(page)); } catch (_) { /* listener safety */ }
      }
      if (surfaceEl) render();
      return true;
    }

    function redo() {
      const next = history.redo();
      if (!next) return false;
      page = normalizePage(next);
      if (selectedId && !findItem(selectedId)) {
        selectedId = null;
        selectedKind = null;
      }
      autoSaver.markDirty(clone(page));
      if (onChange) {
        try { onChange(clone(page)); } catch (_) { /* listener safety */ }
      }
      if (surfaceEl) render();
      return true;
    }

    // -------------------------- slash & markdown ---------------------------

    function applySlashCommand(blockId, commandId) {
      const cmd = SLASH_COMMANDS.find((c) => c.id === commandId);
      if (!cmd) return false;
      slashState = null;

      if (cmd.action === 'table') {
        const blkIdx = findBlockIndex(blockId);
        const ref = blkIdx !== -1 ? page.text[blkIdx] : null;
        if (ref && (ref.text === '/' || ref.text.startsWith('/'))) {
          page.text.splice(blkIdx, 1);
        }
        addTable({
          rows: cmd.rows || 3,
          cols: cmd.cols || 3,
          x: ref ? ref.x : 0.08,
          y: ref ? ref.y : 0.14
        });
        return true;
      }

      if (cmd.action === 'block') {
        const idx = findBlockIndex(blockId);
        if (idx === -1) return false;
        const current = page.text[idx];
        const cleaned = current.text.startsWith('/') ? '' : current.text;
        updateBlock(blockId, { ...cmd.patch, text: cleaned });
        return true;
      }
      return false;
    }

    function applyMarkdownShortcut(blockId, rawText) {
      const match = detectMarkdownShortcut(rawText);
      if (!match) return false;
      const idx = findBlockIndex(blockId);
      if (idx === -1) return false;

      if (match.isDivider) {
        updateBlock(blockId, {
          style: match.style,
          text: match.text,
          align: match.align
        });
        return true;
      }

      const stripped = rawText.slice(match.stripLen);
      const spec = BLOCK_TYPES[match.style] || BLOCK_TYPES.body;
      const patch = {
        style: match.style,
        text: stripped,
        size: spec.defaultSize,
        fontFamily: spec.defaultFont
      };
      if (match.listKind) patch.listKind = match.listKind;
      if (match.checked != null) patch.checked = match.checked;
      updateBlock(blockId, patch);
      return true;
    }

    // ----------------------------- DOM rendering ---------------------------

    function attachPointerDrag(el, item, kind) {
      el.addEventListener('pointerdown', (e) => {
        if (readOnly) return;
        e.stopPropagation();
        select(item.id, kind);
        const rect = surfaceEl.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        dragState = {
          mode: 'move',
          id: item.id,
          kind,
          startX: e.clientX,
          startY: e.clientY,
          origX: item.x,
          origY: item.y,
          surfW: rect.width,
          surfH: rect.height
        };
        attachGlobalPointerListeners();
      });
    }

    function attachResizeHandle(handleEl, dir, item, kind) {
      handleEl.addEventListener('pointerdown', (e) => {
        if (readOnly) return;
        e.stopPropagation();
        const rect = surfaceEl.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        dragState = {
          mode: 'resize',
          dir,
          id: item.id,
          kind,
          startX: e.clientX,
          startY: e.clientY,
          origX: item.x,
          origY: item.y,
          origW: item.w,
          origH: item.h,
          surfW: rect.width,
          surfH: rect.height
        };
        attachGlobalPointerListeners();
      });
    }

    function attachRotateHandle(rotEl, frameEl, item, kind) {
      rotEl.addEventListener('pointerdown', (e) => {
        if (readOnly) return;
        e.stopPropagation();
        const box = frameEl.getBoundingClientRect();
        dragState = {
          mode: 'rotate',
          id: item.id,
          kind,
          cx: box.left + box.width / 2,
          cy: box.top + box.height / 2
        };
        attachGlobalPointerListeners();
      });
    }

    function onGlobalPointerMove(e) {
      if (!dragState) return;
      const found = findItem(dragState.id);
      if (!found) return;

      if (dragState.mode === 'move') {
        const dx = (e.clientX - dragState.startX) / dragState.surfW;
        const dy = (e.clientY - dragState.startY) / dragState.surfH;
        moveItem(dragState.id, dragState.origX + dx, dragState.origY + dy, {
          coalesce: true,
          coalesceKey: `move:${dragState.id}`,
          skipRender: true
        });
        const frame = surfaceEl.querySelector(`[data-jeb-id="${dragState.id}"]`);
        const updated = findItem(dragState.id);
        if (frame && updated) {
          frame.style.left = `${updated.item.x * 100}%`;
          frame.style.top = `${updated.item.y * 100}%`;
        }
        return;
      }

      if (dragState.mode === 'resize') {
        const dx = (e.clientX - dragState.startX) / dragState.surfW;
        const dy = (e.clientY - dragState.startY) / dragState.surfH;
        let x = dragState.origX;
        let y = dragState.origY;
        let w = dragState.origW;
        let h = dragState.origH;
        const d = dragState.dir;
        if (d.includes('e')) w = dragState.origW + dx;
        if (d.includes('s')) h = dragState.origH + dy;
        if (d.includes('w')) {
          const nextW = Math.max(0.08, dragState.origW - dx);
          x = dragState.origX + (dragState.origW - nextW);
          w = nextW;
        }
        if (d.includes('n')) {
          const nextH = Math.max(0.04, dragState.origH - dy);
          y = dragState.origY + (dragState.origH - nextH);
          h = nextH;
        }
        resizeItem(dragState.id, w, h, x, y, {
          coalesce: true,
          coalesceKey: `resize:${dragState.id}`,
          skipRender: true
        });
        const frame = surfaceEl.querySelector(`[data-jeb-id="${dragState.id}"]`);
        const updated = findItem(dragState.id);
        if (frame && updated) {
          frame.style.left = `${updated.item.x * 100}%`;
          frame.style.top = `${updated.item.y * 100}%`;
          frame.style.width = `${updated.item.w * 100}%`;
          frame.style.height = `${updated.item.h * 100}%`;
        }
        return;
      }

      if (dragState.mode === 'rotate') {
        const rad = Math.atan2(e.clientY - dragState.cy, e.clientX - dragState.cx);
        let deg = Math.round((rad * 180) / Math.PI + 90);
        if (deg > 180) deg -= 360;
        if (e.shiftKey) deg = Math.round(deg / 15) * 15;
        rotateItem(dragState.id, deg, {
          coalesce: true,
          coalesceKey: `rotate:${dragState.id}`,
          skipRender: true
        });
        const frame = surfaceEl.querySelector(`[data-jeb-id="${dragState.id}"]`);
        const updated = findItem(dragState.id);
        if (frame && updated) {
          frame.style.transform = updated.item.rotation ? `rotate(${updated.item.rotation}deg)` : '';
        }
      }
    }

    function onGlobalPointerUp() {
      if (!dragState) return;
      dragState = null;
      detachGlobalPointerListeners();
      if (surfaceEl) render();
    }

    function attachGlobalPointerListeners() {
      if (typeof window === 'undefined') return;
      window.addEventListener('pointermove', onGlobalPointerMove);
      window.addEventListener('pointerup', onGlobalPointerUp, { once: true });
    }

    function detachGlobalPointerListeners() {
      if (typeof window === 'undefined') return;
      window.removeEventListener('pointermove', onGlobalPointerMove);
      window.removeEventListener('pointerup', onGlobalPointerUp);
    }

    function buildToolbar() {
      if (!showToolbar || readOnly || !selectedId) return null;
      const found = findItem(selectedId);
      if (!found) return null;

      const bar = document.createElement('div');
      bar.className = 'jeb-toolbar';
      bar.addEventListener('pointerdown', (e) => e.stopPropagation());

      if (found.kind === 'text') {
        const blk = found.item;

        const typeSel = document.createElement('select');
        typeSel.title = 'Block type';
        Object.values(BLOCK_TYPES).forEach((t) => {
          const opt = document.createElement('option');
          opt.value = t.id;
          opt.textContent = t.label;
          if (t.id === blk.style) opt.selected = true;
          typeSel.appendChild(opt);
        });
        typeSel.addEventListener('change', () => {
          const spec = BLOCK_TYPES[typeSel.value];
          updateBlock(blk.id, {
            style: typeSel.value,
            fontFamily: spec ? spec.defaultFont : blk.fontFamily,
            size: spec ? spec.defaultSize : blk.size
          });
        });
        bar.appendChild(typeSel);

        if (blk.style === 'list') {
          const listSel = document.createElement('select');
          listSel.title = 'List style';
          LIST_KINDS.forEach((k) => {
            const opt = document.createElement('option');
            opt.value = k;
            opt.textContent = k[0].toUpperCase() + k.slice(1);
            if (k === blk.listKind) opt.selected = true;
            listSel.appendChild(opt);
          });
          listSel.addEventListener('change', () => updateBlock(blk.id, { listKind: listSel.value }));
          bar.appendChild(listSel);
        }

        if (blk.style === 'callout') {
          const toneSel = document.createElement('select');
          toneSel.title = 'Callout tone';
          Object.values(CALLOUT_TONES).forEach((tone) => {
            const opt = document.createElement('option');
            opt.value = tone.id;
            opt.textContent = tone.label;
            if (tone.id === blk.calloutTone) opt.selected = true;
            toneSel.appendChild(opt);
          });
          toneSel.addEventListener('change', () => updateBlock(blk.id, { calloutTone: toneSel.value }));
          bar.appendChild(toneSel);
        }

        const fontSel = document.createElement('select');
        fontSel.title = 'Font family';
        Object.values(HANDWRITING_FONTS).forEach((f) => {
          const opt = document.createElement('option');
          opt.value = f.id;
          opt.textContent = f.label;
          if (f.id === blk.fontFamily) opt.selected = true;
          fontSel.appendChild(opt);
        });
        fontSel.addEventListener('change', () => updateBlock(blk.id, { fontFamily: fontSel.value }));
        bar.appendChild(fontSel);

        const sizeInput = document.createElement('input');
        sizeInput.type = 'number';
        sizeInput.min = '6';
        sizeInput.max = '96';
        sizeInput.value = String(Math.round(blk.size));
        sizeInput.title = 'Font size';
        sizeInput.addEventListener('change', () => updateBlock(blk.id, { size: Number(sizeInput.value) }));
        bar.appendChild(sizeInput);

        const colorInput = document.createElement('input');
        colorInput.type = 'color';
        colorInput.value = blk.color || '#23201c';
        colorInput.title = 'Text color';
        colorInput.addEventListener('input', () => updateBlock(blk.id, { color: colorInput.value }, { coalesce: true, coalesceKey: `color:${blk.id}` }));
        bar.appendChild(colorInput);

        ALIGNMENTS.forEach((al) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.textContent = al[0].toUpperCase();
          btn.title = `Align ${al}`;
          if (blk.align === al) btn.classList.add('is-active');
          btn.addEventListener('click', () => updateBlock(blk.id, { align: al }));
          bar.appendChild(btn);
        });

        const rotInput = document.createElement('input');
        rotInput.type = 'number';
        rotInput.min = '-180';
        rotInput.max = '180';
        rotInput.value = String(Math.round(blk.rotation || 0));
        rotInput.title = 'Rotation (deg)';
        rotInput.addEventListener('change', () => rotateItem(blk.id, Number(rotInput.value)));
        bar.appendChild(rotInput);
      } else {
        const tbl = found.item;

        const addR = document.createElement('button');
        addR.type = 'button';
        addR.textContent = '+Row';
        addR.addEventListener('click', () => addTableRow(tbl.id));
        bar.appendChild(addR);

        const remR = document.createElement('button');
        remR.type = 'button';
        remR.textContent = '-Row';
        remR.addEventListener('click', () => removeTableRow(tbl.id));
        bar.appendChild(remR);

        const addC = document.createElement('button');
        addC.type = 'button';
        addC.textContent = '+Col';
        addC.addEventListener('click', () => addTableCol(tbl.id));
        bar.appendChild(addC);

        const remC = document.createElement('button');
        remC.type = 'button';
        remC.textContent = '-Col';
        remC.addEventListener('click', () => removeTableCol(tbl.id));
        bar.appendChild(remC);

        const hdr = document.createElement('button');
        hdr.type = 'button';
        hdr.textContent = 'Header';
        if (tbl.headerRow) hdr.classList.add('is-active');
        hdr.addEventListener('click', () => toggleTableHeader(tbl.id));
        bar.appendChild(hdr);

        const tblStyleSel = document.createElement('select');
        tblStyleSel.title = 'Table style';
        TABLE_STYLES.forEach((st) => {
          const opt = document.createElement('option');
          opt.value = st;
          opt.textContent = st[0].toUpperCase() + st.slice(1);
          if (st === tbl.style) opt.selected = true;
          tblStyleSel.appendChild(opt);
        });
        tblStyleSel.addEventListener('change', () => updateTable(tbl.id, { style: tblStyleSel.value }));
        bar.appendChild(tblStyleSel);

        const tblRotInput = document.createElement('input');
        tblRotInput.type = 'number';
        tblRotInput.min = '-180';
        tblRotInput.max = '180';
        tblRotInput.value = String(Math.round(tbl.rotation || 0));
        tblRotInput.title = 'Rotation (deg)';
        tblRotInput.addEventListener('change', () => rotateItem(tbl.id, Number(tblRotInput.value)));
        bar.appendChild(tblRotInput);
      }

      const fwd = document.createElement('button');
      fwd.type = 'button';
      fwd.textContent = '↑';
      fwd.title = 'Bring forward';
      fwd.addEventListener('click', () => bringForward(found.item.id));
      bar.appendChild(fwd);

      const bwd = document.createElement('button');
      bwd.type = 'button';
      bwd.textContent = '↓';
      bwd.title = 'Send backward';
      bwd.addEventListener('click', () => sendBackward(found.item.id));
      bar.appendChild(bwd);

      const del = document.createElement('button');
      del.type = 'button';
      del.textContent = 'Delete';
      del.addEventListener('click', () => {
        if (found.kind === 'text') deleteBlock(found.item.id);
        else deleteTable(found.item.id);
      });
      bar.appendChild(del);

      return bar;
    }

    function buildSlashMenu() {
      if (!slashState || readOnly) return null;
      const blk = page.text[findBlockIndex(slashState.blockId)];
      if (!blk) return null;
      const items = filterSlashCommands(slashState.query);
      if (!items.length) return null;

      const menu = document.createElement('div');
      menu.className = 'jeb-slash-menu';
      menu.style.left = `${Math.min(0.65, blk.x) * 100}%`;
      menu.style.top = `${Math.min(0.75, blk.y + blk.h) * 100}%`;
      menu.addEventListener('pointerdown', (e) => e.stopPropagation());

      const activeIdx = Math.max(0, Math.min(items.length - 1, slashState.activeIndex || 0));
      items.forEach((cmd, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `jeb-slash-item${idx === activeIdx ? ' is-active' : ''}`;
        const labelSpan = document.createElement('span');
        labelSpan.textContent = cmd.label;
        const hintSpan = document.createElement('span');
        hintSpan.className = 'jeb-slash-hint';
        hintSpan.textContent = cmd.hint;
        btn.appendChild(labelSpan);
        btn.appendChild(hintSpan);
        btn.addEventListener('pointerdown', (e) => e.preventDefault());
        btn.addEventListener('click', () => applySlashCommand(blk.id, cmd.id));
        menu.appendChild(btn);
      });

      return menu;
    }

    function createFrameChrome(frame, item, kind) {
      frame.dataset.jebId = item.id;
      frame.style.left = `${item.x * 100}%`;
      frame.style.top = `${item.y * 100}%`;
      frame.style.width = `${item.w * 100}%`;
      frame.style.height = `${item.h * 100}%`;
      frame.style.zIndex = String(item.zIndex || 10);
      if (item.rotation) {
        frame.style.transform = `rotate(${item.rotation}deg)`;
      }

      if (!readOnly) {
        const dragBar = document.createElement('div');
        dragBar.className = 'jeb-drag-bar';
        dragBar.textContent = kind === 'table' ? 'TABLE' : item.style.toUpperCase();
        attachPointerDrag(dragBar, item, kind);
        frame.appendChild(dragBar);

        const rot = document.createElement('div');
        rot.className = 'jeb-rotate-handle';
        rot.title = 'Rotate (hold Shift for 15° snap)';
        attachRotateHandle(rot, frame, item, kind);
        frame.appendChild(rot);

        ['nw', 'ne', 'sw', 'se', 'e', 'w', 's'].forEach((dir) => {
          const h = document.createElement('div');
          h.className = `jeb-handle jeb-handle--${dir}`;
          attachResizeHandle(h, dir, item, kind);
          frame.appendChild(h);
        });
      }
    }

    function renderTextBlock(blk, idx) {
      const isSelected = selectedId === blk.id;
      const frame = document.createElement('div');
      frame.className = `jeb-frame jeb-block--${blk.style}${isSelected ? ' jeb-frame--selected' : ''}`;
      createFrameChrome(frame, blk, 'text');

      const inner = document.createElement('div');
      inner.className = 'jeb-block-inner';
      const fontSpec = HANDWRITING_FONTS[blk.fontFamily] || HANDWRITING_FONTS.serif;
      const typeSpec = BLOCK_TYPES[blk.style] || BLOCK_TYPES.body;

      inner.style.fontFamily = fontSpec.css;
      inner.style.fontSize = `${blk.size}px`;
      inner.style.fontWeight = typeSpec.weight;
      inner.style.fontStyle = typeSpec.italic ? 'italic' : 'normal';
      inner.style.color = blk.color || '#23201c';

      if (blk.style === 'callout') {
        const tone = CALLOUT_TONES[blk.calloutTone] || CALLOUT_TONES.note;
        inner.style.background = tone.bg;
        inner.style.borderLeft = `3px solid ${tone.accent}`;
        inner.style.borderTop = `1px solid ${tone.border}`;
        inner.style.borderRight = `1px solid ${tone.border}`;
        inner.style.borderBottom = `1px solid ${tone.border}`;

        const badge = document.createElement('span');
        badge.className = 'jeb-callout-badge';
        badge.style.background = tone.accent;
        badge.textContent = tone.icon;
        if (!readOnly) {
          badge.style.cursor = 'pointer';
          badge.title = 'Click to switch callout tone';
          badge.addEventListener('click', (e) => {
            e.stopPropagation();
            const toneKeys = Object.keys(CALLOUT_TONES);
            const nextTone = toneKeys[(toneKeys.indexOf(tone.id) + 1) % toneKeys.length];
            updateBlock(blk.id, { calloutTone: nextTone });
          });
        }
        inner.appendChild(badge);
      }

      if (blk.style === 'list') {
        if (blk.listKind === 'check') {
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.className = 'jeb-checkbox';
          cb.checked = Boolean(blk.checked);
          cb.disabled = readOnly;
          cb.addEventListener('change', (e) => {
            e.stopPropagation();
            toggleCheck(blk.id);
          });
          inner.appendChild(cb);
        } else {
          const prefix = document.createElement('span');
          prefix.className = 'jeb-list-prefix';
          if (blk.listKind === 'numbered') {
            let num = 1;
            for (let i = idx - 1; i >= 0; i--) {
              if (page.text[i].style === 'list' && page.text[i].listKind === 'numbered') num += 1;
              else break;
            }
            prefix.textContent = `${num}.`;
          } else {
            prefix.textContent = '•';
          }
          inner.appendChild(prefix);
        }
      }

      const ta = document.createElement('textarea');
      ta.className = 'jeb-textarea';
      ta.value = blk.text;
      ta.readOnly = readOnly;
      ta.placeholder = readOnly ? '' : 'Type / for commands…';
      ta.style.fontFamily = 'inherit';
      ta.style.fontSize = 'inherit';
      ta.style.fontWeight = 'inherit';
      ta.style.fontStyle = 'inherit';
      ta.style.color = 'inherit';
      ta.style.textAlign = blk.align || 'left';
      if (blk.style === 'list' && blk.listKind === 'check' && blk.checked) {
        ta.style.textDecoration = 'line-through';
        ta.style.opacity = '0.65';
      }

      ta.addEventListener('focus', () => {
        if (selectedId !== blk.id) {
          selectedId = blk.id;
          selectedKind = 'text';
          render();
          const refocus = surfaceEl && surfaceEl.querySelector(`[data-jeb-id="${blk.id}"] textarea`);
          if (refocus) refocus.focus();
        }
      });

      ta.addEventListener('input', () => {
        const val = ta.value;
        if (applyMarkdownShortcut(blk.id, val)) {
          const nextTa = surfaceEl && surfaceEl.querySelector(`[data-jeb-id="${blk.id}"] textarea`);
          if (nextTa) nextTa.focus();
          return;
        }
        if (val.startsWith('/')) {
          slashState = { blockId: blk.id, query: val.slice(1), activeIndex: 0 };
        } else if (slashState && slashState.blockId === blk.id) {
          slashState = null;
        }
        updateBlock(blk.id, { text: val }, {
          coalesce: true,
          coalesceKey: `text:${blk.id}`,
          skipRender: !val.startsWith('/')
        });
      });

      ta.addEventListener('keydown', (e) => {
        if (slashState && slashState.blockId === blk.id) {
          const items = filterSlashCommands(slashState.query);
          if (e.key === 'ArrowDown' && items.length) {
            e.preventDefault();
            slashState.activeIndex = (slashState.activeIndex + 1) % items.length;
            render();
            return;
          }
          if (e.key === 'ArrowUp' && items.length) {
            e.preventDefault();
            slashState.activeIndex = (slashState.activeIndex - 1 + items.length) % items.length;
            render();
            return;
          }
          if (e.key === 'Enter' && items.length) {
            e.preventDefault();
            const chosen = items[Math.max(0, Math.min(items.length - 1, slashState.activeIndex || 0))];
            if (chosen) applySlashCommand(blk.id, chosen.id);
            return;
          }
          if (e.key === 'Escape') {
            e.preventDefault();
            slashState = null;
            render();
            return;
          }
        }
      });

      inner.appendChild(ta);
      frame.appendChild(inner);
      return frame;
    }

    function renderTableBlock(tbl) {
      const isSelected = selectedId === tbl.id;
      const frame = document.createElement('div');
      frame.className = `jeb-frame${isSelected ? ' jeb-frame--selected' : ''}`;
      createFrameChrome(frame, tbl, 'table');

      const wrap = document.createElement('div');
      wrap.className = 'jeb-table-wrap';

      const tableEl = document.createElement('table');
      tableEl.className = `jeb-table jeb-table--${tbl.style || 'bordered'}`;

      tbl.rows.forEach((row, rIdx) => {
        const tr = document.createElement('tr');
        const isHeader = tbl.headerRow && rIdx === 0;
        row.forEach((cellVal, cIdx) => {
          const cell = document.createElement(isHeader ? 'th' : 'td');
          const inp = document.createElement('input');
          inp.type = 'text';
          inp.className = 'jeb-cell-input';
          inp.dataset.row = String(rIdx);
          inp.dataset.col = String(cIdx);
          inp.value = cellVal;
          inp.readOnly = readOnly;
          inp.addEventListener('focus', () => {
            if (selectedId !== tbl.id) {
              selectedId = tbl.id;
              selectedKind = 'table';
              render();
            }
          });
          inp.addEventListener('input', () => {
            updateTableCell(tbl.id, rIdx, cIdx, inp.value, { skipRender: true });
          });
          cell.appendChild(inp);
          tr.appendChild(cell);
        });
        tableEl.appendChild(tr);
      });

      wrap.appendChild(tableEl);
      frame.appendChild(wrap);
      return frame;
    }

    function captureFocusState() {
      if (typeof document === 'undefined' || !surfaceEl || !document.activeElement) return null;
      const active = document.activeElement;
      if (!surfaceEl.contains(active)) return null;
      const frame = active.closest ? active.closest('[data-jeb-id]') : null;
      if (!frame) return null;
      const id = frame.dataset.jebId;
      if (active.classList.contains('jeb-textarea')) {
        return {
          kind: 'text',
          id,
          selStart: active.selectionStart,
          selEnd: active.selectionEnd
        };
      }
      if (active.classList.contains('jeb-cell-input')) {
        return {
          kind: 'cell',
          id,
          row: active.dataset.row,
          col: active.dataset.col,
          selStart: active.selectionStart,
          selEnd: active.selectionEnd
        };
      }
      return null;
    }

    function restoreFocusState(focusInfo) {
      if (!focusInfo || !surfaceEl) return;
      let target = null;
      if (focusInfo.kind === 'text') {
        target = surfaceEl.querySelector(`[data-jeb-id="${focusInfo.id}"] textarea.jeb-textarea`);
      } else if (focusInfo.kind === 'cell') {
        target = surfaceEl.querySelector(
          `[data-jeb-id="${focusInfo.id}"] input.jeb-cell-input[data-row="${focusInfo.row}"][data-col="${focusInfo.col}"]`
        );
      }
      if (!target) return;
      target.focus();
      if (typeof focusInfo.selStart === 'number' && typeof focusInfo.selEnd === 'number' && typeof target.setSelectionRange === 'function') {
        try {
          const len = target.value.length;
          target.setSelectionRange(Math.min(focusInfo.selStart, len), Math.min(focusInfo.selEnd, len));
        } catch (_) { /* ignore non-selectable inputs */ }
      }
    }

    function render() {
      if (!surfaceEl) return;
      const focusInfo = captureFocusState();
      surfaceEl.innerHTML = '';

      page.text.forEach((blk, idx) => {
        surfaceEl.appendChild(renderTextBlock(blk, idx));
      });
      page.tables.forEach((tbl) => {
        surfaceEl.appendChild(renderTableBlock(tbl));
      });

      const bar = buildToolbar();
      if (bar) surfaceEl.appendChild(bar);

      const menu = buildSlashMenu();
      if (menu) surfaceEl.appendChild(menu);

      restoreFocusState(focusInfo);
    }

    function handleKeyDown(e) {
      if (readOnly) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y' && !e.shiftKey) {
        e.preventDefault();
        redo();
        return;
      }
      if (e.key === 'Escape') {
        if (slashState) {
          slashState = null;
          render();
        } else if (selectedId) {
          deselect();
        }
        return;
      }

      const activeTag = typeof document !== 'undefined' && document.activeElement
        ? document.activeElement.tagName
        : '';
      const isEditingInput = activeTag === 'TEXTAREA' || activeTag === 'INPUT' || activeTag === 'SELECT';

      if (!isEditingInput && selectedId) {
        if (e.key === 'Delete' || e.key === 'Backspace') {
          e.preventDefault();
          if (selectedKind === 'table') deleteTable(selectedId);
          else deleteBlock(selectedId);
          return;
        }
        const step = e.shiftKey ? 0.05 : 0.01;
        const found = findItem(selectedId);
        if (found && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
          e.preventDefault();
          let dx = 0;
          let dy = 0;
          if (e.key === 'ArrowLeft') dx = -step;
          if (e.key === 'ArrowRight') dx = step;
          if (e.key === 'ArrowUp') dy = -step;
          if (e.key === 'ArrowDown') dy = step;
          moveItem(selectedId, found.item.x + dx, found.item.y + dy);
        }
      }
    }

    function mount(targetEl) {
      if (!targetEl || typeof document === 'undefined') return null;
      unmount();
      ensureStyles();
      container = targetEl;
      surfaceEl = document.createElement('div');
      surfaceEl.className = 'jeb-surface';
      surfaceEl.tabIndex = 0;
      surfaceEl.addEventListener('pointerdown', (e) => {
        if (e.target === surfaceEl) deselect();
      });
      surfaceEl.addEventListener('dblclick', (e) => {
        if (readOnly || e.target !== surfaceEl) return;
        const rect = surfaceEl.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const x = clamp((e.clientX - rect.left) / rect.width, 0.04, 0.72, 0.08);
        const y = clamp((e.clientY - rect.top) / rect.height, 0.04, 0.86, 0.12);
        const blk = addBlock({ style: 'body', x, y });
        const ta = surfaceEl.querySelector(`[data-jeb-id="${blk.id}"] textarea.jeb-textarea`);
        if (ta) ta.focus();
      });
      keyListener = (e) => handleKeyDown(e);
      surfaceEl.addEventListener('keydown', keyListener);
      container.appendChild(surfaceEl);
      render();
      return surfaceEl;
    }

    function unmount() {
      detachGlobalPointerListeners();
      if (surfaceEl && keyListener) {
        surfaceEl.removeEventListener('keydown', keyListener);
      }
      if (surfaceEl && surfaceEl.parentNode) {
        surfaceEl.parentNode.removeChild(surfaceEl);
      }
      surfaceEl = null;
      container = null;
      keyListener = null;
    }

    function destroy() {
      unmount();
      autoSaver.cancel();
    }

    if (options.container) {
      mount(options.container);
    }

    return {
      // State & selection
      getPage,
      setPage,
      select,
      deselect,
      getSelection,
      setReadOnly(val) {
        readOnly = Boolean(val);
        if (surfaceEl) render();
      },
      // Text blocks
      addBlock,
      updateBlock,
      deleteBlock,
      duplicateBlock,
      toggleCheck,
      // Tables
      addTable,
      updateTable,
      updateTableCell,
      addTableRow,
      removeTableRow,
      addTableCol,
      removeTableCol,
      toggleTableHeader,
      deleteTable,
      // Geometry & z-index
      moveItem,
      resizeItem,
      rotateItem,
      bringForward,
      sendBackward,
      // Slash & markdown helpers
      applySlashCommand,
      applyMarkdownShortcut,
      filterSlashCommands,
      // History & persistence
      undo,
      redo,
      canUndo: () => history.canUndo(),
      canRedo: () => history.canRedo(),
      flush: () => autoSaver.flush(),
      isDirty: () => autoSaver.isDirty(),
      getSaveStatus: () => autoSaver.status,
      // DOM lifecycle
      mount,
      unmount,
      render,
      destroy
    };
  }

  const api = {
    createSession,
    createHistory,
    createAutoSaver,
    HANDWRITING_FONTS,
    BLOCK_TYPES,
    CALLOUT_TONES,
    SLASH_COMMANDS,
    TABLE_STYLES,
    LIST_KINDS,
    ALIGNMENTS,
    detectMarkdownShortcut,
    filterSlashCommands,
    normalizeTextBlock,
    normalizeTable,
    normalizePage
  };

  if (typeof window !== 'undefined') window.JournalEditorBlocks = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
