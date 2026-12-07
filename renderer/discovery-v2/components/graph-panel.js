/* Contextual node inspection panel. Accepts a graph node (contract section 6)
   or a UnifiedDocument; every section is data-driven and empty states are
   explicit instead of fabricated. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FDE = root.FDE || {};
    root.FDE.components = root.FDE.components || {};
    root.FDE.components.createGraphPanel = api.createGraphPanel;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';

  const SR_ONLY = 'position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0';
  let serial = 0;

  const CHIP_SECTIONS = new Set(['topics', 'authors']);
  const SECTIONS = [
    ['topics', 'Related topics'],
    ['authors', 'Authors'],
    ['references', 'References'],
    ['books', 'Related books'],
    ['papers', 'Related papers'],
    ['externalSources', 'External sources'],
    ['collections', 'Collections']
  ];

  function make(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }
  function textOf(item) {
    if (typeof item === 'string') return item;
    if (!item) return '';
    return item.name || item.label || item.title || item.id || '';
  }
  function dedupeItems(list) {
    const seen = new Set();
    const out = [];
    for (const item of list || []) {
      const label = textOf(item);
      if (!label || seen.has(label.toLowerCase())) continue;
      seen.add(label.toLowerCase());
      out.push(item);
    }
    return out;
  }
  function canDownloadDoc(doc) {
    return Boolean(doc && doc.downloadUrl && (doc.openAccess === true || doc.availability === 'open_access'));
  }

  function extractIdentifiers(input, props) {
    const ids = Object.assign({}, props.identifiers || {}, input.identifiers || {});
    const list = [];
    const doi = input.doi || props.doi || ids.doi;
    const arxiv = ids.arxiv || input.arxivId || props.arxivId;
    const pmid = ids.pmid || props.pmid;
    const md5 = ids.md5 || props.md5;
    const isbn = input.isbn || props.isbn || ids.isbn;
    if (doi) list.push({ label: 'DOI', value: String(doi) });
    if (arxiv) list.push({ label: 'arXiv', value: String(arxiv) });
    if (pmid) list.push({ label: 'PMID', value: String(pmid) });
    if (md5) list.push({ label: 'MD5', value: String(md5) });
    if (isbn) list.push({ label: 'ISBN', value: String(isbn) });
    return list;
  }

  function normalize(input) {
    if (!input || typeof input !== 'object') return null;
    const props = input.props || {};
    const isDoc = typeof input.sourceName === 'string' || Array.isArray(input.authors) || typeof input.abstract === 'string';
    const related = Object.assign({}, props.related || {}, input.related || {});
    if (isDoc) {
      (input.entities || []).forEach((entity) => {
        const key = entity && entity.type === 'author' ? 'authors' : 'topics';
        related[key] = (related[key] || []).concat([entity]);
      });
      related.topics = dedupeItems((related.topics || []).concat(input.keywords || [], input.subjects || []));
      related.authors = dedupeItems((related.authors || []).concat(input.authors || []));
      related.references = dedupeItems((related.references || []).concat(input.references || []));
      const extUrl = input.sourceUrl || input.url;
      if (extUrl) related.externalSources = dedupeItems((related.externalSources || []).concat([extUrl]));
    }
    const url = input.url || input.sourceUrl || props.url || props.sourceUrl || null;
    const previewUrl = input.previewUrl || props.previewUrl || null;
    const downloadUrl = input.downloadUrl || props.downloadUrl || null;
    return {
      id: input.id || props.id || null,
      kind: input.kind || (isDoc ? 'document' : 'topic'),
      label: input.label || input.title || 'Untitled node',
      subtitle: input.subtitle || props.subtitle || null,
      source: input.sourceName || input.source || props.sourceName || props.source || null,
      year: input.year != null ? input.year : (props.year != null ? props.year : null),
      citationCount: Number.isFinite(input.citationCount) ? input.citationCount : (Number.isFinite(props.citationCount) ? props.citationCount : null),
      fileFormats: Array.isArray(input.fileFormats) ? input.fileFormats.filter(Boolean) : (Array.isArray(props.fileFormats) ? props.fileFormats.filter(Boolean) : []),
      openAccess: input.openAccess === true || input.availability === 'open_access',
      availability: input.availability || props.availability || null,
      identifiers: extractIdentifiers(input, props),
      url,
      previewUrl,
      downloadUrl,
      description: input.abstract || input.description || input.evidence || props.description || null,
      related,
      concepts: related.concepts || input.concepts || [],
      raw: input
    };
  }

  function closestAttr(target, rootEl, attr) {
    let node = target;
    while (node && node !== rootEl) {
      if (node.getAttribute) {
        const val = node.getAttribute(attr);
        if (val !== null) return { el: node, value: val };
      }
      node = node.parentNode;
    }
    return null;
  }

  function createGraphPanel(opts) {
    const options = opts || {};
    const actions = options.actions || {};
    let node = null;
    let expanded = false;
    let destroyed = false;
    const el = make('aside', 'fde-panel');
    el.setAttribute('aria-label', 'Context inspector');
    const live = make('div', 'fde-panel__live');
    live.setAttribute('role', 'status');
    live.setAttribute('aria-live', 'polite');
    live.setAttribute('aria-atomic', 'true');
    live.setAttribute('style', SR_ONLY);
    el.appendChild(live);
    const body = make('div', 'fde-panel__body');
    el.appendChild(body);

    function emit(name, payload) {
      if (actions && typeof actions.emit === 'function') actions.emit(name, payload);
    }
    function heading(text) { return make('h3', 'fde-panel__section-title', text); }

    function renderChip(parent, item, key) {
      const label = textOf(item);
      if (!label) return;
      const chip = make('button', 'fde-panel__chip', label);
      chip.setAttribute('type', 'button');
      chip.setAttribute('data-fde-target', label);
      chip.setAttribute('data-fde-target-key', key);
      if (item && item.affiliation) chip.setAttribute('title', String(item.affiliation));
      else if (item && item.source) chip.setAttribute('title', String(item.source));
      parent.appendChild(chip);
    }

    function renderRow(parent, item, key) {
      const label = textOf(item);
      if (!label) return;
      const row = make('button', 'fde-panel__row', label);
      row.setAttribute('type', 'button');
      row.setAttribute('data-fde-target', label);
      row.setAttribute('data-fde-target-key', key);
      if (item && item.source) row.setAttribute('title', String(item.source));
      parent.appendChild(row);
    }

    function render() {
      clear(body);
      if (!node) {
        const empty = make('div', 'fde-panel__empty-wrap');
        empty.appendChild(make('p', 'fde-panel__empty', 'Select a result or graph node to inspect its metadata, abstract, identifiers, and connections.'));
        body.appendChild(empty);
        return;
      }
      live.textContent = 'Inspecting ' + node.label + '.';

      const head = make('div', 'fde-panel__head');
      const eyebrow = make('div', 'fde-panel__eyebrow');
      if (node.source) eyebrow.appendChild(make('span', 'fde-panel__source-badge', node.source));
      eyebrow.appendChild(make('span', 'fde-panel__kind', node.kind));
      if (node.year != null) eyebrow.appendChild(make('span', 'fde-panel__year', String(node.year)));
      if (node.openAccess) eyebrow.appendChild(make('span', 'fde-panel__oa', 'Open access'));
      head.appendChild(eyebrow);

      head.appendChild(make('h2', 'fde-panel__title', node.label));
      if (node.subtitle) head.appendChild(make('p', 'fde-panel__subtitle', node.subtitle));

      if (node.identifiers.length || node.citationCount != null || node.fileFormats.length) {
        const idList = make('div', 'fde-panel__identifiers');
        node.identifiers.forEach((entry) => {
          const pill = make('span', 'fde-panel__id-pill', entry.label + ': ' + entry.value);
          pill.setAttribute('title', entry.label + ' ' + entry.value);
          idList.appendChild(pill);
        });
        if (node.citationCount != null) {
          idList.appendChild(make('span', 'fde-panel__id-pill', String(node.citationCount) + ' citations'));
        }
        if (node.fileFormats.length) {
          idList.appendChild(make('span', 'fde-panel__id-pill', node.fileFormats.map((f) => String(f).toUpperCase()).join(' · ')));
        }
        head.appendChild(idList);
      }
      body.appendChild(head);

      if (node.description) {
        const absSection = make('section', 'fde-panel__section fde-panel__section--abstract');
        absSection.appendChild(heading('Abstract'));
        absSection.appendChild(make('p', 'fde-panel__description', node.description));
        body.appendChild(absSection);
      }

      const actionsBar = make('div', 'fde-panel__actions');
      actionsBar.setAttribute('role', 'group');
      actionsBar.setAttribute('aria-label', 'Node actions');
      const targetUrl = node.url || node.previewUrl || ((node.related.externalSources || [])[0] && textOf(node.related.externalSources[0])) || null;
      const dlAvailable = canDownloadDoc(node.raw);

      const actionSpecs = [
        { id: 'openInBrowser', label: 'Open in Web Browser', disabled: !targetUrl, reason: 'No URL reported.', primary: true },
        dlAvailable
          ? { id: 'download', label: 'Download', disabled: false }
          : { id: 'import', label: 'Import', disabled: node.source === 'My Library' || (node.raw && node.raw.source === 'library'), reason: 'Already in library.' },
        { id: 'askAssistant', label: 'Ask Assistant', disabled: false },
        { id: 'exploreConnections', label: 'Explore Graph', disabled: false },
        { id: 'findSimilar', label: 'Find Similar', disabled: false }
      ];

      actionSpecs.forEach((spec) => {
        const button = make('button', 'fde-panel__action' + (spec.primary ? ' fde-panel__action--primary' : ''), spec.label);
        button.setAttribute('type', 'button');
        button.setAttribute('data-fde-panel-action', spec.id);
        if (spec.disabled) {
          button.setAttribute('disabled', 'disabled');
          button.setAttribute('title', spec.reason || 'Unavailable');
          button.setAttribute('aria-label', spec.label + '. Unavailable: ' + (spec.reason || ''));
        }
        actionsBar.appendChild(button);
      });
      body.appendChild(actionsBar);

      SECTIONS.forEach(([key, label]) => {
        const items = node.related[key] || [];
        if (!Array.isArray(items) || !items.length) return;
        const section = make('section', 'fde-panel__section');
        section.appendChild(heading(label));
        if (CHIP_SECTIONS.has(key)) {
          const chipsWrap = make('div', 'fde-panel__chips');
          items.slice(0, 14).forEach((item) => renderChip(chipsWrap, item, key));
          section.appendChild(chipsWrap);
          if (items.length > 14) section.appendChild(make('p', 'fde-panel__more-count', '+' + (items.length - 14) + ' more'));
        } else {
          items.slice(0, 10).forEach((item) => renderRow(section, item, key));
          if (items.length > 10) section.appendChild(make('p', 'fde-panel__more-count', '+' + (items.length - 10) + ' more'));
        }
        body.appendChild(section);
      });

      const concepts = Array.isArray(node.concepts) ? node.concepts.map(textOf).filter(Boolean) : [];
      if (concepts.length || (node.related && Array.isArray(node.related.concepts) && node.related.concepts.length)) {
        const conceptSection = make('section', 'fde-panel__section');
        const conceptsId = 'fde-panel-concepts-' + (++serial);
        const toggle = make('button', 'fde-panel__expand', expanded ? 'Hide related concepts' : 'Expand related concepts');
        toggle.setAttribute('type', 'button');
        toggle.setAttribute('data-fde-panel-action', 'expandConcept');
        toggle.setAttribute('aria-expanded', String(expanded));
        toggle.setAttribute('aria-controls', conceptsId);
        conceptSection.appendChild(toggle);
        if (expanded) {
          const list = make('div', 'fde-panel__concepts');
          list.setAttribute('id', conceptsId);
          (concepts.length ? concepts : node.related.concepts.map(textOf).filter(Boolean)).forEach((text) => {
            const chip = make('button', 'fde-panel__chip', text);
            chip.setAttribute('type', 'button');
            chip.setAttribute('data-fde-target', text);
            chip.setAttribute('data-fde-target-key', 'concepts');
            list.appendChild(chip);
          });
          conceptSection.appendChild(list);
        }
        body.appendChild(conceptSection);
      }
    }

    function onClick(event) {
      const target = event && event.target;
      if (!target) return;

      const actionHit = closestAttr(target, el, 'data-fde-panel-action');
      if (actionHit) {
        const hitEl = actionHit.el;
        if (hitEl.disabled === true || (hitEl.getAttribute && hitEl.getAttribute('disabled') !== null)) return;
        const panelAction = actionHit.value;
        const payload = (node && node.raw) || node;
        if (panelAction === 'expandConcept') {
          expanded = !expanded;
          if (typeof actions.emit === 'function') emit('expandConcept', node);
          else if (typeof actions.expandConcept === 'function') actions.expandConcept(node);
          render();
          return;
        }
        if (panelAction === 'openInBrowser') {
          const targetUrl = (node && (node.url || node.previewUrl || ((node.related.externalSources || [])[0] && textOf(node.related.externalSources[0])))) || null;
          if (typeof actions.openInBrowser === 'function' && targetUrl) actions.openInBrowser(targetUrl);
          else if (typeof actions.readOnline === 'function') actions.readOnline(payload);
          emit('openInBrowser', payload);
          return;
        }
        if (panelAction === 'download') {
          if (typeof actions.enqueueDownload === 'function') actions.enqueueDownload(payload);
          else if (typeof actions.download === 'function') actions.download(payload);
          emit('download', payload);
          return;
        }
        if (panelAction === 'import') {
          if (typeof actions.importDocument === 'function') actions.importDocument(payload);
          emit('import', payload);
          return;
        }
        if (panelAction === 'askAssistant') {
          if (typeof actions.askAssistant === 'function') actions.askAssistant(payload);
          emit('askAssistant', payload);
          return;
        }
        if (panelAction === 'exploreConnections' || panelAction === 'findSimilar') {
          if (typeof actions.emit === 'function') emit(panelAction, payload);
          else if (typeof actions[panelAction] === 'function') actions[panelAction](payload);
          return;
        }
        emit(panelAction, payload);
        return;
      }

      const targetHit = closestAttr(target, el, 'data-fde-target');
      if (targetHit) {
        emit('selectNode', {
          label: targetHit.value,
          key: targetHit.el.getAttribute ? targetHit.el.getAttribute('data-fde-target-key') : null,
          from: node
        });
      }
    }

    el.addEventListener('click', onClick);
    render();

    return {
      el,
      update(next) {
        if (destroyed) return;
        node = normalize(next && (next.node || next.document || next.doc || next));
        render();
      },
      destroy() { destroyed = true; el.removeEventListener('click', onClick); clear(body); }
    };
  }

  return { createGraphPanel, normalize };
});
