/* ============================================================================
   Batch 3 — Feature 29: Mathematical Formula Explorer

   Scope / limitations (important, do not read more into this file than exists):
   - No SymPy, mathjs, KaTeX or MathJax is installed. Symbol manipulation here is
     limited to canonicalising commutative operands of `+` and `*` so two
     expressions can be compared for *simple* equivalence. There is no general
     algebra, no differentiation engine and no symbolic solver. evaluate()
     therefore reports `symbolicCheck: 'limited'` on every result.
   - LaTeX is NEVER typeset. `latex` is kept verbatim for a future renderer and
     `latexText` is a readable plain-text/Unicode approximation produced by a
     tiny local renderer. Render quality is not a claim of KaTeX/MathJax support.
   - The numeric evaluator is a hand-written tokenizer + recursive-descent
     parser in pure JS. There is no `eval`, no `new Function`, no network, and no
     new dependency. Numbers, identifiers, + - * / ^, parentheses, unary minus,
     PI/G and sqrt/sin/cos/tan/ln/log/exp/abs/pow are supported.
   - The locked schema has no columns for `expression`, `description`,
     `applications`, `related`, `domain`, `notation` or `courseId`. These travel
     in a versioned envelope inside `units_json` (key `units` holds the real
     unit map). Only this engine reads that column, so the round trip is safe.
   - Curated formulas are real, well-known relations. They are inserted ONLY on
     an explicit request (`create({ seedCurated: true })` or
     `list({ seedCurated: true })`) and carry NO sources: `verified` is 0 and the
     `note` says plainly that the derivation was not verified against an
     indexed document. No book, page or quote is ever invented.
   - `ai` is accepted for interface parity with sibling engines but is unused:
     this engine performs no model calls and fetches no remote data.
   ========================================================================== */
'use strict';

/* -------------------------------------------------------------------------- */
/* Dimensions and units                                                       */
/* -------------------------------------------------------------------------- */

const DIMS = Object.freeze(['M', 'L', 'T', 'K', 'I', 'N', 'J']);
const GRAVITATIONAL_CONSTANT = 6.67430e-11; // CODATA SI value, m^3 kg^-1 s^-2.

function asId(v) {
  if (typeof v === 'string' && v.trim() && !/^\d+$/.test(v.trim())) return v.trim();
  if (typeof c !== 'undefined' && c && typeof c.id === 'function') return c.id(v, 'id');
  return v;
}

function zeroDim() {
  return { M: 0, L: 0, T: 0, K: 0, I: 0, N: 0, J: 0 };
}

function dim(parts) {
  return Object.assign(zeroDim(), parts || {});
}

function dimMul(a, b) {
  const out = {};
  for (const key of DIMS) out[key] = (a[key] || 0) + (b[key] || 0);
  return out;
}

function dimDiv(a, b) {
  const out = {};
  for (const key of DIMS) out[key] = (a[key] || 0) - (b[key] || 0);
  return out;
}

function dimPow(a, n) {
  if (!Number.isFinite(n)) return null;
  const out = {};
  for (const key of DIMS) out[key] = (a[key] || 0) * n;
  return out;
}

function dimEqual(a, b) {
  if (!a || !b) return false;
  return DIMS.every((key) => Math.abs((a[key] || 0) - (b[key] || 0)) < 1e-9);
}

const UNIT_BASE = Object.freeze({
  kg: dim({ M: 1 }), g: dim({ M: 1 }), m: dim({ L: 1 }), cm: dim({ L: 1 }), km: dim({ L: 1 }),
  s: dim({ T: 1 }), min: dim({ T: 1 }), h: dim({ T: 1 }),
  K: dim({ K: 1 }), A: dim({ I: 1 }), mol: dim({ N: 1 }), cd: dim({ J: 1 }),
  N: dim({ M: 1, L: 1, T: -2 }), J: dim({ M: 1, L: 2, T: -2 }),
  Pa: dim({ M: 1, L: -1, T: -2 }), atm: dim({ M: 1, L: -1, T: -2 }),
  W: dim({ M: 1, L: 2, T: -3 }), Hz: dim({ T: -1 }), C: dim({ I: 1, T: 1 }),
  V: dim({ M: 1, L: 2, T: -3, I: -1 }), ohm: dim({ M: 1, L: 2, T: -3, I: -2 }),
  G: dim({ M: -1, L: 3, T: -2 }), // gravitational constant
  R: dim({ M: 1, L: 2, T: -2, K: -1, N: -1 }) // molar gas constant
});

const SUPERSCRIPT = Object.freeze({
  '-': '⁻', '+': '⁺', '.': '·',
  0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵',
  6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹'
});

function superscript(value) {
  if (Number.isInteger(value)) {
    return String(value).split('').map((c) => SUPERSCRIPT[c] || c).join('');
  }
  return `^${value}`;
}

function formatDim(d) {
  if (!d) return 'unknown';
  const parts = [];
  for (const key of DIMS) {
    const power = d[key] || 0;
    if (power) parts.push(`${key}${superscript(power)}`);
  }
  return parts.length ? parts.join('·') : '1 (dimensionless)';
}

/* -------------------------------------------------------------------------- */
/* Tiny tokenizer + recursive-descent parser (no eval / new Function)         */
/* -------------------------------------------------------------------------- */

function tokenize(source) {
  const text = String(source == null ? '' : source);
  const out = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (/\s/.test(ch)) { i += 1; continue; }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(text[i + 1] || ''))) {
      let j = i;
      while (j < text.length && /[0-9]/.test(text[j])) j += 1;
      if (text[j] === '.') {
        j += 1;
        while (j < text.length && /[0-9]/.test(text[j])) j += 1;
      }
      if (text[j] === 'e' || text[j] === 'E') {
        let p = j + 1;
        if (text[p] === '+' || text[p] === '-') p += 1;
        if (/[0-9]/.test(text[p] || '')) {
          while (p < text.length && /[0-9]/.test(text[p])) p += 1;
          j = p;
        }
      }
      const raw = text.slice(i, j);
      const value = Number(raw);
      if (!Number.isFinite(value)) throw new Error(`invalid number "${raw}"`);
      out.push({ t: 'num', v: value });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < text.length && /[A-Za-z0-9_]/.test(text[j])) j += 1;
      out.push({ t: 'ident', v: text.slice(i, j) });
      i = j;
      continue;
    }
    const mapped = ch === '×' || ch === '·' ? '*' : ch === '÷' ? '/' : ch === '−' ? '-' : ch;
    if ('+-*/^(),'.includes(mapped)) {
      out.push({ t: mapped === '(' ? 'lparen' : mapped === ')' ? 'rparen' : mapped === ',' ? 'comma' : 'op', v: mapped });
      i += 1;
      continue;
    }
    throw new Error(`unexpected character "${ch}" at position ${i}`);
  }
  return out;
}

const FUNCTIONS = Object.freeze({
  sqrt: { arity: 1, fn: Math.sqrt },
  sin: { arity: 1, fn: Math.sin },
  cos: { arity: 1, fn: Math.cos },
  tan: { arity: 1, fn: Math.tan },
  ln: { arity: 1, fn: Math.log },
  log: { arity: 1, fn: Math.log10 },
  exp: { arity: 1, fn: Math.exp },
  abs: { arity: 1, fn: Math.abs },
  pow: { arity: 2, fn: Math.pow }
});

