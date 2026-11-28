'use strict';

/* ============================================================================
   Batch 4 — Feature 37: Mathematical Equation & Formula Extraction Index

   Scope and integration notes
   ---------------------------
   - This module INDEXES equations found in the text of an indexed book into
     `bi_equations`. It is deliberately not a second symbolic algebra engine:
       * `main/learn/batch3/formula.js` owns the curated "Mathematical Formula
         Explorer" (its own `learn3_formulas` table, evaluator and unit engine).
         This module never reads or writes that table and never imports it.
       * A future renderer can join `bi_equations` with those curated formulas
         by `plain`/`variables` without either module owning the other's rows.
   - No SymPy / KaTeX / MathJax / OCR dependency is installed. Optional adapters
     may be INJECTED through the factory options (`sympy`, `ocr`, `pages`); they
     are always called behind a bounded retry + circuit breaker and are never
     required for startup. No hard `require` of an optional capability exists.
   - `toLatex` is conservative: it returns the original text when a token is not
     confidently understood. Confidence lives in `toLatex(text, {detailed:true})`
     and in `parseEquation(...).latexConfidence`; the plain return value is a
     string so it stays JSON-friendly and easy to log.
   - Visually similar glyphs are NEVER normalised into each other: '=' vs '≈',
     Latin 'v' vs Greek 'ν', '-' vs '−' stay distinct and are flagged as
     ambiguous where relevant.
   ========================================================================== */

const C = require('./contracts');

const nowIso = () => C.nowIso();
const J = (value, fallback) => C.json(value, fallback);

/* -------------------------------------------------------------------------- */
/* Symbol vocabularies                                                        */
/* -------------------------------------------------------------------------- */

// Unicode glyph -> LaTeX command name (without backslash).
const GREEK_TO_CMD = Object.freeze({
  'α': 'alpha', 'β': 'beta', 'γ': 'gamma', 'δ': 'delta', 'ε': 'epsilon',
  'ζ': 'zeta', 'η': 'eta', 'θ': 'theta', 'ι': 'iota', 'κ': 'kappa',
  'λ': 'lambda', 'μ': 'mu', 'ν': 'nu', 'ξ': 'xi', 'ο': 'omicron',
  'π': 'pi', 'ρ': 'rho', 'σ': 'sigma', 'τ': 'tau', 'υ': 'upsilon',
  'φ': 'phi', 'χ': 'chi', 'ψ': 'psi', 'ω': 'omega',
  'Γ': 'Gamma', 'Δ': 'Delta', 'Θ': 'Theta', 'Λ': 'Lambda', 'Ξ': 'Xi',
  'Π': 'Pi', 'Σ': 'Sigma', 'Φ': 'Phi', 'Ψ': 'Psi', 'Ω': 'Omega',
  'ϑ': 'vartheta', 'ϕ': 'varphi', 'ς': 'varsigma', 'ħ': 'hbar'
});
const CMD_TO_GREEK = Object.freeze(Object.fromEntries(
  Object.entries(GREEK_TO_CMD).map(([glyph, cmd]) => [cmd, glyph])
));

const OP_LATEX = Object.freeze({
  '=': '=', '≈': '\\approx', '≡': '\\equiv', '≃': '\\simeq', '∝': '\\propto',
  '≤': '\\leq', '≥': '\\geq', '≠': '\\neq', '<': '<', '>': '>',
  '+': '+', '−': '-', '-': '-', '*': '\\cdot', '×': '\\times', '·': '\\cdot',
  '/': '/', '÷': '\\div', '→': '\\to', '↔': '\\leftrightarrow',
  '⇒': '\\Rightarrow', '⇔': '\\Leftrightarrow', '±': '\\pm', '∓': '\\mp',
  ',': ',', ';': ';', ':': ':', '|': '|'
});
const SYM_LATEX = Object.freeze({
  '∫': '\\int', '∑': '\\sum', '∏': '\\prod', '∂': '\\partial', '√': '\\sqrt',
  '∇': '\\nabla', '∞': '\\infty', '∈': '\\in', '∀': '\\forall', '∃': '\\exists',
  '⊂': '\\subset', '⊆': '\\subseteq', '∪': '\\cup', '∩': '\\cap',
  '∅': '\\emptyset', '∠': '\\angle', '⊥': '\\perp', '∥': '\\parallel', '°': '^{\\circ}'
});

// LaTeX command -> MathML operator glyph.
const CMD_TO_MO = Object.freeze({
  cdot: '·', times: '×', div: '÷', pm: '±', mp: '∓',
  approx: '≈', equiv: '≡', simeq: '≃', propto: '∝', leq: '≤', geq: '≥', neq: '≠',
  to: '→', rightarrow: '→', leftarrow: '←', leftrightarrow: '↔',
  Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔',
  int: '∫', sum: '∑', prod: '∏', partial: '∂', nabla: '∇', infty: '∞',
  in: '∈', notin: '∉', forall: '∀', exists: '∃', subset: '⊂', subseteq: '⊆',
  cup: '∪', cap: '∩', emptyset: '∅', angle: '∠', perp: '⊥', parallel: '∥', circ: '∘'
});
const FUNC_CMDS = Object.freeze({
  sin: 'sin', cos: 'cos', tan: 'tan', cot: 'cot', sec: 'sec', csc: 'csc',
  ln: 'ln', log: 'log', exp: 'exp', lim: 'lim', max: 'max', min: 'min',
  det: 'det', gcd: 'gcd', arg: 'arg', sup: 'sup', inf: 'inf', mod: 'mod',
  arcsin: 'arcsin', arccos: 'arccos', arctan: 'arctan', sinh: 'sinh', cosh: 'cosh', tanh: 'tanh'
});
const FRAC_CMDS = new Set(['frac', 'dfrac', 'tfrac', 'cfrac']);
const TEXT_CMDS = new Set(['text', 'mathrm', 'mathbf', 'mathbb', 'mathcal', 'operatorname']);
const LATEX_ALLOW = new Set([
  ...Object.keys(CMD_TO_GREEK), ...Object.keys(CMD_TO_MO), ...Object.keys(FUNC_CMDS),
  ...FRAC_CMDS, ...TEXT_CMDS, 'sqrt', 'left', 'right', 'quad', 'qquad', '!', ',', ';', ':',
  ' ', 'overline', 'hat', 'bar', 'vec', 'tilde', 'dot', 'ddot', 'binom'
]);

const CANON_OP = Object.freeze({
  '−': '-', '×': '*', '·': '*', '÷': '/', '−': '-', '−': '-',
  '≈': '≈', '≡': '≡', '≃': '≃', '∝': '∝', '≤': '≤', '≥': '≥', '≠': '≠'
});

const STOPWORDS = new Set([
  'where', 'with', 'which', 'that', 'this', 'these', 'those', 'there', 'their',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'the', 'a', 'an', 'and', 'or',
  'of', 'to', 'in', 'on', 'at', 'by', 'for', 'as', 'if', 'then', 'than', 'from',
  'we', 'our', 'it', 'its', 'can', 'may', 'must', 'shall', 'will', 'given', 'let',
  'hence', 'thus', 'therefore', 'since', 'because', 'assuming', 'assume', 'provided',
  'such', 'note', 'not', 'all', 'any', 'each', 'per', 'over', 'under', 'into',
  'constant', 'constants', 'variable', 'variables', 'wherever', 'when', 'while'
]);
const FUNCTION_WORDS = new Set(Object.keys(FUNC_CMDS));

