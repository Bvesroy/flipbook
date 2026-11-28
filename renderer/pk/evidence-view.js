(function () {
  'use strict';

  var PK = window.PK;
  PK.Views = PK.Views || {};

  var CLASSIFICATIONS = [
    'directly-supported',
    'supported-by-multiple',
    'partially-supported',
    'contradicted',
    'inferred',
    'unverified',
    'insufficient-evidence'
  ];

  var ORIGIN_LABELS = {
    'user': 'user-written idea',
    'user-written': 'user-written idea',
    'user_written': 'user-written idea',
    'user-written idea': 'user-written idea',
    'idea': 'user-written idea',
    'ai': 'AI interpretation',
    'ai-interpretation': 'AI interpretation',
    'ai_interpretation': 'AI interpretation',
    'interpretation': 'AI interpretation',
    'extracted': 'extracted document content',
    'document': 'extracted document content',
    'extracted-document-content': 'extracted document content',
    'extracted_document_content': 'extracted document content',
    'external': 'externally verified',
    'verified': 'externally verified',
    'externally-verified': 'externally verified',
    'externally_verified': 'externally verified'
  };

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
    var keys = ['claims', 'items', 'results', 'records', 'list', 'data'];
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
      var keys = ['text', 'claim', 'content', 'title', 'name', 'label', 'quote', 'id'];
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

  function trim(s) {
    return String(s).replace(/^\s+|\s+$/g, '');
  }

  function slug(value) {
    return String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  }

  function originLabel(value) {
    if (value === undefined || value === null || value === '') return null;
    var raw = typeof value === 'object' ? labelOf(value) : String(value);
    var key = raw.toLowerCase().replace(/^\s+|\s+$/g, '');
    if (ORIGIN_LABELS[key]) return ORIGIN_LABELS[key];
    return raw;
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

  function textarea(labelText, value, rows) {
    var wrap = make('label', 'pk-field');
    add(wrap, make('span', 'pk-field-label', labelText));
    var ta = document.createElement('textarea');
    if (rows) ta.rows = rows;
    if (value !== undefined && value !== null) ta.value = String(value);
    add(wrap, ta);
    return { wrap: wrap, input: ta };
  }

  function selectField(labelText, options, value) {
    var wrap = make('label', 'pk-field');
    add(wrap, make('span', 'pk-field-label', labelText));
    var sel = document.createElement('select');
    options.forEach(function (opt) {
      var o = document.createElement('option');
      o.value = opt;
      o.textContent = opt;
      sel.appendChild(o);
    });
    if (value) sel.value = value;
    add(wrap, sel);
    return { wrap: wrap, input: sel };
  }

  function resolveContainer(c) {
    if (c && c.nodeType === 1) return c;
    if (typeof c === 'string') {
      var found = document.querySelector(c);
      if (found) return found;
    }
    return document.body;
  }

  function renderCaveats(parent, res) {
    var caveats = pick(res, ['caveats', 'warnings', 'notes', 'disclaimers']);
    if (caveats === null) return;
    var body = section(parent, 'Caveats');
    if (Array.isArray(caveats)) {
      caveats.forEach(function (c) {
        add(body, make('p', 'pk-caveat', labelOf(c)));
      });
    } else {
      add(body, make('p', 'pk-caveat', typeof caveats === 'string' ? caveats : labelOf(caveats)));
    }
  }

  function sourcesBlock(parent, title, list, cls) {
    var arr = Array.isArray(list) ? list : (list ? [list] : []);
    if (!arr.length) return;
    var body = section(parent, title + ' (' + arr.length + ')');
    var ul = make('ul', 'pk-list pk-source-list ' + cls);
    arr.forEach(function (s) {
      var li = make('li', 'pk-source-item');
      add(li, make('span', 'pk-source-label', labelOf(s)));
      var ref = (s && typeof s === 'object' && (s.ref || s.source)) ? (s.ref || s.source) : s;
      if (ref !== undefined && ref !== null) {
        add(li, button('Open source', function () {
          PK.openSource(ref);
        }, 'pk-btn pk-btn-small'));
      }
      add(ul, li);
    });
    add(body, ul);
  }

  var root = null;
  var state = {
    list: [],
    selectedId: null,
    trace: null,
    traceFor: null,
    verify: null,
    record: null,
    error: null,
    loading: false
  };

  function render() {
    if (!root) return;
    root.textContent = '';

    var page = add(root, make('div', 'pk-view pk-evidence'));
    add(page, make('h2', null, 'Evidence'));
    if (state.error) add(page, make('div', 'pk-error', state.error));

    renderVerifyForm(page);
    renderVerifyResult(page);
    renderRecordForm(page);
    renderRecordResult(page);

    var layout = make('div', 'pk-layout');
    var left = add(layout, make('div', 'pk-list-pane'));
    var right = add(layout, make('div', 'pk-detail-pane'));
    add(page, layout);

    renderClaims(left);
    renderTrace(right);
  }

  function renderClaims(pane) {
    add(pane, make('h3', 'pk-pane-title', 'Claims'));
    if (!state.list.length) {
      add(pane, make('p', 'pk-empty', 'No claims recorded yet.'));
      return;
    }
    var ul = make('ul', 'pk-claim-list');
    state.list.forEach(function (claim) {
      var id = idOf(claim);
      var li = make('li', 'pk-claim-item');
      var b = button(labelOf(claim), function () { select(id); }, 'pk-link pk-claim-link');
      add(li, b);

      var meta = make('div', 'pk-claim-meta');

      var classification = pick(claim, ['classification', 'status', 'verdict']);
      if (classification !== null) {
        var c = String(classification);
        add(meta, make('span', 'pk-badge pk-badge-' + slug(c), c));
      }

      var origin = originLabel(pick(claim, [
        'contentOrigin', 'content_origin', 'origin', 'sourceType', 'source_type'
      ]));
      if (origin !== null) add(meta, make('span', 'pk-origin', origin));

      var provider = pick(claim, ['provider', 'provider_name']);
      var model = pick(claim, ['model', 'model_name']);
      if (provider !== null || model !== null) {
        var parts = [];
        if (provider !== null) parts.push('Provider: ' + labelOf(provider));
        if (model !== null) parts.push('Model: ' + labelOf(model));
        add(meta, make('span', 'pk-provider', parts.join(' | ')));
      }

      if (meta.childNodes.length) add(li, meta);
      add(ul, li);
    });
    add(pane, ul);
  }

  function chainNode(cls, label, value) {
    var row = make('div', 'pk-chain-node ' + cls);
    add(row, make('span', 'pk-chain-label', label));
    add(row, make('span', 'pk-chain-value', value));
    return row;
  }

  function chainLink() {
    return make('div', 'pk-chain-link', 'down');
  }

  function renderTrace(pane) {
    if (state.selectedId === null) {
      add(pane, make('p', 'pk-empty', 'Select a claim to trace its evidence.'));
      return;
    }
    if (state.loading && !state.trace) {
      add(pane, make('p', 'pk-loading', 'Loading evidence trace...'));
      return;
    }

    var t = state.trace || { id: state.selectedId };
    add(pane, make('h3', 'pk-detail-title', 'Evidence trace'));

    var chain = make('div', 'pk-chain');
    add(chain, chainNode('pk-chain-claim', 'Claim', labelOf(pick(t, ['claim', 'text', 'content']) || t)));
    add(chain, chainLink());

    var passage = pick(t, ['exact_passage', 'exactPassage', 'passage', 'quote', 'text']);
    if (passage !== null) {
      add(chain, chainNode('pk-chain-passage', 'Exact passage', typeof passage === 'string' ? passage : labelOf(passage)));
      add(chain, chainLink());
    }

    var page = pick(t, ['page', 'page_number', 'pageNumber']);
    if (page !== null) add(chain, chainNode('pk-chain-detail', 'Page', labelOf(page)));

    var published = pick(t, ['publication_date', 'publicationDate', 'published_at', 'publishedAt', 'date']);
    if (published !== null) add(chain, chainNode('pk-chain-detail', 'Publication date', labelOf(published)));

    var author = pick(t, ['author', 'authors']);
    if (author !== null) add(chain, chainNode('pk-chain-detail', 'Author', labelOf(author)));

    var source = pick(t, ['source', 'source_ref', 'sourceRef']);
    if (source !== null) {
      add(chain, chainNode('pk-chain-source', 'Source', labelOf(source)));
      add(chain, chainLink());
    }

    var supporting = pick(t, ['supporting_sources', 'supportingSources', 'supporting', 'supports']);
    var contradicting = pick(t, ['contradicting_sources', 'contradictingSources', 'contradicting', 'contradicts']);

    if (supporting !== null) {
      add(chain, chainNode('pk-chain-support', 'Supporting sources', labelOf(supporting)));
    }
    if (contradicting !== null) {
      add(chain, chainNode('pk-chain-contradict', 'Contradicting sources', labelOf(contradicting)));
    }

    add(pane, chain);

    sourcesBlock(pane, 'Supporting sources', supporting, 'pk-supporting');
    sourcesBlock(pane, 'Contradicting sources', contradicting, 'pk-contradicting');
    renderCaveats(pane, t);
  }

  function renderVerifyForm(page) {
    var body = section(page, 'Verify claim');
    var form = make('form', 'pk-form pk-verify-form');
    var claim = textarea('Claim text', '', 3);
    add(form, claim.wrap);
    add(form, button('Verify claim', function () {
      var text = trim(claim.input.value);
      if (!text) return;
      api('evidenceVerify', { claim: text }).then(function (res) {
        state.verify = { input: text, result: res };
        state.error = null;
        render();
      }).catch(function (e) {
        state.error = errMessage(e);
        render();
      });
    }));
    add(body, form);
  }

  function renderVerifyResult(page) {
    if (!state.verify) return;
    var body = section(page, 'Verification result');
    var res = state.verify.result;
    var verdict = pick(res, ['verdict', 'result', 'classification', 'outcome']);
    add(body, make('p', 'pk-verdict', 'Verdict: ' + (verdict !== null ? labelOf(verdict) : 'No verdict returned')));

    var explanation = pick(res, [
      'scoring_explanation', 'scoringExplanation', 'score_explanation',
      'explanation', 'reason', 'rationale', 'details', 'notes'
    ]);
    var score = pick(res, ['score', 'confidence', 'rating']);

    if (explanation !== null) {
      var text = typeof explanation === 'string' ? explanation : labelOf(explanation);
      if (score !== null && typeof score !== 'object') {
        add(body, make('p', 'pk-score', 'Score: ' + labelOf(score) + ' - ' + text));
      } else {
        add(body, make('p', 'pk-explanation', text));
      }
    } else {
      add(body, make('p', 'pk-note', 'No scoring explanation was provided. A score is not shown without an explanation.'));
    }

    renderCaveats(body, res);
  }

  function renderRecordForm(page) {
    var body = section(page, 'Record claim');
    var form = make('form', 'pk-form pk-record-form');
    var claim = textarea('Claim', '', 2);
    var sourceRef = input('source_ref', 'text');
    var quote = textarea('quote', '', 2);
    var pg = input('page', 'text');
    var publishedAt = input('published_at', 'text');
    var author = input('author', 'text');
    var kind = input('evidence_kind', 'text');
    var classification = selectField('classification', CLASSIFICATIONS, 'unverified');

    [claim, sourceRef, quote, pg, publishedAt, author, kind, classification].forEach(function (f) {
      add(form, f.wrap);
    });

    add(form, button('Record claim', function () {
      var payload = {
        claim: claim.input.value,
        source_ref: trim(sourceRef.input.value),
        quote: quote.input.value,
        page: trim(pg.input.value),
        published_at: trim(publishedAt.input.value),
        author: trim(author.input.value),
        evidence_kind: trim(kind.input.value),
        classification: classification.input.value
      };
      api('evidenceRecord', payload).then(function (res) {
        state.record = { input: payload, result: res };
        state.error = null;
        return refresh();
      }).catch(function (e) {
        state.error = errMessage(e);
        render();
      });
    }));
    add(body, form);
  }

  function renderRecordResult(page) {
    if (!state.record) return;
    var body = section(page, 'Recorded claim');
    add(body, make('p', 'pk-recorded-claim', state.record.input.claim || '(empty claim)'));
    var res = state.record.result;
    if (res !== undefined && res !== null) {
      var id = idOf(res);
      if (id !== null) add(body, make('p', 'pk-record-id', 'Recorded as: ' + labelOf(id)));
      renderCaveats(body, res);
    }
  }

  function select(id) {
    state.selectedId = id;
    state.trace = null;
    state.traceFor = null;
    state.error = null;
    state.loading = true;
    render();
    return api('evidenceTrace', { id: id }).then(function (res) {
      state.trace = res;
      state.traceFor = id;
      state.loading = false;
      render();
      return state.trace;
    }).catch(function (e) {
      state.loading = false;
      state.error = errMessage(e);
      render();
    });
  }

  function refresh() {
    return api('evidenceClaims', {}).then(function (res) {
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
    render();
    return refresh();
  }

  function destroy() {
    if (root) root.textContent = '';
    root = null;
    state.list = [];
    state.selectedId = null;
    state.trace = null;
    state.traceFor = null;
    state.verify = null;
    state.record = null;
    state.error = null;
  }

  PK.Views.evidence = { mount: mount, destroy: destroy, refresh: refresh };
}());
