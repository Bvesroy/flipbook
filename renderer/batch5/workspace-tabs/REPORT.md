# Batch 5 / Feature 41 — `workspace-tabs` audit report

Date: 2026-11-26 · Scope: `renderer/batch5/workspace-tabs/**` only · Files inspected: `workspace-tabs.js` (1653 lines), `workspace-tabs.css` (810 lines). No files were modified: no defect was found in any of the five checked categories.

## Findings

| # | Check | Verdict | Evidence |
|---|-------|---------|----------|
| 1 | Registers `window.Batch5['workspace-tabs']` with idempotent `init(ctx)` / `destroy()` | PASS | `win` resolved to `window` at `workspace-tabs.js:17`; registration at `:1648-1649`. `api.init` (`:1623-1627`) destroys any mounted instance before creating one fresh instance, so repeated calls converge to exactly one root + one listener set; `api.destroy` (`:1628-1631`) nulls the singleton, so repeat calls are no-ops. Both UI methods carry re-entrancy guards (`init` `:317`, `destroy` `:515`). |
| 2 | All DOM under `[data-b5="workspace-tabs"]` | PASS | Single root `section.b5-wt` gets `data-b5` = `FEATURE` (`'workspace-tabs'`) at `:322-323`. Every created node is appended to that root or to a child/fragment of it (`:329-386`, `:744`, `:793`, `:1052`, `:1112`, `:1178`, `:1271`, `:1503`); `addGroup()`'s detached input goes into `this.refs.groups`, inside root (`:1503`). The only document-level attachment is `host.appendChild(root)` at `:388`. The one `document` listener (`:497-499`) adds no DOM and is removed in `destroy()`. |
| 3 | No global ID collisions | PASS | No `getElementById`, no `setAttribute('id', …)`, no literal `id=` DOM attribute anywhere. Identification uses `data-id`/`data-role`/`data-act`/`data-group` and `b5-wt-*` classes; the `.id` occurrences are plain JS model properties. |
| 4 | No unscoped CSS | PASS | 98 selectors, all beginning with `.b5-wt` (block or `b5-wt__` BEM elements); the only at-rules are `@media` wrappers containing scoped selectors. Braces balanced 100/100. |
| 5 | No `innerHTML` with untrusted text | PASS | Zero occurrences of `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `document.write`. All text is set via `el()`'s `node.textContent = String(text)` (`:58-63`) or explicit `.textContent` assignments. |

No edits were made — no defect existed in the five checked categories.

## Verbatim checks

Command (run from `renderer/batch5/workspace-tabs/`):

```
for f in $(find . -type f -name '*.js' | sort); do node --check "$f" && echo "PASS node --check $f" || echo "FAIL node --check $f"; done
```

Output:

```
PASS node --check ./workspace-tabs.js
```

Command:

```
grep -rnE 'innerHTML|outerHTML|insertAdjacentHTML|document\.write' . || echo "NONE FOUND"
```

Output:

```
NONE FOUND
```

Command:

```
grep -rnE "getElementById|setAttribute\(['\"]id['\"]|\bid[[:space:]]*=|['\"]id['\"]" .
```

Output (all matches are JS model `.id` property reads or `data-id` attribute operations — no DOM `id` attribute):

```
./workspace-tabs.js:97:    if (src.id == null || src.id === '') return null;
./workspace-tabs.js:118:    if (src.id == null || src.id === '') return null;
./workspace-tabs.js:136:      id: src.id == null ? uid('rec') : String(src.id),
./workspace-tabs.js:178:    if (!state || id == null) return null;
./workspace-tabs.js:179:    return state.tabs.find((t) => t.id === String(id)) || null;
./workspace-tabs.js:183:    if (!state || id == null) return null;
./workspace-tabs.js:184:    return (state.groups || []).find((g) => g.id === String(id)) || null;
./workspace-tabs.js:204:    const from = state.tabs.findIndex((t) => t.id === String(id));
./workspace-tabs.js:207:    const at = targetId == null ? -1 : state.tabs.findIndex((t) => t.id === String(targetId));
./workspace-tabs.js:797:        const focused = this.refs.items.querySelector(`[data-id="${CSSescape(this.focusId)}"]`);
./workspace-tabs.js:801:        const id = this.renameFocusId.slice(4);
./workspace-tabs.js:820:      row.setAttribute('aria-selected', String(tab.id === this.state.activeTabId));
./workspace-tabs.js:822:      row.setAttribute('tabindex', tab.id === roving ? '0' : '-1');
./workspace-tabs.js:828:      if (tab.id === this.state.activeTabId) row.classList.add('is-active');
./workspace-tabs.js:896:      const id = input && input.getAttribute('data-rename');
./workspace-tabs.js:912:      const id = input && input.getAttribute('data-group');
./workspace-tabs.js:979:      const at = list.findIndex((t) => t.id === this.focusId);
./workspace-tabs.js:990:      const row = this.refs.items.querySelector(`[data-id="${CSSescape(next.id)}"]`);
./workspace-tabs.js:1060:        entry.tabId ? tab.id === entry.tabId : (entry.bookId != null && tab.bookId === entry.bookId));
./workspace-tabs.js:1289:        const id = row ? row.getAttribute('data-id') : null;
./workspace-tabs.js:1331:        const id = row.getAttribute('data-id');
./workspace-tabs.js:1457:      const id = row.getAttribute('data-id');
./workspace-tabs.js:1479:          const node = this.refs.items.querySelector(`[data-id="${CSSescape(this.focusId)}"]`);
```

Command:

```
grep -rnE "setAttribute\(['\"]id['\"]|\.id[[:space:]]*=[[:space:]]*['\"]|<[^>]+[[:space:]]id=" . || echo "NONE: no DOM id attributes assigned"
```

Output:

```
NONE: no DOM id attributes assigned
```

Command (CSS scope + brace balance):

```
python3 - <<'PY'
import re
text = open('workspace-tabs.css', encoding='utf-8').read()
stripped = re.sub(r'/\*.*?\*/', '', text, flags=re.S)
selectors = []
for m in re.finditer(r'([^{}]+)\{', stripped):
    sel = m.group(1).strip()
    if not sel or sel.startswith('@'):
        continue
    selectors.append(sel)
bad = [s for s in selectors if not re.match(r'^\.b5-wt', s)]
atrules = re.findall(r'@([a-zA-Z-]+)', stripped)
print("total selectors:", len(selectors))
print("unscoped selectors:", bad if bad else "NONE")
print("at-rules:", sorted(set(atrules)))
print("braces open/close:", stripped.count('{'), stripped.count('}'))
PY
```

Output:

```
total selectors: 98
unscoped selectors: NONE
at-rules: ['media']
braces open/close: 100 100
```

Command (registration + containment anchors):

```
grep -nE "FEATURE =|OP_PREFIX =|data-b5|Batch5\['workspace-tabs'\]" workspace-tabs.js
```

Output:

```
10:   All DOM lives under [data-b5="workspace-tabs"]. All CSS classes are
18:  const FEATURE = 'workspace-tabs';
19:  const OP_PREFIX = 'batch5:' + FEATURE + ':';
323:      root.setAttribute('data-b5', FEATURE);
1649:  win.Batch5['workspace-tabs'] = api;
```

## Limits

Static audit plus `node --check` only. Per the tight scope, no DOM-stub mount test, no live Electron/Chromium render, and no other repo paths or git operations were touched.
