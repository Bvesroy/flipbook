/* ============================================================================
   research-lab/lab-compare.js — automatic comparison table renderer.

   Additive Batch 2 renderer panel. Owns no CSS (all classes are `rl-` and live
   in research-lab/lab.css) and no IPC implementation: the ONLY privileged path
   used here is `window.flipbook.lab.openDocument`.

   All dynamic strings are written with `textContent`, never `innerHTML`, so
   retrieved text, evidence ids and locations are escaped by construction.
   The renderer tolerates the envelope `{ ok, data }` as well as a bare object,
   and accepts the comparison shapes listed in docs/architecture/
   RESEARCH_LAB_INTERFACES.md without requiring a parallel main-process module
   to have landed first.
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.LabCompare = api;
})(typeof window !== 'undefined' ? window : null, () => {
  'use strict';

  const FIELDS = [
    { key: 'objectives', label: 'Objectives' },
    { key: 'hypotheses', label: 'Hypotheses' },
    { key: 'methodology', label: 'Methodology' },
    { key: 'setup', label: 'Setup' },
    { key: 'datasets', label: 'Datasets' },
    { key: 'models', label: 'Models' },
    { key: 'results', label: 'Results' },
    { key: 'metrics', label: 'Metrics' },
    { key: 'limitations', label: 'Limitations' },
    { key: 'conclusions', label: 'Conclusions' },
    { key: 'citations', label: 'Citations' }
  ];

  const ALIASES = {
    objectives: ['aims', 'goals', 'purpose', 'researchobjectives'],
    hypotheses: ['hypothesis', 'researchquestions', 'questions'],
    methodology: ['methods', 'methodologies', 'method', 'approach'],
    setup: ['experimentalsetup', 'configuration', 'environment', 'implementation'],
    datasets: ['dataset', 'data', 'corpus', 'dataused'],
    models: ['model', 'architectures', 'baselines'],
    results: ['findings', 'outcomes'],
    metrics: ['evaluationmetrics', 'measures'],
    limitations: ['limits', 'caveats'],
    conclusions: ['conclusion'],
    citations: ['references', 'bibliography']
  };

  const SECTIONS = [
    {
      key: 'agreement',
      label: 'Agreement',
      aliases: ['agreement', 'agreements', 'consensus', 'sharedfindings', 'commonground']
    },
    {
      key: 'disagreement',
      label: 'Disagreement',
      aliases: ['disagreement', 'disagreements', 'differences', 'divergence', 'conflictingfindings']
    },
    {
      key: 'conflicts',
      label: 'Conflicts',
      aliases: ['conflicts', 'conflict']
    },
    {
      key: 'methodological',
      label: 'Methodological differences',
      aliases: [
        'methodologicaldifferences', 'methodologydifferences', 'methoddifferences',
        'methodologicaldifferencesfound'
      ]
    }
  ];

  const MISSING = 'Not found in retrieved text';
  const UNAVAILABLE = 'Not available';
  const NO_ITEMS = 'Not reported in the retrieved text.';

  /* --------------------------------------------------------------------- */
  /* Small pure helpers                                                     */
  /* --------------------------------------------------------------------- */

  function hasDocument() {
    return typeof window !== 'undefined' && typeof window.document !== 'undefined';
  }

  function lab() {
    if (typeof window === 'undefined' || !window.flipbook || !window.flipbook.lab) return null;
    return window.flipbook.lab;
  }

  function unwrap(value) {
    if (value && typeof value === 'object' && value.ok === true && Object.prototype.hasOwnProperty.call(value, 'data')) {
      return value.data && typeof value.data === 'object' ? value.data : {};
    }
    return value && typeof value === 'object' ? value : {};
  }

  function pick(obj, names) {
    if (!obj || typeof obj !== 'object') return undefined;
    for (let i = 0; i < names.length; i++) {
      if (Object.prototype.hasOwnProperty.call(obj, names[i]) && obj[names[i]] != null) return obj[names[i]];
    }
    return undefined;
  }

  function text(value) {
    if (value == null) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    return '';
  }

  function oneLine(value) {
    return text(value).replace(/\s+/g, ' ').trim();
  }

  function normKey(value) {
    return text(value).toLowerCase().replace(/[^a-z0-9]+/g, '');
  }

  function arrayOf(value) {
    if (Array.isArray(value)) return value;
    if (value && typeof value === 'object') return Object.keys(value).map((key) => ({ key, value: value[key] }));
    return [];
  }

  function firstText(obj, names) {
    for (let i = 0; i < names.length; i++) {
      const raw = pick(obj, [names[i]]);
      const value = oneLine(raw);
      if (value) return value;
    }
    return '';
  }

  function make(tag, className, content) {
    const node = window.document.createElement(tag);
    if (className) node.className = className;
    if (content != null) node.textContent = String(content);
    return node;
  }

  // Explicit child removal keeps this compatible with small DOM stubs that do
  // not implement replaceChildren.
  function replaceContent(parent, child) {
    while (parent.firstChild) parent.removeChild(parent.firstChild);
    parent.appendChild(child);
  }

  function button(label, className, ariaLabel, onClick) {
    const node = make('button', className, label);
    node.setAttribute('type', 'button');
    if (ariaLabel) node.setAttribute('aria-label', ariaLabel);
    node.addEventListener('click', onClick);
    return node;
  }

  /* --------------------------------------------------------------------- */
  /* Comparison normalization — deliberately permissive                    */
  /* --------------------------------------------------------------------- */

  function normalizeDocuments(comparison) {
    const raw = pick(comparison, ['documents', 'papers', 'sources', 'columns', 'docs', 'items']);
    const out = [];
    const seen = new Set();
    const list = Array.isArray(raw)
      ? raw
      : (raw && typeof raw === 'object'
        ? Object.keys(raw).map((key) => {
          const entry = raw[key];
          return entry && typeof entry === 'object' && !Array.isArray(entry)
            ? Object.assign({ id: key }, entry)
            : { id: key, title: oneLine(entry) || key };
        })
        : []);

    list.forEach((entry, index) => {
      if (entry == null) return;
      let doc;
      if (typeof entry === 'string' || typeof entry === 'number') {
        doc = { id: oneLine(entry), title: oneLine(entry) };
      } else {
        const nested = entry.document && typeof entry.document === 'object' ? entry.document : {};
        const id = firstText(entry, ['id', 'documentId', 'docId', 'paperId', 'sourceId', 'key']) ||
          firstText(nested, ['id', 'documentId', 'docId', 'paperId', 'sourceId']) ||
          String(index);
        doc = {
          id,
          title: firstText(entry, ['title', 'label', 'name']) || firstText(nested, ['title', 'label', 'name']) || id,
          year: firstText(entry, ['year', 'date', 'published']) || firstText(nested, ['year', 'date']),
          authors: firstText(entry, ['authors', 'author'])
        };
      }
      if (!doc.id || seen.has(doc.id)) return;
      seen.add(doc.id);
      out.push(doc);
    });
    return out;
  }

  function evidenceIds(value) {
    const raw = Array.isArray(value) ? value : (value == null || value === '' ? [] : [value]);
    const ids = [];
    raw.forEach((entry) => {
      if (entry == null) return;
      if (typeof entry === 'string' || typeof entry === 'number') {
        const id = oneLine(entry);
        if (id) ids.push(id);
      } else if (typeof entry === 'object') {
        const id = firstText(entry, ['id', 'evidenceId', 'key']) ||
          (entry.evidence ? evidenceIds(entry.evidence).join(', ') : '');
        if (id) ids.push(id);
      }
    });
    return ids;
  }

  function locationText(value) {
    if (value == null || value === '') return '';
    if (typeof value === 'string' || typeof value === 'number') return oneLine(value);
    if (typeof value !== 'object') return '';
    const parts = [];
    const section = firstText(value, ['chapter', 'section']);
    if (section) parts.push(section);
    const page = pick(value, ['page', 'pageNumber', 'pages']);
    if (page != null && page !== '') parts.push('p. ' + oneLine(page));
    const locator = firstText(value, ['locator', 'label', 'location', 'where']);
    if (locator) parts.push(locator);
    return parts.join(', ');
  }

  function normalizeCell(raw, fallbackDocId, knownDocIds) {
    if (raw == null) return null;
    let source = raw;
    if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') {
      source = { value: raw };
    }
    if (typeof source !== 'object' || Array.isArray(source)) {
      if (Array.isArray(source)) source = { value: source.map((item) => oneLine(item)).join('; ') };
      else return null;
    }

    let documentId = firstText(source, ['documentId', 'docId', 'document_id', 'doc', 'paperId', 'sourceId']);
    if (!documentId) {
      const nested = source.document && typeof source.document === 'object' ? source.document : null;
      if (nested) documentId = firstText(nested, ['id', 'documentId', 'docId', 'paperId', 'sourceId']);
    }
    if (!documentId) {
      const candidate = firstText(source, ['id', 'key']);
      if (candidate && knownDocIds.has(candidate)) documentId = candidate;
    }
    if (!documentId) documentId = fallbackDocId || '';

    const rawLocation = pick(source, ['location', 'loc', 'where', 'pageRef', 'pageReference']) ||
      (pick(source, ['page', 'chapter', 'section']) != null
        ? { page: pick(source, ['page']), chapter: pick(source, ['chapter', 'section']) }
        : null);
    const ids = evidenceIds(
      pick(source, ['evidenceId', 'evidenceIds', 'evidence', 'citationIds', 'citations', 'sourceEvidence'])
    );

    const value = oneLine(
      pick(source, ['value', 'text', 'summary', 'content', 'finding', 'result', 'answer', 'description'])
    );
    const explicitlyMissing = source.missing === true || source.found === false || source.notFound === true;

    return {
      documentId,
      value,
      missing: explicitlyMissing || !value,
      evidence: ids,
      location: locationText(rawLocation),
      locationObject: rawLocation && typeof rawLocation === 'object' ? rawLocation : null
    };
  }

  /**
   * Pull the per-field cell records out of the many shapes a compare payload
   * may take. A field record may be keyed by field, keyed by document, or a
   * list of `{ field, values/cells/entries }` objects.
   */
  function fieldRecord(containers, field) {
    const aliases = [field.key].concat(ALIASES[field.key] || []);
    for (let c = 0; c < containers.length; c++) {
      const container = containers[c];
      if (!container || typeof container !== 'object') continue;
      if (Array.isArray(container)) {
        for (let i = 0; i < container.length; i++) {
          const entry = container[i];
          if (!entry || typeof entry !== 'object') continue;
          const key = normKey(pick(entry, ['field', 'key', 'name', 'id', 'fieldId', 'dimension']));
          if (aliases.indexOf(key) !== -1) return entry;
        }
      } else {
        const keys = Object.keys(container);
        for (let i = 0; i < aliases.length; i++) {
          for (let j = 0; j < keys.length; j++) {
            if (normKey(keys[j]) === aliases[i]) return container[keys[j]];
          }
        }
      }
    }
    return null;
  }

  function buildMatrix(comparison, documents) {
    const knownDocIds = new Set(documents.map((doc) => doc.id));
    const containers = [
      comparison,
      pick(comparison, ['matrix', 'fields', 'table', 'cells', 'data', 'results', 'rows', 'comparison']),
      pick(comparison.analysis || {}, ['matrix', 'fields', 'table', 'cells', 'comparison'])
    ];
    const matrix = {};
    const seenDocIds = new Set();

    FIELDS.forEach((field) => {
      const record = fieldRecord(containers, field);
      const cells = {};
      const recordEntries = [];

      if (Array.isArray(record)) {
        record.forEach((entry) => {
          const key = entry && typeof entry === 'object'
            ? firstText(entry, ['documentId', 'docId', 'paperId', 'sourceId', 'id', 'key'])
            : '';
          recordEntries.push({ key, value: entry });
        });
      } else if (record && typeof record === 'object') {
        const nested = pick(record, ['values', 'cells', 'entries', 'documents', 'byDocument', 'results']);
        if (nested != null) {
          if (Array.isArray(nested)) {
            nested.forEach((entry, index) => recordEntries.push({
              key: entry && typeof entry === 'object'
                ? firstText(entry, ['documentId', 'docId', 'paperId', 'sourceId', 'id', 'key'])
                : '',
              value: entry,
              index
            }));
          } else {
            Object.keys(nested).forEach((key) => recordEntries.push({ key, value: nested[key] }));
          }
        } else {
          Object.keys(record).forEach((key) => {
            const value = record[key];
            if (value && typeof value === 'object' && !Array.isArray(value)) {
              recordEntries.push({ key, value });
            }
          });
        }
      }

      recordEntries.forEach((entry, index) => {
        // Positional arrays with no document keys align with the column order.
        let docId = entry.key && (knownDocIds.has(entry.key) || !documents.length) ? entry.key : '';
        if (!docId && entry.key && knownDocIds.size === 0) docId = entry.key;
        if (!docId && documents.length === 1) docId = documents[0].id;
        if (!docId && typeof entry.index === 'number' && documents[entry.index]) docId = documents[entry.index].id;
        if (!docId && !entry.key && documents[index]) docId = documents[index].id;
        const cell = normalizeCell(entry.value, docId, knownDocIds);
        if (cell && cell.documentId) {
          cells[cell.documentId] = cell;
          seenDocIds.add(cell.documentId);
        }
      });

      matrix[field.key] = cells;
    });

    return { matrix, seenDocIds };
  }

  function sectionItems(comparison, section) {
    const containers = [
      comparison,
      pick(comparison, ['analysis', 'sections', 'findings', 'synthesis', 'summary'])
    ];
    let raw = null;
    for (let i = 0; i < containers.length && raw == null; i++) {
      const container = containers[i];
      if (!container || typeof container !== 'object') continue;
      if (Array.isArray(container)) {
        for (let j = 0; j < container.length; j++) {
          const entry = container[j];
          if (!entry || typeof entry !== 'object') continue;
          const key = normKey(pick(entry, ['kind', 'type', 'field', 'name', 'key', 'title']));
          if (section.aliases.indexOf(key) !== -1) { raw = entry; break; }
        }
      } else {
        const keys = Object.keys(container);
        for (let a = 0; a < section.aliases.length && raw == null; a++) {
          for (let b = 0; b < keys.length; b++) {
            if (normKey(keys[b]) === section.aliases[a]) { raw = container[keys[b]]; break; }
          }
        }
      }
    }

    let list = [];
    if (Array.isArray(raw)) list = raw;
    else if (raw && typeof raw === 'object') {
      const nested = pick(raw, ['items', 'entries', 'findings', 'statements', 'points', 'evidence']);
      list = Array.isArray(nested) ? nested : [raw];
    } else if (typeof raw === 'string' && raw.trim()) list = [raw];

    return list.map((item) => {
      if (item == null) return null;
      if (typeof item === 'string' || typeof item === 'number') return { text: oneLine(item) };
      if (typeof item !== 'object') return null;
      const a = firstText(item, ['a', 'left', 'source', 'first']);
      const b = firstText(item, ['b', 'right', 'target', 'second']);
      const reason = firstText(item, ['text', 'statement', 'description', 'reason', 'claim', 'summary', 'finding', 'detail']);
      const title = firstText(item, ['title', 'theme', 'topic', 'label']);
      let line = title;
      if (a || b) line = (line ? line + ': ' : '') + [a, b].filter(Boolean).join(' vs ');
      if (reason) line = (line ? line + ' — ' : '') + reason;
      if (!line) return null;
      const rawLocation = pick(item, ['location', 'loc', 'where']) ||
        (pick(item, ['page', 'chapter']) != null
          ? { page: pick(item, ['page']), chapter: pick(item, ['chapter']) }
          : null);
      return {
        text: line,
        evidence: evidenceIds(pick(item, ['evidence', 'evidenceIds', 'evidenceId', 'citations'])),
        location: locationText(rawLocation),
        locationObject: rawLocation && typeof rawLocation === 'object' ? rawLocation : null,
        documentId: firstText(item, ['documentId', 'docId', 'sourceId', 'paperId'])
      };
    }).filter(Boolean);
  }

  /* --------------------------------------------------------------------- */
  /* Rendering                                                              */
  /* --------------------------------------------------------------------- */

  function setStatus(node, message) {
    if (node) node.textContent = message;
  }

  function reportResult(result, statusNode, successMessage) {
    if (!result) return;
    if (result.ok === false) {
      setStatus(statusNode, 'Could not open source' + (result.message ? ': ' + oneLine(result.message) : '.'));
    } else {
      setStatus(statusNode, successMessage);
    }
  }

  function openSource(documentId, locationObject, statusNode) {
    const apiLab = lab();
    if (!apiLab || typeof apiLab.openDocument !== 'function') {
      setStatus(statusNode, 'Source navigation is unavailable in this context.');
      return;
    }
    const payload = locationObject && typeof locationObject === 'object'
      ? Object.assign({}, locationObject)
      : (locationObject ? { locator: oneLine(locationObject) } : {});
    try {
      const result = apiLab.openDocument(documentId || (payload.documentId || ''), payload);
      if (result && typeof result.then === 'function') {
        result.then(
          (value) => reportResult(value, statusNode, 'Opened source page.'),
          (error) => setStatus(statusNode, 'Could not open source' + (error && error.message ? ': ' + oneLine(error.message) : '.'))
        );
      } else {
        reportResult(result, statusNode, 'Opened source page.');
      }
    } catch (error) {
      setStatus(statusNode, 'Could not open source' + (error && error.message ? ': ' + oneLine(error.message) : '.'));
    }
  }

  function docTitle(documents, id) {
    for (let i = 0; i < documents.length; i++) {
      if (documents[i].id === id) return documents[i].title;
    }
    return id || 'source';
  }

  function renderCell(cell, doc, statusNode) {
    const td = make('td', 'rl-compare-cell' + (cell && cell.missing ? ' rl-compare-cell--missing' : ''));
    if (!cell) cell = { documentId: doc.id, value: '', missing: true, evidence: [], location: '' };

    const value = make('div', 'rl-compare-value', cell.missing || !cell.value ? MISSING : cell.value);
    td.appendChild(value);

    const provenance = make('div', 'rl-compare-provenance');
    const evidence = make('span', 'rl-compare-evidence',
      'Evidence: ' + (cell.evidence && cell.evidence.length ? cell.evidence.join(', ') : UNAVAILABLE));
    const location = make('span', 'rl-compare-location',
      'Location: ' + (cell.location ? cell.location : UNAVAILABLE));
    provenance.appendChild(evidence);
    provenance.appendChild(location);
    td.appendChild(provenance);

    const label = docTitle([doc], doc.id);
    const open = button('Open source page', 'rl-compare-open',
      'Open source page for ' + label + (cell.location ? ', ' + cell.location : ''),
      () => openSource(doc.id, cell.locationObject || cell.location, statusNode));
    if (cell.missing && !cell.location) {
      open.disabled = true;
      open.setAttribute('aria-label', 'Open source page unavailable for ' + label + ': no location in retrieved text');
    }
    td.appendChild(open);
    return td;
  }

  function renderSection(items, section, documents, statusNode) {
    const wrapper = make('section', 'rl-compare-section');
    const headingId = 'rl-compare-heading-' + section.key;
    const heading = make('h3', 'rl-compare-section-title', section.label);
    heading.setAttribute('id', headingId);
    wrapper.setAttribute('aria-labelledby', headingId);
    wrapper.appendChild(heading);

    if (!items.length) {
      wrapper.appendChild(make('p', 'rl-compare-empty', NO_ITEMS));
      return wrapper;
    }

    const list = make('ul', 'rl-compare-list');
    items.forEach((item) => {
      const li = make('li', 'rl-compare-list-item');
      li.appendChild(make('span', 'rl-compare-item-text', item.text));
      if (item.evidence.length) {
        li.appendChild(make('span', 'rl-compare-item-evidence', 'Evidence: ' + item.evidence.join(', ')));
      }
      if (item.location) {
        li.appendChild(make('span', 'rl-compare-item-location', 'Location: ' + item.location));
      }
      const docId = item.documentId || '';
      const open = button('Open source', 'rl-compare-open rl-compare-open--inline',
        'Open source page for ' + docTitle(documents, docId) + (item.location ? ', ' + item.location : ''),
        () => openSource(docId, item.locationObject || item.location, statusNode));
      if (!docId) {
        open.disabled = true;
        open.setAttribute('aria-label', 'Open source page unavailable: no source document in retrieved text');
      }
      li.appendChild(open);
      list.appendChild(li);
    });
    wrapper.appendChild(list);
    return wrapper;
  }

  let hostElement = null;
  let lastComparison = null;

  function mount(host) {
    if (!hasDocument()) return api;
    if (typeof host === 'string') hostElement = window.document.querySelector(host);
    else hostElement = host && typeof host.appendChild === 'function' ? host : null;
    if (lastComparison && hostElement) render(lastComparison);
    return api;
  }

  function render(comparison) {
    lastComparison = comparison;
    if (!hostElement || !hasDocument()) return api;

    const data = unwrap(comparison);
    let documents = normalizeDocuments(data);
    const built = buildMatrix(data, documents);
    if (!documents.length) {
      const derived = Array.from(built.seenDocIds).map((id) => ({ id, title: id, year: '', authors: '' }));
      documents = derived;
      // A positional field list may have been keyed by index when no documents
      // were declared; re-run with the derived columns so cells land correctly.
      if (derived.length) {
        const rebuilt = buildMatrix(data, derived);
        built.matrix = rebuilt.matrix;
        built.seenDocIds = rebuilt.seenDocIds;
      }
    }

    const rootNode = make('section', 'rl-compare');
    rootNode.setAttribute('aria-label', 'Automatic comparison of research documents');
    const heading = make('h2', 'rl-compare-title',
      'Automatic comparison' + (documents.length ? ' across ' + documents.length + ' documents' : ''));
    rootNode.appendChild(heading);

    const statusNode = make('div', 'rl-compare-status');
    statusNode.setAttribute('role', 'status');
    statusNode.setAttribute('aria-live', 'polite');
    statusNode.setAttribute('aria-atomic', 'true');

    if (!documents.length) {
      rootNode.appendChild(make('p', 'rl-compare-empty',
        'No documents were retrieved, so there is no comparison to display.'));
      rootNode.appendChild(statusNode);
      hostElement.replaceChildren(rootNode);
      return api;
    }

    const scroller = make('div', 'rl-compare-scroll');
    scroller.setAttribute('role', 'region');
    scroller.setAttribute('tabindex', '0');
    scroller.setAttribute('aria-label', 'Comparison matrix; scroll horizontally to see all documents');

    const table = make('table', 'rl-compare-table');
    const caption = make('caption', 'rl-compare-caption',
      'Fields compared across retrieved documents. Evidence ids and page locations are shown for every value.');
    table.appendChild(caption);

    const thead = make('thead');
    const headerRow = make('tr');
    const corner = make('th', 'rl-compare-corner', 'Field');
    corner.setAttribute('scope', 'col');
    headerRow.appendChild(corner);
    documents.forEach((doc) => {
      const th = make('th', 'rl-compare-doc-header');
      th.setAttribute('scope', 'col');
      const title = make('span', 'rl-compare-doc-title', doc.title);
      const meta = [doc.year, doc.authors].filter(Boolean).join(' · ');
      th.appendChild(title);
      if (meta) th.appendChild(make('span', 'rl-compare-doc-meta', meta));
      headerRow.appendChild(th);
    });
    thead.appendChild(headerRow);
    table.appendChild(thead);

    const tbody = make('tbody');
    FIELDS.forEach((field) => {
      const tr = make('tr', 'rl-compare-row');
      const rowHeader = make('th', 'rl-compare-field', field.label);
      rowHeader.setAttribute('scope', 'row');
      rowHeader.setAttribute('tabindex', '0');
      tr.appendChild(rowHeader);
      documents.forEach((doc) => {
        const cell = built.matrix[field.key] && built.matrix[field.key][doc.id];
        tr.appendChild(renderCell(cell, doc, statusNode));
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    scroller.appendChild(table);
    rootNode.appendChild(scroller);

    SECTIONS.forEach((section) => {
      rootNode.appendChild(renderSection(sectionItems(data, section), section, documents, statusNode));
    });
    rootNode.appendChild(statusNode);

    hostElement.replaceChildren(rootNode);
    return api;
  }

  const api = { mount, render };
  return api;
});
