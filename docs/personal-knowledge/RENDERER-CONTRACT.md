# Batch 6 — Renderer contract (read before writing any renderer/pk file)

All renderer modules are classic `<script>` files (no ES modules, no bundler).
The orchestrator adds their `<script>` tags to `renderer/index.html` and their
CSS link in dependency order. Script load order:

```
renderer/pk/i18n.js
renderer/pk/a11y.js
renderer/pk/pk-core.js
renderer/pk/<all view modules>
renderer/pk/dashboard.js   (last, registers the shell)
```

## Global namespace

`pk-core.js` creates exactly one global:

```js
window.PK = {
  api: window.flipbook.pk,          // main-process bridge
  t,                                // from i18n.js
  a11y,                             // from a11y.js
  h,                                // DOM helpers: el, clear, text, button, card, section, icon, empty, error, loading
  state: { view:'dashboard', graph:{...}, filters:{}, ... },
  navigate(view, params),           // switch the active tile inside the PK surface
  refresh(),                        // re-fetch the current tile
  openSource(navigate),             // navigate descriptor -> open the underlying book/page/note/concept
  graph2d: { mount, update, destroy, fit, focus, zoom }  // reusable 2D canvas renderer
};
```

Never create another global. Views register themselves as
`window.PK.Views.<name> = { mount, destroy?, refresh? }`.

## View module signature

```js
(function () {
  'use strict';
  const PK = window.PK;
  function mount(root, params) {
    const host = PK.h.el('div', 'pk-view pk-view--<name>');
    root.replaceChildren(host);
    // ... render, wire events, call PK.api.* ...
    return { destroy() { /* remove listeners/timers */ }, refresh() { /* re-fetch */ } };
  }
  window.PK.Views = window.PK.Views || {};
  window.PK.Views.<name> = { mount };
})();
```

Rules:

- Every `PK.api.*` call returns `{ok:true,...}` or `{ok:false,code,message}`.
  Always check `ok`; render a labelled empty/error state on failure. Never throw
  into the renderer from a failed IPC call.
- Show caveats verbatim from the response (`caveat`, `caveats`) in the DOM.
- Label inferred / AI-generated items visibly (`Inferred`, `AI suggestion`),
  never as verified facts.
- Every source chip calls `PK.openSource(item.navigate)`; never fabricate a
  source id.
- Use `document.createElement` / textContent only for data; no `innerHTML`
  with user data. Event listeners must be removed in `destroy()`.
- Use existing design tokens from `renderer/tokens.css` and `renderer/app.css`
  with `pk-` prefixed classes. Do NOT modify `leon-vasari-effects.css`,
  `panelui-components.css`, `app.css`, or `renderer/tabs/document-pane.js`.
- Support keyboard navigation and `aria-*` labels; route announcements through
  `PK.a11y.announce`.
- Prefer 2D canvas for the graph. Use `PK.graph2d` from pk-core; do not write a
  second independent canvas engine in a view file.
- The master dashboard (`dashboard.js`) is the shell called by
  `window.PersonalKnowledge.mount(content)`. It renders ten interactive tiles,
  each with a `navigate` descriptor and a live count/summary, and delegates
  tile clicks to `PK.navigate(view)`. It must not reimplement data fetching.
