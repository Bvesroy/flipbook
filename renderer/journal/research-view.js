/* ============================================================================
   Journal Research Workspace & Offline Scientific Block Renderer.

   Exports `window.JournalResearchView = { create(opts), renderScientificBlock(block) }`.
   Works 100% offline with zero external CDN dependencies:
     - Math: LaTeX-like expressions -> formatted HTML/Unicode math
     - Chem: Chemical formulas, reaction equations, and SMILES/ring skeletal SVGs
     - Diagram: Flowchart/diagram DSL -> auto-laid-out SVG flowcharts
     - Research Workspace UI: Citations & Bibliography, PDF & Highlight Linker,
       Outline & Literature Review Generator, and Scientific Block Composer.
   ========================================================================== */
(() => {
  'use strict';

  const STYLE_ELEMENT_ID = 'jrv-styles';

  const GREEK = Object.freeze({
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
    zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ',
    lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', omicron: 'ο', pi: 'π', varpi: 'ϖ',
    rho: 'ρ', varrho: 'ϱ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ',
    phi: 'φ', varphi: 'ϕ', chi: 'χ', psi: 'ψ', omega: 'ω',
    Alpha: 'Α', Beta: 'Β', Gamma: 'Γ', Delta: 'Δ', Epsilon: 'Ε', Zeta: 'Ζ',
    Eta: 'Η', Theta: 'Θ', Iota: 'Ι', Kappa: 'Κ', Lambda: 'Λ', Mu: 'Μ',
    Nu: 'Ν', Xi: 'Ξ', Omicron: 'Ο', Pi: 'Π', Rho: 'Ρ', Sigma: 'Σ',
    Tau: 'Τ', Upsilon: 'Υ', Phi: 'Φ', Chi: 'Χ', Psi: 'Ψ', Omega: 'Ω'
  });

  const MATH_SYMBOLS = Object.freeze({
    sum: '∑', prod: '∏', coprod: '∐', int: '∫', iint: '∬', iiint: '∭', oint: '∮',
    infty: '∞', partial: '∂', nabla: '∇', forall: '∀', exists: '∃', nexists: '∄',
    in: '∈', notin: '∉', ni: '∋', subset: '⊂', subseteq: '⊆', supset: '⊃',
    supseteq: '⊇', cup: '∪', cap: '∩', emptyset: '∅', varnothing: '∅',
    pm: '±', mp: '∓', times: '×', div: '÷', cdot: '·', ast: '∗', star: '⋆',
    circ: '∘', bullet: '•', oplus: '⊕', otimes: '⊗',
    leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠',
    approx: '≈', equiv: '≡', sim: '∼', simeq: '≃', cong: '≅', propto: '∝',
    ll: '≪', gg: '≫', perp: '⊥', parallel: '∥', angle: '∠',
    rightarrow: '→', to: '→', leftarrow: '←', leftrightarrow: '↔',
    Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', mapsto: '↦',
    uparrow: '↑', downarrow: '↓', land: '∧', lor: '∨', neg: '¬', lnot: '¬',
    therefore: '∴', because: '∵', cdots: '⋯', ldots: '…', vdots: '⋮', ddots: '⋱',
    prime: '′', deg: '°', hbar: 'ℏ', ell: 'ℓ', wp: '℘', Re: 'ℜ', Im: 'ℑ', aleph: 'ℵ'
  });

  const BLACKBOARD = Object.freeze({
    R: 'ℝ', N: 'ℕ', Z: 'ℤ', Q: 'ℚ', C: 'ℂ', P: 'ℙ', H: 'ℍ', E: '𝔼'
  });

  const MATH_FUNCS = new Set([
    'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan',
    'sinh', 'cosh', 'tanh', 'log', 'ln', 'exp', 'lim', 'sup', 'inf',
    'max', 'min', 'arg', 'det', 'dim', 'ker', 'gcd', 'lcm', 'deg', 'Pr'
  ]);

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function ensureStyles() {
    if (typeof document === 'undefined') return;
    if (document.getElementById(STYLE_ELEMENT_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ELEMENT_ID;
    style.textContent = `
      .jrv {
        display: flex;
        flex-direction: column;
        gap: 12px;
        height: 100%;
        min-height: 0;
        color: var(--fg-primary, #e6e8ec);
        font-family: var(--font-ui, system-ui, sans-serif);
        font-size: var(--text-sm, 12px);
      }
      .jrv__head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding-bottom: 8px;
        border-bottom: 1px solid var(--border-hairline, rgba(128,128,128,0.22));
      }
      .jrv__title {
        margin: 0;
        font-size: 13px;
        font-weight: 600;
      }
      .jrv__ctx {
        font-size: 11px;
        color: var(--fg-tertiary, #8d93a1);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .jrv__tabs {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 4px;
      }
      .jrv__tab {
        padding: 6px 4px;
        border: 1px solid var(--border-hairline, rgba(128,128,128,0.22));
        border-radius: var(--radius-sm, 4px);
        background: var(--bg-input, rgba(128,128,128,0.08));
        color: var(--fg-secondary, #b2b7c2);
        font: inherit;
        font-size: 11px;
        font-weight: 500;
        cursor: pointer;
        text-align: center;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .jrv__tab:hover {
        color: var(--fg-primary, #e6e8ec);
        background: var(--bg-hover, rgba(128,128,128,0.16));
      }
      .jrv__tab.is-active {
        background: var(--accent, #5b8cff);
        border-color: var(--accent, #5b8cff);
        color: var(--fg-on-accent, #ffffff);
      }
      .jrv__body {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 12px;
        padding-right: 2px;
      }
      .jrv__card {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 10px;
        border-radius: var(--radius-md, 6px);
        background: var(--bg-raised, rgba(128,128,128,0.08));
        border: 1px solid var(--border-hairline, rgba(128,128,128,0.22));
      }
      .jrv__row {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      .jrv__row--between {
        justify-content: space-between;
      }
      .jrv__grid2 {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 6px;
      }
      .jrv__input,
      .jrv__select,
      .jrv__textarea {
        width: 100%;
        box-sizing: border-box;
        padding: 6px 8px;
        border: 1px solid var(--border-hairline, rgba(128,128,128,0.25));
        border-radius: var(--radius-sm, 4px);
        background: var(--bg-input, rgba(0,0,0,0.18));
        color: var(--fg-primary, #e6e8ec);
        font: inherit;
        font-size: 12px;
      }
      .jrv__textarea {
        resize: vertical;
        min-height: 64px;
        line-height: 1.45;
      }
      .jrv__textarea--mono {
        font-family: var(--font-mono, ui-monospace, monospace);
        font-size: 11.5px;
      }
      .jrv__btn {
        padding: 5px 9px;
        border: 1px solid var(--border-hairline, rgba(128,128,128,0.28));
        border-radius: var(--radius-sm, 4px);
        background: var(--bg-input, rgba(128,128,128,0.12));
        color: var(--fg-primary, #e6e8ec);
        font: inherit;
        font-size: 11px;
        font-weight: 500;
        cursor: pointer;
        white-space: nowrap;
      }
      .jrv__btn:hover {
        background: var(--bg-hover, rgba(128,128,128,0.22));
      }
      .jrv__btn--primary {
        background: var(--accent, #5b8cff);
        border-color: var(--accent, #5b8cff);
        color: var(--fg-on-accent, #ffffff);
      }
      .jrv__btn--primary:hover {
        filter: brightness(1.08);
      }
      .jrv__btn--danger {
        color: #f87171;
      }
      .jrv__btn:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }
      .jrv__badge {
        display: inline-block;
        padding: 1px 6px;
        border-radius: 999px;
        font-size: 10px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.03em;
        background: rgba(91, 140, 255, 0.16);
        color: var(--accent, #7aa2ff);
      }
      .jrv__muted {
        color: var(--fg-tertiary, #8d93a1);
        font-size: 11px;
      }
      .jrv__list {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .jrv__item {
        display: flex;
        flex-direction: column;
        gap: 5px;
        padding: 8px;
        border-radius: var(--radius-sm, 4px);
        border: 1px solid var(--border-hairline, rgba(128,128,128,0.2));
        background: rgba(128,128,128,0.04);
      }
      .jrv__item.is-selected {
        border-color: var(--accent, #5b8cff);
        background: rgba(91, 140, 255, 0.08);
      }
      .jrv__item-title {
        font-weight: 600;
        font-size: 12px;
        color: var(--fg-primary, #e6e8ec);
      }
      .jrv__quote {
        padding: 5px 8px;
        border-left: 2px solid var(--accent, #5b8cff);
        font-size: 11px;
        color: var(--fg-secondary, #b2b7c2);
        background: rgba(128,128,128,0.06);
      }
      .jrv__preview {
        padding: 10px;
        border-radius: var(--radius-md, 6px);
        border: 1px dashed var(--border-strong, rgba(128,128,128,0.35));
        background: var(--bg-surface, rgba(0,0,0,0.14));
        overflow-x: auto;
      }
      /* Scientific block rendering */
      .jrv-sci-block {
        font-size: 14px;
        line-height: 1.5;
        color: var(--fg-primary, #e6e8ec);
      }
      .jrv-math {
        font-family: var(--font-reader, Georgia, 'Times New Roman', serif);
        display: inline-flex;
        flex-direction: column;
        gap: 4px;
        align-items: flex-start;
      }
      .jrv-math__line {
        display: inline-flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 2px;
      }
      .jrv-math__frac {
        display: inline-flex;
        flex-direction: column;
        align-items: center;
        vertical-align: middle;
        margin: 0 3px;
        font-size: 0.88em;
        line-height: 1.15;
      }
      .jrv-math__num {
        padding: 0 4px 2px;
        border-bottom: 1px solid currentColor;
      }
      .jrv-math__den {
        padding: 2px 4px 0;
      }
      .jrv-math__sqrt {
        display: inline-flex;
        align-items: baseline;
      }
      .jrv-math__rad {
        font-size: 1.1em;
        margin-right: 1px;
      }
      .jrv-math__radicand {
        border-top: 1px solid currentColor;
        padding: 0 3px;
      }
      .jrv-math__matrix {
        display: inline-grid;
        gap: 3px 10px;
        padding: 3px 7px;
        border-left: 1.5px solid currentColor;
        border-right: 1.5px solid currentColor;
        border-radius: 4px;
        vertical-align: middle;
      }
      .jrv-math__op {
        margin: 0 2px;
        font-style: normal;
      }
      .jrv-math__var {
        font-style: italic;
      }
      .jrv-chem {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 6px;
      }
      .jrv-chem__formula {
        font-family: var(--font-ui, system-ui, sans-serif);
        font-size: 15px;
        font-weight: 500;
        letter-spacing: 0.01em;
      }
      .jrv-chem__svg svg,
      .jrv-diagram svg {
        display: block;
        max-width: 100%;
        height: auto;
      }
      .jrv-chip {
        padding: 2px 7px;
        border-radius: 999px;
        border: 1px solid var(--border-hairline, rgba(128,128,128,0.28));
        background: transparent;
        color: var(--fg-secondary, #b2b7c2);
        font: inherit;
        font-size: 10.5px;
        cursor: pointer;
      }
      .jrv-chip:hover {
        border-color: var(--accent, #5b8cff);
        color: var(--fg-primary, #e6e8ec);
      }
    `;
    document.head.appendChild(style);
  }

  // ==========================================================================
  // 1. Offline Math Renderer (LaTeX-like -> HTML/Unicode)
  // ==========================================================================

  function readBracedGroup(src, idx) {
    if (src[idx] !== '{') return null;
    let depth = 0;
    let i = idx;
    while (i < src.length) {
      if (src[i] === '\\') {
        i += 2;
        continue;
      }
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          return { content: src.slice(idx + 1, i), next: i + 1 };
        }
      }
      i += 1;
    }
    return { content: src.slice(idx + 1), next: src.length };
  }

  function readBracketGroup(src, idx) {
    if (src[idx] !== '[') return null;
    const end = src.indexOf(']', idx + 1);
    if (end === -1) return null;
    return { content: src.slice(idx + 1, end), next: end + 1 };
  }

  function readScriptArg(src, idx) {
    while (idx < src.length && src[idx] === ' ') idx += 1;
    if (idx >= src.length) return { content: '', next: idx };
    if (src[idx] === '{') return readBracedGroup(src, idx);
    if (src[idx] === '\\') {
      const m = src.slice(idx + 1).match(/^[A-Za-z]+/);
      if (m) return { content: `\\${m[0]}`, next: idx + 1 + m[0].length };
    }
    return { content: src[idx], next: idx + 1 };
  }

  function renderMathExpr(expr) {
    let out = '';
    let i = 0;
    const s = String(expr || '').trim();

    while (i < s.length) {
      const ch = s[i];

      if (ch === '\\') {
        const rest = s.slice(i + 1);
        const cmdMatch = rest.match(/^([A-Za-z]+|[{}\\,%!;\s])/);
        if (!cmdMatch) {
          out += '\\';
          i += 1;
          continue;
        }
        const cmd = cmdMatch[1];
        i += 1 + cmd.length;

        if (cmd === 'left' || cmd === 'right') {
          while (i < s.length && s[i] === ' ') i += 1;
          if (i < s.length) {
            if (s[i] === '.') {
              i += 1;
            } else if (s[i] === '\\' && (s[i + 1] === '{' || s[i + 1] === '}')) {
              out += s[i + 1];
              i += 2;
            } else {
              out += escapeHtml(s[i]);
              i += 1;
            }
          }
          continue;
        }
        if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac') {
          while (i < s.length && s[i] === ' ') i += 1;
          const num = s[i] === '{' ? readBracedGroup(s, i) : readScriptArg(s, i);
          i = num ? num.next : i;
          while (i < s.length && s[i] === ' ') i += 1;
          const den = s[i] === '{' ? readBracedGroup(s, i) : readScriptArg(s, i);
          i = den ? den.next : i;
          out += `<span class="jrv-math__frac"><span class="jrv-math__num">${renderMathExpr(num ? num.content : '')}</span><span class="jrv-math__den">${renderMathExpr(den ? den.content : '')}</span></span>`;
          continue;
        }
        if (cmd === 'sqrt') {
          while (i < s.length && s[i] === ' ') i += 1;
          const root = readBracketGroup(s, i);
          if (root) i = root.next;
          while (i < s.length && s[i] === ' ') i += 1;
          const body = s[i] === '{' ? readBracedGroup(s, i) : readScriptArg(s, i);
          i = body ? body.next : i;
          const sup = root ? `<sup>${renderMathExpr(root.content)}</sup>` : '';
          out += `<span class="jrv-math__sqrt">${sup}<span class="jrv-math__rad">√</span><span class="jrv-math__radicand">${renderMathExpr(body ? body.content : '')}</span></span>`;
          continue;
        }
        if (cmd === 'text' || cmd === 'mathrm' || cmd === 'operatorname') {
          while (i < s.length && s[i] === ' ') i += 1;
          const grp = readBracedGroup(s, i);
          if (grp) {
            i = grp.next;
            out += `<span>${escapeHtml(grp.content)}</span>`;
          }
          continue;
        }
        if (cmd === 'mathbf' || cmd === 'boldsymbol' || cmd === 'vec') {
          while (i < s.length && s[i] === ' ') i += 1;
          const grp = readBracedGroup(s, i);
          if (grp) {
            i = grp.next;
            const arrow = cmd === 'vec' ? '→' : '';
            out += `<strong>${renderMathExpr(grp.content)}${arrow}</strong>`;
          }
          continue;
        }
        if (cmd === 'mathbb') {
          while (i < s.length && s[i] === ' ') i += 1;
          const grp = readBracedGroup(s, i);
          if (grp) {
            i = grp.next;
            const mapped = grp.content.split('').map((c) => BLACKBOARD[c] || c).join('');
            out += `<span>${escapeHtml(mapped)}</span>`;
          }
          continue;
        }
        if (cmd === 'bar' || cmd === 'overline') {
          while (i < s.length && s[i] === ' ') i += 1;
          const grp = readBracedGroup(s, i) || readScriptArg(s, i);
          i = grp.next;
          out += `<span style="text-decoration:overline">${renderMathExpr(grp.content)}</span>`;
          continue;
        }
        if (cmd === 'hat') {
          while (i < s.length && s[i] === ' ') i += 1;
          const grp = readBracedGroup(s, i) || readScriptArg(s, i);
          i = grp.next;
          out += `${renderMathExpr(grp.content)}\u0302`;
          continue;
        }
        if (cmd === 'begin') {
          const env = readBracedGroup(s, i);
          if (env) {
            i = env.next;
            const endTag = `\\end{${env.content}}`;
            const endIdx = s.indexOf(endTag, i);
            const inner = endIdx === -1 ? s.slice(i) : s.slice(i, endIdx);
            i = endIdx === -1 ? s.length : endIdx + endTag.length;
            out += renderMathEnvironment(env.content, inner);
            continue;
          }
        }
        if (GREEK[cmd]) {
          out += `<span class="jrv-math__var">${GREEK[cmd]}</span>`;
          continue;
        }
        if (MATH_SYMBOLS[cmd]) {
          out += `<span class="jrv-math__op">${MATH_SYMBOLS[cmd]}</span>`;
          continue;
        }
        if (MATH_FUNCS.has(cmd)) {
          out += `<span class="jrv-math__op">${escapeHtml(cmd)}</span>`;
          continue;
        }
        if (cmd === '{' || cmd === '}' || cmd === '%') {
          out += escapeHtml(cmd);
          continue;
        }
        if (cmd === ',' || cmd === ';' || cmd === ' ') {
          out += '&thinsp;';
          continue;
        }
        out += escapeHtml(cmd);
        continue;
      }

      if (ch === '^') {
        const arg = readScriptArg(s, i + 1);
        i = arg.next;
        out += `<sup>${renderMathExpr(arg.content)}</sup>`;
        continue;
      }

      if (ch === '_') {
        const arg = readScriptArg(s, i + 1);
        i = arg.next;
        out += `<sub>${renderMathExpr(arg.content)}</sub>`;
        continue;
      }

      if (ch === '{') {
        const grp = readBracedGroup(s, i);
        if (grp) {
          i = grp.next;
          out += renderMathExpr(grp.content);
          continue;
        }
      }

      if (ch === '+' || ch === '-' || ch === '=' || ch === '<' || ch === '>') {
        out += `<span class="jrv-math__op">${ch === '-' ? '−' : escapeHtml(ch)}</span>`;
        i += 1;
        continue;
      }

      if (/[A-Za-z]/.test(ch)) {
        out += `<span class="jrv-math__var">${escapeHtml(ch)}</span>`;
        i += 1;
        continue;
      }

      out += escapeHtml(ch);
      i += 1;
    }
    return out;
  }

  function renderMathEnvironment(envName, inner) {
    const rows = inner.split(/\\\\/).map((r) => r.trim()).filter(Boolean);
    if (envName.includes('matrix')) {
      const parsedRows = rows.map((r) => r.split('&').map((c) => renderMathExpr(c.trim())));
      const cols = Math.max(1, ...parsedRows.map((r) => r.length));
      const cellsHtml = parsedRows
        .map((r) => {
          const padded = [...r];
          while (padded.length < cols) padded.push('');
          return padded.map((cell) => `<span>${cell}</span>`).join('');
        })
        .join('');
      return `<span class="jrv-math__matrix" style="grid-template-columns:repeat(${cols}, auto)">${cellsHtml}</span>`;
    }
    return rows.map((r) => `<span class="jrv-math__line">${renderMathExpr(r.replace(/&/g, ' '))}</span>`).join('');
  }

  function renderMathHtml(rawText) {
    let text = String(rawText || '').trim();
    text = text.replace(/^\$\$|\$\$$/g, '').replace(/^\$|\$$/g, '').replace(/^\\\[|\\\]$/g, '').trim();
    if (/\\begin\{/.test(text)) {
      return `<div class="jrv-math">${renderMathExpr(text)}</div>`;
    }
    const lines = text.split(/\r?\n|\\\\/).map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) return '<div class="jrv-math jrv__muted">(empty math)</div>';
    return `<div class="jrv-math">${lines.map((l) => `<div class="jrv-math__line">${renderMathExpr(l)}</div>`).join('')}</div>`;
  }

  // ==========================================================================
  // 2. Offline Chemistry Renderer (Formulas + Inline SVG Skeletal Structures)
  // ==========================================================================

  const NAMED_SMILES = Object.freeze({
    benzene: 'c1ccccc1',
    cyclohexane: 'C1CCCCC1',
    cyclopentane: 'C1CCCC1',
    cyclobutane: 'C1CCC1',
    cyclopropane: 'C1CC1',
    pyridine: 'c1ccncc1',
    pyrrole: 'c1cc[nH]c1',
    furan: 'c1ccoc1',
    thiophene: 'c1ccsc1',
    naphthalene: 'c1ccc2ccccc2c1',
    ethanol: 'CCO',
    acetic_acid: 'CC(=O)O',
    acetone: 'CC(=O)C',
    acetaldehyde: 'CC=O',
    formaldehyde: 'C=O',
    methanol: 'CO'
  });

  function isLikelySmilesOrStructure(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return false;
    const lower = trimmed.toLowerCase();
    if (lower.startsWith('smiles:')) return true;
    if (NAMED_SMILES[lower.replace(/\s+/g, '_')]) return true;
    if (/\s/.test(trimmed)) return false;
    if (/c1ccccc1|C1CCCCC1|C1CCCC1|c1ccncc1|c1ccoc1|c1ccsc1|c1ccc2ccccc2c1/.test(trimmed)) return true;
    if (/[=#()]/.test(trimmed) && /^[A-Za-z0-9@+\-[\]()=#:.\\/]+$/.test(trimmed)) return true;
    if (/^[CNOSPFIBrl]+\-[CNOSPFIBrl=]+/.test(trimmed)) return true;
    return false;
  }

  function parseSmilesToGraph(rawInput) {
    let smiles = String(rawInput || '').trim();
    if (smiles.toLowerCase().startsWith('smiles:')) {
      smiles = smiles.slice(7).trim();
    }
    const namedKey = smiles.toLowerCase().replace(/\s+/g, '_');
    if (NAMED_SMILES[namedKey]) {
      smiles = NAMED_SMILES[namedKey];
    }

    const atoms = [];
    const bonds = [];
    const stack = [];
    const rings = new Map();
    let prevIdx = -1;
    let nextOrder = 1;
    let i = 0;

    while (i < smiles.length) {
      const ch = smiles[i];
      if (ch === '-') { nextOrder = 1; i += 1; continue; }
      if (ch === '=') { nextOrder = 2; i += 1; continue; }
      if (ch === '#') { nextOrder = 3; i += 1; continue; }
      if (ch === ':') { nextOrder = 1.5; i += 1; continue; }
      if (ch === '(') {
        stack.push(prevIdx);
        i += 1;
        continue;
      }
      if (ch === ')') {
        prevIdx = stack.length ? stack.pop() : prevIdx;
        nextOrder = 1;
        i += 1;
        continue;
      }
      if (/[0-9]/.test(ch)) {
        if (rings.has(ch)) {
          const other = rings.get(ch);
          rings.delete(ch);
          if (other !== prevIdx && prevIdx >= 0) {
            const aromatic = atoms[other].aromatic && atoms[prevIdx].aromatic;
            bonds.push({ a: other, b: prevIdx, order: nextOrder > 1 ? nextOrder : (aromatic ? 1.5 : 1) });
          }
        } else if (prevIdx >= 0) {
          rings.set(ch, prevIdx);
        }
        nextOrder = 1;
        i += 1;
        continue;
      }

      let label = '';
      let aromatic = false;
      if (ch === '[') {
        const end = smiles.indexOf(']', i + 1);
        if (end !== -1) {
          label = smiles.slice(i + 1, end);
          aromatic = /^[a-z]/.test(label);
          i = end + 1;
        } else {
          i += 1;
          continue;
        }
      } else if (smiles.slice(i, i + 2) === 'Cl' || smiles.slice(i, i + 2) === 'Br') {
        label = smiles.slice(i, i + 2);
        i += 2;
      } else if (/[A-Za-z]/.test(ch)) {
        aromatic = ch === ch.toLowerCase();
        label = ch.toUpperCase();
        i += 1;
      } else {
        i += 1;
        continue;
      }

      const idx = atoms.length;
      atoms.push({ idx, label, aromatic });
      if (prevIdx >= 0) {
        const bondOrder = nextOrder > 1 ? nextOrder : (aromatic && atoms[prevIdx].aromatic ? 1.5 : 1);
        bonds.push({ a: prevIdx, b: idx, order: bondOrder });
      }
      prevIdx = idx;
      nextOrder = 1;
    }

    return { atoms, bonds };
  }

  function layoutMoleculeGraph(graph) {
    const { atoms, bonds } = graph;
    const n = atoms.length;
    if (n === 0) return { coords: [], rings: [] };

    const adj = Array.from({ length: n }, () => []);
    for (const b of bonds) {
      adj[b.a].push(b.b);
      adj[b.b].push(b.a);
    }

    const coords = new Array(n).fill(null);
    const bondLen = 36;

    // Detect simple single/fused rings via BFS shortest cycle from back-edges
    const visited = new Array(n).fill(false);
    const parent = new Array(n).fill(-1);
    const depth = new Array(n).fill(0);
    const ringCycles = [];

    // Special fast path for pure single ring (e.g. benzene, cyclohexane, cyclopentane)
    if (n >= 3 && n <= 8 && bonds.length === n && adj.every((nbrs) => nbrs.length === 2)) {
      const ordered = [0];
      let curr = adj[0][0];
      let prev = 0;
      while (curr !== 0 && ordered.length < n) {
        ordered.push(curr);
        const next = adj[curr].find((x) => x !== prev);
        prev = curr;
        curr = next;
      }
      if (ordered.length === n) {
        const radius = bondLen / (2 * Math.sin(Math.PI / n));
        for (let k = 0; k < n; k += 1) {
          const angle = -Math.PI / 2 + (2 * Math.PI * k) / n;
          coords[ordered[k]] = { x: radius * Math.cos(angle), y: radius * Math.sin(angle) };
        }
        ringCycles.push(ordered);
        return { coords, rings: ringCycles };
      }
    }

    // General DFS/BFS tree + zig-zag placement
    function placeFrom(u, angle) {
      visited[u] = true;
      const children = adj[u].filter((v) => !visited[v]);
      children.forEach((v, idx) => {
        parent[v] = u;
        depth[v] = depth[u] + 1;
        const spread = children.length === 1
          ? (depth[u] % 2 === 0 ? -Math.PI / 6 : Math.PI / 6)
          : ((idx - (children.length - 1) / 2) * (Math.PI / 2.2));
        const nextAngle = angle + spread;
        coords[v] = {
          x: coords[u].x + bondLen * Math.cos(nextAngle),
          y: coords[u].y + bondLen * Math.sin(nextAngle)
        };
        placeFrom(v, nextAngle);
      });
    }

    coords[0] = { x: 0, y: 0 };
    placeFrom(0, 0);

    // Handle any disconnected components
    for (let i = 0; i < n; i += 1) {
      if (!coords[i]) {
        coords[i] = { x: i * bondLen, y: 0 };
      }
    }

    return { coords, rings: ringCycles };
  }

  function renderMoleculeSvg(rawInput) {
    const graph = parseSmilesToGraph(rawInput);
    if (!graph.atoms.length) {
      return `<span class="jrv__muted">Invalid structure: ${escapeHtml(rawInput)}</span>`;
    }
    const { coords, rings } = layoutMoleculeGraph(graph);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const c of coords) {
      if (c.x < minX) minX = c.x;
      if (c.y < minY) minY = c.y;
      if (c.x > maxX) maxX = c.x;
      if (c.y > maxY) maxY = c.y;
    }
    const pad = 26;
    const vbX = (minX - pad).toFixed(1);
    const vbY = (minY - pad).toFixed(1);
    const vbW = Math.max(80, maxX - minX + pad * 2).toFixed(1);
    const vbH = Math.max(64, maxY - minY + pad * 2).toFixed(1);

    const lines = [];
    const isSingleAromaticRing = rings.length === 1 && rings[0].every((idx) => graph.atoms[idx].aromatic);

    for (const b of graph.bonds) {
      const p1 = coords[b.a];
      const p2 = coords[b.b];
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;

      if (b.order === 2) {
        const off = 2.6;
        lines.push(`<line x1="${(p1.x + nx * off).toFixed(1)}" y1="${(p1.y + ny * off).toFixed(1)}" x2="${(p2.x + nx * off).toFixed(1)}" y2="${(p2.y + ny * off).toFixed(1)}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>`);
        lines.push(`<line x1="${(p1.x - nx * off).toFixed(1)}" y1="${(p1.y - ny * off).toFixed(1)}" x2="${(p2.x - nx * off).toFixed(1)}" y2="${(p2.y - ny * off).toFixed(1)}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>`);
      } else if (b.order === 3) {
        const off = 3.2;
        lines.push(`<line x1="${p1.x.toFixed(1)}" y1="${p1.y.toFixed(1)}" x2="${p2.x.toFixed(1)}" y2="${p2.y.toFixed(1)}" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>`);
        lines.push(`<line x1="${(p1.x + nx * off).toFixed(1)}" y1="${(p1.y + ny * off).toFixed(1)}" x2="${(p2.x + nx * off).toFixed(1)}" y2="${(p2.y + ny * off).toFixed(1)}" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>`);
        lines.push(`<line x1="${(p1.x - nx * off).toFixed(1)}" y1="${(p1.y - ny * off).toFixed(1)}" x2="${(p2.x - nx * off).toFixed(1)}" y2="${(p2.y - ny * off).toFixed(1)}" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>`);
      } else {
        lines.push(`<line x1="${p1.x.toFixed(1)}" y1="${p1.y.toFixed(1)}" x2="${p2.x.toFixed(1)}" y2="${p2.y.toFixed(1)}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>`);
      }
    }

    if (isSingleAromaticRing) {
      const cx = rings[0].reduce((acc, idx) => acc + coords[idx].x, 0) / rings[0].length;
      const cy = rings[0].reduce((acc, idx) => acc + coords[idx].y, 0) / rings[0].length;
      const r = Math.hypot(coords[rings[0][0]].x - cx, coords[rings[0][0]].y - cy) * 0.58;
      lines.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray="3 2"/>`);
    }

    const atomLabels = [];
    for (const atom of graph.atoms) {
      const showLabel = atom.label !== 'C' || graph.atoms.length === 1;
      if (!showLabel) continue;
      const c = coords[atom.idx];
      const fill = atom.label === 'O' ? '#ef4444' : atom.label === 'N' ? '#60a5fa' : atom.label === 'S' ? '#eab308' : 'currentColor';
      atomLabels.push(`<circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="8.5" fill="var(--bg-surface, #1b1f27)"/>`);
      atomLabels.push(`<text x="${c.x.toFixed(1)}" y="${(c.y + 4).toFixed(1)}" text-anchor="middle" font-size="11.5" font-weight="600" font-family="system-ui, sans-serif" fill="${fill}">${escapeHtml(atom.label)}</text>`);
    }

    return `<svg viewBox="${vbX} ${vbY} ${vbW} ${vbH}" width="${Math.min(260, Number(vbW))}" height="${Math.min(180, Number(vbH))}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Chemical structure ${escapeHtml(rawInput)}">${lines.join('')}${atomLabels.join('')}</svg>`;
  }

  function renderChemFormulaHtml(raw) {
    let text = escapeHtml(String(raw || '').trim());
    text = text
      .replace(/&lt;=&gt;|&lt;-&gt;|<=>|<->/g, ' ⇌ ')
      .replace(/--&gt;|-&gt;|=&gt;/g, ' → ')
      .replace(/&lt;-/g, ' ← ');

    // Charges like ^2-, ^+, ^3+
    text = text.replace(/\^([0-9]*[+-])/g, '<sup>$1</sup>');
    // Subscripts on element/group counts (letters or closing paren followed by digits)
    text = text.replace(/([A-Za-z\)])(\d+)/g, '$1<sub>$2</sub>');
    return `<div class="jrv-chem__formula">${text}</div>`;
  }

  function renderChemHtml(rawText) {
    const lines = String(rawText || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (!lines.length) return '<div class="jrv-chem jrv__muted">(empty chemistry block)</div>';
    const parts = lines.map((line) => {
      if (isLikelySmilesOrStructure(line)) {
        return `<div class="jrv-chem__svg">${renderMoleculeSvg(line)}</div><div class="jrv__muted">${escapeHtml(line)}</div>`;
      }
      return renderChemFormulaHtml(line);
    });
    return `<div class="jrv-chem">${parts.join('')}</div>`;
  }

  // ==========================================================================
  // 3. Offline Flowchart / Diagram DSL -> Auto-Laid-Out SVG
  // ==========================================================================

  function parseDiagramNodeToken(token) {
    const t = String(token || '').trim();
    if (!t) return null;
    let m;
    if ((m = t.match(/^([A-Za-z0-9_.-]+)\(\((.+)\)\)$/))) {
      return { id: m[1], label: m[2].trim(), shape: 'circle' };
    }
    if ((m = t.match(/^([A-Za-z0-9_.-]+)\(\[(.+)\]\)$/))) {
      return { id: m[1], label: m[2].trim(), shape: 'pill' };
    }
    if ((m = t.match(/^([A-Za-z0-9_.-]+)\{(.+)\}$/))) {
      return { id: m[1], label: m[2].trim(), shape: 'diamond' };
    }
    if ((m = t.match(/^([A-Za-z0-9_.-]+)\[(.+)\]$/))) {
      return { id: m[1], label: m[2].trim(), shape: 'rect' };
    }
    if ((m = t.match(/^([A-Za-z0-9_.-]+)\((.+)\)$/))) {
      return { id: m[1], label: m[2].trim(), shape: 'pill' };
    }
    if ((m = t.match(/^([A-Za-z0-9_.-]+)$/))) {
      return { id: m[1], label: m[1], shape: 'rect' };
    }
    return { id: t, label: t, shape: 'rect' };
  }

  function parseDiagramDsl(rawText) {
    const lines = String(rawText || '')
      .split(/\r?\n|;/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('%%') && !l.startsWith('//'));

    let direction = 'TD';
    const nodes = new Map();
    const edges = [];

    const ensureNode = (spec) => {
      if (!spec) return null;
      if (!nodes.has(spec.id)) {
        nodes.set(spec.id, { ...spec });
      } else {
        const existing = nodes.get(spec.id);
        if (spec.label !== spec.id) existing.label = spec.label;
        if (spec.shape !== 'rect') existing.shape = spec.shape;
      }
      return nodes.get(spec.id);
    };

    for (const line of lines) {
      const dirMatch = line.match(/^(?:flowchart|graph)\s+(TD|TB|LR|RL)\b/i);
      if (dirMatch) {
        direction = dirMatch[1].toUpperCase().startsWith('L') || dirMatch[1].toUpperCase().startsWith('R') ? 'LR' : 'TD';
        continue;
      }

      // Split chained edges like A[Start] --> B{Decision} --> C[End]
      const edgePattern = /\s*(?:--\|([^|]+)\||->\|([^|]+)\||--\s+([^->]+?)\s+-->|-->|->|==>|\.-+>)\s*/g;
      const tokens = [];
      const edgeLabels = [];
      let lastIdx = 0;
      let match;
      while ((match = edgePattern.exec(line)) !== null) {
        tokens.push(line.slice(lastIdx, match.index).trim());
        edgeLabels.push((match[1] || match[2] || match[3] || '').trim());
        lastIdx = match.index + match[0].length;
      }
      tokens.push(line.slice(lastIdx).trim());

      if (tokens.length === 1) {
        ensureNode(parseDiagramNodeToken(tokens[0]));
      } else {
        for (let k = 0; k < tokens.length - 1; k += 1) {
          const from = ensureNode(parseDiagramNodeToken(tokens[k]));
          const to = ensureNode(parseDiagramNodeToken(tokens[k + 1]));
          if (from && to) {
            edges.push({ from: from.id, to: to.id, label: edgeLabels[k] || '' });
          }
        }
      }
    }

    return { direction, nodes: Array.from(nodes.values()), edges };
  }

  function renderDiagramSvg(rawText) {
    const { direction, nodes, edges } = parseDiagramDsl(rawText);
    if (!nodes.length) {
      return '<div class="jrv-diagram jrv__muted">(empty diagram)</div>';
    }

    const inDeg = new Map(nodes.map((n) => [n.id, 0]));
    const outMap = new Map(nodes.map((n) => [n.id, []]));
    for (const e of edges) {
      if (outMap.has(e.from) && inDeg.has(e.to)) {
        outMap.get(e.from).push(e.to);
        inDeg.set(e.to, inDeg.get(e.to) + 1);
      }
    }

    // BFS layering
    const layerOf = new Map();
    const queue = [];
    for (const n of nodes) {
      if (inDeg.get(n.id) === 0) {
        layerOf.set(n.id, 0);
        queue.push(n.id);
      }
    }
    if (!queue.length) {
      layerOf.set(nodes[0].id, 0);
      queue.push(nodes[0].id);
    }

    let qi = 0;
    while (qi < queue.length) {
      const u = queue[qi++];
      const uLayer = layerOf.get(u) || 0;
      for (const v of outMap.get(u) || []) {
        if (!layerOf.has(v)) {
          layerOf.set(v, uLayer + 1);
          queue.push(v);
        }
      }
    }
    for (const n of nodes) {
      if (!layerOf.has(n.id)) layerOf.set(n.id, 0);
    }

    const layers = [];
    for (const n of nodes) {
      const l = layerOf.get(n.id);
      if (!layers[l]) layers[l] = [];
      layers[l].push(n);
    }

    // Compute node dimensions
    for (const n of nodes) {
      const textW = Math.max(44, n.label.length * 7.2);
      if (n.shape === 'diamond') {
        n.w = Math.max(84, textW + 34);
        n.h = 54;
      } else if (n.shape === 'circle') {
        const d = Math.max(52, textW + 18);
        n.w = d;
        n.h = d;
      } else {
        n.w = Math.max(76, textW + 24);
        n.h = 36;
      }
    }

    const gapMain = 42;
    const gapCross = 24;
    const pad = 18;
    const isLR = direction === 'LR';

    const layerSizes = layers.map((grp) => ({
      main: Math.max(...grp.map((n) => (isLR ? n.w : n.h))),
      cross: grp.reduce((acc, n) => acc + (isLR ? n.h : n.w), 0) + gapCross * Math.max(0, grp.length - 1)
    }));
    const maxCross = Math.max(...layerSizes.map((s) => s.cross), 80);

    let mainCursor = pad;
    const posMap = new Map();
    layers.forEach((grp, li) => {
      const lSize = layerSizes[li];
      let crossCursor = pad + (maxCross - lSize.cross) / 2;
      for (const n of grp) {
        if (isLR) {
          posMap.set(n.id, {
            x: mainCursor + (lSize.main - n.w) / 2,
            y: crossCursor,
            cx: mainCursor + lSize.main / 2,
            cy: crossCursor + n.h / 2
          });
          crossCursor += n.h + gapCross;
        } else {
          posMap.set(n.id, {
            x: crossCursor,
            y: mainCursor + (lSize.main - n.h) / 2,
            cx: crossCursor + n.w / 2,
            cy: mainCursor + lSize.main / 2
          });
          crossCursor += n.w + gapCross;
        }
      }
      mainCursor += lSize.main + gapMain;
    });

    const svgW = isLR ? mainCursor - gapMain + pad : maxCross + pad * 2;
    const svgH = isLR ? maxCross + pad * 2 : mainCursor - gapMain + pad;
    const markerId = `jrv-arrow-${Math.random().toString(36).slice(2, 8)}`;

    const edgeEls = edges.map((e) => {
      const a = nodes.find((n) => n.id === e.from);
      const b = nodes.find((n) => n.id === e.to);
      if (!a || !b) return '';
      const pa = posMap.get(a.id);
      const pb = posMap.get(b.id);
      let x1 = pa.cx;
      let y1 = pa.cy;
      let x2 = pb.cx;
      let y2 = pb.cy;

      if (isLR) {
        x1 = pa.x + a.w;
        x2 = pb.x;
      } else {
        y1 = pa.y + a.h;
        y2 = pb.y;
      }

      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      const d = isLR
        ? `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${mx.toFixed(1)} ${y1.toFixed(1)}, ${mx.toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`
        : `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${x1.toFixed(1)} ${my.toFixed(1)}, ${x2.toFixed(1)} ${my.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;

      let labelEl = '';
      if (e.label) {
        labelEl = `<rect x="${(mx - 22).toFixed(1)}" y="${(my - 9).toFixed(1)}" width="44" height="16" rx="4" fill="var(--bg-surface, #181c24)"/><text x="${mx.toFixed(1)}" y="${(my + 3).toFixed(1)}" text-anchor="middle" font-size="10" fill="var(--fg-secondary, #b2b7c2)">${escapeHtml(e.label)}</text>`;
      }
      return `<path d="${d}" fill="none" stroke="var(--fg-secondary, #9aa4b2)" stroke-width="1.5" marker-end="url(#${markerId})"/>${labelEl}`;
    }).join('');

    const nodeEls = nodes.map((n) => {
      const p = posMap.get(n.id);
      let shapeEl = '';
      if (n.shape === 'diamond') {
        const pts = `${p.cx},${p.y} ${p.x + n.w},${p.cy} ${p.cx},${p.y + n.h} ${p.x},${p.cy}`;
        shapeEl = `<polygon points="${pts}" fill="var(--bg-raised, #222733)" stroke="var(--accent, #5b8cff)" stroke-width="1.5"/>`;
      } else if (n.shape === 'circle') {
        shapeEl = `<circle cx="${p.cx.toFixed(1)}" cy="${p.cy.toFixed(1)}" r="${(n.w / 2).toFixed(1)}" fill="var(--bg-raised, #222733)" stroke="var(--accent, #5b8cff)" stroke-width="1.5"/>`;
      } else {
        const rx = n.shape === 'pill' ? n.h / 2 : 6;
        shapeEl = `<rect x="${p.x.toFixed(1)}" y="${p.y.toFixed(1)}" width="${n.w.toFixed(1)}" height="${n.h.toFixed(1)}" rx="${rx}" fill="var(--bg-raised, #222733)" stroke="var(--accent, #5b8cff)" stroke-width="1.5"/>`;
      }
      return `${shapeEl}<text x="${p.cx.toFixed(1)}" y="${(p.cy + 4).toFixed(1)}" text-anchor="middle" font-size="11.5" font-weight="500" font-family="system-ui, sans-serif" fill="var(--fg-primary, #e6e8ec)">${escapeHtml(n.label)}</text>`;
    }).join('');

    return `<div class="jrv-diagram"><svg viewBox="0 0 ${svgW.toFixed(1)} ${svgH.toFixed(1)}" width="${svgW.toFixed(1)}" height="${svgH.toFixed(1)}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Flowchart diagram"><defs><marker id="${markerId}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="var(--fg-secondary, #9aa4b2)"/></marker></defs>${edgeEls}${nodeEls}</svg></div>`;
  }

  // ==========================================================================
  // Public Scientific Block Renderer
  // ==========================================================================

  function renderScientificBlock(block) {
    ensureStyles();
    const b = typeof block === 'string' ? { text: block, style: 'math' } : (block || {});
    const style = ['math', 'chem', 'diagram'].includes(b.style) ? b.style : 'math';
    const text = b.text != null ? b.text : (b.content != null ? b.content : '');

    const root = document.createElement('div');
    root.className = `jrv-sci-block jrv-sci-block--${style}`;

    if (style === 'math') {
      root.innerHTML = renderMathHtml(text);
    } else if (style === 'chem') {
      root.innerHTML = renderChemHtml(text);
    } else {
      root.innerHTML = renderDiagramSvg(text);
    }
    return root;
  }

  // ==========================================================================
  // Offline Citation Formatter Fallback
  // ==========================================================================

  function formatCitationOffline(ref, style = 'apa') {
    if (!ref) return '';
    const authors = Array.isArray(ref.authors) ? ref.authors.filter(Boolean) : [];
    const authorStr = authors.length ? authors.join(', ') : 'Unknown Author';
    const year = ref.year || 'n.d.';
    const title = ref.title || 'Untitled';
    const venue = ref.venue ? `${ref.venue}.` : '';
    const doiOrUrl = ref.doi ? `https://doi.org/${String(ref.doi).replace(/^https?:\/\/doi\.org\//, '')}` : (ref.url || '');
    const key = `${(authors[0] || 'ref').split(/\s+/).pop().toLowerCase().replace(/[^a-z0-9]/g, '')}${year}`;

    switch (String(style || 'apa').toLowerCase()) {
      case 'ieee':
        return `${authorStr}, "${title}," ${ref.venue ? `${ref.venue}, ` : ''}${year}.${doiOrUrl ? ` [Online]. Available: ${doiOrUrl}` : ''}`.trim();
      case 'mla':
        return `${authorStr}. "${title}." ${venue} ${year}.${doiOrUrl ? ` ${doiOrUrl}.` : ''}`.replace(/\s+/g, ' ').trim();
      case 'bibtex':
        return `@${ref.type === 'book' ? 'book' : 'article'}{${key},\n  author = {${authors.join(' and ') || 'Unknown'}},\n  title = {${title}},\n  year = {${year}}${ref.venue ? `,\n  journal = {${ref.venue}}` : ''}${ref.doi ? `,\n  doi = {${ref.doi}}` : ''}${ref.url ? `,\n  url = {${ref.url}}` : ''}\n}`;
      case 'ris':
        return [
          `TY  - ${ref.type === 'book' ? 'BOOK' : 'JOUR'}`,
          ...authors.map((a) => `AU  - ${a}`),
          `TI  - ${title}`,
          `PY  - ${year}`,
          ref.venue ? `JO  - ${ref.venue}` : '',
          ref.doi ? `DO  - ${ref.doi}` : '',
          ref.url ? `UR  - ${ref.url}` : '',
          'ER  -'
        ].filter(Boolean).join('\n');
      case 'apa':
      default:
        return `${authorStr} (${year}). ${title}. ${venue}${doiOrUrl ? ` ${doiOrUrl}` : ''}`.replace(/\s+/g, ' ').trim();
    }
  }

  // ==========================================================================
  // Research Workspace UI
  // ==========================================================================

  function create(opts = {}) {
    ensureStyles();
    const container = opts.container;
    if (!container) throw new Error('JournalResearchView.create requires opts.container');

    const getContext = typeof opts.getContext === 'function' ? opts.getContext : () => ({ journal: null, pageNumber: 1 });
    const getApi = typeof opts.api === 'function' ? opts.api : () => (window.flipbook && window.flipbook.journal);
    const onInsertBlock = typeof opts.onInsertBlock === 'function' ? opts.onInsertBlock : () => {};
    const onOpenBookPage = typeof opts.onOpenBookPage === 'function' ? opts.onOpenBookPage : () => {};

    const state = {
      activeTab: 'citations',
      citationStyle: 'apa',
      showAddRef: false,
      sources: [],
      sourceQuery: '',
      selectedSource: null,
      loadingSources: false,
      aiLoading: false,
      aiResult: null,
      composerStyle: 'math',
      composerText: '\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}'
    };

    const root = document.createElement('div');
    root.className = 'jrv';
    container.replaceChildren(root);

    const toast = (msg, tone) => {
      if (window.FB && typeof window.FB.toast === 'function') window.FB.toast(msg, tone);
    };

    async function copyText(text) {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
          toast('Copied to clipboard', 'success');
          return true;
        }
      } catch (_) {
        /* ignore */
      }
      toast('Clipboard unavailable', 'warn');
      return false;
    }

    async function formatRef(ref, style) {
      const api = getApi();
      if (api && typeof api.formatCitation === 'function') {
        try {
          const res = await api.formatCitation({ reference: ref, style });
          if (res && typeof res.citation === 'string') return res.citation;
          if (typeof res === 'string') return res;
        } catch (_) {
          /* fallback */
        }
      }
      return formatCitationOffline(ref, style);
    }

    function renderHeader(ctx) {
      const head = document.createElement('div');
      head.className = 'jrv__head';
      const title = document.createElement('h3');
      title.className = 'jrv__title';
      title.textContent = 'Research Workspace';
      const info = document.createElement('span');
      info.className = 'jrv__ctx';
      info.textContent = ctx.journal ? `${ctx.journal.title || 'Journal'} · p.${ctx.pageNumber || 1}` : 'No journal open';
      head.append(title, info);
      return head;
    }

    function renderTabs() {
      const tabs = document.createElement('div');
      tabs.className = 'jrv__tabs';
      const defs = [
        { id: 'citations', label: 'Citations' },
        { id: 'linker', label: 'PDF Linker' },
        { id: 'synthesis', label: 'Outline / Lit' },
        { id: 'composer', label: 'Sci Blocks' }
      ];
      for (const d of defs) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `jrv__tab${state.activeTab === d.id ? ' is-active' : ''}`;
        btn.textContent = d.label;
        btn.addEventListener('click', () => {
          state.activeTab = d.id;
          render();
          if (d.id === 'linker' && !state.sources.length && !state.loadingSources) {
            loadLibrarySources();
          }
        });
        tabs.appendChild(btn);
      }
      return tabs;
    }

    // ---- Tab 1: Citations & Bibliography Manager ----
    function renderCitationsTab(ctx) {
      const wrap = document.createElement('div');
      wrap.className = 'jrv__list';
      const journal = ctx.journal;
      const refs = Array.isArray(journal && journal.references) ? journal.references : [];

      // Toolbar: Style switcher + Add + Copy Bib
      const controls = document.createElement('div');
      controls.className = 'jrv__card';
      const topRow = document.createElement('div');
      topRow.className = 'jrv__row jrv__row--between';

      const styleSel = document.createElement('select');
      styleSel.className = 'jrv__select';
      styleSel.style.width = 'auto';
      for (const st of ['apa', 'ieee', 'mla', 'bibtex', 'ris']) {
        const opt = document.createElement('option');
        opt.value = st;
        opt.textContent = st.toUpperCase();
        opt.selected = state.citationStyle === st;
        styleSel.appendChild(opt);
      }
      styleSel.addEventListener('change', () => {
        state.citationStyle = styleSel.value;
        render();
      });

      const btnGroup = document.createElement('div');
      btnGroup.className = 'jrv__row';

      const copyBibBtn = document.createElement('button');
      copyBibBtn.type = 'button';
      copyBibBtn.className = 'jrv__btn';
      copyBibBtn.textContent = 'Copy Bib';
      copyBibBtn.disabled = !refs.length;
      copyBibBtn.addEventListener('click', async () => {
        const api = getApi();
        let bib = '';
        if (api && typeof api.generateBibliography === 'function' && journal) {
          try {
            const res = await api.generateBibliography({ journalId: journal.id, style: state.citationStyle });
            bib = (res && (res.bibliography || res.text)) || '';
          } catch (_) {
            /* fallback */
          }
        }
        if (!bib) {
          bib = refs.map((r) => formatCitationOffline(r, state.citationStyle)).join('\n\n');
        }
        await copyText(bib);
      });

      const addToggleBtn = document.createElement('button');
      addToggleBtn.type = 'button';
      addToggleBtn.className = 'jrv__btn jrv__btn--primary';
      addToggleBtn.textContent = state.showAddRef ? 'Close Form' : '+ Add Ref';
      addToggleBtn.disabled = !journal;
      addToggleBtn.addEventListener('click', () => {
        state.showAddRef = !state.showAddRef;
        render();
      });

      btnGroup.append(copyBibBtn, addToggleBtn);
      topRow.append(styleSel, btnGroup);
      controls.appendChild(topRow);

      if (state.showAddRef && journal) {
        const form = document.createElement('form');
        form.className = 'jrv__list';
        form.innerHTML = `
          <div class="jrv__grid2">
            <select class="jrv__select" name="type">
              <option value="article">Article</option>
              <option value="book">Book</option>
              <option value="paper">Paper</option>
              <option value="web">Web</option>
            </select>
            <input class="jrv__input" name="year" placeholder="Year (e.g. 2025)" />
          </div>
          <input class="jrv__input" name="title" placeholder="Title *" required />
          <input class="jrv__input" name="authors" placeholder="Authors (comma-separated)" />
          <div class="jrv__grid2">
            <input class="jrv__input" name="venue" placeholder="Journal / Venue" />
            <input class="jrv__input" name="doiOrUrl" placeholder="DOI or URL" />
          </div>
        `;
        const submitBtn = document.createElement('button');
        submitBtn.type = 'submit';
        submitBtn.className = 'jrv__btn jrv__btn--primary';
        submitBtn.textContent = 'Save Reference';
        form.appendChild(submitBtn);
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(form);
          const doiOrUrl = String(fd.get('doiOrUrl') || '').trim();
          const isDoi = /^10\.\d{4,}/.test(doiOrUrl) || doiOrUrl.includes('doi.org/');
          const reference = {
            type: String(fd.get('type') || 'article'),
            title: String(fd.get('title') || '').trim(),
            authors: String(fd.get('authors') || '').split(',').map((s) => s.trim()).filter(Boolean),
            year: String(fd.get('year') || '').trim(),
            venue: String(fd.get('venue') || '').trim(),
            doi: isDoi ? doiOrUrl.replace(/^https?:\/\/doi\.org\//, '') : '',
            url: !isDoi ? doiOrUrl : ''
          };
          if (!reference.title) return;
          const api = getApi();
          if (api && typeof api.addReference === 'function') {
            const res = await api.addReference({ journalId: journal.id, reference });
            if (res && res.journal && ctx.journal) {
              ctx.journal.references = res.journal.references;
            } else if (res && res.reference) {
              journal.references = [...refs, res.reference];
            }
          }
          state.showAddRef = false;
          toast('Reference added', 'success');
          render();
        });
        controls.appendChild(form);
      }
      wrap.appendChild(controls);

      if (!journal) {
        const empty = document.createElement('div');
        empty.className = 'jrv__muted';
        empty.textContent = 'Open a journal to manage its references and bibliography.';
        wrap.appendChild(empty);
        return wrap;
      }

      if (!refs.length) {
        const empty = document.createElement('div');
        empty.className = 'jrv__muted';
        empty.textContent = 'No references yet. Add a reference or link a PDF passage.';
        wrap.appendChild(empty);
        return wrap;
      }

      for (const ref of refs) {
        const item = document.createElement('div');
        item.className = 'jrv__item';

        const top = document.createElement('div');
        top.className = 'jrv__row jrv__row--between';
        const badge = document.createElement('span');
        badge.className = 'jrv__badge';
        badge.textContent = ref.type || 'article';
        const meta = document.createElement('span');
        meta.className = 'jrv__muted';
        meta.textContent = [Array.isArray(ref.authors) ? ref.authors.join(', ') : '', ref.year].filter(Boolean).join(' · ');
        top.append(badge, meta);

        const titleEl = document.createElement('div');
        titleEl.className = 'jrv__item-title';
        titleEl.textContent = ref.title || 'Untitled Reference';

        const previewEl = document.createElement('div');
        previewEl.className = 'jrv__muted';
        previewEl.textContent = formatCitationOffline(ref, state.citationStyle);

        const actions = document.createElement('div');
        actions.className = 'jrv__row';

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'jrv__btn';
        copyBtn.textContent = 'Copy';
        copyBtn.addEventListener('click', async () => {
          const text = await formatRef(ref, state.citationStyle);
          await copyText(text);
        });

        const insertBtn = document.createElement('button');
        insertBtn.type = 'button';
        insertBtn.className = 'jrv__btn jrv__btn--primary';
        insertBtn.textContent = 'Insert Citation';
        insertBtn.addEventListener('click', async () => {
          const text = await formatRef(ref, state.citationStyle);
          onInsertBlock(text, 'quote', {
            type: ref.type || 'article',
            id: ref.id || '',
            page: ref.page || null,
            highlightId: ref.highlightId || null,
            quote: ref.quote || '',
            label: ref.title || ''
          });
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'jrv__btn jrv__btn--danger';
        delBtn.textContent = 'Remove';
        delBtn.addEventListener('click', async () => {
          const api = getApi();
          if (api && typeof api.removeReference === 'function') {
            const res = await api.removeReference({ journalId: journal.id, refId: ref.id });
            if (res && res.journal) {
              journal.references = res.journal.references;
            } else {
              journal.references = refs.filter((r) => r.id !== ref.id);
            }
          }
          render();
        });

        actions.append(copyBtn, insertBtn, delBtn);
        item.append(top, titleEl, previewEl, actions);
        wrap.appendChild(item);
      }

      return wrap;
    }

    // ---- Tab 2: PDF & Highlight Linker ----
    async function loadLibrarySources() {
      const api = getApi();
      if (!api || typeof api.listLibrarySources !== 'function') return;
      state.loadingSources = true;
      try {
        const res = await api.listLibrarySources({ query: state.sourceQuery, limit: 40 });
        state.sources = Array.isArray(res) ? res : (Array.isArray(res && res.sources) ? res.sources : []);
      } catch (_) {
        state.sources = [];
      } finally {
        state.loadingSources = false;
        if (state.activeTab === 'linker') render();
      }
    }

    function renderLinkerTab(ctx) {
      const wrap = document.createElement('div');
      wrap.className = 'jrv__list';

      const searchCard = document.createElement('div');
      searchCard.className = 'jrv__card';
      const searchRow = document.createElement('div');
      searchRow.className = 'jrv__row';

      const searchInput = document.createElement('input');
      searchInput.className = 'jrv__input';
      searchInput.style.flex = '1';
      searchInput.placeholder = 'Search books, highlights, Discovery papers…';
      searchInput.value = state.sourceQuery;
      searchInput.addEventListener('input', () => {
        state.sourceQuery = searchInput.value;
      });
      searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') loadLibrarySources();
      });

      const searchBtn = document.createElement('button');
      searchBtn.type = 'button';
      searchBtn.className = 'jrv__btn';
      searchBtn.textContent = state.loadingSources ? 'Loading…' : 'Search';
      searchBtn.addEventListener('click', loadLibrarySources);

      searchRow.append(searchInput, searchBtn);
      searchCard.appendChild(searchRow);
      wrap.appendChild(searchCard);

      const listEl = document.createElement('div');
      listEl.className = 'jrv__list';
      if (!state.sources.length) {
        const empty = document.createElement('div');
        empty.className = 'jrv__muted';
        empty.textContent = state.loadingSources ? 'Searching library sources…' : 'No library sources loaded. Click Search to query books, highlights & papers.';
        listEl.appendChild(empty);
      } else {
        for (const src of state.sources) {
          const isSel = state.selectedSource && state.selectedSource.id === src.id && state.selectedSource.highlightId === src.highlightId;
          const item = document.createElement('div');
          item.className = `jrv__item${isSel ? ' is-selected' : ''}`;
          item.style.cursor = 'pointer';

          const top = document.createElement('div');
          top.className = 'jrv__row jrv__row--between';
          const badge = document.createElement('span');
          badge.className = 'jrv__badge';
          badge.textContent = src.type || src.sourceType || 'book';
          const pageSpan = document.createElement('span');
          pageSpan.className = 'jrv__muted';
          pageSpan.textContent = src.page ? `p.${src.page}` : '';
          top.append(badge, pageSpan);

          const title = document.createElement('div');
          title.className = 'jrv__item-title';
          title.textContent = src.title || src.bookTitle || src.bookId || 'Untitled Source';
          item.append(top, title);

          if (src.quote || src.text) {
            const q = document.createElement('div');
            q.className = 'jrv__quote';
            q.textContent = String(src.quote || src.text).slice(0, 140);
            item.appendChild(q);
          }

          item.addEventListener('click', () => {
            state.selectedSource = src;
            render();
          });
          listEl.appendChild(item);
        }
      }
      wrap.appendChild(listEl);

      // Link form
      const formCard = document.createElement('div');
      formCard.className = 'jrv__card';
      const sel = state.selectedSource;

      const bookIdInput = document.createElement('input');
      bookIdInput.className = 'jrv__input';
      bookIdInput.placeholder = 'Book / Paper ID';
      bookIdInput.value = sel ? (sel.bookId || sel.id || '') : '';

      const pageInput = document.createElement('input');
      pageInput.className = 'jrv__input';
      pageInput.type = 'number';
      pageInput.min = '1';
      pageInput.placeholder = 'PDF Page';
      pageInput.value = sel && sel.page ? String(sel.page) : '1';

      const grid = document.createElement('div');
      grid.className = 'jrv__grid2';
      grid.append(bookIdInput, pageInput);

      const quoteArea = document.createElement('textarea');
      quoteArea.className = 'jrv__textarea';
      quoteArea.placeholder = 'Passage quote from PDF or highlight…';
      quoteArea.value = sel ? (sel.quote || sel.text || '') : '';

      const noteArea = document.createElement('textarea');
      noteArea.className = 'jrv__textarea';
      noteArea.placeholder = 'Optional research note…';

      const btnRow = document.createElement('div');
      btnRow.className = 'jrv__row';

      const linkBtn = document.createElement('button');
      linkBtn.type = 'button';
      linkBtn.className = 'jrv__btn jrv__btn--primary';
      linkBtn.textContent = 'Link Passage to Note';
      linkBtn.disabled = !ctx.journal;
      linkBtn.addEventListener('click', async () => {
        const bookId = bookIdInput.value.trim();
        const bookPage = Math.max(1, Number(pageInput.value) || 1);
        const quote = quoteArea.value.trim();
        const note = noteArea.value.trim();
        if (!bookId || !ctx.journal) return;

        const api = getApi();
        if (api && typeof api.linkPdfPassage === 'function') {
          await api.linkPdfPassage({
            journalId: ctx.journal.id,
            page: ctx.pageNumber || 1,
            bookId,
            bookTitle: sel ? (sel.bookTitle || sel.title || '') : '',
            bookPage,
            highlightId: sel ? (sel.highlightId || null) : null,
            quote,
            note
          });
        }
        const blockText = [quote ? `"${quote}"` : '', note, `[Source: ${sel ? (sel.title || bookId) : bookId} p.${bookPage}]`]
          .filter(Boolean)
          .join('\n');
        onInsertBlock(blockText, quote ? 'quote' : 'body', {
          type: 'book',
          id: bookId,
          page: bookPage,
          highlightId: sel ? (sel.highlightId || null) : null,
          quote,
          label: sel ? (sel.title || bookId) : bookId
        });
        toast('Passage linked to journal note', 'success');
      });

      const openPdfBtn = document.createElement('button');
      openPdfBtn.type = 'button';
      openPdfBtn.className = 'jrv__btn';
      openPdfBtn.textContent = 'Open PDF Page';
      openPdfBtn.addEventListener('click', () => {
        const bookId = bookIdInput.value.trim();
        const bookPage = Math.max(1, Number(pageInput.value) || 1);
        if (bookId) onOpenBookPage(bookId, bookPage);
      });

      btnRow.append(linkBtn, openPdfBtn);
      formCard.append(grid, quoteArea, noteArea, btnRow);
      wrap.appendChild(formCard);

      return wrap;
    }

    // ---- Tab 3: Research Outline & Literature Review Generator ----
    async function runAiAction(action, ctx) {
      const api = getApi();
      if (!ctx.journal || !api || typeof api.aiTransform !== 'function') return;
      state.aiLoading = true;
      render();
      try {
        const res = await api.aiTransform({
          journalId: ctx.journal.id,
          page: ctx.pageNumber || 1,
          action
        });
        state.aiResult = res || { resultText: '' };
      } catch (err) {
        state.aiResult = { resultText: `Error: ${err && err.message ? err.message : 'Failed to generate'}` };
      } finally {
        state.aiLoading = false;
        render();
      }
    }

    function renderSynthesisTab(ctx) {
      const wrap = document.createElement('div');
      wrap.className = 'jrv__list';

      const card = document.createElement('div');
      card.className = 'jrv__card';
      const desc = document.createElement('div');
      desc.className = 'jrv__muted';
      desc.textContent = 'Generate a structured research outline or literature review from your journal pages and linked references.';

      const btns = document.createElement('div');
      btns.className = 'jrv__row';

      const outlineBtn = document.createElement('button');
      outlineBtn.type = 'button';
      outlineBtn.className = 'jrv__btn jrv__btn--primary';
      outlineBtn.textContent = state.aiLoading ? 'Working…' : 'Research Outline';
      outlineBtn.disabled = !ctx.journal || state.aiLoading;
      outlineBtn.addEventListener('click', () => runAiAction('outline', ctx));

      const litBtn = document.createElement('button');
      litBtn.type = 'button';
      litBtn.className = 'jrv__btn jrv__btn--primary';
      litBtn.textContent = state.aiLoading ? 'Working…' : 'Literature Review';
      litBtn.disabled = !ctx.journal || state.aiLoading;
      litBtn.addEventListener('click', () => runAiAction('literature_review', ctx));

      btns.append(outlineBtn, litBtn);
      card.append(desc, btns);
      wrap.appendChild(card);

      if (state.aiResult) {
        const resCard = document.createElement('div');
        resCard.className = 'jrv__card';

        const top = document.createElement('div');
        top.className = 'jrv__row jrv__row--between';
        const badge = document.createElement('span');
        badge.className = 'jrv__badge';
        badge.textContent = state.aiResult.action || 'synthesis';
        const modelInfo = document.createElement('span');
        modelInfo.className = 'jrv__muted';
        modelInfo.textContent = state.aiResult.isFallback ? 'Offline synthesis' : (state.aiResult.model || 'AI');
        top.append(badge, modelInfo);

        const body = document.createElement('div');
        body.style.whiteSpace = 'pre-wrap';
        body.style.lineHeight = '1.5';
        body.textContent = state.aiResult.resultText || '';

        resCard.append(top, body);

        if (Array.isArray(state.aiResult.sources) && state.aiResult.sources.length) {
          const srcRow = document.createElement('div');
          srcRow.className = 'jrv__row';
          for (const s of state.aiResult.sources) {
            const chip = document.createElement('span');
            chip.className = 'jrv-chip';
            chip.textContent = `${s.title || s.journalId || 'Source'} p.${s.page || 1}`;
            srcRow.appendChild(chip);
          }
          resCard.appendChild(srcRow);
        }

        const insertBtn = document.createElement('button');
        insertBtn.type = 'button';
        insertBtn.className = 'jrv__btn jrv__btn--primary';
        insertBtn.textContent = 'Insert into Page';
        insertBtn.addEventListener('click', () => {
          onInsertBlock(state.aiResult.resultText || '', 'ai_note', null);
        });
        resCard.appendChild(insertBtn);
        wrap.appendChild(resCard);
      }

      return wrap;
    }

    // ---- Tab 4: Scientific Block Composer ----
    const COMPOSER_EXAMPLES = Object.freeze({
      math: [
        { label: 'Quadratic', text: 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}' },
        { label: 'Integral', text: '\\int_0^{\\infty} e^{-x^2} dx = \\frac{\\sqrt{\\pi}}{2}' },
        { label: 'Matrix', text: '\\begin{pmatrix} \\alpha & \\beta \\\\ \\gamma & \\delta \\end{pmatrix}' }
      ],
      chem: [
        { label: 'Reaction', text: '2 H2 + O2 -> 2 H2O' },
        { label: 'Equilibrium', text: 'N2 + 3 H2 <=> 2 NH3' },
        { label: 'Benzene', text: 'c1ccccc1' },
        { label: 'Acetyl', text: 'CC(=O)O' }
      ],
      diagram: [
        { label: 'Decision', text: 'A[Start] --> B{Decision} --> C[End]' },
        { label: 'Pipeline', text: 'flowchart LR\nRaw[Data] --> Clean(Normalize) --> Model((Train))' }
      ]
    });

    function renderComposerTab() {
      const wrap = document.createElement('div');
      wrap.className = 'jrv__list';

      const card = document.createElement('div');
      card.className = 'jrv__card';

      const styleRow = document.createElement('div');
      styleRow.className = 'jrv__row';
      for (const st of ['math', 'chem', 'diagram']) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `jrv__btn${state.composerStyle === st ? ' jrv__btn--primary' : ''}`;
        btn.textContent = st === 'math' ? 'Math' : st === 'chem' ? 'Chemistry' : 'Diagram';
        btn.addEventListener('click', () => {
          state.composerStyle = st;
          state.composerText = COMPOSER_EXAMPLES[st][0].text;
          render();
        });
        styleRow.appendChild(btn);
      }

      const examplesRow = document.createElement('div');
      examplesRow.className = 'jrv__row';
      for (const ex of COMPOSER_EXAMPLES[state.composerStyle]) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'jrv-chip';
        chip.textContent = ex.label;
        chip.addEventListener('click', () => {
          state.composerText = ex.text;
          render();
        });
        examplesRow.appendChild(chip);
      }

      const textarea = document.createElement('textarea');
      textarea.className = 'jrv__textarea jrv__textarea--mono';
      textarea.rows = 4;
      textarea.value = state.composerText;

      const preview = document.createElement('div');
      preview.className = 'jrv__preview';
      preview.appendChild(renderScientificBlock({ text: state.composerText, style: state.composerStyle }));

      textarea.addEventListener('input', () => {
        state.composerText = textarea.value;
        preview.replaceChildren(renderScientificBlock({ text: state.composerText, style: state.composerStyle }));
      });

      const insertBtn = document.createElement('button');
      insertBtn.type = 'button';
      insertBtn.className = 'jrv__btn jrv__btn--primary';
      insertBtn.textContent = 'Insert into Page';
      insertBtn.addEventListener('click', () => {
        if (!state.composerText.trim()) return;
        onInsertBlock(state.composerText, state.composerStyle, null);
      });

      card.append(styleRow, examplesRow, textarea, preview, insertBtn);
      wrap.appendChild(card);
      return wrap;
    }

    function render() {
      const ctx = getContext() || { journal: null, pageNumber: 1 };
      const body = document.createElement('div');
      body.className = 'jrv__body';
      if (state.activeTab === 'citations') body.appendChild(renderCitationsTab(ctx));
      else if (state.activeTab === 'linker') body.appendChild(renderLinkerTab(ctx));
      else if (state.activeTab === 'synthesis') body.appendChild(renderSynthesisTab(ctx));
      else body.appendChild(renderComposerTab());

      root.replaceChildren(renderHeader(ctx), renderTabs(), body);
    }

    render();

    return {
      refresh: render,
      setTab(tabId) {
        if (['citations', 'linker', 'synthesis', 'composer'].includes(tabId)) {
          state.activeTab = tabId;
          render();
        }
      },
      destroy() {
        root.remove();
      }
    };
  }

  const apiExport = { create, renderScientificBlock };
  if (typeof window !== 'undefined') {
    window.JournalResearchView = apiExport;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = apiExport;
  }
})();
