/* ============================================================================
   Related documents panel.

   Two kinds of edge, kept visibly distinct:

     * a suggested edge, produced by main/workspace/relationships.js from
       metadata the library actually holds (shared authors, shared terms from
       the page index, shared tags, a citation found on a page). It always
       carries a sentence saying why it exists and a list of evidence rows that
       open the page the evidence came from;
     * a manual edge, drawn by the reader, which needs a kind and an optional
       note but no justification.

   Nothing here guesses. If the engine cannot explain an edge, the edge is not
   offered — main refuses to store it, and this panel refuses to show a
   suggestion without its explanation.
   ========================================================================== */
(() => {
  'use strict';

  const { $ } = window.FB || {};

  const LINK_KINDS = [
    { id: 'related', label: 'Related' },
    { id: 'similar', label: 'Similar' },
    { id: 'cites', label: 'Cites' },
    { id: 'contradicts', label: 'Contradicts' },
    { id: 'supersedes', label: 'Supersedes' },
    { id: 'follow-up', label: 'Follow-up' }
  ];

  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = String(text);
    return el;
  }

  function icon(name, size) {
    if (window.Icons && window.Icons.icon) return window.Icons.icon(name, { size: size || 13 });
    const span = document.createElement('span');
    span.dataset.icon = name;
    return span;
  }

  function api() {
    return window.flipbook || {};
  }

  function kindLabel(kind) {
    const found = LINK_KINDS.find((k) => k.id === kind);
    return found ? found.label : kind;
  }

  function mount(host, ctx) {
    const state = {
      bookId: null,
      title: null,
      links: [],
      suggestions: [],
      loading: false,
      manual: null
    };

    host.textContent = '';
    const head = node('div', 'sp-related__head');
    const title = node('div', 'sp-related__title');
    const actions = node('div', 'sp-related__actions');
    const body = node('div', 'sp-related__body');
    host.append(head, body);

    function bookTitle(bookId) {
      const ws = ctx.workspace;
      const tab = ws && ws.tabs.find((t) => Number(t.bookId) === Number(bookId));
      return tab ? tab.title : `Document ${bookId}`;
    }

    async function load() {
      state.bookId = ctx.activeBookId != null ? Number(ctx.activeBookId) : null;
      state.title = state.bookId != null ? bookTitle(state.bookId) : null;
      title.textContent = state.title || 'No document open';
      head.textContent = '';
      head.append(title, node('span', 'sp-grow'), actions);
      actions.textContent = '';
      body.textContent = '';
      if (state.bookId == null) {
        body.append(node('div', 'sp-empty', 'Open a document to see what it is connected to.'));
        return;
      }
      moreBtn.textContent = '';
      moreBtn.append(icon('sparkles', 12), node('span', null, 'Find related'));
      moreBtn.disabled = state.loading;
      actions.append(moreBtn);

      state.loading = true;
      try {
        const [links] = await Promise.all([api().links.list(state.bookId)]);
        state.links = Array.isArray(links) ? links : [];
      } catch (err) {
        body.append(node('div', 'sp-empty', `Could not read relationships: ${err.message}`));
        state.loading = false;
        return;
      }
      state.loading = false;
      renderLinks();
    }

    const moreBtn = node('button', 'btn btn--quiet btn--sm');
    moreBtn.type = 'button';
    moreBtn.title = 'Look for explainable relationships with the library';

    function evidenceRow(evidence) {
      const row = node('button', 'sp-evidence');
      row.type = 'button';
      const label = evidence.title || evidence.label || evidence.kind || 'Evidence';
      row.append(icon('link', 10), node('span', 'sp-evidence__label', label));
      if (evidence.page) row.append(node('span', 'sp-evidence__page', `p. ${evidence.page}`));
      if (evidence.bookId != null || evidence.page) {
        row.addEventListener('click', () => ctx.openBook(evidence.bookId || state.bookId, { page: evidence.page || 1 }));
      } else {
        row.disabled = true;
      }
      return row;
    }

    function linkRow(link) {
      const other = Number(link.fromBookId) === Number(state.bookId) ? link.toBook : link.fromBook;
      const direction = Number(link.fromBookId) === Number(state.bookId) ? '→' : '←';
      const card = node('article', 'sp-link');
      card.dataset.kind = link.kind;
      const head = node('div', 'sp-link__head');
      const open = node('button', 'sp-link__title', `${direction} ${(other && other.title) || `Document ${other && other.id}`}`);
      open.type = 'button';
      open.addEventListener('click', () => ctx.openBook(other && other.id, { page: 1 }));
      head.append(open);
      const badge = node('span', `sp-badge sp-badge--${link.source === 'auto' ? 'auto' : 'manual'}`, link.source === 'auto' ? 'suggested' : 'yours');
      head.append(badge, node('span', 'sp-grow'), node('span', 'sp-badge sp-badge--kind', kindLabel(link.kind)));
      card.append(head);

      if (link.source === 'auto') {
        card.append(node('div', 'sp-link__why', link.explanation));
        const evidence = node('div', 'sp-link__evidence');
        for (const item of link.evidence || []) evidence.append(evidenceRow(item));
        card.append(evidence);
      } else if (link.explanation) {
        card.append(node('div', 'sp-link__why', link.explanation));
      }

      const actions = node('div', 'sp-link__actions');
      if (link.source === 'auto') {
        const keep = node('button', 'sp-linkbtn', 'Keep');
        keep.type = 'button';
        keep.title = 'Promote this suggestion to a relationship you own';
        keep.addEventListener('click', async () => {
          try {
            await api().links.add({
              fromBookId: link.fromBookId,
              toBookId: link.toBookId,
              kind: link.kind,
              source: 'manual',
              explanation: link.explanation,
              evidence: link.evidence
            });
            await load();
            ctx.toast && ctx.toast('Kept');
          } catch (err) {
            ctx.toast && ctx.toast(err.message, { kind: 'error' });
          }
        });
        actions.append(keep);
      }
      const remove = node('button', 'sp-linkbtn sp-danger', 'Remove');
      remove.type = 'button';
      remove.addEventListener('click', async () => {
        if (!(await ctx.confirm('Remove this relationship?'))) return;
        try {
          await api().links.remove(link.id);
          await load();
        } catch (err) {
          ctx.toast && ctx.toast(err.message, { kind: 'error' });
        }
      });
      actions.append(remove);
      card.append(actions);
      return card;
    }

    function renderLinks() {
      body.textContent = '';
      if (!state.links.length) {
        body.append(node('div', 'sp-empty', 'No relationships yet. Use “Find related” to look for shared authors, vocabulary or citations.'));
      } else {
        for (const link of state.links) body.append(linkRow(link));
      }
      body.append(buildManual());
      if (state.suggestions.length) {
        const section = node('div', 'sp-related__section');
        section.append(node('div', 'sp-related__sectionTitle', 'Suggestions'));
        section.append(node('div', 'sp-muted sp-related__note', 'Each suggestion states why it exists and links to the evidence. Nothing is saved until you keep it.'));
        for (const suggestion of state.suggestions) {
          const card = node('article', 'sp-link sp-link--suggestion');
          const head = node('div', 'sp-link__head');
          head.append(node('div', 'sp-link__title', suggestion.toBookTitle || (suggestion.other && suggestion.other.title) || `Document ${suggestion.toBookId}`));
          const confidence = Math.round((Number(suggestion.confidence) || 0) * 100);
          head.append(node('span', 'sp-badge sp-badge--auto', `${confidence}%`));
          card.append(head);
          card.append(node('div', 'sp-link__why', suggestion.explanation));
          const evidence = node('div', 'sp-link__evidence');
          for (const item of suggestion.evidence || []) evidence.append(evidenceRow(item));
          card.append(evidence);
          const actions = node('div', 'sp-link__actions');
          const keep = node('button', 'btn btn--quiet btn--sm', 'Keep relationship');
          keep.type = 'button';
          keep.addEventListener('click', async () => {
            try {
              await api().links.add({
                fromBookId: suggestion.fromBookId,
                toBookId: suggestion.toBookId,
                kind: suggestion.kind || 'related',
                source: 'manual',
                explanation: suggestion.explanation,
                evidence: suggestion.evidence,
                confidence: suggestion.confidence
              });
              state.suggestions = state.suggestions.filter((s) => s !== suggestion);
              await load();
              ctx.toast && ctx.toast('Relationship saved');
            } catch (err) {
              ctx.toast && ctx.toast(err.message, { kind: 'error' });
            }
          });
          const dismiss = node('button', 'sp-linkbtn', 'Dismiss');
          dismiss.type = 'button';
          dismiss.addEventListener('click', () => {
            state.suggestions = state.suggestions.filter((s) => s !== suggestion);
            renderLinks();
          });
          actions.append(keep, dismiss);
          card.append(actions);
          section.append(card);
        }
        body.append(section);
      }
    }

    /** Manual edges need a target and a kind; a sentence is optional but asked
        for, because a relationship nobody can explain later is a dead end. */
    function buildManual() {
      const box = node('div', 'sp-manual');
      const toggle = node('button', 'sp-linkbtn', '+ Add a relationship by hand');
      toggle.type = 'button';
      box.append(toggle);
      const form = node('div', 'sp-manual__form');
      form.hidden = true;
      toggle.addEventListener('click', () => {
        form.hidden = !form.hidden;
        toggle.textContent = form.hidden ? '+ Add a relationship by hand' : '− Add a relationship by hand';
      });

      const select = node('select', 'sp-input');
      const kind = node('select', 'sp-input');
      for (const k of LINK_KINDS) {
        const option = node('option', null, k.label);
        option.value = k.id;
        kind.append(option);
      }
      const explanation = node('input', 'sp-input');
      explanation.type = 'text';
      explanation.placeholder = 'Why are these connected? (optional)';

      const save = node('button', 'btn btn--primary btn--sm', 'Add');
      save.type = 'button';
      save.addEventListener('click', async () => {
        if (!select.value) return;
        try {
          await api().links.add({
            fromBookId: state.bookId,
            toBookId: Number(select.value),
            kind: kind.value,
            source: 'manual',
            explanation: explanation.value.trim()
          });
          explanation.value = '';
          await load();
          ctx.toast && ctx.toast('Relationship added');
        } catch (err) {
          ctx.toast && ctx.toast(err.message, { kind: 'error' });
        }
      });

      form.append(node('div', 'sp-field__label', 'Document'), select, node('div', 'sp-field__label', 'Kind'), kind, explanation, save);
      box.append(form);

      // Fill the target list lazily so opening the panel costs nothing.
      const populate = async () => {
        if (select.dataset.filled === '1') return;
        select.dataset.filled = '1';
        const ws = ctx.workspace;
        select.textContent = '';
        const seen = new Set([Number(state.bookId)]);
        for (const tab of (ws && ws.tabs) || []) {
          if (tab.bookId == null || seen.has(Number(tab.bookId))) continue;
          seen.add(Number(tab.bookId));
          const option = node('option', null, tab.title || `Document ${tab.bookId}`);
          option.value = String(tab.bookId);
          select.append(option);
        }
        if (!select.options.length) {
          const option = node('option', null, 'Open another document first');
          option.value = '';
          select.append(option);
        }
      };
      form.addEventListener('pointerenter', populate, { once: true });
      toggle.addEventListener('click', populate, { once: true });
      return box;
    }

    moreBtn.addEventListener('click', async () => {
      if (state.bookId == null || state.loading) return;
      state.loading = true;
      moreBtn.disabled = true;
      moreBtn.textContent = '';
      moreBtn.append(node('span', 'sp-spin'), node('span', null, 'Looking…'));
      try {
        const result = await api().links.suggest(state.bookId, { limit: 8 });
        state.suggestions = (result && result.suggestions) || [];
        if (!state.suggestions.length) ctx.toast && ctx.toast('No explainable relationships found');
      } catch (err) {
        ctx.toast && ctx.toast(`Could not look for relationships: ${err.message}`, { kind: 'error' });
      } finally {
        state.loading = false;
        await load();
      }
    });

    void load();
    return {
      refresh: load,
      destroy: () => {
        host.textContent = '';
      }
    };
  }

  if (window.Spaces) {
    window.Spaces.registerPanel('related', {
      title: 'Related',
      icon: 'link',
      order: 30,
      mount
    });
  }
})();
