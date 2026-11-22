// test/annotate-history.test.js
// Operation-based undo/redo: correctness, coalescing, batching and the
// "survives a corrupt operation" guarantee that keeps a long stack usable.
const { test } = require('node:test');
const assert = require('node:assert');

const H = require('../renderer/annotate/history.js');

/**
 * A minimal store with the interface DocumentHistory expects. `insert` and
 * `remove` are the same array moves the engine performs.
 */
function makeStore(initial = []) {
  const state = { annotations: initial.slice(), layers: { ink: { visible: true, locked: false } } };
  return {
    annotations: state.annotations,
    find(id) {
      return state.annotations.find((a) => a.id === id) || null;
    },
    list() {
      return state.annotations;
    },
    indexOf(id) {
      return state.annotations.findIndex((a) => a.id === id);
    },
    insert(index, object) {
      state.annotations.splice(Math.min(index, state.annotations.length), 0, object);
    },
    remove(id) {
      const index = state.annotations.findIndex((a) => a.id === id);
      if (index >= 0) state.annotations.splice(index, 1);
    },
    move(id, from, to) {
      const index = state.annotations.findIndex((a) => a.id === id);
      if (index < 0) return;
      const [item] = state.annotations.splice(index, 1);
      state.annotations.splice(Math.max(0, Math.min(to, state.annotations.length)), 0, item);
    },
    getLayerState() {
      return state.layers;
    },
    setLayerState(next) {
      state.layers = next;
    },
    raw: state
  };
}

function makeHistory(store, options = {}) {
  const applies = [];
  const history = new H.DocumentHistory({
    store,
    documentId: 'doc-1',
    onApply: (info) => applies.push(info),
    ...options
  });
  return { history, applies };
}

test('history: a property operation stores the scalar, not a snapshot', () => {
  const store = makeStore([{ id: 'a', page: 1, color: '#111', data: { points: new Array(5000).fill([0.1, 0.2]) } }]);
  const { history } = makeHistory(store);

  const bigBefore = JSON.stringify(store.find('a')).length;
  const operation = H.op.set([{ id: 'a', path: 'color', before: '#111', after: '#222', page: 1 }]);
  const operationSize = JSON.stringify(operation).length;
  store.find('a').color = '#222';
  history.push(operation);

  // The 5000-point array is untouched by history: the entry describes one field.
  assert.ok(operationSize < 400, `entry was ${operationSize} bytes`);
  assert.ok(bigBefore > 50000, 'the object itself is large, as intended');

  assert.equal(history.undo(), true);
  assert.equal(store.find('a').color, '#111');
  assert.equal(store.find('a').data.points.length, 5000);

  assert.equal(history.redo(), true);
  assert.equal(store.find('a').color, '#222');
});

test('history: nested paths undo to "absent" rather than undefined', () => {
  const store = makeStore([{ id: 'a', page: 1, data: { text: 'hello' } }]);
  const { history } = makeHistory(store);
  const operation = H.op.set([{ id: 'a', path: 'data.collapsed', before: undefined, after: true, page: 1 }]);
  store.find('a').data.collapsed = true;
  history.push(operation);

  history.undo();
  assert.equal('collapsed' in store.find('a').data, false);

  history.redo();
  assert.equal(store.find('a').data.collapsed, true);
});

test('history: add and remove restore the object at the original index', () => {
  const store = makeStore([
    { id: 'a', page: 1 },
    { id: 'c', page: 1 }
  ]);
  const { history } = makeHistory(store);

  const created = { id: 'b', page: 1 };
  store.insert(1, created);
  history.push(H.op.add(created, 1));
  assert.deepEqual(store.annotations.map((a) => a.id), ['a', 'b', 'c']);

  history.undo();
  assert.deepEqual(store.annotations.map((a) => a.id), ['a', 'c']);

  history.redo();
  assert.deepEqual(store.annotations.map((a) => a.id), ['a', 'b', 'c']);

  const removed = store.find('b');
  const removedIndex = store.indexOf('b');
  store.remove('b');
  history.push(H.op.remove(removed, removedIndex));
  assert.deepEqual(store.annotations.map((a) => a.id), ['a', 'c']);

  history.undo();
  assert.deepEqual(store.annotations.map((a) => a.id), ['a', 'b', 'c']);
});

test('history: coalescing turns a burst of text edits into one undo step', () => {
  const store = makeStore([{ id: 'n', page: 2, data: { text: '' } }]);
  const { history } = makeHistory(store);

  for (const text of ['H', 'He', 'Hel', 'Hell', 'Hello']) {
    const before = store.find('n').data.text;
    store.find('n').data.text = text;
    history.push(H.op.set([{ id: 'n', path: 'data.text', before, after: text, page: 2 }], 'note:n:text'));
  }

  assert.equal(history.undoStack.length, 1);
  history.undo();
  assert.equal(store.find('n').data.text, '');
  history.redo();
  assert.equal(store.find('n').data.text, 'Hello');
});

