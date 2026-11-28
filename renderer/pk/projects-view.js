(function () {
  'use strict';

  var PK = window.PK;
  PK.Views = PK.Views || {};

  function make(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function add(parent, node) {
    parent.appendChild(node);
    return node;
  }

  function section(parent, title) {
    var wrap = make('section', 'pk-section');
    add(wrap, make('h3', 'pk-section-title', title));
    var body = make('div', 'pk-section-body');
    add(wrap, body);
    add(parent, wrap);
    return body;
  }

  function api(name, args) {
    var fn = PK.api && PK.api[name];
    if (typeof fn !== 'function') {
      return Promise.reject(new Error('PK.api.' + name + ' is unavailable'));
    }
    try {
      return Promise.resolve(fn(args));
    } catch (e) {
      return Promise.reject(e);
    }
  }

  function errMessage(err) {
    if (err && err.message) return String(err.message);
    if (typeof err === 'string') return err;
    return 'An unexpected error occurred.';
  }

  function asList(value) {
    if (Array.isArray(value)) return value;
    if (!value || typeof value !== 'object') return [];
    var keys = ['projects', 'items', 'results', 'records', 'list', 'data'];
    var i;
    for (i = 0; i < keys.length; i++) {
      if (Array.isArray(value[keys[i]])) return value[keys[i]];
    }
    if (value.data && typeof value.data === 'object') {
      for (i = 0; i < keys.length; i++) {
        if (Array.isArray(value.data[keys[i]])) return value.data[keys[i]];
      }
    }
    return [];
  }

  function pick(obj, keys) {
    for (var i = 0; i < keys.length; i++) {
      var v = obj && obj[keys[i]];
      if (v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length)) return v;
    }
    return null;
  }

  function labelOf(item) {
    if (item === undefined || item === null) return '';
    if (typeof item === 'string' || typeof item === 'number') return String(item);
    if (typeof item === 'object') {
      var keys = ['title', 'name', 'label', 'text', 'content', 'value', 'id'];
      for (var i = 0; i < keys.length; i++) {
        if (item[keys[i]] !== undefined && item[keys[i]] !== null && item[keys[i]] !== '') {
          return String(item[keys[i]]);
        }
      }
    }
    return JSON.stringify(item);
  }

  function idOf(item) {
    if (item === undefined || item === null) return null;
    if (typeof item !== 'object') return item;
    if (item.id !== undefined && item.id !== null) return item.id;
    return null;
  }

  function extractId(res) {
    if (res === undefined || res === null) return null;
    if (typeof res !== 'object') return res;
    if (res.id !== undefined && res.id !== null) return res.id;
    if (res.project && typeof res.project === 'object') return extractId(res.project);
    if (res.data && typeof res.data === 'object') return extractId(res.data);
    return null;
  }

  function extractReport(res) {
    if (typeof res === 'string') return res;
    var v = pick(res, ['report', 'markdown', 'text', 'content', 'body', 'summary']);
    if (v !== null) return typeof v === 'string' ? v : labelOf(v);
    if (res && res.data) return extractReport(res.data);
    return '';
  }

  function trim(s) {
    return String(s).replace(/^\s+|\s+$/g, '');
  }

  function linesToArray(value) {
    if (Array.isArray(value)) {
      return value.map(labelOf).filter(function (v) { return v !== ''; });
    }
    if (typeof value === 'string') {
      return value.split(/\r?\n/).map(trim).filter(function (v) { return v !== ''; });
    }
    return [];
  }

  function arrayToLines(value) {
    if (Array.isArray(value)) return value.map(labelOf).join('\n');
    if (value === undefined || value === null) return '';
    return String(value);
  }

  function itemsBlock(parent, title, value) {
    var arr = linesToArray(value);
    if (!arr.length) return null;
    var body = section(parent, title + ' (' + arr.length + ')');
    var ul = make('ul', 'pk-list');
    arr.forEach(function (it) {
      add(ul, make('li', null, it));
    });
    add(body, ul);
    return body;
  }

  function completion(list) {
    if (!Array.isArray(list) || !list.length) return null;
    var done = 0;
    list.forEach(function (it) {
      if (it && typeof it === 'object') {
        if (it.done || it.completed || it.complete ||
            it.status === 'done' || it.status === 'complete' || it.status === 'completed') {
          done++;
        }
      }
    });
    return { done: done, total: list.length };
  }

  function progressOf(d) {
    var raw = pick(d, ['progress', 'percent_complete', 'percentComplete', 'completion']);
    if (typeof raw === 'number' && isFinite(raw)) {
      if (raw >= 0 && raw <= 1) return Math.round(raw * 100);
      if (raw <= 100) return Math.round(raw);
    }
    if (raw && typeof raw === 'object') {
      return progressOf({ progress: pick(raw, ['value', 'percent', 'pct']) });
    }
    var tasks = completion(d.tasks);
    var miles = completion(d.milestones);
    var done = 0;
    var total = 0;
    if (tasks) { done += tasks.done; total += tasks.total; }
    if (miles) { done += miles.done; total += miles.total; }
    if (!total) return 0;
    return Math.round(done / total * 100);
  }

  function button(text, onClick, cls) {
    var b = make('button', cls || 'pk-btn', text);
    b.type = 'button';
    b.onclick = onClick;
    return b;
  }

  function input(labelText, type, value) {
    var wrap = make('label', 'pk-field');
    add(wrap, make('span', 'pk-field-label', labelText));
    var inp = document.createElement('input');
    inp.type = type || 'text';
    if (value !== undefined && value !== null) inp.value = String(value);
    add(wrap, inp);
    return { wrap: wrap, input: inp };
  }

  function textarea(labelText, value) {
    var wrap = make('label', 'pk-field');
    add(wrap, make('span', 'pk-field-label', labelText));
    var ta = document.createElement('textarea');
    if (value !== undefined && value !== null) ta.value = arrayToLines(value);
    add(wrap, ta);
    return { wrap: wrap, input: ta };
  }

  function resolveContainer(c) {
    if (c && c.nodeType === 1) return c;
    if (typeof c === 'string') {
      var found = document.querySelector(c);
      if (found) return found;
    }
    return document.body;
  }

  function download(filename, text) {
    var blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  var root = null;
  var state = {
    list: [],
    selectedId: null,
    detail: null,
    report: null,
    reportFor: null,
    editing: null,
    error: null,
    loading: false
  };

  function render() {
    if (!root) return;
    root.textContent = '';

    var page = add(root, make('div', 'pk-view pk-projects'));

    var header = make('div', 'pk-header');
    add(header, make('h2', null, 'Projects'));
    add(header, button('New project', function () {
      state.editing = {};
      state.error = null;
      render();
    }));
    add(page, header);

    if (state.error) add(page, make('div', 'pk-error', state.error));

    var layout = make('div', 'pk-layout');
    var left = add(layout, make('div', 'pk-list-pane'));
    var right = add(layout, make('div', 'pk-detail-pane'));
    add(page, layout);

    renderList(left);

    if (state.editing) {
      renderForm(right, state.editing);
    } else {
      renderDetail(right);
    }
  }

  function renderList(pane) {
    add(pane, make('h3', 'pk-pane-title', 'All projects'));
    if (!state.list.length) {
      add(pane, make('p', 'pk-empty', 'No projects yet.'));
      return;
    }
    var ul = make('ul', 'pk-project-list');
    state.list.forEach(function (p) {
      var id = idOf(p);
      var li = make('li', 'pk-project-item');
      var b = button(labelOf(p), function () { select(id); }, 'pk-link');
      add(li, b);
      add(ul, li);
    });
    add(pane, ul);
  }

  function renderDetail(pane) {
    if (state.selectedId === null) {
      add(pane, make('p', 'pk-empty', 'Select a project to see its details.'));
      return;
    }
    if (state.loading && !state.detail) {
      add(pane, make('p', 'pk-loading', 'Loading project...'));
      return;
    }

    var d = state.detail || { id: state.selectedId, title: state.selectedId };
    add(pane, make('h3', 'pk-detail-title', pick(d, ['title', 'name']) || labelOf(d)));

    var description = pick(d, ['description', 'notes', 'summary']);
    if (description !== null) add(pane, make('p', 'pk-description', typeof description === 'string' ? description : labelOf(description)));

    var status = pick(d, ['status', 'state']);
    if (status !== null) add(pane, make('p', 'pk-status', 'Status: ' + labelOf(status)));

    var actions = make('div', 'pk-actions');
    add(actions, button('Edit', function () {
      state.editing = state.detail || { id: state.selectedId };
      render();
    }));
    add(actions, button('Project report', function () { loadReport(state.selectedId); }));
    add(actions, button('Graph', function () {
      PK.navigate('graph', { project: state.selectedId });
    }));
    add(actions, button('Timeline', function () {
      PK.navigate('timeline', { project: state.selectedId });
    }));
    add(actions, button('Delete', function () { removeProject(state.selectedId); }, 'pk-btn pk-btn-danger'));
    add(pane, actions);

    renderProgress(pane, d);

    var collections = [
      ['Questions', pick(d, ['questions', 'research_questions'])],
      ['Books', pick(d, ['books'])],
      ['Papers', pick(d, ['papers'])],
      ['Notes', pick(d, ['notes'])],
      ['Ideas', pick(d, ['ideas'])],
      ['Hypotheses', pick(d, ['hypotheses', 'hypothesis'])],
      ['Experiments', pick(d, ['experiments'])],
      ['References', pick(d, ['references'])],
      ['Tasks', pick(d, ['tasks'])],
      ['Milestones', pick(d, ['milestones'])],
      ['Related concepts', pick(d, ['related_concepts', 'relatedConcepts', 'concepts'])],
      ['Research reports', pick(d, ['research_reports', 'researchReports', 'reports'])]
    ];
    collections.forEach(function (c) {
      itemsBlock(pane, c[0], c[1]);
    });

    renderLinks(pane, d);
    renderLinkForm(pane);
    renderReport(pane);
  }

  function renderProgress(pane, d) {
    var pct = progressOf(d);
    var wrap = make('div', 'pk-progress');
    var bar = make('div', 'pk-progress-bar');
    bar.style.width = pct + '%';
    add(wrap, bar);
    add(pane, wrap);
    add(pane, make('p', 'pk-progress-label', 'Progress: ' + pct + '%'));
  }

  function renderLinks(pane, d) {
    var links = pick(d, ['links', 'linked_refs', 'linkedRefs', 'reference_links']);
    if (!Array.isArray(links) || !links.length) return;
    var body = section(pane, 'Linked references (' + links.length + ')');
    links.forEach(function (link) {
      var row = make('div', 'pk-ref-row');
      var ref = (link && typeof link === 'object' && (link.ref || link.source)) ? (link.ref || link.source) : link;
      add(row, make('span', 'pk-ref-label', labelOf(link)));
      add(row, button('Open source', function () {
        PK.openSource(ref);
      }, 'pk-btn pk-btn-small'));
      add(body, row);
    });
  }

  function renderLinkForm(pane) {
    var form = make('form', 'pk-form pk-link-form');
    add(form, make('h4', null, 'Link a reference'));
    var refId = input('Reference id', 'text');
    var refKind = input('Reference kind', 'text');
    add(form, refId.wrap);
    add(form, refKind.wrap);
    add(form, button('Link', function () {
      var id = trim(refId.input.value);
      var kind = trim(refKind.input.value);
      if (!id) return;
      api('projectsLink', {
        id: state.selectedId,
        ref_id: id,
        ref_kind: kind
      }).then(function () {
        state.error = null;
        return select(state.selectedId);
      }).catch(function (e) {
        state.error = errMessage(e);
        render();
      });
    }));
    add(pane, form);
  }

  function renderReport(pane) {
    if (state.reportFor !== state.selectedId || state.report === null) return;
    var body = section(pane, 'Project report');
    add(body, make('p', 'pk-note',
      'Generated summaries are not verified. Export this report to keep a local copy.'));
    var pre = make('pre', 'pk-report', state.report);
    add(body, pre);
    add(body, button('Export report', function () {
      download('project-' + String(state.selectedId) + '-report.md', state.report || '');
    }, 'pk-btn pk-btn-small'));
  }

  function renderForm(pane, project) {
    add(pane, make('h3', 'pk-detail-title', project && idOf(project) ? 'Edit project' : 'New project'));
    var form = make('form', 'pk-form pk-project-form');

    var title = input('Title', 'text', pick(project, ['title', 'name']) || '');
    var description = textarea('Description', pick(project, ['description']) || '');
    var status = input('Status', 'text', pick(project, ['status', 'state']) || '');
    var questions = textarea('Questions (one per line)', pick(project, ['questions']));
    var tasks = textarea('Tasks (one per line)', pick(project, ['tasks']));
    var milestones = textarea('Milestones (one per line)', pick(project, ['milestones']));
    var references = textarea('References (one per line)', pick(project, ['references']));

    [title, description, status, questions, tasks, milestones, references].forEach(function (f) {
      add(form, f.wrap);
    });

    var actions = make('div', 'pk-actions');
    add(actions, button('Save', function () {
      var payload = {
        title: trim(title.input.value),
        description: description.input.value,
        status: trim(status.input.value),
        questions: linesToArray(questions.input.value),
        tasks: linesToArray(tasks.input.value),
        milestones: linesToArray(milestones.input.value),
        references: linesToArray(references.input.value)
      };
      var existingId = idOf(project);
      if (existingId !== null) payload.id = existingId;
      api('projectsSave', payload).then(function (res) {
        state.editing = null;
        state.error = null;
        var savedId = extractId(res) || existingId;
        return refresh().then(function () {
          if (savedId !== null) return select(savedId);
        });
      }).catch(function (e) {
        state.error = errMessage(e);
        render();
      });
    }));
    add(actions, button('Cancel', function () {
      state.editing = null;
      state.error = null;
      render();
    }, 'pk-btn pk-btn-secondary'));
    add(form, actions);
    add(pane, form);
  }

  function select(id) {
    state.selectedId = id;
    state.detail = null;
    state.report = null;
    state.reportFor = null;
    state.error = null;
    state.loading = true;
    state.editing = null;
    render();
    return api('projectsGet', { id: id }).then(function (res) {
      state.detail = (res && res.project && typeof res.project === 'object') ? res.project : res;
      state.loading = false;
      render();
      return state.detail;
    }).catch(function (e) {
      state.loading = false;
      state.error = errMessage(e);
      render();
    });
  }

  function loadReport(id) {
    api('projectsReport', { id: id }).then(function (res) {
      state.report = extractReport(res);
      state.reportFor = id;
      state.error = null;
      render();
    }).catch(function (e) {
      state.error = errMessage(e);
      render();
    });
  }

  function removeProject(id) {
    api('projectsRemove', { id: id }).then(function () {
      state.selectedId = null;
      state.detail = null;
      state.report = null;
      state.reportFor = null;
      state.error = null;
      return refresh();
    }).catch(function (e) {
      state.error = errMessage(e);
      render();
    });
  }

  function refresh() {
    return api('projectsList', {}).then(function (res) {
      state.list = asList(res);
      state.error = null;
      render();
      return state.list;
    }).catch(function (e) {
      state.error = errMessage(e);
      render();
    });
  }

  function mount(container) {
    root = resolveContainer(container);
    state.editing = null;
    render();
    return refresh();
  }

  function destroy() {
    if (root) root.textContent = '';
    root = null;
    state.list = [];
    state.selectedId = null;
    state.detail = null;
    state.report = null;
    state.reportFor = null;
    state.editing = null;
    state.error = null;
  }

  PK.Views.projects = { mount: mount, destroy: destroy, refresh: refresh };
}());
