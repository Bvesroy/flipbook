'use strict';

// Accessibility guards for the additive discovery-v2 graph surface.
// The graph is a Canvas, so keyboard access and a text mirror are the two
// things that decide whether a screen-reader user can use it at all.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function makeDocument() {
  const doc = {
    activeElement: null,
    createElement(tag) {
      const node = {
        tagName: String(tag).toUpperCase(),
        className: '',
        textContent: '',
        style: {},
        attrs: Object.create(null),
        children: [],
        listeners: Object.create(null),
        parentNode: null,
        setAttribute(key, value) { this.attrs[key] = String(value); },
        getAttribute(key) { return Object.prototype.hasOwnProperty.call(this.attrs, key) ? this.attrs[key] : null; },
        appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
        removeChild(child) { this.children = this.children.filter((entry) => entry !== child); child.parentNode = null; return child; },
        addEventListener(type, fn) { (this.listeners[type] || (this.listeners[type] = [])).push(fn); },
        removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((entry) => entry !== fn); },
        getBoundingClientRect() { return { left: 0, top: 0, width: 900, height: 600 }; },
        getContext() { return null; },
        focus() { doc.activeElement = this; },
        blur() { if (doc.activeElement === this) doc.activeElement = null; },
        get firstChild() { return this.children[0] || null; }
      };
      return node;
    }
  };
  return doc;
}

function flatten(node, out) {
  out = out || [];
  if (!node) return out;
  out.push(node);
  for (const child of node.children || []) flatten(child, out);
  return out;
}

test('graph canvas is keyboard focusable and labelled', () => {
  const { createGraphView } = require('../renderer/discovery-v2/views/graph-view.js');
  const doc = makeDocument();
  const view = createGraphView({
    document: doc,
    state: { graph: { nodes: [{ id: 'book:1', kind: 'book', label: 'Attention Is All You Need' }], edges: [] } },
    invoke() {},
    emit() {}
  });
  const canvas = view.canvas;
  assert.ok(canvas, 'graph view exposes a canvas');
  assert.equal(canvas.getAttribute('tabindex'), '0', 'canvas is in the tab order');
  assert.ok((canvas.getAttribute('aria-label') || '').includes('arrow keys'), 'label explains keyboard operation');
  assert.ok(Array.isArray(canvas.listeners.keydown) && canvas.listeners.keydown.length > 0, 'keydown handler is attached');

  const mirror = flatten(view.el).find((node) => node.getAttribute && node.getAttribute('aria-label') === 'Graph nodes, text alternative');
  assert.ok(mirror, 'a text alternative container exists');
  const labels = flatten(mirror).map((node) => node.textContent).filter(Boolean);
  assert.ok(labels.some((label) => label.includes('Attention Is All You Need')), 'text mirror lists a real node label');
  view.destroy();
});

test('arrow keys change selection and Enter selects the focused node', () => {
  const { createGraphView } = require('../renderer/discovery-v2/views/graph-view.js');
  const doc = makeDocument();
  const view = createGraphView({
    document: doc,
    state: { graph: {
      nodes: [
        { id: 'book:1', kind: 'book', label: 'First Book' },
        { id: 'book:2', kind: 'book', label: 'Second Book' }
      ],
      edges: []
    } },
    invoke() {},
    emit() {}
  });
  const handler = view.canvas.listeners.keydown[0];
  let prevented = false;
  const event = (key) => ({ key, preventDefault() { prevented = true; } });
  handler(event('ArrowRight'));
  assert.ok(prevented, 'navigation keys are consumed rather than scrolling the page');
  assert.deepEqual(view.getSelection(), ['book:1'], 'ArrowRight selects the first visible node');
  handler(event('ArrowRight'));
  assert.deepEqual(view.getSelection(), ['book:2'], 'a second ArrowRight advances to the next node');
  handler(event('ArrowLeft'));
  assert.deepEqual(view.getSelection(), ['book:1'], 'ArrowLeft moves back');
  handler(event('Enter'));
  assert.deepEqual(view.getSelection(), ['book:1'], 'Enter keeps the focused node selected');
  view.destroy();
});

test('stylesheet provides a visible focus ring and hidden text mirror', () => {
  const css = read('renderer/discovery-v2/discovery-v2.css');
  assert.match(css, /canvas:focus-visible/, 'the canvas has a focus ring');
  assert.match(css, /\.fde-sr-only/, 'the text mirror is visually hidden, not display:none');
  assert.match(css, /clip:\s*rect\(0, 0, 0, 0\)/, 'the mirror stays in the accessibility tree');
  const bundle = read('renderer/discovery-v2/fde-bundle.js');
  assert.match(bundle, /tabindex/, 'the generated bundle contains the keyboard change');
  assert.match(bundle, /fde-sr-only/, 'the generated bundle contains the text mirror');
});
