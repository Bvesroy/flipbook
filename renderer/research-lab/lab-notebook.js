/* Research Lab — research notebook and editable intelligence reports. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.LabNotebook = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  var NOTE_TYPES = ['question', 'hypothesis', 'finding', 'quote', 'evidence', 'reference', 'methodology', 'observation', 'summary', 'gap'];
  var REPORT_SECTIONS = ['executive-summary', 'objectives', 'methodology', 'evidence', 'comparison', 'conclusions', 'limitations', 'bibliography'];
  var state = { host: null, notes: [], projects: [], reports: [], activeNote: null, activeReport: null };

  function core() { return window.LabCore || {}; }
  function el(tag, cls, text) {
    var C = core();
    if (typeof C.el === 'function') return C.el(tag, cls, text);
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }
  function bridge() { return (window.flipbook && window.flipbook.lab) || null; }

  /** Escape first, then apply a deliberately small Markdown subset. */
  function markdown(source) {
    var text = core().escapeHtml(String(source == null ? '' : source));
    text = text.replace(/^###\s+(.+)$/gm, '<h3>$1</h3>')
      .replace(/^##\s+(.+)$/gm, '<h2>$1</h2>')
      .replace(/^#\s+(.+)$/gm, '<h1>$1</h1>')
      .replace(/^\s*[-*]\s+(.+)$/gm, '<li>$1</li>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*]+)\*/g, '<em>$1</em>')
      .replace(/\n/g, '<br>');
    return text;
  }

  function mount(host) {
    state.host = host;
    while (host.firstChild) host.removeChild(host.firstChild);
    var tabs = el('div', 'rl-notebook__tabs');
    var notesBtn = el('button', 'rl-btn rl-btn--sm is-active', 'Notes');
    notesBtn.type = 'button';
    var reportsBtn = el('button', 'rl-btn rl-btn--sm', 'Reports');
    reportsBtn.type = 'button';
    notesBtn.addEventListener('click', function () { show('notes', notesBtn, reportsBtn); });
    reportsBtn.addEventListener('click', function () { show('reports', reportsBtn, notesBtn); });
    tabs.appendChild(notesBtn);
    tabs.appendChild(reportsBtn);
    host.appendChild(tabs);
    var listPane = el('div', 'rl-notebook__list');
    listPane.dataset.rlSlot = 'notebookList';
    var editPane = el('div', 'rl-notebook__edit');
    editPane.dataset.rlSlot = 'notebookEdit';
    var wrap = el('div', 'rl-notebook__body');
    wrap.appendChild(listPane);
    wrap.appendChild(editPane);
    host.appendChild(wrap);
    host.dataset.rlNotebook = 'notes';
    load();
  }

  function show(which, active, other) {
    state.host.dataset.rlNotebook = which;
    active.classList.add('is-active');
    other.classList.remove('is-active');
    render();
  }

  function load() {
    core().call(bridge(), 'noteList', [{}]).then(function (res) {
      if (res.ok) state.notes = Array.isArray(res.data) ? res.data : [];
      return core().call(bridge(), 'projectList', []);
    }).then(function (res) {
      if (res && res.ok) state.projects = Array.isArray(res.data) ? res.data : [];
      return core().call(bridge(), 'reportList', [{}]);
    }).then(function (res) {
      if (res && res.ok) state.reports = Array.isArray(res.data) ? res.data : [];
      render();
    });
  }

  function render() {
    if (!state.host) return;
    renderList();
    renderEdit();
  }

  function renderList() {
    var host = state.host.querySelector('[data-rl-slot="notebookList"]');
    if (!host) return;
    while (host.firstChild) host.removeChild(host.firstChild);
    var isReport = state.host.dataset.rlNotebook === 'reports';
    var create = el('button', 'rl-btn rl-btn--primary rl-btn--sm', isReport ? 'New report' : 'New note');
    create.type = 'button';
    create.addEventListener('click', function () {
      if (isReport) createReport(); else createNote();
    });
    host.appendChild(create);
    var items = isReport ? state.reports : state.notes;
    if (!items.length) { host.appendChild(core().empty('Nothing here yet')); return; }
    items.forEach(function (item) {
      var row = el('button', 'rl-list__row');
      row.type = 'button';
      row.appendChild(el('span', 'rl-list__title', item.title || (isReport ? 'Untitled report' : 'Untitled note')));
      row.appendChild(el('span', 'rl-list__meta', (isReport ? item.format : item.type) || ''));
      row.addEventListener('click', function () {
        if (isReport) { state.activeReport = item; renderEdit(); }
        else { state.activeNote = item; renderEdit(); }
      });
      host.appendChild(row);
    });
  }

  function createNote() {
    core().call(bridge(), 'noteCreate', [{ type: 'note', title: 'Untitled note', content: '', tags: [] }]).then(function (res) {
      if (!res.ok) { core().toast(res.error); return; }
      state.activeNote = res.data;
      state.notes.unshift(res.data);
      render();
    });
  }

  function createReport() {
    core().call(bridge(), 'reportCreate', [{ title: 'Untitled intelligence report', format: 'markdown', payload: { sections: {} } }]).then(function (res) {
      if (!res.ok) { core().toast(res.error); return; }
      state.activeReport = res.data;
      state.reports.unshift(res.data);
      render();
    });
  }

  function renderEdit() {
    var host = state.host.querySelector('[data-rl-slot="notebookEdit"]');
    if (!host) return;
    while (host.firstChild) host.removeChild(host.firstChild);
    if (state.host.dataset.rlNotebook === 'reports') return renderReportEditor(host);
    renderNoteEditor(host);
  }

  function renderNoteEditor(host) {
    var note = state.activeNote;
    if (!note) { host.appendChild(core().empty('Select or create a note')); return; }
    var typeRow = el('div', 'rl-form__row');
    var typeSelect = el('select', 'rl-select');
    typeSelect.setAttribute('aria-label', 'Note type');
    NOTE_TYPES.forEach(function (type) {
      var opt = el('option', '', type);
      opt.value = type;
      if (note.type === type) opt.selected = true;
      typeSelect.appendChild(opt);
    });
    typeRow.appendChild(typeSelect);
    var title = el('input', 'rl-input');
    title.value = note.title || '';
    title.setAttribute('aria-label', 'Note title');
    typeRow.appendChild(title);
    host.appendChild(typeRow);

    var tags = el('input', 'rl-input');
    tags.value = (note.tags || []).join(', ');
    tags.placeholder = 'Tags, comma separated';
    tags.setAttribute('aria-label', 'Tags');
    host.appendChild(tags);

    var content = el('textarea', 'rl-input rl-notebook__editor');
    content.rows = 14;
    content.value = note.content || '';
    content.setAttribute('aria-label', 'Note content (Markdown)');
    host.appendChild(content);

    var preview = el('div', 'rl-notebook__preview');
    preview.innerHTML = markdown(content.value);
    content.addEventListener('input', function () { preview.innerHTML = markdown(content.value); });

    var save = el('button', 'rl-btn rl-btn--primary rl-btn--sm', 'Save');
    save.type = 'button';
    save.addEventListener('click', function () {
      core().call(bridge(), 'noteUpdate', [note.id, {
        type: typeSelect.value,
        title: title.value,
        tags: tags.value.split(',').map(function (s) { return s.trim(); }).filter(Boolean),
        content: content.value
      }]).then(function (res) {
        if (!res.ok) { core().toast(res.error); return; }
        Object.assign(note, res.data);
        core().toast('Note saved', 'success');
      });
    });
    var actions = el('div', 'rl-form__actions');
    actions.appendChild(save);
    host.appendChild(actions);

    var links = note.links || [];
    if (links.length) {
      host.appendChild(el('div', 'rl-pane__subhead', 'Linked references'));
      links.forEach(function (link) {
        var item = el('div', 'rl-list__meta', typeof link === 'string' ? link : JSON.stringify(link));
        host.appendChild(item);
      });
    }
    host.appendChild(el('div', 'rl-pane__subhead', 'Preview'));
    host.appendChild(preview);
  }

  function renderReportEditor(host) {
    var report = state.activeReport;
    if (!report) { host.appendChild(core().empty('Select or create a report')); return; }
    var payload = report.payload || {};
    var sections = payload.sections || {};
    var titleInput = el('input', 'rl-input');
    titleInput.value = report.title || '';
    titleInput.setAttribute('aria-label', 'Report title');
    host.appendChild(titleInput);
    REPORT_SECTIONS.forEach(function (name) {
      var block = el('section', 'rl-report__section');
      block.appendChild(el('h4', 'rl-report__heading', name.replace(/-/g, ' ')));
      var area = el('textarea', 'rl-input');
      area.rows = 3;
      area.value = typeof sections[name] === 'string' ? sections[name] : (sections[name] ? JSON.stringify(sections[name], null, 2) : '');
      area.setAttribute('aria-label', name);
      area.addEventListener('change', function () { sections[name] = area.value; });
      block.appendChild(area);
      host.appendChild(block);
    });
    var save = el('button', 'rl-btn rl-btn--primary rl-btn--sm', 'Save report');
    save.type = 'button';
    save.addEventListener('click', function () {
      core().call(bridge(), 'reportUpdate', [report.id, { title: titleInput.value, payload: { sections: sections } }]).then(function (res) {
        if (!res.ok) { core().toast(res.error); return; }
        Object.assign(report, res.data);
        core().toast('Report saved', 'success');
      });
    });
    host.appendChild(save);
    var exports = el('div', 'rl-export__row');
    ['markdown', 'pdf', 'docx', 'bibtex', 'ris'].forEach(function (format) {
      var btn = el('button', 'rl-btn rl-btn--sm', format.toUpperCase());
      btn.type = 'button';
      btn.addEventListener('click', function () {
        core().call(bridge(), 'reportExport', [report.id, format]).then(function (res) {
          if (!res.ok) { core().toast(res.error); return; }
          if (res.data && res.data.fallback) core().toast('Exported as fallback ' + (res.data.mimeType || 'text/markdown') + ' — full ' + format + ' export is not available here.', 'warning');
          else core().toast('Exported ' + format.toUpperCase(), 'success');
        });
      });
      exports.appendChild(btn);
    });
    host.appendChild(exports);
  }

  return { mount: mount, render: render, state: state };
});