const PHYS_CONSTANTS = new Set([
  'c', 'h', 'G', 'R', 'e', 'k', 'kB', 'NA', 'me', 'mp', 'mn', 'eps0', 'mu0',
  'sigma', 'alpha', 'g', 'epsilon0', 'hbar', 'Phi0', 'k_B', 'N_A'
]);
const CHEM_ELEMENTS = new Set([
  'H', 'He', 'Li', 'Be', 'B', 'C', 'N', 'O', 'F', 'Ne', 'Na', 'Mg', 'Al', 'Si',
  'P', 'S', 'Cl', 'Ar', 'K', 'Ca', 'Fe', 'Cu', 'Zn', 'Ag', 'Au', 'Hg', 'Pb',
  'Br', 'I', 'Mn', 'Cr', 'Ni', 'Co', 'Ti', 'Ba', 'Sr', 'Sn', 'Se', 'As', 'Xe'
]);
const UNIT_WORDS = new Set([
  'm', 'cm', 'mm', 'km', 's', 'ms', 'min', 'h', 'kg', 'g', 'mg', 'N', 'J', 'kJ',
  'W', 'Pa', 'kPa', 'atm', 'K', 'A', 'V', 'C', 'ohm', 'F', 'Hz', 'mol', 'cd',
  'T', 'Wb', 'H', 'rad', 'deg', 'eV', 'L', 'l', 'm/s', 'kg/m3', 'm^2', 'm^3'
]);

const MATH_MARKER_RE = /[∫∑∏∂√∇∞∂]|[α-ωΑ-Ω]|\\[A-Za-z]+|\^|_|\b(?:frac|sqrt|sin|cos|tan|log|ln|exp|lim|partial|integral|sum)\b/i;
const RELATION_RE = /[=≈≡≃∝≤≥≠→↔⇒⇔]|:=/;
const CHEM_ARROW_RE = /→|⟶|⇌|⇄/;

/* -------------------------------------------------------------------------- */
/* Scanner — one shared tokenizer for all pure helpers                        */
/* -------------------------------------------------------------------------- */

function isDigit(ch) { return ch >= '0' && ch <= '9'; }
function isLatin(ch) { return /[A-Za-z_]/.test(ch); }
function isGreek(ch) { return Object.prototype.hasOwnProperty.call(GREEK_TO_CMD, ch); }
function isOperator(ch) { return Object.prototype.hasOwnProperty.call(OP_LATEX, ch); }

function scan(text) {
  const src = String(text == null ? '' : text);
  const out = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      let j = i + 1;
      while (j < src.length && /\s/.test(src[j])) j += 1;
      out.push({ t: 'space', v: src.slice(i, j) });
      i = j;
      continue;
    }
    if (ch === '\\') {
      let j = i + 1;
      if (j < src.length && /[A-Za-z]/.test(src[j])) {
        while (j < src.length && /[A-Za-z]/.test(src[j])) j += 1;
        out.push({ t: 'cmd', v: src.slice(i + 1, j) });
      } else if (j < src.length) {
        out.push({ t: 'cmd', v: src[j] });
        j += 1;
      } else {
        out.push({ t: 'sym', v: '\\' });
        j += 1;
      }
      i = j;
      continue;
    }
    if (isGreek(ch)) { out.push({ t: 'greek', v: ch }); i += 1; continue; }
    if (isDigit(ch) || (ch === '.' && isDigit(src[i + 1] || ''))) {
      let j = i;
      while (j < src.length && isDigit(src[j])) j += 1;
      if (src[j] === '.') {
        j += 1;
        while (j < src.length && isDigit(src[j])) j += 1;
      }
      if (src[j] === 'e' || src[j] === 'E') {
        let p = j + 1;
        if (src[p] === '+' || src[p] === '-') p += 1;
        if (isDigit(src[p] || '')) {
          while (p < src.length && isDigit(src[p])) p += 1;
          j = p;
        }
      }
      out.push({ t: 'num', v: src.slice(i, j) });
      i = j;
      continue;
    }
    if (isLatin(ch)) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j += 1;
      out.push({ t: 'ident', v: src.slice(i, j) });
      i = j;
      continue;
    }
    if (ch === '^' || ch === '_') {
      out.push({ t: ch === '^' ? 'sup' : 'sub', v: ch });
      i += 1;
      continue;
    }
    if (ch === '{' || ch === '}') {
      out.push({ t: ch === '{' ? 'lbrace' : 'rbrace', v: ch });
      i += 1;
      continue;
    }
    if ('()[]'.includes(ch)) { out.push({ t: 'paren', v: ch }); i += 1; continue; }
    if (isOperator(ch)) { out.push({ t: 'op', v: ch }); i += 1; continue; }
    if (Object.prototype.hasOwnProperty.call(SYM_LATEX, ch)) {
      out.push({ t: 'sym', v: ch });
      i += 1;
      continue;
    }
    out.push({ t: 'sym', v: ch }); // preserved verbatim; flags ambiguity later
    i += 1;
  }
  return out;
}

function significant(tokens) {
  return tokens.filter((tk) => tk.t !== 'space');
}

/* -------------------------------------------------------------------------- */
/* Text segmentation                                                          */
/* -------------------------------------------------------------------------- */

function equationSpan(text) {
  let s = String(text == null ? '' : text).trim();
  if (!s) return '';
  const prose = s.search(/\b(?:where|with|assuming|such that|provided that|valid for|in units of)\b/i);
  if (prose > 0) s = s.slice(0, prose);
  s = s.replace(/^(?:thus|hence|therefore|so|then|since|given|we have|note that|by|from)\s*[,:]?\s*/i, '');
  s = s.replace(/[.;:,]+$/, '').trim();
  return s;
}