function parseExpression(source) {
  const tokens = tokenize(source);
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  function expr() {
    let node = term();
    while (peek() && peek().t === 'op' && (peek().v === '+' || peek().v === '-')) {
      const op = next().v;
      node = { t: 'bin', op, l: node, r: term() };
    }
    return node;
  }

  function term() {
    let node = unary();
    while (peek() && peek().t === 'op' && (peek().v === '*' || peek().v === '/')) {
      const op = next().v;
      node = { t: 'bin', op, l: node, r: unary() };
    }
    return node;
  }

  function unary() {
    if (peek() && peek().t === 'op' && (peek().v === '+' || peek().v === '-')) {
      const op = next().v;
      return { t: 'un', op, e: unary() };
    }
    return power();
  }

  function power() {
    const base = atom();
    if (peek() && peek().t === 'op' && peek().v === '^') {
      next();
      return { t: 'bin', op: '^', l: base, r: unary() }; // right-associative
    }
    return base;
  }

  function atom() {
    const token = next();
    if (!token) throw new Error('expression ended unexpectedly');
    if (token.t === 'num') return { t: 'num', v: token.v };
    if (token.t === 'lparen') {
      const inner = expr();
      if (!peek() || peek().t !== 'rparen') throw new Error('missing closing parenthesis');
      next();
      return inner;
    }
    if (token.t === 'ident') {
      const name = token.v;
      const fn = FUNCTIONS[name.toLowerCase()];
      if (fn && peek() && peek().t === 'lparen') {
        next();
        const args = [];
        if (peek() && peek().t !== 'rparen') {
          args.push(expr());
          while (peek() && peek().t === 'comma') {
            next();
            args.push(expr());
          }
        }
        if (!peek() || peek().t !== 'rparen') throw new Error(`missing closing parenthesis in ${name}(...)`);
        next();
        if (args.length !== fn.arity) throw new Error(`${name} expects ${fn.arity} argument(s), got ${args.length}`);
        return { t: 'call', name: name.toLowerCase(), args };
      }
      return { t: 'var', name };
    }
    throw new Error(`unexpected token "${token.v}"`);
  }

  if (!tokens.length) throw new Error('expression must not be empty');
  const ast = expr();
  if (pos !== tokens.length) throw new Error(`unexpected trailing token "${tokens[pos].v}"`);
  return ast;
}

function collectVariables(node, set) {
  const out = set || new Set();
  if (!node) return out;
  if (node.t === 'var') {
    if (node.name !== 'PI' && node.name !== 'G') out.add(node.name);
  } else if (node.t === 'bin') {
    collectVariables(node.l, out);
    collectVariables(node.r, out);
  } else if (node.t === 'un') {
    collectVariables(node.e, out);
  } else if (node.t === 'call') {
    for (const arg of node.args) collectVariables(arg, out);
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Limited canonicalisation — commutative + and * only                       */
/* -------------------------------------------------------------------------- */

function canonical(node) {
  if (!node) return node;
  if (node.t === 'bin') {
    let l = canonical(node.l);
    let r = canonical(node.r);
    if ((node.op === '+' || node.op === '*') && canonicalString(r) < canonicalString(l)) {
      const tmp = l; l = r; r = tmp;
    }
    return { t: 'bin', op: node.op, l, r };
  }
  if (node.t === 'un') return { t: 'un', op: node.op, e: canonical(node.e) };
  if (node.t === 'call') return { t: 'call', name: node.name, args: node.args.map(canonical) };
  return node;
}

function canonicalString(node) {
  if (!node) return '';
  if (node.t === 'num') return String(node.v);
  if (node.t === 'var') return node.name;
  if (node.t === 'un') return `${node.op}(${canonicalString(node.e)})`;
  if (node.t === 'call') return `${node.name}(${node.args.map(canonicalString).join(',')})`;
  return `(${canonicalString(node.l)}${node.op}${canonicalString(node.r)})`;
}

function canonicaliseExpression(source) {
  return canonicalString(canonical(parseExpression(source)));
}

// Exposed as a documented, deliberately narrow equivalence test.
function simpleEquivalence(left, right) {
  try {
    return canonicaliseExpression(left) === canonicaliseExpression(right);
  } catch (_) {
    return false;
  }
}

/* -------------------------------------------------------------------------- */
/* Unit parsing                                                               */
/* -------------------------------------------------------------------------- */

function parseUnit(source) {
  if (source == null || source === '') return { dim: zeroDim(), ok: false };
  let tokens;
  try {
    tokens = tokenize(String(source));
  } catch (_) {
    return { dim: zeroDim(), ok: false };
  }
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];
  const isValue = (t) => t && (t.t === 'ident' || t.t === 'num' || t.t === 'lparen');

  function expr() {
    let result = term();
    while (peek() && peek().t === 'op' && (peek().v === '*' || peek().v === '/')) {
      const op = next().v;
      const rhs = term();
      result = op === '/' ? dimDiv(result, rhs) : dimMul(result, rhs);
    }
    return result;
  }
  function term() {
    let result = power();
    while (isValue(peek())) result = dimMul(result, power()); // implicit multiplication
    return result;
  }
  function power() {
    let result = atom();
    if (peek() && peek().t === 'op' && peek().v === '^') {
      next();
      let sign = 1;
      if (peek() && peek().t === 'op' && (peek().v === '-' || peek().v === '+')) {
        if (next().v === '-') sign = -1;
      }
      const exponent = next();
      if (!exponent || exponent.t !== 'num') throw new Error('unit exponent must be a number');
      const powered = dimPow(result, sign * exponent.v);
      if (!powered) throw new Error('invalid unit exponent');
      result = powered;
    }
    return result;
  }
  function atom() {
    const token = next();
    if (!token) throw new Error('unit ended unexpectedly');
    if (token.t === 'num') return zeroDim();
    if (token.t === 'lparen') {
      const inner = expr();
      if (!peek() || peek().t !== 'rparen') throw new Error('missing ) in unit');
      next();
      return inner;
    }
    if (token.t === 'ident') {
      const base = UNIT_BASE[token.v] || UNIT_BASE[token.v.toLowerCase()];
      if (!base) throw new Error(`unknown unit "${token.v}"`);
      return base;
    }
    throw new Error(`unexpected token "${token.v}" in unit`);
  }

  try {
    const result = expr();
    if (pos !== tokens.length) return { dim: zeroDim(), ok: false };
    return { dim: result, ok: true };
  } catch (_) {
    return { dim: zeroDim(), ok: false };
  }
}

/* -------------------------------------------------------------------------- */
/* Readable LaTeX-lite rendering (plain text / Unicode, not typesetting)      */
/* -------------------------------------------------------------------------- */

function readBrace(source, start) {
  if (source[start] !== '{') return null;
  let depth = 0;
  for (let i = start; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return { content: source.slice(start + 1, i), end: i + 1 };
    }
  }
  return null;
}