test('history: coalescing does not merge across a different key or a different action', () => {
  const store = makeStore([{ id: 'n', page: 1, color: '#111', data: { text: '' } }]);
  const { history } = makeHistory(store);

  store.find('n').data.text = 'a';
  history.push(H.op.set([{ id: 'n', path: 'data.text', before: '', after: 'a', page: 1 }], 'note:n:text'));
  store.find('n').color = '#222';
  history.push(H.op.set([{ id: 'n', path: 'color', before: '#111', after: '#222', page: 1 }], 'note:n:color'));

  assert.equal(history.undoStack.length, 2);
});

test('history: a transaction is one undo step', () => {
  const store = makeStore([
    { id: 'a', page: 1, color: '#111' },
    { id: 'b', page: 1, color: '#111' }
  ]);
  const { history } = makeHistory(store);

  history.transact(() => {
    for (const id of ['a', 'b']) {
      const before = store.find(id).color;
      store.find(id).color = '#ff3b30';
      history.push(H.op.set([{ id, path: 'color', before, after: '#ff3b30', page: 1 }]));
    }
  }, 'Recolour');

  assert.equal(history.undoStack.length, 1);
  assert.equal(history.undoStack[0].kind, 'batch');
  history.undo();
  assert.equal(store.find('a').color, '#111');
  assert.equal(store.find('b').color, '#111');
});

test('history: a new action clears redo, and undo/redo report depth changes', () => {
  const store = makeStore([{ id: 'a', page: 1, color: '#111' }]);
  const states = [];
  const history = new H.DocumentHistory({
    store,
    documentId: 'doc-1',
    onChange: (s) => states.push(s)
  });

  store.find('a').color = '#222';
  history.push(H.op.set([{ id: 'a', path: 'color', before: '#111', after: '#222', page: 1 }]));
  history.undo();
  assert.equal(history.canRedo, true);

  store.find('a').color = '#333';
  history.push(H.op.set([{ id: 'a', path: 'color', before: '#111', after: '#333', page: 1 }]));
  assert.equal(history.canRedo, false);
  assert.ok(states.length >= 3);
  assert.equal(states[states.length - 1].canUndo, true);
});

test('history: an operation whose target vanished is skipped, not thrown', () => {
  const store = makeStore([{ id: 'a', page: 1, color: '#111' }]);
  const { history } = makeHistory(store);
  store.find('a').color = '#222';
  history.push(H.op.set([{ id: 'a', path: 'color', before: '#111', after: '#222', page: 1 }]));

  // The document was reloaded underneath the stack.
  store.annotations.length = 0;
  assert.doesNotThrow(() => history.undo());
  assert.equal(history.canRedo, true);
  // Redo of a target that is still missing must not resurrect a ghost either.
  assert.doesNotThrow(() => history.redo());
  assert.equal(store.annotations.length, 0);
});

test('history: scoping to a different document clears the stack', () => {
  const store = makeStore([{ id: 'a', page: 1, color: '#111' }]);
  const { history } = makeHistory(store);
  store.find('a').color = '#222';
  history.push(H.op.set([{ id: 'a', path: 'color', before: '#111', after: '#222', page: 1 }]));
  assert.equal(history.canUndo, true);

  history.scopeTo('doc-1');
  assert.equal(history.canUndo, true, 'same document keeps history');

  history.scopeTo('doc-2');
  assert.equal(history.canUndo, false);
  history.scopeTo('doc-1');
  assert.equal(history.canUndo, false, 'history never leaks across a reopen');
});

test('history: the stack is bounded', () => {
  const store = makeStore([{ id: 'a', page: 1, color: '#000' }]);
  const { history } = makeHistory(store, { limit: 3 });
  for (let i = 0; i < 10; i++) {
    store.find('a').color = `#00${i}`;
    history.push(H.op.set([{ id: 'a', path: 'color', before: '#000', after: `#00${i}`, page: 1 }]));
  }
  assert.equal(history.undoStack.length, 3);
});

test('history: layer state and z-order round-trip', () => {
  const store = makeStore([
    { id: 'a', page: 1 },
    { id: 'b', page: 1 }
  ]);
  const { history } = makeHistory(store);

  store.move('a', 0, 1);
  history.push(H.op.order('a', 0, 1, 1));
  assert.deepEqual(store.annotations.map((x) => x.id), ['b', 'a']);
  history.undo();
  assert.deepEqual(store.annotations.map((x) => x.id), ['a', 'b']);

  const layerOp = H.op.layer('ink', { visible: true }, { visible: false });
  store.setLayerState({ ink: { visible: false } });
  history.push(layerOp);
  history.undo();
  assert.equal(store.getLayerState().ink.visible, true);
  history.redo();
  assert.equal(store.getLayerState().ink.visible, false);
});