function looksLikeEquation(line) {
  const s = String(line || '').trim();
  if (s.length < 3 || s.length > 600) return false;
  if (/^https?:\/\//i.test(s)) return false;
  const relation = RELATION_RE.test(s);
  const marker = MATH_MARKER_RE.test(s);
  const chem = CHEM_ARROW_RE.test(s) && (s.match(/[A-Z][a-z]?/g) || []).length >= 2;
  return Boolean((relation && /[A-Za-z0-9(]/.test(s)) || marker || chem);
}

// Split page text into candidate equation lines with ±2 lines of context.
function detectEquations(pageText) {
  const lines = String(pageText == null ? '' : pageText).split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!looksLikeEquation(line)) continue;
    const context = lines
      .slice(Math.max(0, i - 2), Math.min(lines.length, i + 3))
      .join(' ').replace(/\s+/g, ' ').trim().slice(0, 900);
    out.push({ text: line, line: i + 1, context });
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Conservative LaTeX conversion                                              */
/* -------------------------------------------------------------------------- */

function notConverted(original, reason) {
  return { latex: String(original || ''), confidence: C.CONFIDENCE.low, converted: false, reason };
}

function identToLatex(name) {
  const lower = name.toLowerCase();
  if (FUNCTION_WORDS.has(lower)) return '\\' + FUNC_CMDS[lower];
  if (STOPWORDS.has(lower)) return null;
  let out = '';
  for (let i = 0; i < name.length; i += 1) {
    const ch = name[i];
    if (isDigit(ch)) out += '_{' + ch + '}';
    else if (ch === '_') out += '_';
    else out += ch;
  }
  return out;
}

function tokenToLatex(tk) {
  if (!tk) return null;
  if (tk.t === 'ident') return identToLatex(tk.v);
  if (tk.t === 'num') return tk.v;
  if (tk.t === 'greek') return '\\' + GREEK_TO_CMD[tk.v];
  if (tk.t === 'op') return OP_LATEX[tk.v] || null;
  if (tk.t === 'sym') return Object.prototype.hasOwnProperty.call(SYM_LATEX, tk.v) ? SYM_LATEX[tk.v] : null;
  if (tk.t === 'paren') return tk.v;
  if (tk.t === 'lbrace') return '{';
  if (tk.t === 'rbrace') return '}';
  if (tk.t === 'cmd') {
    if (!LATEX_ALLOW.has(tk.v)) return null;
    if (tk.v === ' ' || tk.v === '!' || tk.v === ',' || tk.v === ';' || tk.v === ':') return ' ';
    if (tk.v === 'left' || tk.v === 'right' || tk.v === 'quad' || tk.v === 'qquad') return ' ';
    return '\\' + tk.v;
  }
  return null;
}

function matchingBracket(tokens, start, openT, closeT) {
  let depth = 0;
  for (let i = start; i < tokens.length; i += 1) {
    if (tokens[i].t === openT || (tokens[i].t === 'paren' && tokens[i].v === '(' && openT === 'paren')) depth += 1;
    if (tokens[i].t === closeT || (tokens[i].t === 'paren' && tokens[i].v === ')' && closeT === 'paren')) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function toLatexDetailed(input) {
  const original = String(input == null ? '' : input).trim();
  if (!original) return notConverted(original, 'empty input');
  const tokens = scan(original);
  const meaningful = significant(tokens);
  if (!meaningful.length) return notConverted(original, 'no symbols');

  let out = '';
  let i = 0;
  let pendingSpace = false;
  while (i < tokens.length) {
    const tk = tokens[i];
    if (tk.t === 'space') { pendingSpace = true; i += 1; continue; }
    if (tk.t === 'sup' || tk.t === 'sub') {
      const script = readScript(tokens, i);
      if (!script) return notConverted(original, 'incomplete script');
      out += (tk.t === 'sup' ? '^{' : '_{') + script.latex + '}';
      i = script.next;
      pendingSpace = false;
      continue;
    }
    if (tk.t === 'sym' && tk.v === '√') {
      const nxt = significant(tokens.slice(i + 1))[0];
      if (!nxt) return notConverted(original, 'sqrt without operand');
      const pos = tokens.indexOf(nxt, i + 1);
      if (nxt.t === 'lbrace' || (nxt.t === 'paren' && nxt.v === '(')) {
        const openT = nxt.t === 'lbrace' ? 'lbrace' : 'paren';
        const closeT = nxt.t === 'lbrace' ? 'rbrace' : 'paren';
        const end = matchingBracket(tokens, pos, openT, closeT);
        if (end < 0) return notConverted(original, 'unbalanced sqrt group');
        const inner = toLatexDetailed(tokens.slice(pos + 1, end).map((t) => t.v).join(''));
        if (!inner.converted) return notConverted(original, 'unparsed sqrt operand');
        out += '\\sqrt{' + inner.latex + '}';
        i = end + 1;
        pendingSpace = false;
        continue;
      }
      if (nxt.t === 'ident' || nxt.t === 'num' || nxt.t === 'greek') {
        const piece = tokenToLatex(nxt);
        if (piece == null) return notConverted(original, 'unparsed sqrt operand');
        out += '\\sqrt{' + piece + '}';
        i = pos + 1;
        pendingSpace = false;
        continue;
      }
      return notConverted(original, 'sqrt operand not recognised');
    }
    const piece = tokenToLatex(tk);
    if (piece == null) return notConverted(original, `unrecognised token "${tk.v}"`);
    if (pendingSpace && out && !/\s$/.test(out)) out += ' ';
    out += piece;
    pendingSpace = false;
    i += 1;
  }
  const latex = out.replace(/[ \t]+/g, ' ').trim();
  if (!latex) return notConverted(original, 'empty result');
  return { latex, confidence: 0.95, converted: true, reason: null };
}

function readScript(tokens, start) {
  let i = start + 1;
  while (i < tokens.length && tokens[i].t === 'space') i += 1;
  const tk = tokens[i];
  if (!tk) return null;
  if (tk.t === 'lbrace') {
    const end = matchingBracket(tokens, i, 'lbrace', 'rbrace');
    if (end < 0) return null;
    const inner = toLatexDetailed(tokens.slice(i + 1, end).map((t) => t.v).join(''));
    if (!inner.converted) return null;
    return { latex: inner.latex, next: end + 1 };
  }
  if (tk.t === 'paren') {
    const end = matchingBracket(tokens, i, 'paren', 'paren');
    if (end < 0) return null;
    const inner = toLatexDetailed(tokens.slice(i + 1, end).map((t) => t.v).join(''));
    if (!inner.converted) return null;
    return { latex: inner.latex, next: end + 1 };
  }
  const piece = tokenToLatex(tk);
  if (piece == null) return null;
  return { latex: piece, next: i + 1 };
}

/**
 * Conservative LaTeX conversion of a math expression.
 * @param {string} text
 * @param {{detailed?: boolean}} [opts] pass {detailed:true} for confidence.
 * @returns {string|{latex:string,confidence:number,converted:boolean,reason:?string}}
 */
function toLatex(text, opts = {}) {
  const result = toLatexDetailed(text);
  return opts && opts.detailed ? result : result.latex;
}

/* -------------------------------------------------------------------------- */
/* Small LaTeX -> MathML structural converter                                  */
/* -------------------------------------------------------------------------- */

function xmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function mathmlOp(glyph) {
  return glyph === '−' ? '-' : glyph;
}

function latexTokenize(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i += 1; continue; }
    if (ch === '\\') {
      let j = i + 1;
      if (j < src.length && /[A-Za-z]/.test(src[j])) {
        while (j < src.length && /[A-Za-z]/.test(src[j])) j += 1;
        out.push({ k: 'cmd', v: src.slice(i + 1, j) });
      } else if (j < src.length) {
        out.push({ k: 'op', v: src[j] });
        j += 1;
      } else return null;
      i = j;
      continue;
    }
    if (ch === '{' || ch === '}') { out.push({ k: ch === '{' ? 'lb' : 'rb', v: ch }); i += 1; continue; }
    if (ch === '^' || ch === ' _'.trim()) { out.push({ k: ch === '^' ? 'sup' : 'sub', v: ch }); i += 1; continue; }
    if (isDigit(ch)) {
      let j = i;
      while (j < src.length && /[0-9.]/.test(src[j])) j += 1;
      out.push({ k: 'num', v: src.slice(i, j) });
      i = j;
      continue;
    }
    if (/[A-Za-z]/.test(ch)) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z]/.test(src[j])) j += 1;
      out.push({ k: 'ident', v: src.slice(i, j) });
      i = j;
      continue;
    }
    if ('+-=*/<>()[]|,;:'.includes(ch)) { out.push({ k: 'op', v: ch }); i += 1; continue; }
    if (Object.prototype.hasOwnProperty.call(GREEK_TO_CMD, ch)) {
      out.push({ k: 'cmd', v: GREEK_TO_CMD[ch] });
      i += 1;
      continue;
    }
    if (isOperator(ch)) { out.push({ k: 'op', v: ch }); i += 1; continue; }
    return null; // unsupported glyph: caller returns null rather than inventing a symbol
  }
  return out;
}