function toScripts(text, kind) {
  const map = kind === 'sub'
    ? { '-': '₋', '+': '₊', 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉' }
    : SUPERSCRIPT;
  const cleaned = text.replace(/[{}]/g, '');
  const chars = [...cleaned];
  const converted = chars.map((c) => map[c]).filter(Boolean).join('');
  return converted || `${kind === 'sub' ? '_' : '^'}${cleaned}`;
}

function renderLatex(input) {
  let source = String(input == null ? '' : input);
  for (let pass = 0; pass < 4; pass += 1) {
    let out = '';
    let changed = false;
    let i = 0;
    while (i < source.length) {
      if (source[i] === '\\' && /^\\(?:d?frac|tfrac)/.test(source.slice(i))) {
        const match = /^\\(?:d?frac|tfrac)\b/.exec(source.slice(i));
        let cursor = i + match[0].length;
        while (/\s/.test(source[cursor] || '')) cursor += 1;
        const numerator = readBrace(source, cursor);
        if (numerator) {
          cursor = numerator.end;
          while (/\s/.test(source[cursor] || '')) cursor += 1;
          const denominator = readBrace(source, cursor);
          if (denominator) {
            out += `(${numerator.content})/(${denominator.content})`;
            i = denominator.end;
            changed = true;
            continue;
          }
        }
      }
      if (source[i] === '\\' && /^\\sqrt\b/.test(source.slice(i))) {
        let cursor = i + 5;
        while (/\s/.test(source[cursor] || '')) cursor += 1;
        if (source[cursor] === '[') {
          const close = source.indexOf(']', cursor);
          if (close !== -1) {
            out += `√(${source.slice(cursor + 1, close)})`;
            i = close + 1;
            changed = true;
            continue;
          }
        }
        const radicand = readBrace(source, cursor);
        if (radicand) {
          out += `√(${radicand.content})`;
          i = radicand.end;
          changed = true;
          continue;
        }
      }
      out += source[i];
      i += 1;
    }
    source = out;
    if (!changed) break;
  }

  const symbols = [
    [/\\cdot/g, '·'], [/\\times/g, '×'], [/\\div/g, '÷'], [/\\pm/g, '±'],
    [/\\pi/g, 'π'], [/\\theta/g, 'θ'], [/\\alpha/g, 'α'], [/\\beta/g, 'β'],
    [/\\gamma/g, 'γ'], [/\\Delta/g, 'Δ'], [/\\infty/g, '∞'], [/\\leq/g, '≤'],
    [/\\geq/g, '≥'], [/\\neq/g, '≠'], [/\\left/g, ''], [/\\right/g, ''],
    [/\\,|\\;|\\!/g, ' '], [/\\text\{([^{}]*)\}/g, '$1'], [/\\mathrm\{([^{}]*)\}/g, '$1']
  ];
  for (const [pattern, replacement] of symbols) source = source.replace(pattern, replacement);

  source = source.replace(/([A-Za-z0-9)])\^\{([^{}]*)\}/g, (_, base, power) => `${base}${toScripts(power, 'sup')}`);
  source = source.replace(/([A-Za-z0-9)])\^\{(-?\d+(?:\.\d+)?)\}/g, (_, base, power) => `${base}${toScripts(power, 'sup')}`);
  source = source.replace(/([A-Za-z0-9)])\^(\d)/g, (_, base, power) => `${base}${toScripts(power, 'sup')}`);
  source = source.replace(/([A-Za-z0-9)])\_\{([^{}]*)\}/g, (_, base, sub) => `${base}${toScripts(sub, 'sub')}`);
  source = source.replace(/([A-Za-z0-9)])\_(\d)/g, (_, base, sub) => `${base}${toScripts(sub, 'sub')}`);
  return source.replace(/\\/g, '').replace(/\s+/g, ' ').trim();
}

/* -------------------------------------------------------------------------- */
/* Curated library — real relations, no sources, verified = 0                 */
/* -------------------------------------------------------------------------- */

const CURATED_NOTE = 'Curated formula: the derivation was not verified against an indexed document in the library.';

