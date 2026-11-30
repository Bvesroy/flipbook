/* ============================================================================
   Journal AI Panel: non-disruptive contextual AI assistant.

   Provides:
     1. Quick Actions bar (Rewrite, Expand, Summarize, Explain, Correct)
     2. Chapter & Document tools (Chapter Summary, Extract, Convert Notes)
     3. Ask AI Q&A with Scope selector (This Page | This Notebook | All Journals)
        and clickable grounded citation chips
     4. Non-destructive Preview / Diff Card with model badge, source links, and
        explicit "Insert as AI Note", "Insert Below", "Copy", "Dismiss" buttons
     5. Floating selection popover helper `attachSelectionToolbar(textarea, onAction)`
   ========================================================================== */
(() => {
  'use strict';

  const QUICK_ACTIONS = [
    { id: 'rewrite', label: 'Rewrite' },
    { id: 'expand', label: 'Expand' },
    { id: 'summarize', label: 'Summarize' },
    { id: 'explain', label: 'Explain' },
    { id: 'correct', label: 'Correct' }
  ];

  const SCOPES = [
    { id: 'page', label: 'This Page' },
    { id: 'notebook', label: 'This Notebook' },
    { id: 'all', label: 'All Journals' }
  ];

  const STYLES = `
.jai {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px;
  border-radius: 12px;
  background: var(--bg-raised, #1b1d22);
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.08));
  color: var(--fg-primary, #eef0f4);
  font-size: 12.5px;
}
.jai__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.jai__title-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.jai__title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--fg-primary, #eef0f4);
}
.jai__ctx {
  font-size: 11px;
  color: var(--fg-tertiary, #8f96a3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.jai__section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.jai__label {
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--fg-placeholder, #7c8391);
}
.jai__bar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.jai__range {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.jai__num {
  width: 58px;
  height: var(--control-sm, 28px);
  padding: 0 7px;
  border-radius: 6px;
  border: 1px solid var(--border-input, rgba(255, 255, 255, 0.14));
  background: var(--bg-input, rgba(255, 255, 255, 0.04));
  color: var(--fg-primary, #eef0f4);
  font: inherit;
  font-size: 12px;
}
.jai__ask-form {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.jai__ask-row {
  display: flex;
  gap: 6px;
}
.jai__ask-input {
  flex: 1;
  min-width: 0;
}
.jai__scopes {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border-radius: 8px;
  background: var(--bg-input, rgba(255, 255, 255, 0.04));
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.08));
  align-self: flex-start;
}
.jai__scope {
  padding: 4px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--fg-secondary, #b2b8c4);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.jai__scope.is-active {
  background: var(--accent, #4c8dff);
  color: var(--fg-on-accent, #ffffff);
  font-weight: 500;
}
.jai__status {
  font-size: 11.5px;
  color: var(--fg-secondary, #b2b8c4);
  padding: 6px 8px;
  border-radius: 8px;
  background: var(--bg-elevated, #22252b);
}
.jai__status--error {
  color: var(--danger, #f26b6b);
  border: 1px solid var(--danger-subtle, rgba(242, 107, 107, 0.3));
}
.jai__preview {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--bg-elevated, #22252b);
  border: 1px solid var(--border-soft, rgba(255, 255, 255, 0.12));
}
.jai__preview-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.jai__preview-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--fg-primary, #eef0f4);
}
.jai__badges {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.jai__badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 6px;
  border-radius: 999px;
  font-size: 10.5px;
  background: var(--bg-input, rgba(255, 255, 255, 0.06));
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.08));
  color: var(--fg-secondary, #b2b8c4);
}
.jai__badge--fallback {
  color: var(--fg-tertiary, #8f96a3);
}
.jai__diff {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.jai__orig {
  padding: 7px 9px;
  border-radius: 6px;
  background: rgba(242, 107, 107, 0.08);
  border-left: 2px solid var(--danger, #f26b6b);
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--fg-secondary, #b2b8c4);
  white-space: pre-wrap;
  max-height: 110px;
  overflow-y: auto;
}
.jai__output {
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--bg-input, rgba(255, 255, 255, 0.04));
  border-left: 2px solid var(--accent, #4c8dff);
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--fg-primary, #eef0f4);
  white-space: pre-wrap;
  max-height: 240px;
  overflow-y: auto;
}
.jai__chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.jai__chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid var(--border-input, rgba(255, 255, 255, 0.14));
  background: var(--bg-input, rgba(255, 255, 255, 0.04));
  color: var(--fg-primary, #eef0f4);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.jai__chip:hover {
  background: var(--bg-hover, rgba(255, 255, 255, 0.09));
  border-color: var(--accent, #4c8dff);
}
.jai__preview-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-top: 4px;
  border-top: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.08));
}
.jai-popover {
  position: fixed;
  z-index: 520;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 6px;
  border-radius: 10px;
  background: var(--bg-elevated, #22252b);
  border: 1px solid var(--border-soft, rgba(255, 255, 255, 0.14));
  box-shadow: 0 10px 28px -8px rgba(0, 0, 0, 0.65);
}
.jai-popover[hidden] {
  display: none;
}
`;

  function ensureStyles() {
    if (typeof document === 'undefined' || !document.head) return;
    if (document.getElementById('jai-styles')) return;
    const style = document.createElement('style');
    style.id = 'jai-styles';
    style.textContent = STYLES;
    document.head.appendChild(style);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
  }

  function makeIcon(name, size) {
    if (typeof window !== 'undefined' && window.Icons && typeof window.Icons.icon === 'function') {
      return window.Icons.icon(name, { size: size || 13 });
    }
    return null;
  }

  function button(label, className, onClick, iconName) {
    const node = el('button', className || 'jbtn', null);
    node.type = 'button';
    const ic = iconName ? makeIcon(iconName, 13) : null;
    if (ic) {
      const wrap = el('span', 'jbtn__icon');
      wrap.appendChild(ic);
      node.appendChild(wrap);
    }
    if (label) node.appendChild(el('span', 'jbtn__label', label));
    if (typeof onClick === 'function') node.addEventListener('click', onClick);
    return node;
  }

  async function copyText(text) {
    const str = String(text || '');
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(str);
      return true;
    }
    if (typeof document !== 'undefined') {
      const ta = document.createElement('textarea');
      ta.value = str;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        return true;
      } finally {
        ta.remove();
      }
    }
    return false;
  }

  function formatExtractResult(res) {
    if (!res || typeof res !== 'object') return '';
    const parts = [];
    const addSection = (title, items, formatter) => {
      if (!Array.isArray(items) || !items.length) return;
      parts.push(`${title}:`);
      for (const item of items) {
        parts.push(`- ${formatter ? formatter(item) : String(item)}`);
      }
      parts.push('');
    };
    addSection('Concepts', res.concepts, (c) => (typeof c === 'string' ? c : c.term || c.name || JSON.stringify(c)));
    addSection('Definitions', res.definitions, (d) =>
      typeof d === 'string' ? d : `${d.term || d.concept || ''}: ${d.definition || d.meaning || ''}`.trim()
    );
    addSection('Questions', res.questions);
    addSection('Action Items', res.actionItems, (a) => (typeof a === 'string' ? a : a.text || a.title || JSON.stringify(a)));
    if (Array.isArray(res.tags) && res.tags.length) {
      parts.push(`Tags: ${res.tags.map((t) => `#${t}`).join(' ')}`);
    }
    return parts.join('\n').trim();
  }

  function formatChapterResult(res) {
    if (!res || typeof res !== 'object') return '';
    const parts = [];
    if (res.summary) parts.push(res.summary);
    if (Array.isArray(res.keyTakeaways) && res.keyTakeaways.length) {
      parts.push('\nKey Takeaways:');
      for (const item of res.keyTakeaways) {
        parts.push(`- ${typeof item === 'string' ? item : item.text || JSON.stringify(item)}`);
      }
    }
    if (Array.isArray(res.concepts) && res.concepts.length) {
      parts.push(`\nConcepts: ${res.concepts.join(', ')}`);
    }
    return parts.join('\n').trim();
  }

  /**
   * Attach a floating contextual AI action toolbar to a <textarea>.
   * Returns a detach() cleanup function.
   */
  function attachSelectionToolbar(textarea, onAction) {
    if (!textarea || typeof document === 'undefined') return () => {};
    ensureStyles();

    const pop = el('div', 'jai-popover');
    pop.hidden = true;
    pop.setAttribute('role', 'toolbar');
    pop.setAttribute('aria-label', 'Selection AI actions');

    let pointerInPopover = false;
    pop.addEventListener('mousedown', (e) => {
      pointerInPopover = true;
      e.preventDefault();
    });
    pop.addEventListener('mouseup', () => {
      pointerInPopover = false;
    });

    const actions = [...QUICK_ACTIONS, { id: 'ask', label: 'Ask AI' }];
    for (const act of actions) {
      const btn = button(act.label, 'jbtn jbtn--small jbtn--quiet', () => {
        const start = textarea.selectionStart || 0;
        const end = textarea.selectionEnd || 0;
        const selected = textarea.value.slice(start, end).trim();
        pop.hidden = true;
        if (selected && typeof onAction === 'function') {
          onAction(act.id, selected, { start, end, textarea });
        }
      });
      pop.appendChild(btn);
    }

    document.body.appendChild(pop);

    const update = () => {
      const start = textarea.selectionStart || 0;
      const end = textarea.selectionEnd || 0;
      const selected = textarea.value.slice(start, end).trim();
      if (!selected || start === end) {
        pop.hidden = true;
        return;
      }
      const rect = textarea.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        pop.hidden = true;
        return;
      }
      pop.hidden = false;
      const popRect = pop.getBoundingClientRect();
      const top = Math.max(8, rect.top - (popRect.height || 34) - 6);
      const maxLeft = Math.max(8, (window.innerWidth || 1024) - (popRect.width || 320) - 8);
      const left = Math.min(maxLeft, Math.max(8, rect.left + 8));
      pop.style.top = `${Math.round(top)}px`;
      pop.style.left = `${Math.round(left)}px`;
    };

    const onBlur = () => {
      if (pointerInPopover) return;
      setTimeout(() => {
        if (!pointerInPopover) pop.hidden = true;
      }, 120);
    };

    textarea.addEventListener('mouseup', update);
    textarea.addEventListener('keyup', update);
    textarea.addEventListener('select', update);
    textarea.addEventListener('scroll', update);
    textarea.addEventListener('blur', onBlur);

    return () => {
      textarea.removeEventListener('mouseup', update);
      textarea.removeEventListener('keyup', update);
      textarea.removeEventListener('select', update);
      textarea.removeEventListener('scroll', update);
      textarea.removeEventListener('blur', onBlur);
      if (pop.parentNode) pop.parentNode.removeChild(pop);
    };
  }

  function create(opts = {}) {
    ensureStyles();

    const getContext = typeof opts.getContext === 'function' ? opts.getContext : () => ({});
    const getApi = typeof opts.api === 'function' ? opts.api : () => window.flipbook && window.flipbook.journal;
    const onInsertBlock = typeof opts.onInsertBlock === 'function' ? opts.onInsertBlock : () => {};
    const onApplyTags = typeof opts.onApplyTags === 'function' ? opts.onApplyTags : null;
    const onNavigate =
      typeof opts.onOpenJournalPage === 'function'
        ? (journalId, page) => opts.onOpenJournalPage(journalId, page)
        : typeof opts.onNavigate === 'function'
          ? (journalId, page) => opts.onNavigate({ type: 'journal', journalId, page })
          : () => {};

    const state = {
      busy: false,
      scope: 'page',
      showDiff: false,
      preview: null,
      error: null
    };

    const root = el('section', 'jai');
    root.setAttribute('aria-label', 'Journal AI Assistant');

    // Header
    const head = el('div', 'jai__head');
    const titleWrap = el('div', 'jai__title-wrap');
    const titleIcon = makeIcon('sparkles', 14);
    if (titleIcon) titleWrap.appendChild(titleIcon);
    titleWrap.appendChild(el('h3', 'jai__title', 'AI Assistant'));
    const ctxBadge = el('span', 'jai__ctx', '');
    head.append(titleWrap, ctxBadge);
    root.appendChild(head);

    // 1. Quick Actions
    const quickSec = el('div', 'jai__section');
    quickSec.appendChild(el('div', 'jai__label', 'Quick Actions'));
    const quickBar = el('div', 'jai__bar');
    const quickBtns = [];
    for (const act of QUICK_ACTIONS) {
      const b = button(act.label, 'jbtn jbtn--small', () => runTransform(act.id));
      quickBtns.push(b);
      quickBar.appendChild(b);
    }
    quickSec.appendChild(quickBar);
    root.appendChild(quickSec);

    // 2. Chapter & Document Tools
    const toolsSec = el('div', 'jai__section');
    toolsSec.appendChild(el('div', 'jai__label', 'Chapter & Document Tools'));
    const rangeRow = el('div', 'jai__range');
    const startInput = el('input', 'jai__num');
    startInput.type = 'number';
    startInput.min = '1';
    startInput.value = '1';
    startInput.setAttribute('aria-label', 'Start page');
    const endInput = el('input', 'jai__num');
    endInput.type = 'number';
    endInput.min = '1';
    endInput.value = '1';
    endInput.setAttribute('aria-label', 'End page');
    const chapterBtn = button('Chapter Summary', 'jbtn jbtn--small', () => runChapterSummary(), 'doc');
    rangeRow.append(el('span', 'jai__ctx', 'Pages'), startInput, el('span', 'jai__ctx', '–'), endInput, chapterBtn);

    const toolsBar = el('div', 'jai__bar');
    const extractBtn = button('Extract Insights', 'jbtn jbtn--small', () => runExtract(), 'tag');
    const convertBtn = button('Convert to Document', 'jbtn jbtn--small', () => runTransform('convert'), 'note');
    toolsBar.append(extractBtn, convertBtn);
    toolsSec.append(rangeRow, toolsBar);
    root.appendChild(toolsSec);

    // 3. Ask AI Q&A
    const askSec = el('div', 'jai__section');
    askSec.appendChild(el('div', 'jai__label', 'Ask AI'));
    const scopeGroup = el('div', 'jai__scopes');
    scopeGroup.setAttribute('role', 'radiogroup');
    scopeGroup.setAttribute('aria-label', 'Ask AI scope');
    const scopeBtns = {};
    for (const sc of SCOPES) {
      const b = el('button', `jai__scope${sc.id === state.scope ? ' is-active' : ''}`, sc.label);
      b.type = 'button';
      b.addEventListener('click', () => {
        state.scope = sc.id;
        for (const k of Object.keys(scopeBtns)) {
          scopeBtns[k].classList.toggle('is-active', k === state.scope);
        }
      });
      scopeBtns[sc.id] = b;
      scopeGroup.appendChild(b);
    }
    const askForm = el('form', 'jai__ask-form');
    const askRow = el('div', 'jai__ask-row');
    const askInput = el('input', 'jfield__input jai__ask-input');
    askInput.type = 'text';
    askInput.placeholder = 'Ask about your notes…';
    askInput.setAttribute('aria-label', 'Ask AI question');
    const askBtn = button('Ask', 'jbtn jbtn--primary jbtn--small', null, 'sparkles');
    askBtn.type = 'submit';
    askRow.append(askInput, askBtn);
    askForm.append(scopeGroup, askRow);
    askForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = askInput.value.trim();
      if (q) void runAsk(q, state.scope);
    });
    askSec.appendChild(askForm);
    root.appendChild(askSec);

    // Status & Preview containers
    const statusBox = el('div', 'jai__status');
    statusBox.hidden = true;
    root.appendChild(statusBox);

    const previewHost = el('div');
    previewHost.hidden = true;
    root.appendChild(previewHost);

    function readCtx() {
      const ctx = getContext() || {};
      const journal = ctx.journal || null;
      const pageNumber = Number(ctx.pageNumber) || 1;
      const selectedText = typeof ctx.selectedText === 'string' ? ctx.selectedText.trim() : '';
      const pageText = typeof ctx.pageText === 'string' ? ctx.pageText : '';
      return { journal, pageNumber, selectedText, pageText };
    }

    function refresh() {
      const { journal, pageNumber, selectedText } = readCtx();
      if (selectedText) {
        ctxBadge.textContent = `Selection (${selectedText.length} chars)`;
      } else if (journal) {
        ctxBadge.textContent = `${journal.title || 'Untitled'} · p.${pageNumber}`;
      } else {
        ctxBadge.textContent = `Page ${pageNumber}`;
      }
      if (journal && Array.isArray(journal.pages)) {
        const total = Math.max(1, journal.pages.length);
        endInput.max = String(total);
        if (Number(endInput.value) < pageNumber || Number(endInput.value) === 1) {
          endInput.value = String(total);
        }
      }
    }

    function setBusy(busy, message) {
      state.busy = busy;
      for (const b of [...quickBtns, chapterBtn, extractBtn, convertBtn, askBtn]) {
        b.disabled = busy;
      }
      if (busy) {
        statusBox.className = 'jai__status';
        statusBox.textContent = message || 'Thinking…';
        statusBox.hidden = false;
      } else if (!state.error) {
        statusBox.hidden = true;
      }
    }

    function setError(err) {
      const msg = err && err.message ? err.message : String(err || 'AI request failed');
      state.error = msg;
      statusBox.className = 'jai__status jai__status--error';
      statusBox.textContent = msg;
      statusBox.hidden = false;
    }

    function clearError() {
      state.error = null;
      statusBox.hidden = true;
    }

    function renderPreview() {
      previewHost.innerHTML = '';
      const p = state.preview;
      if (!p) {
        previewHost.hidden = true;
        return;
      }
      previewHost.hidden = false;

      const card = el('div', 'jai__preview');
      const pHead = el('div', 'jai__preview-head');
      pHead.appendChild(el('span', 'jai__preview-title', p.title || 'AI Preview'));

      const badges = el('div', 'jai__badges');
      if (p.model) badges.appendChild(el('span', 'jai__badge', p.model));
      if (p.isFallback) badges.appendChild(el('span', 'jai__badge jai__badge--fallback', 'Offline'));
      if (p.originalText) {
        const diffBtn = button(state.showDiff ? 'Hide Diff' : 'Compare', 'jbtn jbtn--small jbtn--quiet', () => {
          state.showDiff = !state.showDiff;
          renderPreview();
        });
        badges.appendChild(diffBtn);
      }
      pHead.appendChild(badges);
      card.appendChild(pHead);

      if (state.showDiff && p.originalText) {
        const diffWrap = el('div', 'jai__diff');
        diffWrap.appendChild(el('div', 'jai__orig', p.originalText));
        diffWrap.appendChild(el('div', 'jai__output', p.resultText));
        card.appendChild(diffWrap);
      } else {
        card.appendChild(el('div', 'jai__output', p.resultText));
      }

      const sources = Array.isArray(p.sources) ? p.sources : [];
      if (sources.length) {
        const chips = el('div', 'jai__chips');
        for (const src of sources) {
          if (!src || !src.journalId) continue;
          const label = `${src.title || 'Journal'} · p.${src.page || 1}`;
          const chip = button(label, 'jai__chip', () => onNavigate(src.journalId, Number(src.page) || 1), 'link');
          if (src.excerpt) chip.title = src.excerpt;
          chips.appendChild(chip);
        }
        if (chips.childElementCount > 0) card.appendChild(chips);
      }

      const actions = el('div', 'jai__preview-actions');
      const primarySource = sources[0]
        ? {
            type: 'journal',
            id: sources[0].journalId,
            page: sources[0].page || 1,
            label: sources[0].title || ''
          }
        : null;

      actions.appendChild(
        button(
          'Insert as AI Note',
          'jbtn jbtn--primary jbtn--small',
          () => onInsertBlock(p.resultText, 'ai_note', primarySource),
          'sparkles'
        )
      );
      actions.appendChild(
        button('Insert Below', 'jbtn jbtn--small', () => onInsertBlock(p.resultText, 'body', primarySource), 'plus')
      );

      if (Array.isArray(p.tags) && p.tags.length && onApplyTags) {
        actions.appendChild(
          button(`Apply ${p.tags.length} Tags`, 'jbtn jbtn--small', () => onApplyTags(p.tags), 'tag')
        );
      }

      const copyBtn = button('Copy', 'jbtn jbtn--small jbtn--quiet', async () => {
        try {
          await copyText(p.resultText);
          const lbl = copyBtn.querySelector('.jbtn__label');
          if (lbl) {
            lbl.textContent = 'Copied';
            setTimeout(() => {
              lbl.textContent = 'Copy';
            }, 1400);
          }
        } catch (_) {
          /* ignore clipboard errors */
        }
      }, 'copy');
      actions.appendChild(copyBtn);

      actions.appendChild(
        button('Dismiss', 'jbtn jbtn--small jbtn--quiet', () => {
          state.preview = null;
          state.showDiff = false;
          renderPreview();
        }, 'xmark')
      );

      card.appendChild(actions);
      previewHost.appendChild(card);
    }

    async function runTransform(action, overrideText) {
      const api = getApi();
      if (!api || typeof api.aiTransform !== 'function') {
        setError('Journal AI service is not available.');
        return null;
      }
      const ctx = readCtx();
      const text = overrideText != null ? String(overrideText) : ctx.selectedText || ctx.pageText;
      if (!text.trim()) {
        setError('Select text or write on the current page first.');
        return null;
      }
      clearError();
      setBusy(true, `Running ${action}…`);
      try {
        const res = await api.aiTransform({
          journalId: ctx.journal ? ctx.journal.id : null,
          page: ctx.pageNumber,
          text,
          selection: overrideText != null ? String(overrideText) : ctx.selectedText || undefined,
          action
        });
        state.showDiff = Boolean(ctx.selectedText || overrideText);
        state.preview = {
          title: action.charAt(0).toUpperCase() + action.slice(1),
          resultText: res && res.resultText ? res.resultText : '',
          originalText: text,
          sources: (res && res.sources) || [],
          model: (res && res.model) || 'ai',
          isFallback: Boolean(res && res.isFallback)
        };
        renderPreview();
        return res;
      } catch (err) {
        setError(err);
        return null;
      } finally {
        setBusy(false);
      }
    }

    async function runChapterSummary() {
      const api = getApi();
      if (!api || typeof api.aiSummarizeChapter !== 'function') {
        setError('Chapter summary is not available.');
        return null;
      }
      const ctx = readCtx();
      if (!ctx.journal || !ctx.journal.id) {
        setError('Open a journal first.');
        return null;
      }
      const startPage = Math.max(1, Number(startInput.value) || 1);
      const endPage = Math.max(startPage, Number(endInput.value) || startPage);
      clearError();
      setBusy(true, `Summarizing pages ${startPage}–${endPage}…`);
      try {
        const res = await api.aiSummarizeChapter({
          journalId: ctx.journal.id,
          startPage,
          endPage,
          title: ctx.journal.title || ''
        });
        state.showDiff = false;
        state.preview = {
          title: `Chapter Summary (p.${startPage}–${endPage})`,
          resultText: formatChapterResult(res) || (res && res.resultText) || '',
          originalText: '',
          sources: (res && res.sources) || [],
          model: (res && res.model) || 'ai',
          isFallback: Boolean(res && res.isFallback)
        };
        renderPreview();
        return res;
      } catch (err) {
        setError(err);
        return null;
      } finally {
        setBusy(false);
      }
    }

    async function runExtract() {
      const api = getApi();
      if (!api || typeof api.aiExtract !== 'function') {
        setError('Extraction is not available.');
        return null;
      }
      const ctx = readCtx();
      const text = ctx.selectedText || ctx.pageText;
      if (!text.trim() && (!ctx.journal || !ctx.journal.id)) {
        setError('Open a journal or write some notes first.');
        return null;
      }
      clearError();
      setBusy(true, 'Extracting concepts & action items…');
      try {
        const res = await api.aiExtract({
          journalId: ctx.journal ? ctx.journal.id : null,
          page: ctx.pageNumber,
          text
        });
        state.showDiff = false;
        state.preview = {
          title: 'Extracted Insights',
          resultText: formatExtractResult(res) || 'No structured items found.',
          originalText: '',
          sources: (res && res.sources) || [],
          tags: (res && res.tags) || [],
          model: (res && res.model) || 'ai',
          isFallback: Boolean(res && res.isFallback)
        };
        renderPreview();
        return res;
      } catch (err) {
        setError(err);
        return null;
      } finally {
        setBusy(false);
      }
    }

    async function runAsk(question, scope) {
      const api = getApi();
      if (!api || typeof api.aiAsk !== 'function') {
        setError('Ask AI is not available.');
        return null;
      }
      const q = String(question || '').trim();
      if (!q) return null;
      const ctx = readCtx();
      const activeScope = scope || state.scope;
      clearError();
      setBusy(true, 'Searching & answering…');
      try {
        const res = await api.aiAsk({
          journalId: ctx.journal ? ctx.journal.id : null,
          page: ctx.pageNumber,
          scope: activeScope,
          question: q
        });
        state.showDiff = false;
        state.preview = {
          title: `Answer (${SCOPES.find((s) => s.id === activeScope)?.label || activeScope})`,
          resultText: (res && (res.answer || res.resultText)) || 'No answer generated.',
          originalText: '',
          sources: (res && (res.citations || res.sources)) || [],
          model: (res && res.model) || 'ai',
          isFallback: Boolean(res && res.isFallback)
        };
        renderPreview();
        return res;
      } catch (err) {
        setError(err);
        return null;
      } finally {
        setBusy(false);
      }
    }

    refresh();
    if (opts.container) {
      opts.container.innerHTML = '';
      opts.container.appendChild(root);
    }

    return {
      el: root,
      refresh,
      runTransform,
      runChapterSummary,
      runExtract,
      runAsk,
      attachSelectionToolbar: (textarea, onAction) =>
        attachSelectionToolbar(
          textarea,
          onAction ||
            ((action, selectedText) => {
              if (action === 'ask') {
                askInput.value = `Explain: "${selectedText.slice(0, 120)}"`;
                askInput.focus();
              } else {
                void runTransform(action, selectedText);
              }
            })
        ),
      destroy: () => {
        if (root.parentNode) root.parentNode.removeChild(root);
      }
    };
  }

  window.JournalAiPanel = {
    create,
    attachSelectionToolbar
  };
})();