function parseLatexToMathml(tokens) {
  if (!tokens || !tokens.length) return null;
  let p = 0;
  const peek = () => tokens[p];
  const next = () => tokens[p++];

  function atomFromToken(t) {
    if (!t) throw new Error('unexpected end of expression');
    if (t.k === 'num') return `<mn>${xmlEscape(t.v)}</mn>`;
    if (t.k === 'ident') {
      if (FUNCTION_WORDS.has(t.v.toLowerCase())) {
        return `<mi mathvariant="normal">${xmlEscape(t.v)}</mi>`;
      }
      return [...t.v].map((c) => `<mi>${xmlEscape(c)}</mi>`).join('');
    }
    if (t.k === 'op') return `<mo>${xmlEscape(mathmlOp(t.v))}</mo>`;
    if (t.k === 'cmd') return commandXml(t);
    if (t.k === 'lb') {
      p -= 1;
      return `<mrow>${groupXml()}</mrow>`;
    }
    throw new Error(`unexpected token ${t.k}`);
  }

  function groupXml() {
    const open = next();
    if (!open || open.k !== 'lb') throw new Error('expected {');
    const inner = sequence(true);
    const close = next();
    if (!close || close.k !== 'rb') throw new Error('expected }');
    return inner;
  }

  function commandXml(t) {
    const v = t.v;
    if (v === 'left' || v === 'right' || v === 'quad' || v === 'qquad' || v === '!' || v === ',' || v === ';' || v === ':') return '';
    if (FRAC_CMDS.has(v)) return `<mfrac>${groupXml()}${groupXml()}</mfrac>`;
    if (v === 'sqrt') {
      if (peek() && peek().k === 'op' && peek().v === '[') {
        next();
        let idx = '';
        while (peek() && !(peek().k === 'op' && peek().v === ']')) {
          const part = next();
          idx += part.k === 'num' ? `<mn>${xmlEscape(part.v)}</mn>` : `<mi>${xmlEscape(part.v)}</mi>`;
        }
        if (!peek()) throw new Error('unclosed sqrt index');
        next();
        return `<mroot>${groupXml()}${idx}</mroot>`;
      }
      return `<msqrt>${groupXml()}</msqrt>`;
    }
    if (TEXT_CMDS.has(v)) {
      const raw = groupXml().replace(/<[^>]+>/g, '');
      const variant = v === 'mathbf' ? 'bold' : v === 'mathbb' ? 'double-struck'
        : v === 'mathcal' ? 'script' : 'normal';
      return `<mi mathvariant="${variant}">${xmlEscape(raw)}</mi>`;
    }
    if (['overline', 'hat', 'bar', 'vec', 'tilde', 'dot', 'ddot'].includes(v)) {
      const inner = groupXml();
      const accent = v === 'overline' || v === 'bar' ? '¯' : v === 'hat' ? '^'
        : v === 'vec' ? '→' : v === 'tilde' ? '~' : v === 'dot' ? '˙' : '¨';
      return `<mover>${inner}<mo>${xmlEscape(accent)}</mo></mover>`;
    }
    if (v === 'binom') {
      const a = groupXml(); const b = groupXml();
      return `<mrow><mo>(</mo><mtable><mtr><mtd>${a}</mtd></mtr><mtr><mtd>${b}</mtd></mtr></mtable><mo>)</mo></mrow>`;
    }
    if (Object.prototype.hasOwnProperty.call(CMD_TO_GREEK, v)) {
      return `<mi>${xmlEscape(CMD_TO_GREEK[v])}</mi>`;
    }
    if (Object.prototype.hasOwnProperty.call(CMD_TO_MO, v)) {
      return `<mo>${xmlEscape(CMD_TO_MO[v])}</mo>`;
    }
    if (Object.prototype.hasOwnProperty.call(FUNC_CMDS, v)) {
      return `<mi mathvariant="normal">${xmlEscape(FUNC_CMDS[v])}</mi>`;
    }
    if (v === ' ' || v === '~') return '';
    throw new Error(`unsupported LaTeX command \\${v}`);
  }

  function scriptArg() {
    const t = peek();
    if (!t) throw new Error('missing script argument');
    if (t.k === 'lb') { p -= 1; return groupXml(); }
    next();
    return atomFromToken(t);
  }

  function scriptedXml() {
    let base = atomFromToken(next());
    if (!peek() || (peek().k !== 'sup' && peek().k !== 'sub')) return base;
    let subXml = null;
    let supXml = null;
    const first = next().k;
    if (first === 'sub') {
      subXml = scriptArg();
      if (peek() && peek().k === 'sup') { next(); supXml = scriptArg(); }
    } else {
      supXml = scriptArg();
      if (peek() && peek().k === 'sub') { next(); subXml = scriptArg(); }
    }
    if (subXml && supXml) return `<msubsup>${base}${subXml}${supXml}</msubsup>`;
    if (subXml) return `<msub>${base}${subXml}</msub>`;
    return `<msup>${base}${supXml}</msup>`;
  }

  function sequence(stopAtRb) {
    let out = '';
    while (p < tokens.length) {
      if (stopAtRb && tokens[p].k === 'rb') break;
      out += scriptedXml();
    }
    return out;
  }

  const body = sequence(false);
  if (p !== tokens.length) return null;
  return `<math xmlns="http://www.w3.org/1998/Math/MathML"><mrow>${body}</mrow></math>`;
}

/**
 * Minimal structural LaTeX -> MathML converter.
 * @returns {string|null} null when the LaTeX contains unsupported constructs.
 */