const CURATED = Object.freeze([
  {
    key: 'newton-gravitation',
    latex: 'F = G\\frac{m_1 m_2}{r^2}',
    notation: 'F = G·m₁m₂/r²',
    expression: 'G*m1*m2/r^2',
    name: "Newton's law of universal gravitation",
    variables: [
      { symbol: 'G', meaning: 'Newtonian gravitational constant', unit: 'N m^2 kg^-2' },
      { symbol: 'm1', meaning: 'first mass', unit: 'kg' },
      { symbol: 'm2', meaning: 'second mass', unit: 'kg' },
      { symbol: 'r', meaning: 'distance between mass centres', unit: 'm' }
    ],
    units: { G: 'N m^2 kg^-2', m1: 'kg', m2: 'kg', r: 'm', result: 'N' },
    assumptions: ['Point masses or spherically symmetric bodies', 'r > 0', 'G > 0', 'Non-relativistic, weak-field regime'],
    derivation: [
      { step: 1, explanation: 'The attractive force is proportional to each mass.' },
      { step: 2, explanation: 'Inverse-square falloff follows from spreading over a sphere of area 4πr².' },
      { step: 3, explanation: 'The gravitational constant G sets the scale: F = G·m₁m₂/r².' }
    ],
    applications: ['planetary orbits', 'tidal forces', 'free-fall acceleration'],
    related: ['orbital-velocity', 'escape-velocity'],
    domain: { G: { gt: 0 }, m1: { gt: 0 }, m2: { gt: 0 }, r: { gt: 0 } },
    computed: []
  },
  {
    key: 'orbital-velocity',
    latex: 'v = \\sqrt{\\frac{GM}{r}}',
    notation: 'v = √(GM/r)',
    expression: 'sqrt(G*M/r)',
    name: 'Circular orbital velocity',
    variables: [
      { symbol: 'G', meaning: 'Newtonian gravitational constant', unit: 'N m^2 kg^-2' },
      { symbol: 'M', meaning: 'central body mass', unit: 'kg' },
      { symbol: 'r', meaning: 'orbital radius', unit: 'm' }
    ],
    units: { G: 'N m^2 kg^-2', M: 'kg', r: 'm', result: 'm/s' },
    assumptions: ['Circular orbit about a much larger central mass', 'r > 0', 'M > 0', 'Test body mass negligible'],
    derivation: [
      { step: 1, explanation: 'Set the centripetal requirement m·v²/r equal to the gravitational force G·M·m/r².' },
      { step: 2, explanation: 'Cancel m and one factor of r, then take the positive square root.' }
    ],
    applications: ['satellite insertion', 'orbital period estimates'],
    related: ['newton-gravitation', 'escape-velocity'],
    domain: { G: { gt: 0 }, M: { gt: 0 }, r: { gt: 0 } },
    computed: []
  },
  {
    key: 'escape-velocity',
    latex: 'v = \\sqrt{\\frac{2GM}{r}}',
    notation: 'v = √(2GM/r)',
    expression: 'sqrt(2*G*M/r)',
    name: 'Escape velocity',
    variables: [
      { symbol: 'G', meaning: 'Newtonian gravitational constant', unit: 'N m^2 kg^-2' },
      { symbol: 'M', meaning: 'body mass being escaped', unit: 'kg' },
      { symbol: 'r', meaning: 'starting radius from centre', unit: 'm' }
    ],
    units: { G: 'N m^2 kg^-2', M: 'kg', r: 'm', result: 'm/s' },
    assumptions: ['Mechanical energy conserved', 'No atmosphere or thrust after launch', 'r > 0', 'M > 0'],
    derivation: [
      { step: 1, explanation: 'Require kinetic energy ½mv² to equal the binding energy G·M·m/r.' },
      { step: 2, explanation: 'Cancel m and solve for v, taking the positive root.' }
    ],
    applications: ['launch energy budgets', 'atmospheric retention'],
    related: ['newton-gravitation', 'orbital-velocity'],
    domain: { G: { gt: 0 }, M: { gt: 0 }, r: { gt: 0 } },
    computed: []
  },
  {
    key: 'kinetic-energy',
    latex: 'E = \\frac{1}{2}mv^2',
    notation: 'E = ½·m·v²',
    expression: '0.5*m*v^2',
    name: 'Kinetic energy',
    variables: [
      { symbol: 'm', meaning: 'mass', unit: 'kg' },
      { symbol: 'v', meaning: 'speed', unit: 'm/s' }
    ],
    units: { m: 'kg', v: 'm/s', result: 'J' },
    assumptions: ['Non-relativistic speed (v much less than c)', 'm ≥ 0'],
    derivation: [
      { step: 1, explanation: 'Work done accelerating from rest is the integral of F·dx = m·(dv/dt)·dx.' },
      { step: 2, explanation: 'Using dx = v·dt gives the integral of m·v·dv, which evaluates to ½mv².' }
    ],
    applications: ['collision energy', 'braking distance', 'energy budgets'],
    related: ['newtons-second-law'],
    domain: { m: { gte: 0 } },
    computed: []
  },
  {
    key: 'newtons-second-law',
    latex: 'F = ma',
    notation: 'F = m·a',
    expression: 'm*a',
    name: "Newton's second law of motion",
    variables: [
      { symbol: 'm', meaning: 'inertial mass', unit: 'kg' },
      { symbol: 'a', meaning: 'acceleration', unit: 'm/s^2' }
    ],
    units: { m: 'kg', a: 'm/s^2', result: 'N' },
    assumptions: ['Inertial reference frame', 'Mass treated as constant', 'Net force'],
    derivation: [
      { step: 1, explanation: 'The rate of change of momentum equals the net applied force.' },
      { step: 2, explanation: 'For constant mass, d(mv)/dt reduces to m·a.' }
    ],
    applications: ['dynamics', 'engineering load estimates'],
    related: ['kinetic-energy'],
    domain: { m: { gt: 0 } },
    computed: []
  },
  {
    key: 'ideal-gas-law',
    latex: 'P V = n R T',
    notation: 'P·V = n·R·T',
    expression: 'n*R*T',
    name: 'Ideal gas law',
    variables: [
      { symbol: 'P', meaning: 'pressure', unit: 'Pa' },
      { symbol: 'V', meaning: 'volume', unit: 'm^3' },
      { symbol: 'n', meaning: 'amount of substance', unit: 'mol' },
      { symbol: 'R', meaning: 'molar gas constant', unit: 'J/(mol K)' },
      { symbol: 'T', meaning: 'absolute temperature', unit: 'K' }
    ],
    units: { P: 'Pa', V: 'm^3', n: 'mol', R: 'J/(mol K)', T: 'K', result: 'J' },
    assumptions: ['Dilute (ideal) gas', 'Absolute temperature scale', 'T > 0', 'n ≥ 0'],
    derivation: [
      { step: 1, explanation: 'Boyle, Charles and Avogadro combine as V proportional to n·T/P.' },
      { step: 2, explanation: 'Introducing the molar gas constant R gives P·V = n·R·T.' }
    ],
    applications: ['gas stoichiometry', 'pressure and volume estimates'],
    related: [],
    domain: { P: { gt: 0 }, V: { gt: 0 }, n: { gte: 0 }, R: { gt: 0 }, T: { gt: 0 } },
    computed: []
  },
  {
    key: 'quadratic-roots',
    latex: 'x = \\frac{-b+\\sqrt{b^2-4ac}}{2a}',
    notation: 'x = (−b + √(b²−4ac))/(2a)',
    expression: '(-b+sqrt(b^2-4*a*c))/(2*a)',
    name: 'Quadratic formula (positive root)',
    variables: [
      { symbol: 'a', meaning: 'quadratic coefficient', unit: null },
      { symbol: 'b', meaning: 'linear coefficient', unit: null },
      { symbol: 'c', meaning: 'constant coefficient', unit: null }
    ],
    units: { a: null, b: null, c: null, result: null },
    assumptions: ['a != 0 (a genuine quadratic)', 'b²−4ac ≥ 0 for real roots'],
    derivation: [
      { step: 1, explanation: 'Divide a·x² + b·x + c = 0 by a and move c/a to the right.' },
      { step: 2, explanation: 'Complete the square on x + b/(2a).' },
      { step: 3, explanation: 'Take the square root and isolate x; keep the positive branch here.' }
    ],
    applications: ['root finding', 'projectile intersections'],
    related: [],
    domain: { a: { ne: 0 } },
    computed: [
      { name: 'discriminant', expression: 'b^2-4*a*c', rules: { gte: 0 }, message: 'Discriminant b²−4ac must be non-negative for real roots' }
    ]
  },
  {
    key: 'power-rule',
    latex: '\\frac{d}{dx}x^n = n x^{n-1}',
    notation: 'd/dx xⁿ = n·xⁿ⁻¹',
    expression: 'n*x^(n-1)',
    name: 'Power rule for derivatives',
    variables: [
      { symbol: 'x', meaning: 'differentiation variable', unit: null },
      { symbol: 'n', meaning: 'exponent', unit: null }
    ],
    units: { x: null, n: null, result: null },
    assumptions: ['x > 0 for arbitrary real exponent n', 'n finite', 'Function differentiable at x'],
    derivation: [
      { step: 1, explanation: 'Form the difference quotient ((x+h)ⁿ − xⁿ)/h.' },
      { step: 2, explanation: 'Expand by the binomial theorem and cancel the xⁿ term.' },
      { step: 3, explanation: 'Let h tend to zero; the surviving term is n·xⁿ⁻¹.' }
    ],
    applications: ['differentiation', 'rate-of-change estimates'],
    related: [],
    domain: { x: { gt: 0 } },
    computed: []
  }
]);

/* -------------------------------------------------------------------------- */
/* Engine                                                                     */
/* -------------------------------------------------------------------------- */

function createFormulaEngine({ db, contracts, grounding, store, now = () => new Date(), ai = null } = {}) {
  if (!db || typeof db.prepare !== 'function') throw new Error('createFormulaEngine needs a database handle');
  if (!store || typeof store.one !== 'function' || typeof store.many !== 'function' || typeof store.exec !== 'function') {
    throw new Error('createFormulaEngine needs a Batch 3 store');
  }
  if (!contracts || typeof contracts.assertGrounded !== 'function') {
    throw new Error('createFormulaEngine needs Batch 3 contracts');
  }
  const ground = grounding || {};
  const TABLE = (contracts.SCHEMA_KEYS && contracts.SCHEMA_KEYS.formulas) || 'learn3_formulas';
  const conceptLabelCache = new Map();

  function fail(code, message) {
    const err = new Error(message);
    err.code = code;
    return err;
  }

  function isoNow() {
    try {
      return contracts.nowIso(now()) || new Date().toISOString();
    } catch (_) {
      const value = now();
      return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
    }
  }

  function asArray(value, fallback = []) {
    return Array.isArray(value) ? value : fallback;
    }

  function asObject(value, fallback = {}) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : fallback;
  }

  /* ---------------------- row <-> record conversion ----------------------- */

  function envelopeFrom(row) {
    const units = asObject(row.units_json, {});
    return {
      units: asObject(units.units, {}),
      expression: typeof units.expression === 'string' ? units.expression : '',
      applications: asArray(units.applications, []),
      related: asArray(units.related, []),
      description: typeof units.description === 'string' ? units.description : '',
      courseId: units.courseId == null ? null : Number(units.courseId),
      conceptId: units.conceptId == null ? (row.concept_key || null) : units.conceptId,
      notation: typeof units.notation === 'string' ? units.notation : null,
      note: typeof units.note === 'string' ? units.note : null,
      domain: asObject(units.domain, {}),
      computed: asArray(units.computed, [])
    };
  }

  function envelopeFor(record) {
    return {
      __envelope: 1,
      units: asObject(record.units, {}),
      expression: String(record.expression || ''),
      applications: asArray(record.applications, []),
      related: asArray(record.related, []),
      description: String(record.description || ''),
      courseId: record.courseId == null ? null : Number(record.courseId),
      conceptId: record.conceptId == null ? null : record.conceptId,
      notation: record.notation == null ? null : String(record.notation),
      note: record.note == null ? null : String(record.note),
      domain: asObject(record.domain, {}),
      computed: asArray(record.computed, []),
      canonicalExpression: canonicaliseExpression(String(record.expression || '0'))
    };
  }

  function resolveSourcePages(sources) {
    const pages = [];
    for (const source of asArray(sources, [])) {
      if (!source || typeof source !== 'object') continue;
      try {
        if (source.passageId && typeof ground.passageById === 'function') {
          const passage = ground.passageById({ db, passageId: source.passageId });
          if (passage) pages.push(passage);
          continue;
        }
        if (source.bookId && typeof ground.bookPassages === 'function') {
          const passages = ground.bookPassages({ db, bookId: source.bookId, limit: 200 }) || [];
          const match = source.page == null
            ? passages[0]
            : passages.find((item) => Number(item.page) === Number(source.page));
          if (match) pages.push(match);
        }
      } catch (_) {
        // Missing or unreadable library text is never presented as a source.
      }
    }
    return pages.slice(0, 12);
  }

  function decodeRow(row) {
    const env = envelopeFrom(row);
    const verified = Number(row.verified) === 1;
    const latex = String(row.latex || '');
    const readable = env.notation || renderLatex(latex);
    return {
      id: row.id,
      conceptKey: row.concept_key || null,
      conceptId: env.conceptId || row.concept_key || null,
      courseId: env.courseId,
      name: row.name || null,
      latex,
      latexText: readable,
      notation: readable,
      expression: env.expression,
      canonicalExpression: env.canonicalExpression || (env.expression ? canonicaliseExpression(env.expression) : ''),
      variables: asArray(row.variables_json, []),
      units: env.units,
      assumptions: asArray(row.assumptions_json, []),
      derivation: asArray(row.derivation_json, []),
      applications: env.applications,
      related: env.related,
      description: env.description,
      sources: asArray(row.sources_json, []),
      sourcePages: resolveSourcePages(row.sources_json),
      verified,
      verificationNote: verified
        ? 'Grounded in indexed library sources.'
        : (env.note || 'Not verified against an indexed document.'),
      note: env.note,
      domain: env.domain,
      computed: env.computed,
      createdAt: row.created_at || null,
      updatedAt: row.updated_at || null
    };
  }

  function fetchRow(id) {
    const asText = typeof id === 'string' && id.trim() && !/^\d+$/.test(id.trim()) ? id.trim() : null;
    const numeric = Number(id);
    if (id == null || id === '' || (!asText && (!Number.isInteger(numeric) || numeric <= 0))) throw fail('INVALID_ID', 'id must be a positive integer');
    const row = store.one(`SELECT * FROM ${TABLE} WHERE id = ?`, [asText || numeric]);
    if (!row) throw fail('NOT_FOUND', `formula ${numeric} was not found`);
    return row;
  }

  /* ---------------------------- seeding ---------------------------------- */

  function nextFormulaId() {
    try { return (typeof C.makeId === 'function' ? C.makeId('formula') : `formula_${Date.now()}_${Math.floor(Math.random()*1e6)}`); }
    catch (_) { return `formula_${Date.now()}_${Math.floor(Math.random()*1e6)}`; }
  }

  function seedCurated() {
    const inserted = [];
    const skipped = [];
    for (const item of CURATED) {
      const existing = store.one(`SELECT id FROM ${TABLE} WHERE name = ?`, [item.name]);
      if (existing) {
        skipped.push({ name: item.name, id: Number(existing.id) });
        continue;
      }
      const timestamp = isoNow();
      const result = store.exec(
        `INSERT INTO ${TABLE} (id, concept_key, latex, name, variables_json, units_json, assumptions_json, derivation_json, sources_json, verified, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          nextFormulaId(),
          null,
          item.latex,
          item.name,
          JSON.stringify(item.variables),
          JSON.stringify(envelopeFor({
            units: item.units,
            expression: item.expression,
            applications: item.applications,
            related: item.related,
            description: '',
            courseId: null,
            conceptId: item.key,
            notation: item.notation,
            note: CURATED_NOTE,
            domain: item.domain,
            computed: item.computed
          })),
          JSON.stringify(item.assumptions),
          JSON.stringify(item.derivation),
          JSON.stringify([]), // no fabricated sources
          0,
          timestamp,
          timestamp
        ]
      );
      const newId = result && result.lastInsertRowid ? Number(result.lastInsertRowid) : null;
      inserted.push({ id: newId, key: item.key, name: item.name });
      store.exec(`INSERT INTO learn3_events (kind, actor, payload_json) VALUES (?, ?, ?)`, [
        'formula.seeded', 'system',
        JSON.stringify({ id: newId, key: item.key, sources: 0, verified: 0 })
      ]);
    }
    return { ok: true, seeded: inserted.length, skipped, formulas: inserted };
  }

  /* --------------------------- grounded create --------------------------- */

  function bookExists(bookId) {
    const numeric = Number(bookId);
    if (!Number.isInteger(numeric) || numeric <= 0) return false;
    try {
      return Boolean(store.one('SELECT 1 AS present FROM books WHERE id = ?', [numeric]));
    } catch (_) {
      return false;
    }
  }

  function prepareSources(input, userCreated) {
    let refs = [];
    if (input != null) {
      if (!Array.isArray(input)) throw fail('INVALID_SOURCES', 'sources must be an array of source references');
      refs = contracts.sourceList ? contracts.sourceList(input) : input.slice();
    }
    if (!refs.length) {
      if (userCreated) {
        return {
          sources: [],
          verified: 0,
          note: 'User-created formula: not verified against an indexed document.'
        };
      }
      throw fail('UNGROUNDED', 'create requires grounded sources unless userCreated:true is set explicitly');
    }
    try {
      contracts.assertGrounded({ sources: refs });
    } catch (err) {
      throw fail('UNGROUNDED', err && err.message ? err.message : 'sources are not grounded');
    }
    // A source that names a book which is not in the library is a fabricated
    // claim, even if its shape passes assertGrounded.
    const unknown = refs.filter((ref) => ref && ref.bookId != null && !bookExists(ref.bookId));
    if (unknown.length) {
      throw fail('UNGROUNDED_SOURCE', `${unknown.length} source(s) reference a book that is not in the library`);
    }
    if (!refs.some((ref) => ref && ref.bookId != null)) {
      return {
        sources: refs,
        verified: 0,
        note: 'Sources are not tied to an indexed book page; verification was not claimed.'
      };
    }
    return { sources: refs, verified: 1, note: null };
  }

  /* --------------------------- assumption checks ------------------------- */

  function compare(operator, value, target) {
    switch (operator) {
      case 'gt': return value > target;
      case 'gte': return value >= target;
      case 'lt': return value < target;
      case 'lte': return value <= target;
      case 'ne': return value !== target;
      default: return true;
    }
  }

  const RULE_WORDS = Object.freeze({
    gt: '>', gte: '≥', lt: '<', lte: '≤', ne: '≠'
  });

  function checkAssumptions(record, bindings, ast) {
    const violations = [];
    // Structured domain rules first.
    for (const [symbol, rules] of Object.entries(record.domain || {})) {
      if (!Object.prototype.hasOwnProperty.call(bindings, symbol)) continue;
      const value = Number(bindings[symbol]);
      for (const [rule, target] of Object.entries(rules || {})) {
        if (!compare(rule, value, Number(target))) {
          violations.push(`${symbol} ${RULE_WORDS[rule] || rule} ${target} is required (got ${value})`);
        }
      }
    }
    // Computed domain expressions, e.g. a quadratic discriminant.
    for (const computed of record.computed || []) {
      let value;
      try {
        value = evalExpressionAst(parseExpression(computed.expression), bindings, null);
      } catch (_) {
        violations.push(`could not evaluate ${computed.name} from the given bindings`);
        continue;
      }
      for (const [rule, target] of Object.entries(asObject(computed.rules, {}))) {
        if (!compare(rule, value, Number(target))) {
          violations.push(computed.message || `${computed.name} ${RULE_WORDS[rule] || rule} ${target} is required`);
        }
      }
    }
    // Plain-language assumptions written as `r > 0`, `a != 0` etc.
    const pattern = /^([A-Za-z_]\w*)\s*(>=|<=|!=|>|<)\s*(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*$/;
    for (const assumption of record.assumptions || []) {
      const match = pattern.exec(String(assumption).trim());
      if (!match) continue;
      const [, symbol, operator, raw] = match;
      if (!Object.prototype.hasOwnProperty.call(bindings, symbol)) continue;
      const operatorMap = { '>': 'gt', '>=': 'gte', '<': 'lt', '<=': 'lte', '!=': 'ne' };
      if (!compare(operatorMap[operator], Number(bindings[symbol]), Number(raw))) {
        violations.push(`assumption "${assumption}" is violated`);
      }
    }
    // Generic safety: expressions involving division, sqrt and logarithms can
    // leave their real domain even without a declared rule.
    for (const warning of astDomainWarnings(ast, bindings)) violations.push(warning);
    return violations;
  }

  function astDomainWarnings(node, bindings) {
    const out = [];
    function walk(current) {
      if (!current) return;
      if (current.t === 'bin') {
        if (current.op === '/') {
          const divisor = evalExpressionAst(current.r, bindings, null);
          if (divisor === 0) out.push('division by zero is outside the expression domain');
        }
        walk(current.l);
        walk(current.r);
      } else if (current.t === 'un') {
        walk(current.e);
      } else if (current.t === 'call') {
        const args = current.args.map((arg) => evalExpressionAst(arg, bindings, null));
        if ((current.name === 'sqrt' || current.name === 'ln' || current.name === 'log') && args[0] < 0) {
          out.push(`${current.name} requires a non-negative argument`);
        }
        if ((current.name === 'ln' || current.name === 'log') && args[0] === 0) {
          out.push(`${current.name} requires a positive argument`);
        }
        if (current.name === 'pow' && args[0] < 0 && !Number.isInteger(args[1])) {
          out.push('pow with a negative base requires an integer exponent');
        }
        for (const arg of current.args) walk(arg);
      }
    }
    walk(node);
    return out;
  }

  /* --------------------------- numeric evaluation ------------------------ */

  function evalExpressionAst(node, bindings, ctx) {
    let value;
    switch (node.t) {
      case 'num':
        value = node.v;
        break;
      case 'var': {
        if (node.name === 'PI') value = Math.PI;
        else if (node.name === 'G') {
          value = Object.prototype.hasOwnProperty.call(bindings, 'G') ? Number(bindings.G) : GRAVITATIONAL_CONSTANT;
        } else if (Object.prototype.hasOwnProperty.call(bindings, node.name)) {
          value = Number(bindings[node.name]);
        } else {
          throw fail('MISSING_BINDING', `missing binding for variable "${node.name}"`);
        }
        if (!Number.isFinite(value)) {
          throw fail('INVALID_BINDING', `binding "${node.name}" must be a finite number`);
        }
        break;
      }
      case 'un': {
        const inner = evalExpressionAst(node.e, bindings, ctx);
        value = node.op === '-' ? -inner : inner;
        if (ctx && ctx.steps && ctx.steps.length < 40) {
          ctx.steps.push(`Unary ${node.op}: ${round(inner)} → ${round(value)}`);
        }
        break;
      }
      case 'bin': {
        const left = evalExpressionAst(node.l, bindings, ctx);
        const right = evalExpressionAst(node.r, bindings, ctx);
        if (node.op === '+' || node.op === '-' || node.op === '*' || node.op === '/' || node.op === '^') {
          value = node.op === '+' ? left + right
            : node.op === '-' ? left - right
              : node.op === '*' ? left * right
                : node.op === '/' ? left / right
                  : Math.pow(left, right);
        } else {
          throw fail('PARSE_ERROR', `unknown operator ${node.op}`);
        }
        if (ctx && ctx.steps && ctx.steps.length < 40) {
          ctx.steps.push(`${round(left)} ${node.op} ${round(right)} = ${round(value)}`);
        }
        break;
      }
      case 'call': {
        const args = node.args.map((arg) => evalExpressionAst(arg, bindings, ctx));
        value = FUNCTIONS[node.name].fn(...args);
        if (ctx && ctx.steps && ctx.steps.length < 40) {
          ctx.steps.push(`${node.name}(${args.map(round).join(', ')}) = ${round(value)}`);
        }
        break;
      }
      default:
        throw fail('PARSE_ERROR', 'unrecognised expression node');
    }
    if (!Number.isFinite(value)) {
      throw fail('MATH_DOMAIN', 'expression produced a non-finite value with the given bindings');
    }
    return value;
  }

  function round(value) {
    if (!Number.isFinite(value)) return String(value);
    if (value !== 0 && Math.abs(value) < 1e-4) return value.toExponential(4);
    return String(Math.round(value * 1e6) / 1e6);
  }

  /* --------------------------- dimensional analysis ---------------------- */

  function evalDimensionAst(node, dimEnv, bindings, ctx) {
    if (!node) return zeroDim();
    switch (node.t) {
      case 'num':
        return zeroDim();
      case 'var': {
        if (node.name === 'PI') return zeroDim();
        if (dimEnv[node.name]) return dimEnv[node.name];
        if (node.name === 'G' && !dimEnv.G) return UNIT_BASE.G;
        ctx.incomplete = true;
        ctx.problems.push(`no unit declared for "${node.name}"`);
        return zeroDim();
      }
      case 'un':
        return evalDimensionAst(node.e, dimEnv, bindings, ctx);
      case 'bin': {
        const left = evalDimensionAst(node.l, dimEnv, bindings, ctx);
        const right = evalDimensionAst(node.r, dimEnv, bindings, ctx);
        if (node.op === '+' || node.op === '-') {
          if (!dimEqual(left, right)) ctx.problems.push(`cannot ${node.op === '+' ? 'add' : 'subtract'} unlike dimensions ${formatDim(left)} and ${formatDim(right)}`);
          return left;
        }
        if (node.op === '*') return dimMul(left, right);
        if (node.op === '/') return dimDiv(left, right);
        if (node.op === '^') {
          let exponent;
          try {
            exponent = evalExpressionAst(node.r, bindings, null);
          } catch (_) {
            ctx.incomplete = true;
            ctx.problems.push('could not evaluate the exponent dimensionally');
            return null;
          }
          if (!dimEqual(right, zeroDim())) ctx.problems.push('a power exponent should be dimensionless');
          const powered = dimPow(left, exponent);
          if (!powered) {
            ctx.incomplete = true;
            ctx.problems.push('invalid exponent for dimensional analysis');
            return zeroDim();
          }
          return powered;
        }
        ctx.incomplete = true;
        return zeroDim();
      }
      case 'call': {
        const argDims = node.args.map((arg) => evalDimensionAst(arg, dimEnv, bindings, ctx));
        if (node.name === 'abs') return argDims[0] || zeroDim();
        if (node.name === 'sqrt') {
          if (argDims[0]) return dimPow(argDims[0], 0.5);
          ctx.incomplete = true;
          return zeroDim();
        }
        if (node.name === 'pow') {
          let exponent;
          try {
            exponent = evalExpressionAst(node.args[1], bindings, null);
          } catch (_) {
            ctx.incomplete = true;
            ctx.problems.push('could not evaluate pow exponent dimensionally');
            return zeroDim();
          }
          if (argDims[0] && !dimEqual(argDims[0], zeroDim())) ctx.problems.push('pow exponent should be dimensionless');
          const powered = dimPow(argDims[0] || zeroDim(), exponent);
          return powered || zeroDim();
        }
        // sin/cos/tan/ln/log/exp are only defined on dimensionless arguments.
        if (argDims.some((d) => d && !dimEqual(d, zeroDim()))) {
          ctx.problems.push(`${node.name} requires a dimensionless argument`);
        }
        return zeroDim();
      }
      default:
        ctx.incomplete = true;
        return zeroDim();
    }
  }

  function buildDimEnv(record) {
    const env = {};
    for (const variable of record.variables || []) {
      if (!variable || !variable.symbol) continue;
      const parsed = parseUnit(variable.unit);
      if (parsed.ok) env[variable.symbol] = parsed.dim;
    }
    for (const [symbol, unit] of Object.entries(record.units || {})) {
      if (symbol === 'result') continue;
      const parsed = parseUnit(unit);
      if (parsed.ok) env[symbol] = parsed.dim;
    }
    return env;
  }

  function dimensionalCheck(record, ast, bindings, value) {
    const ctx = { incomplete: false, problems: [] };
    const derived = evalDimensionAst(ast, buildDimEnv(record), bindings, ctx);
    const expectedUnit = record.units && record.units.result != null ? String(record.units.result) : null;
    const derivedUnit = formatDim(derived);
    if (expectedUnit == null) {
      return {
        ok: false,
        expectedUnit: null,
        derivedUnit,
        message: 'No fixed result unit is declared: the units depend on the supplied values (e.g. a polynomial root or a symbolic derivative).'
      };
    }
    const expected = parseUnit(expectedUnit);
    if (!expected.ok) {
      return {
        ok: false, expectedUnit, derivedUnit,
        message: `Declared result unit "${expectedUnit}" could not be interpreted.`
      };
    }
    if (ctx.incomplete) {
      return {
        ok: false, expectedUnit, derivedUnit,
        message: `Dimensional check incomplete: ${ctx.problems.join('; ') || 'some variables have no usable unit'}.`
      };
    }
    if (ctx.problems.length) {
      return {
        ok: false, expectedUnit, derivedUnit,
        message: `Dimensional inconsistency: ${ctx.problems.join('; ')}.`
      };
    }
    if (!dimEqual(derived, expected.dim)) {
      return {
        ok: false, expectedUnit, derivedUnit,
        message: `Dimension mismatch: expression yields ${derivedUnit}, declared result is ${expectedUnit} (${formatDim(expected.dim)}).`
      };
    }
    return { ok: true, expectedUnit, derivedUnit, message: 'Derived dimension matches the declared result unit.' };
  }

  /* ------------------------------- methods ------------------------------- */

  function list(opts = {}) {
    const settings = opts || {};
    if (settings.seedCurated === true) seedCurated();
    const clauses = [];
    const params = [];
    if (settings.conceptId != null) {
      clauses.push('concept_key = ?');
      params.push(String(settings.conceptId));
    }
    if (settings.conceptKey != null && settings.conceptKey !== settings.conceptId) {
      clauses.push('concept_key = ?');
      params.push(String(settings.conceptKey));
    }
    if (settings.verified != null && settings.verified !== '') {
      const flag = settings.verified === true || settings.verified === 1 || settings.verified === '1' ? 1 : 0;
      clauses.push('verified = ?');
      params.push(flag);
    }
    const effectiveLimit = Math.max(1, Math.min(500, Number(settings.limit) || 100));
    const where = clauses.length ? clauses.join(' AND ') : '';
    const rows = store.many(`SELECT * FROM ${TABLE}${where ? ` WHERE ${where}` : ''} ORDER BY id ASC LIMIT ?`, [...params, effectiveLimit]);
    const records = rows.map(decodeRow);
    if (settings.courseId != null) {
      const wanted = Number(settings.courseId);
      return records.filter((record) => Number(record.courseId) === wanted);
    }
    return records;
  }

  function get(id) {
    return decodeRow(fetchRow(id));
  }

  function conceptLabel(conceptKey) {
    if (!conceptKey) return '';
    if (conceptLabelCache.has(conceptKey)) return conceptLabelCache.get(conceptKey);
    let label = '';
    try {
      if (typeof ground.conceptEvidence === 'function') {
        const evidence = ground.conceptEvidence({ db, conceptKey, limit: 1 });
        if (evidence && evidence.concept && evidence.concept.label) label = String(evidence.concept.label);
      }
    } catch (_) {
      label = '';
    }
    if (!label) label = String(conceptKey).replace(/[-_]+/g, ' ');
    conceptLabelCache.set(conceptKey, label);
    return label;
  }

  function search(query, opts = {}) {
    const settings = opts || {};
    if (settings.seedCurated === true) seedCurated();
    const text = String(query == null ? '' : query).trim().toLowerCase();
    if (!text) return [];
    const terms = [...new Set(text.split(/[^a-z0-9]+/i).filter((term) => term.length > 0))];
    const limit = Math.max(1, Math.min(100, Number(settings.limit) || 20));
    const rows = store.many(`SELECT * FROM ${TABLE} ORDER BY id ASC LIMIT 1000`, []);
    const scored = [];
    for (const row of rows) {
      const record = decodeRow(row);
      const haystack = [
        record.name, record.latex, record.notation, record.description,
        record.conceptKey, conceptLabel(record.conceptKey),
        ...(record.variables || []).map((variable) => `${variable.symbol || ''} ${variable.meaning || ''}`)
      ].filter(Boolean).join(' ').toLowerCase();
      let score = 0;
      for (const term of terms) {
        if (haystack.includes(term)) score += 1;
        if ((record.variables || []).some((variable) => String(variable.symbol || '').toLowerCase() === term)) score += 2;
      }
      if (score > 0) scored.push({ record, score });
    }
    scored.sort((a, b) => b.score - a.score || a.record.id - b.record.id);
    return scored.slice(0, limit).map((entry) => entry.record);
  }

  function evaluate(id, bindings) {
    const record = get(id);
    if (!record.expression) throw fail('PARSE_ERROR', 'formula has no expression to evaluate');
    const environment = bindings && typeof bindings === 'object' && !Array.isArray(bindings) ? bindings : {};
    for (const [symbol, supplied] of Object.entries(environment)) {
      if (!Number.isFinite(Number(supplied))) {
        throw fail('INVALID_BINDING', `binding "${symbol}" must be a finite number`);
      }
    }
    const ast = parseExpression(record.expression);
    const required = collectVariables(ast);
    for (const symbol of required) {
      if (!Object.prototype.hasOwnProperty.call(environment, symbol)) {
        throw fail('MISSING_BINDING', `missing binding for variable "${symbol}"`);
      }
    }
    const numericBindings = {};
    for (const [symbol, supplied] of Object.entries(environment)) numericBindings[symbol] = Number(supplied);

    const violations = checkAssumptions(record, numericBindings, ast);
    if (violations.length) {
      return {
        ok: false,
        code: 'ASSUMPTION_VIOLATED',
        message: `Evaluation refused: ${violations.join('; ')}.`,
        violations,
        formulaId: record.id,
        symbolicCheck: 'limited'
      };
    }

    const ctx = { steps: [] };
    ctx.steps.push(`Substituted ${required.size ? [...required].map((symbol) => `${symbol}=${round(numericBindings[symbol])}`).join(', ') : 'no free variables'} into ${record.expression}`);
    const value = evalExpressionAst(ast, numericBindings, ctx);
    if (ctx.steps.length === 1) ctx.steps.push(`Result: ${round(value)}`);
    else ctx.steps.push(`Result: ${round(value)}`);

    const check = dimensionalCheck(record, ast, numericBindings, value);
    return {
      ok: true,
      value,
      unit: record.units && record.units.result != null ? String(record.units.result) : null,
      steps: ctx.steps,
      dimensionalCheck: check,
      verified: Boolean(record.verified),
      verificationNote: record.verificationNote,
      symbolicCheck: 'limited',
      symbolicNote: 'Only commutative operand sorting for + and * is implemented (a simple canonical form for comparing expressions). This is NOT SymPy-level algebra: no expansion, factoring, solving or differentiation is performed.',
      canonicalExpression: record.canonicalExpression || canonicaliseExpression(record.expression),
      formulaId: record.id
    };
  }

  function create(input) {
    const data = input && typeof input === 'object' ? input : {};
    if (data.seedCurated === true || data.seedLibrary === true) return seedCurated();

    const latex = contracts.text ? contracts.text(data.latex, { max: 4000, required: true, field: 'latex' }) : String(data.latex || '').trim();
    if (!latex) throw fail('VALIDATION', 'latex is required');
    const expression = typeof data.expression === 'string' ? data.expression.trim() : '';
    if (!expression) throw fail('VALIDATION', 'expression is required');
    let ast;
    try {
      ast = parseExpression(expression);
    } catch (err) {
      throw fail('PARSE_ERROR', `invalid expression: ${err.message}`);
    }
    if (collectVariables(ast).size === 0 && !/\d/.test(expression)) {
      throw fail('VALIDATION', 'expression must contain a number or at least one variable');
    }

    const userCreated = data.userCreated === true;
    const grounded = prepareSources(data.sources, userCreated);
    if (userCreated && data.verified) {
      // An explicit userCreated formula never claims verification from the
      // library; the note stays honest even when grounded sources are supplied.
      grounded.verified = 0;
    }
    if (data.verified === false) grounded.verified = 0;

    const name = data.name ? String(data.name).trim().slice(0, 200) : null;
    const variables = [];
    for (const variable of asArray(data.variables, [])) {
      if (!variable || !variable.symbol) continue;
      variables.push({
        symbol: String(variable.symbol),
        meaning: variable.meaning ? String(variable.meaning) : '',
        unit: variable.unit == null || variable.unit === '' ? null : String(variable.unit)
      });
    }
    const units = asObject(data.units, {});
    const assumptions = asArray(data.assumptions, []).map((item) => String(item));
    const derivation = asArray(data.derivation, []).map((step, index) => ({
      step: step && step.step != null ? step.step : index + 1,
      explanation: String((step && step.explanation) || '')
    }));
    const timestamp = isoNow();
    const note = grounded.note || (grounded.verified ? null : CURATED_NOTE);
    const envelope = envelopeFor({
      units,
      expression,
      applications: asArray(data.applications, []),
      related: asArray(data.related, []),
      description: data.description ? String(data.description) : '',
      courseId: data.courseId == null ? null : Number(data.courseId),
      conceptId: data.conceptId != null ? String(data.conceptId) : (data.conceptKey != null ? String(data.conceptKey) : null),
      notation: data.notation ? String(data.notation) : null,
      note,
      domain: asObject(data.domain, {}),
      computed: asArray(data.computed, [])
    });

    const result = store.exec(
      `INSERT INTO ${TABLE} (id, concept_key, latex, name, variables_json, units_json, assumptions_json, derivation_json, sources_json, verified, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        nextFormulaId(),
        data.conceptId != null ? String(data.conceptId) : (data.conceptKey != null ? String(data.conceptKey) : null),
        latex,
        name,
        JSON.stringify(variables),
        JSON.stringify(envelope),
        JSON.stringify(assumptions),
        JSON.stringify(derivation),
        JSON.stringify(grounded.sources),
        grounded.verified ? 1 : 0,
        timestamp,
        timestamp
      ]
    );
    const newId = result && result.lastInsertRowid ? Number(result.lastInsertRowid) : null;
    store.exec(`INSERT INTO learn3_events (kind, actor, payload_json) VALUES (?, ?, ?)`, [
      'formula.created', 'user',
      JSON.stringify({ id: newId, verified: grounded.verified, sources: grounded.sources.length, userCreated })
    ]);
    return get(newId);
  }

  function save(id, patch) {
    const row = fetchRow(id);
    const current = decodeRow(row);
    const changes = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
    const next = {
      name: current.name,
      variables: current.variables,
      units: current.units,
      assumptions: current.assumptions,
      derivation: current.derivation
    };
    if (Object.prototype.hasOwnProperty.call(changes, 'name')) {
      next.name = changes.name == null ? null : String(changes.name).trim().slice(0, 200) || null;
    }
    if (Object.prototype.hasOwnProperty.call(changes, 'description')) {
      current.description = changes.description == null ? '' : String(changes.description);
    }
    if (Object.prototype.hasOwnProperty.call(changes, 'expression')) {
      const expression = typeof changes.expression === 'string' ? changes.expression.trim() : '';
      if (!expression) throw fail('VALIDATION', 'expression must be a non-empty string');
      try {
        parseExpression(expression);
      } catch (err) {
        throw fail('PARSE_ERROR', `invalid expression: ${err.message}`);
      }
      current.expression = expression;
    }
    if (Object.prototype.hasOwnProperty.call(changes, 'variables')) {
      if (!Array.isArray(changes.variables)) throw fail('VALIDATION', 'variables must be an array');
      next.variables = changes.variables.map((variable) => ({
        symbol: String((variable && variable.symbol) || ''),
        meaning: String((variable && variable.meaning) || ''),
        unit: variable && variable.unit ? String(variable.unit) : null
      })).filter((variable) => variable.symbol);
    }
    if (Object.prototype.hasOwnProperty.call(changes, 'units')) {
      next.units = asObject(changes.units, {});
    }
    if (Object.prototype.hasOwnProperty.call(changes, 'assumptions')) {
      if (!Array.isArray(changes.assumptions)) throw fail('VALIDATION', 'assumptions must be an array of strings');
      next.assumptions = changes.assumptions.map((item) => String(item));
    }
    if (Object.prototype.hasOwnProperty.call(changes, 'derivation')) {
      if (!Array.isArray(changes.derivation)) throw fail('VALIDATION', 'derivation must be an array of steps');
      next.derivation = changes.derivation.map((step, index) => ({
        step: step && step.step != null ? step.step : index + 1,
        explanation: String((step && step.explanation) || '')
      }));
    }

    // sources_json, verified and latex are deliberately absent from the UPDATE:
    // grounding is immutable once a formula exists.
    const envelope = envelopeFor(Object.assign({}, current, {
      units: next.units,
      notation: current.notation
    }));
    store.exec(
      `UPDATE ${TABLE} SET name = ?, variables_json = ?, units_json = ?, assumptions_json = ?, derivation_json = ?, updated_at = ? WHERE id = ?`,
      [
        next.name,
        JSON.stringify(next.variables),
        JSON.stringify(envelope),
        JSON.stringify(next.assumptions),
        JSON.stringify(next.derivation),
        isoNow(),
        Number(row.id)
      ]
    );
    store.exec(`INSERT INTO learn3_events (kind, actor, payload_json) VALUES (?, ?, ?)`, [
      'formula.saved', 'user',
      JSON.stringify({ id: Number(row.id), fields: Object.keys(changes) })
    ]);
    return get(row.id);
  }

  return { list, get, search, evaluate, create, save };
}

module.exports = {
  createFormulaEngine,
  // Exported for reuse and review; these are pure helpers, not engine methods.
  parseExpression,
  canonicaliseExpression,
  simpleEquivalence,
  renderLatex,
  parseUnit,
  formatDim,
  CURATED_NOTE
};