function toMathml(latex) {
  try {
    const tokens = latexTokenize(String(latex == null ? '' : latex));
    return parseLatexToMathml(tokens);
  } catch (_) {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* Symbol / variable / unit / assumption extraction                            */
/* -------------------------------------------------------------------------- */

function stripProse(text) {
  let s = String(text == null ? '' : text).trim();
  const cut = s.search(/\b(?:where|with|assuming|such that|provided that|in units of)\b/i);
  if (cut > 0) s = s.slice(0, cut);
  return s;
}

function extractVariables(text) {
  const src = stripProse(text);
  const out = [];
  const seen = new Set();
  for (const tk of significant(scan(src))) {
    let symbol = null;
    if (tk.t === 'ident') {
      if (FUNCTION_WORDS.has(tk.v.toLowerCase()) || STOPWORDS.has(tk.v.toLowerCase())) continue;
      symbol = tk.v;
    } else if (tk.t === 'greek') {
      symbol = tk.v;
    }
    if (symbol && !seen.has(symbol)) { seen.add(symbol); out.push(symbol); }
  }
  return out;
}

function extractDefinitions(text) {
  const src = String(text == null ? '' : text);
  const defs = {};
  const re = /\b([A-Za-z_][A-Za-z0-9_]*|[α-ωΑ-Ω])\s+(?:is|denotes|represents|means|stands for)\s+(?:the\s+)?([^.;,\n]{2,80})/g;
  let match;
  while ((match = re.exec(src)) !== null) {
    const symbol = match[1];
    const meaning = match[2].trim();
    if (STOPWORDS.has(symbol.toLowerCase())) continue;
    if (!defs[symbol]) defs[symbol] = meaning;
  }
  return defs;
}

function extractConstants(text) {
  const src = String(text == null ? '' : text);
  const out = [];
  const seen = new Set();
  const declared = /\b([A-Za-z_][A-Za-z0-9_]*|[α-ωΑ-Ω])\s+is\s+(?:a\s+)?constant\b/gi;
  let match;
  while ((match = declared.exec(src)) !== null) {
    if (!seen.has(match[1])) { seen.add(match[1]); out.push(match[1]); }
  }
  for (const symbol of extractVariables(src)) {
    if (PHYS_CONSTANTS.has(symbol) && !seen.has(symbol)) { seen.add(symbol); out.push(symbol); }
  }
  return out;
}

function extractUnits(text) {
  const src = String(text == null ? '' : text);
  const out = [];
  const seen = new Set();
  const push = (u) => {
    const unit = String(u).trim();
    if (unit && !seen.has(unit)) { seen.add(unit); out.push(unit); }
  };
  const explicit = /\bin\s+([A-Za-z^0-9/\s·^-]{1,30})/gi;
  let match;
  while ((match = explicit.exec(src)) !== null) {
    for (const token of match[1].split(/[\s,]+/)) if (UNIT_WORDS.has(token)) push(token);
  }
  const afterNumber = /(-?\d+(?:\.\d+)?)\s*([A-Za-z][A-Za-z0-9^/-]{0,8})/g;
  while ((match = afterNumber.exec(src)) !== null) {
    const candidate = match[2].replace(/[.,;:]$/, '');
    if (UNIT_WORDS.has(candidate) || UNIT_WORDS.has(candidate.toLowerCase())) push(candidate);
  }
  for (const tk of significant(scan(src))) {
    if (tk.t === 'ident' && UNIT_WORDS.has(tk.v)) push(tk.v);
  }
  return out;
}

function extractAssumptions(text) {
  const src = String(text == null ? '' : text);
  const out = [];
  const seen = new Set();
  const push = (s) => {
    const v = String(s).replace(/\s+/g, ' ').trim();
    if (v && v.length < 220 && !seen.has(v)) { seen.add(v); out.push(v); }
  };
  const clause = /\b(?:assuming|assume|provided|given|if|for|with)\s+([^.;\n]{3,140})/gi;
  let match;
  while ((match = clause.exec(src)) !== null) push(match[1]);
  const rule = /\b([A-Za-z_][A-Za-z0-9_]*|[α-ωΑ-Ω])\s*(>=|<=|!=|>|<|≥|≤|≠)\s*(-?\d+(?:\.\d+)?)/g;
  while ((match = rule.exec(src)) !== null) push(match[0]);
  for (const word of ['ideal', 'non-relativistic', 'inertial', 'neglect', 'steady-state',
    'linear', 'small-angle', 'point masses', 'constant', 'conserved', 'isotropic',
    'homogeneous', 'static', 'frictionless']) {
    if (new RegExp('\\b' + word.replace(/[-\\ ]/g, '\\-') + '\\b', 'i').test(src)) push(word);
  }
  return out;
}

function extractBoundaryConditions(text) {
  const src = String(text == null ? '' : text);
  const out = [];
  const re = /\b(?:boundary|initial)\s+condition[s]?\s*[::]?\s*([^.;\n]{2,120})|\b(as\s+[A-Za-z_][A-Za-z0-9_]*\s*(?:→|->|to)\s*(?:∞|infinity| zero|0))\b|\b(?:at\s+[A-Za-z_][A-Za-z0-9_]*\s*=\s*0)\b/gi;
  let match;
  while ((match = re.exec(src)) !== null) {
    const value = (match[1] || match[2] || match[0] || '').trim();
    if (value && out.indexOf(value) === -1) out.push(value);
  }
  return out;
}

function operatorSkeleton(text) {
  const eq = equationSpan(text);
  const out = [];
  const map = new Map();
  let next = 97;
  const operand = (key) => {
    if (!map.has(key)) {
      const n = next;
      next += 1;
      map.set(key, n <= 122 ? String.fromCharCode(n) : 'a' + (n - 97));
    }
    return map.get(key);
  };
  for (const tk of significant(scan(eq))) {
    if (tk.t === 'ident') {
      if (FUNCTION_WORDS.has(tk.v.toLowerCase())) { out.push('\\' + tk.v.toLowerCase()); continue; }
      for (const ch of tk.v) out.push(operand(ch));
    } else if (tk.t === 'num' || tk.t === 'greek') {
      out.push(operand(tk.v));
    } else if (tk.t === 'op') {
      out.push(Object.prototype.hasOwnProperty.call(CANON_OP, tk.v) ? CANON_OP[tk.v] : tk.v);
    } else if (tk.t === 'sym') {
      out.push(Object.prototype.hasOwnProperty.call(SYM_LATEX, tk.v) ? tk.v : '?');
    } else if (tk.t === 'sup') {
      out.push('^');
    } else if (tk.t === 'sub') {
      out.push('_');
    } else if (tk.t === 'paren') {
      out.push(tk.v);
    } else if (tk.t === 'cmd') {
      out.push('\\' + tk.v);
    }
  }
  return out.join('');
}

function detectAmbiguities(text, latexDetail) {
  const src = String(text == null ? '' : text);
  const out = [];
  if (/[≈≡≃∝≤≥≠]/.test(src)) {
    out.push({ type: 'relation-glyph', detail: 'relation is not plain equality; original glyph preserved' });
  }
  const latinV = /(^|[^A-Za-z\\])v(?![A-Za-z])/.test(src);
  const greekNu = src.indexOf('ν') !== -1;
  if (latinV && greekNu) {
    out.push({ type: 'v-vs-nu', detail: 'Latin v and Greek ν both present; kept distinct' });
  }
  if (/−/.test(src) && /-/.test(src)) {
    out.push({ type: 'minus-vs-hyphen', detail: 'both U+2212 minus and ASCII hyphen present; kept distinct' });
  }
  if (latexDetail && !latexDetail.converted) {
    out.push({ type: 'latex-unparsed', detail: latexDetail.reason || 'input not confidently parsed' });
  }
  return out;
}

function classifyEquation(text) {
  const src = String(text == null ? '' : text);
  const elements = (src.match(/\b[A-Z][a-z]?\b/g) || []).filter((s) => CHEM_ELEMENTS.has(s));
  if (CHEM_ARROW_RE.test(src) && elements.length >= 2) return 'chemistry';
  if (/\b(?:proof|q\.?e\.?d\.?|therefore|hence|thus)\b/i.test(src) && RELATION_RE.test(src)) return 'proof';
  if (/\b(?:derivation|deriving|differentiat\w*|integrat\w*|substitut\w*|expand\w*|simplif\w*)\b/i.test(src)) return 'derivation';
  const physics = /\b(?:velocity|energy|force|mass|momentum|charge|field|wavelength|frequency|temperature|pressure|electric|magnetic|quantum|relativ\w*|thermodynamic\w*|entropy|acceleration|power|current|voltage|potential)\b/i.test(src)
    || /(?:m\/s|kg|J\b|N\b|W\b|Pa\b|Hz\b|\bK\b|mol\b|\bT\b|eV\b)/.test(src)
    || /\b(?:[cGhkR]|k_B|N_A|eps0|mu0|hbar)\b/.test(src);
  if (physics) return 'physics';
  return 'math';
}

/**
 * Pure structural parse of an equation-like string.
 * @returns {Object} JSON-serializable record with confidence and provenance.
 */
function parseEquation(text, opts = {}) {
  const original = String(text == null ? '' : text).trim();
  const eq = equationSpan(original);
  const defs = extractDefinitions(original);
  const variables = extractVariables(original).map((symbol) => ({
    symbol,
    meaning: defs[symbol] || null,
    role: extractConstants(original).indexOf(symbol) !== -1 ? 'constant' : 'variable'
  }));
  const constants = extractConstants(original);
  const units = extractUnits(original);
  const assumptions = extractAssumptions(original);
  const boundaryConditions = extractBoundaryConditions(original);
  const latexDetail = toLatexDetailed(eq);
  const mathml = latexDetail.converted ? toMathml(latexDetail.latex) : null;
  const skeleton = operatorSkeleton(original);
  const ambiguous = detectAmbiguities(original, latexDetail);
  const confidence = C.confidence(
    [0.45, latexDetail.converted ? 0.95 : 0.3],
    [0.20, variables.length ? 0.85 : 0.35],
    [0.15, units.length || Object.keys(defs).length ? 0.85 : 0.5],
    [0.10, assumptions.length || boundaryConditions.length ? 0.8 : 0.55],
    [0.10, eq && RELATION_RE.test(eq) ? 0.95 : 0.45]
  );
  return {
    plain: original,
    equation: eq,
    kind: classifyEquation(original),
    name: (opts && opts.name) ? String(opts.name).slice(0, 200) : eq.slice(0, 160),
    latex: latexDetail.latex,
    mathml,
    latexConfidence: latexDetail.confidence,
    confidence: C.clamp01(confidence),
    variables,
    constants,
    units,
    assumptions,
    boundaryConditions,
    definitions: defs,
    structureKey: skeleton,
    operatorSkeleton: skeleton,
    ambiguous,
    contextText: (opts && opts.context) ? String(opts.context).slice(0, 900) : ''
  };
}

/* -------------------------------------------------------------------------- */
/* Resilience helpers for injected adapters (no hard imports)                  */
/* -------------------------------------------------------------------------- */

function delay(ms) {
  return new Promise((resolve) => { setTimeout(resolve, Math.max(0, ms)); });
}

function fullJitter(ms) {
  return Math.floor(Math.random() * Math.max(0, ms));
}

function createCircuit(threshold = 3) {
  let failures = 0;
  let open = false;
  return {
    isOpen: () => open,
    ok: () => { failures = 0; open = false; },
    fail: () => { failures += 1; if (failures >= threshold) open = true; }
  };
}

async function withRetry(fn, { retries = 1, baseMs = 16, shouldCancel = null } = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (shouldCancel && shouldCancel()) return { ok: false, cancelled: true };
    try {
      return { ok: true, value: await fn() };
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await delay(fullJitter(baseMs * (2 ** attempt)));
    }
  }
  return { ok: false, error: lastErr };
}

/* -------------------------------------------------------------------------- */
/* Service                                                                    */
/* -------------------------------------------------------------------------- */

function ensureSchema(db) {
  // Kernel schema.js already owns this table. This additive IF NOT EXISTS is a
  // defensive no-op when the service is created standalone (e.g. in tests).
  db.exec(`
    CREATE TABLE IF NOT EXISTS bi_equations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id INTEGER NOT NULL,
      page INTEGER,
      node_id INTEGER,
      kind TEXT NOT NULL DEFAULT 'math',
      name TEXT,
      latex TEXT,
      mathml TEXT,
      plain TEXT,
      variables_json TEXT NOT NULL DEFAULT '[]',
      constants_json TEXT NOT NULL DEFAULT '[]',
      units_json TEXT NOT NULL DEFAULT '[]',
      assumptions_json TEXT NOT NULL DEFAULT '[]',
      context_text TEXT,
      confidence REAL NOT NULL DEFAULT 0,
      UNIQUE (document_id, page, plain)
    );
    CREATE INDEX IF NOT EXISTS idx_bi_eq_doc ON bi_equations(document_id, page);
  `);
}

function createEquationsService({
  store, jobs = null, text = null, events = null, services = null,
  sympy = null, ocr = null, pages = null, now = null
} = {}) {
  if (!store || !store.db) throw new Error('createEquationsService needs a store with a db');
  const db = store.db;
  const nowFn = typeof now === 'function' ? now : nowIso;
  const ocrCircuit = createCircuit(3);
  const sympyCircuit = createCircuit(3);
  const metaCache = new Map();
  ensureSchema(db);

  function emit(name, payload) {
    try { if (typeof events === 'function') events(name, payload); } catch (_) { /* events are best effort */ }
  }

  function failSafe(name, err) {
    emit('equations:error', { name, message: err && err.message ? err.message : String(err), at: nowFn() });
    return null;
  }

  function docMeta(documentId) {
    const key = Number(documentId);
    if (metaCache.has(key)) return metaCache.get(key);
    let meta = null;
    try {
      const row = db.prepare('SELECT book_id, metadata_json, doc_type FROM bi_documents WHERE id = ?').get(key);
      if (row) {
        const raw = J(row.metadata_json, {});
        meta = {
          bookId: row.book_id == null ? null : Number(row.book_id),
          title: raw.title == null ? null : String(raw.title),
          subject: raw.subject == null ? (raw.subjects == null ? null : String(raw.subjects)) : String(raw.subject),
          keywords: Array.isArray(raw.keywords) ? raw.keywords.map(String) : [],
          docType: row.doc_type || null
        };
      }
    } catch (_) { meta = null; }
    metaCache.set(key, meta);
    return meta;
  }

  function resolveDocumentId(bookId, provided) {
    if (provided != null && Number.isInteger(Number(provided)) && Number(provided) > 0) return Number(provided);
    const numeric = Number(bookId);
    if (!Number.isInteger(numeric) || numeric <= 0) return null;
    try {
      const row = db.prepare('SELECT id FROM bi_documents WHERE book_id = ?').get(numeric);
      return row ? Number(row.id) : null;
    } catch (_) { return null; }
  }

  function filePathForBook(bookId) {
    try {
      const row = db.prepare('SELECT file_path FROM books WHERE id = ?').get(Number(bookId));
      return row && row.file_path ? String(row.file_path) : null;
    } catch (_) { return null; }
  }

  function nodeIdForPage(documentId, page) {
    try {
      const row = db.prepare(`SELECT id FROM bi_structure_nodes
        WHERE document_id = ? AND (page_start IS NULL OR page_start <= ?)
          AND (page_end IS NULL OR page_end >= ?)
        ORDER BY page_start DESC, order_index ASC LIMIT 1`).get(Number(documentId), Number(page), Number(page));
      return row ? Number(row.id) : null;
    } catch (_) { return null; }
  }

  function decode(row) {
    if (!row) return null;
    const meta = docMeta(row.document_id);
    const assumptions = J(row.assumptions_json, []);
    const plainAssumptions = Array.isArray(assumptions)
      ? assumptions.filter((a) => !String(a).startsWith('[boundary] '))
      : [];
    const boundaries = Array.isArray(assumptions)
      ? assumptions.filter((a) => String(a).startsWith('[boundary] ')).map((a) => String(a).slice(11))
      : [];
    const structureKey = operatorSkeleton(row.plain || '');
    return {
      id: Number(row.id),
      bookId: meta ? meta.bookId : null,
      documentId: Number(row.document_id),
      page: row.page == null ? null : Number(row.page),
      nodeId: row.node_id == null ? null : Number(row.node_id),
      kind: row.kind || 'math',
      name: row.name || null,
      latex: row.latex || null,
      mathml: row.mathml || null,
      plain: row.plain || '',
      variables: J(row.variables_json, []),
      constants: J(row.constants_json, []),
      units: J(row.units_json, []),
      assumptions: plainAssumptions,
      boundaryConditions: boundaries,
      contextText: row.context_text || '',
      confidence: C.clamp01(row.confidence),
      structureKey,
      operatorSkeleton: structureKey,
      subject: meta ? meta.subject : null,
      title: meta ? meta.title : null,
      navigation: {
        bookId: meta ? meta.bookId : null,
        documentId: Number(row.document_id),
        page: row.page == null ? null : Number(row.page)
      }
    };
  }

  function insertEquation({ documentId, page, nodeId, parsed, contextText }) {
    const boundaries = (parsed.boundaryConditions || []).map((b) => '[boundary] ' + String(b));
    const assumptions = [...(parsed.assumptions || []), ...boundaries];
    const info = db.prepare(`INSERT OR IGNORE INTO bi_equations
      (document_id, page, node_id, kind, name, latex, mathml, plain,
       variables_json, constants_json, units_json, assumptions_json, context_text, confidence)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      Number(documentId), page == null ? null : Number(page), nodeId == null ? null : Number(nodeId),
      String(parsed.kind || 'math'), parsed.name ? String(parsed.name).slice(0, 200) : null,
      parsed.latex || parsed.plain, parsed.mathml || null, String(parsed.plain || '').slice(0, 4000),
      JSON.stringify(parsed.variables || []), JSON.stringify(parsed.constants || []),
      JSON.stringify(parsed.units || []), JSON.stringify(assumptions),
      contextText ? String(contextText).slice(0, 900) : null, C.clamp01(parsed.confidence)
    );
    if (!info.changes) return null;
    const id = Number(info.lastInsertRowid);
    try {
      store.addEvidence({
        entityType: 'equation',
        entityId: String(id),
        quote: String(parsed.plain || '').slice(0, 4000),
        sourceLocation: `document:${documentId} page:${page == null ? '?' : page}`,
        explanation: `Equation extracted from indexed page text; kind=${parsed.kind}, structure=${parsed.structureKey || ''}`,
        confidence: C.clamp01(parsed.confidence)
      });
    } catch (_) { /* evidence is best effort */ }
    return id;
  }

  async function resolvePages({ bookId, documentId, payload, shouldCancel, onProgress }) {
    if (typeof pages === 'function') {
      try {
        const provided = await pages(Number(bookId), { documentId, payload, shouldCancel, onProgress });
        if (Array.isArray(provided) && provided.length) return provided;
      } catch (err) { emit('equations:adapter-error', { adapter: 'pages', message: String(err && err.message || err) }); }
    }
    // Reuse the passage index when present: this is the integrate-not-duplicate
    // path. No second PDF parse is needed when passages.js already ran.
    try {
      const rows = db.prepare(`SELECT page, text FROM bi_passages
        WHERE document_id = ? AND text IS NOT NULL AND text <> '' ORDER BY page ASC`).all(Number(documentId));
      if (rows.length) {
        const byPage = new Map();
        for (const row of rows) {
          const p = Number(row.page);
          byPage.set(p, (byPage.get(p) || '') + (byPage.get(p) ? '\n' : '') + String(row.text));
        }
        return [...byPage.entries()].map(([page, textValue]) => ({ page, text: textValue }));
      }
    } catch (_) { /* passages table absent: fall through */ }

    const filePath = payload.filePath || filePathForBook(bookId);
    if (filePath && text && typeof text.pages === 'function') {
      return await text.pages(filePath, { onProgress, shouldCancel });
    }
    if (ocr && typeof ocr === 'object' && !ocrCircuit.isOpen() && filePath) {
      const attempt = await withRetry(
        () => (typeof ocr.pages === 'function' ? ocr.pages(filePath) : Promise.resolve([])),
        { retries: 1, shouldCancel }
      );
      if (attempt.ok && Array.isArray(attempt.value) && attempt.value.length) {
        ocrCircuit.ok();
        return attempt.value;
      }
      ocrCircuit.fail();
      emit('equations:adapter-degraded', { adapter: 'ocr', reason: attempt.cancelled ? 'cancelled' : 'unavailable' });
    }
    return [];
  }

  async function enhanceWithSympy(parsed) {
    if (!sympy || typeof sympy !== 'object' || sympyCircuit.isOpen()) return parsed;
    const fn = typeof sympy.toLatex === 'function' ? sympy.toLatex
      : typeof sympy.latex === 'function' ? sympy.latex : null;
    if (!fn) return parsed;
    const attempt = await withRetry(() => fn(parsed.equation || parsed.plain), { retries: 0 });
    if (!attempt.ok || typeof attempt.value !== 'string' || !attempt.value.trim()) {
      sympyCircuit.fail();
      emit('equations:adapter-degraded', { adapter: 'sympy' });
      return parsed;
    }
    sympyCircuit.ok();
    return { ...parsed, latex: attempt.value.trim(), latexConfidence: 0.95, confidence: C.clamp01(parsed.confidence + 0.05) };
  }

  async function runExtraction(ctx) {
    const payload = (ctx && ctx.payload) || {};
    const bookId = Number(payload.bookId || ((ctx && ctx.documentId) ? null : 0));
    const documentId = resolveDocumentId(bookId, (ctx && ctx.documentId) || payload.documentId);
    const shouldCancel = () => Boolean(ctx && typeof ctx.shouldCancel === 'function' && ctx.shouldCancel());
    const progress = (done, total, message) => {
      if (ctx && typeof ctx.progress === 'function') ctx.progress(done, total, message);
    };
    const result = {
      bookId: Number.isFinite(bookId) && bookId > 0 ? bookId : null,
      documentId, scannedPages: 0, candidates: 0, stored: 0,
      skipped: 0, errors: [], cancelled: false, reason: null
    };
    if (!documentId) {
      result.reason = 'no indexed document for this book; run the scanner first';
      return result;
    }
    const pageList = await resolvePages({
      bookId, documentId, payload, shouldCancel,
      onProgress: (info) => progress(info && info.page ? info.page : 0, info && info.pages ? info.pages : 1, 'Extracting page text')
    });
    if (!pageList.length) {
      result.reason = 'no page text available (passages index, PDF file path or OCR adapter required)';
      return result;
    }
    progress(0, pageList.length, 'Scanning for equations');
    for (let idx = 0; idx < pageList.length; idx += 1) {
      if (shouldCancel()) { result.cancelled = true; break; }
      const pageRow = pageList[idx];
      const page = pageRow && pageRow.page != null ? Number(pageRow.page) : idx + 1;
      result.scannedPages += 1;
      progress(idx + 1, pageList.length, `Scanning page ${page}`);
      let candidates;
      try {
        candidates = detectEquations(pageRow && pageRow.text);
      } catch (err) {
        result.errors.push({ page, message: String(err && err.message || err) });
        continue;
      }
      for (const candidate of candidates) {
        if (shouldCancel()) { result.cancelled = true; break; }
        result.candidates += 1;
        try {
          let parsed = parseEquation(candidate.text, { context: candidate.context });
          parsed = await enhanceWithSympy(parsed);
          const id = insertEquation({
            documentId,
            page,
            nodeId: nodeIdForPage(documentId, page),
            parsed,
            contextText: candidate.context
          });
          if (id) result.stored += 1;
          else result.skipped += 1;
        } catch (err) {
          result.errors.push({ page, message: String(err && err.message || err) });
        }
      }
      if (result.cancelled) break;
    }
    emit('equations:extracted', {
      bookId: result.bookId, documentId, stored: result.stored,
      candidates: result.candidates, cancelled: result.cancelled, at: nowFn()
    });
    return result;
  }

  if (jobs && typeof jobs.register === 'function') {
    try { jobs.register('equations', runExtraction); } catch (_) { /* already registered */ }
  }

  /** Enqueue extraction; returns a job descriptor immediately. */
  function extract(bookId, opts = {}) {
    const numeric = Number(bookId);
    if (!Number.isInteger(numeric) || numeric <= 0) {
      return Promise.resolve({ jobId: null, bookId: null, error: 'bookId must be a positive integer' });
    }
    const documentId = resolveDocumentId(numeric, opts.documentId);
    const payload = { ...opts, bookId: numeric, documentId };
    if (jobs && typeof jobs.enqueue === 'function') {
      return Promise.resolve(jobs.enqueue('equations', {
        documentId,
        payload,
        idempotencyKey: opts.idempotencyKey || C.stableId('equations', numeric, opts.filePath || '')
      })).then((job) => ({
        jobId: job && job.id ? Number(job.id) : null,
        bookId: numeric, documentId, status: job ? job.status : 'queued'
      })).catch((err) => failSafe('extract', err) || { jobId: null, bookId: numeric, error: String(err && err.message || err) });
    }
    // No queue injected: degrade to an inline run (still cancellable via opts).
    return runExtraction({ payload, documentId, shouldCancel: opts.shouldCancel || null, progress: opts.progress || null })
      .then((result) => ({ jobId: null, bookId: numeric, documentId, inline: true, result }));
  }

  function status(jobId) {
    if (!jobs || typeof jobs.get !== 'function') return null;
    try { return jobs.get(jobId); } catch (err) { return failSafe('status', err); }
  }

  function list(filters = {}) {
    const f = filters && typeof filters === 'object' ? filters : {};
    const clauses = [];
    const params = [];
    if (f.documentId != null) { clauses.push('document_id = ?'); params.push(Number(f.documentId)); }
    if (f.bookId != null) {
      const doc = resolveDocumentId(f.bookId, null);
      clauses.push('document_id = ?');
      params.push(doc == null ? -1 : doc);
    }
    if (f.kind != null && C.KINDS.equations.indexOf(String(f.kind)) !== -1) {
      clauses.push('kind = ?'); params.push(String(f.kind));
    }
    if (f.page != null) { clauses.push('page = ?'); params.push(Number(f.page)); }
    if (f.minConfidence != null) { clauses.push('confidence >= ?'); params.push(C.clamp01(f.minConfidence)); }
    if (f.variable != null) { clauses.push('variables_json LIKE ?'); params.push('%' + String(f.variable) + '%'); }
    const where = clauses.length ? 'WHERE ' + clauses.join(' AND ') : '';
    const limit = Math.max(1, Math.min(1000, Number(f.limit) || 200));
    const offset = Math.max(0, Number(f.offset) || 0);
    try {
      const rows = db.prepare(`SELECT * FROM bi_equations ${where} ORDER BY document_id, page, id LIMIT ? OFFSET ?`)
        .all(...params, limit, offset);
      let records = rows.map(decode).filter(Boolean);
      if (f.subject != null) {
        const needle = String(f.subject).toLowerCase();
        records = records.filter((r) => String(r.subject || '').toLowerCase().indexOf(needle) !== -1);
      }
      return records;
    } catch (err) {
      failSafe('list', err);
      return [];
    }
  }

  function get(id) {
    try {
      const numeric = Number(id);
      if (!Number.isInteger(numeric) || numeric <= 0) return null;
      return decode(db.prepare('SELECT * FROM bi_equations WHERE id = ?').get(numeric));
    } catch (err) {
      failSafe('get', err);
      return null;
    }
  }

  function search(query, opts = {}) {
    const raw = String(query == null ? '' : query).trim();
    if (!raw) return [];
    const terms = [...new Set(raw.toLowerCase().split(/[^a-z0-9≈≈≡∝≤≥≠α-ω]+/i).filter((t) => t.length > 0))];
    const queryLooksMath = RELATION_RE.test(raw) || MATH_MARKER_RE.test(raw);
    const querySkeleton = queryLooksMath ? operatorSkeleton(raw) : null;
    const limit = Math.max(1, Math.min(100, Number(opts && opts.limit) || 25));
    try {
      const rows = db.prepare('SELECT * FROM bi_equations ORDER BY id ASC LIMIT 2000').all();
      const scored = [];
      for (const row of rows) {
        const rec = decode(row);
        if (!rec) continue;
        const symbols = (rec.variables || []).map((v) => (typeof v === 'string' ? v : v && v.symbol) || '');
        const haystack = [rec.name, rec.plain, rec.latex, rec.contextText, rec.subject, rec.title,
          rec.kind, ...symbols, ...(rec.constants || []), ...(rec.units || [])]
          .filter(Boolean).join(' ').toLowerCase();
        let score = 0;
        for (const term of terms) {
          if (haystack.indexOf(term) !== -1) score += 1;
          if (symbols.some((s) => String(s).toLowerCase() === term)) score += 3;
          if (String(rec.subject || '').toLowerCase().indexOf(term) !== -1) score += 2;
          if (String(rec.name || '').toLowerCase().indexOf(term) !== -1) score += 2;
        }
        if (querySkeleton) {
          const rowSkeleton = rec.structureKey || operatorSkeleton(rec.plain);
          if (rowSkeleton === querySkeleton) score += 8;
          else if (rowSkeleton && rowSkeleton.indexOf(querySkeleton) !== -1) score += 3;
        }
        if (score > 0) scored.push({ ...rec, score });
      }
      scored.sort((a, b) => b.score - a.score || a.id - b.id);
      return scored.slice(0, limit);
    } catch (err) {
      failSafe('search', err);
      return [];
    }
  }

  function related(id, opts = {}) {
    const source = get(id);
    if (!source) return [];
    const symbols = new Set((source.variables || []).map((v) => (typeof v === 'string' ? v : v && v.symbol)).filter(Boolean));
    for (const constant of source.constants || []) symbols.add(constant);
    const skeleton = source.structureKey || operatorSkeleton(source.plain);
    const limit = Math.max(1, Math.min(50, Number(opts && opts.limit) || 12));
    try {
      const rows = db.prepare('SELECT * FROM bi_equations WHERE id <> ? ORDER BY id ASC LIMIT 2000').all(Number(source.id));
      const scored = [];
      for (const row of rows) {
        const rec = decode(row);
        if (!rec) continue;
        const other = new Set((rec.variables || []).map((v) => (typeof v === 'string' ? v : v && v.symbol)).filter(Boolean));
        for (const constant of rec.constants || []) other.add(constant);
        const shared = [...symbols].filter((s) => other.has(s));
        const otherSkeleton = rec.structureKey || operatorSkeleton(rec.plain);
        const sameStructure = Boolean(skeleton && otherSkeleton && skeleton === otherSkeleton);
        let score = shared.length * 2 + (sameStructure ? 5 : 0) + (rec.kind === source.kind ? 0.5 : 0);
        if (score <= 0) continue;
        scored.push({
          ...rec,
          relation: {
            sharedVariables: shared,
            sameStructure,
            score,
            sourceId: Number(source.id),
            sourceNavigation: source.navigation
          }
        });
      }
      scored.sort((a, b) => b.relation.score - a.relation.score || a.id - b.id);
      return scored.slice(0, limit);
    } catch (err) {
      failSafe('related', err);
      return [];
    }
  }

  return {
    name: 'equations',
    extract, list, search, get, related, status,
    // Exposed for diagnostics/tests; these are thin, safe wrappers.
    detect: (pageText) => detectEquations(pageText),
    parse: (text, opts) => parseEquation(text, opts)
  };
}

module.exports = {
  createEquationsService,
  // Pure helpers required by the task contract and by tests.
  toLatex,
  toMathml,
  parseEquation,
  extractVariables,
  classifyEquation,
  // Additional pure helpers (documented reuse for the renderer / tests).
  toLatexDetailed,
  extractConstants,
  extractUnits,
  extractAssumptions,
  extractBoundaryConditions,
  extractDefinitions,
  operatorSkeleton,
  detectEquations,
  equationSpan
};
