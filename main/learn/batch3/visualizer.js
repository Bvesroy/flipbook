'use strict';

/**
 * Feature 28 — Interactive Concept Visualizer (Batch 3).
 *
 * Pure CommonJS engine. Every diagram is a self-contained SVG string computed
 * from stored parameters and real equations. No CDN, no network, no eval, no
 * inline script, no event handlers. Sources are required at creation time and
 * are immutable afterwards.
 */

const W = 760;
const H = 460;
const M = { l: 70, r: 26, t: 58, b: 62 };
const PW = W - M.l - M.r;
const PH = H - M.t - M.b;

const KIND_FALLBACK = ['threejs', 'plotly', 'observable', 'd3', 'desmos', 'svg'];

const SIMS = {
  orbital: 'orbital mechanics (ellipse, focus, true anomaly)',
  projectile: 'projectile motion (parabolic trajectory)',
  wave: 'wave propagation (sine wave)',
  function: 'functions and derivatives (curve + tangent)',
  integral: 'integrals (area under curve, trapezoids)',
  dipole: 'electromagnetism (dipole field lines)',
  thermo: 'thermodynamic cycle (PV diagram)',
  molecular: 'molecular structure (bond angles)',
  control: 'control systems (feedback loop)'
};

const ALIASES = {
  orbital: 'orbital', orbit: 'orbital', orbits: 'orbital', ellipse: 'orbital',
  elliptical: 'orbital', kepler: 'orbital', satellite: 'orbital', 'two body': 'orbital',
  twobody: 'orbital',
  projectile: 'projectile', ballistics: 'projectile', ballistic: 'projectile',
  trajectory: 'projectile', parabola: 'projectile',
  wave: 'wave', waves: 'wave', sine: 'wave', sinusoidal: 'wave',
  propagation: 'wave', oscillation: 'wave',
  function: 'function', functions: 'function', derivative: 'function',
  derivatives: 'function', tangent: 'function', calculus: 'function',
  integral: 'integral', integrals: 'integral', integration: 'integral',
  area: 'integral', trapezoid: 'integral',
  dipole: 'dipole', electromagnetic: 'dipole', electromagnetism: 'dipole',
  em: 'dipole', field: 'dipole', 'field lines': 'dipole',
  thermo: 'thermo', thermodynamic: 'thermo', thermodynamics: 'thermo',
  cycle: 'thermo', pv: 'thermo', 'pv diagram': 'thermo', idealgas: 'thermo',
  molecular: 'molecular', molecule: 'molecular', moleculegeometry: 'molecular',
  bonds: 'molecular', tetrahedral: 'molecular', trigonal: 'molecular',
  control: 'control', feedback: 'control', 'block diagram': 'control',
  blockdiagram: 'control', 'control system': 'control', controlsystem: 'control'
};

/* -------------------------------------------------------------------------- */
/* small pure helpers                                                         */
/* -------------------------------------------------------------------------- */

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function num(value, fallback) {
  const x = Number(value);
  return Number.isFinite(x) ? x : fallback;
}

function clampN(x, lo, hi) {
  return Math.min(hi, Math.max(lo, x));
}

function fmt(x) {
  if (!Number.isFinite(x)) return '0';
  const r = Math.round(x * 1000) / 1000;
  return Object.is(r, -0) ? '0' : String(r);
}

function cleanText(value, max) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, max || 200);
}

function normalizeKey(value) {
  return String(value == null ? '' : value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function niceStep(range, target) {
  if (!(range > 0)) return 1;
  const raw = range / Math.max(1, target);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const unit = raw / mag;
  const m = unit < 1.5 ? 1 : unit < 3 ? 2 : unit < 7 ? 5 : 10;
  return m * mag;
}

function parseObject(value) {
  if (value == null || value === '') return {};
  if (typeof value === 'object') return value;
  try { return JSON.parse(String(value)); } catch (_) { return {}; }
}

function parseArray(value) {
  if (Array.isArray(value)) return value;
  if (value == null || value === '') return [];
  try {
    const parsed = JSON.parse(String(value));
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) { return []; }
}

/* -------------------------------------------------------------------------- */
/* SVG frame: grid, axes with labeled units                                   */
/* -------------------------------------------------------------------------- */

function makeFrame({ xMin, xMax, yMin, yMax, xLabel, yLabel }) {
  let x0 = num(xMin, -1);
  let x1 = num(xMax, 1);
  let y0 = num(yMin, -1);
  let y1 = num(yMax, 1);
  if (!(x1 > x0)) x1 = x0 + 1;
  if (!(y1 > y0)) y1 = y0 + 1;

  const sx = (x) => M.l + ((x - x0) / (x1 - x0)) * PW;
  const sy = (y) => M.t + ((y1 - y) / (y1 - y0)) * PH;

  const stepX = niceStep(x1 - x0, 8);
  const stepY = niceStep(y1 - y0, 6);
  const marks = [];
  const xs = [];
  const ys = [];
  for (let v = Math.ceil(x0 / stepX) * stepX, i = 0; v <= x1 + stepX * 1e-6 && i < 40; v += stepX, i += 1) xs.push(v);
  for (let v = Math.ceil(y0 / stepY) * stepY, i = 0; v <= y1 + stepY * 1e-6 && i < 40; v += stepY, i += 1) ys.push(v);

  for (const x of xs) {
    const px = sx(x);
    marks.push('<line x1="' + fmt(px) + '" y1="' + M.t + '" x2="' + fmt(px) + '" y2="' + (H - M.b) + '" stroke="#e4e9f0" stroke-width="1"/>');
    marks.push('<text x="' + fmt(px) + '" y="' + (H - M.b + 16) + '" text-anchor="middle" font-family="monospace" font-size="10" fill="#5d6b7d">' + esc(fmt(x)) + '</text>');
  }
  for (const y of ys) {
    const py = sy(y);
    marks.push('<line x1="' + M.l + '" y1="' + fmt(py) + '" x2="' + (W - M.r) + '" y2="' + fmt(py) + '" stroke="#e4e9f0" stroke-width="1"/>');
    marks.push('<text x="' + (M.l - 8) + '" y="' + fmt(py + 3) + '" text-anchor="end" font-family="monospace" font-size="10" fill="#5d6b7d">' + esc(fmt(y)) + '</text>');
  }

  const axisX = clampN(sx(0), M.l, W - M.r);
  const axisY = clampN(sy(0), M.t, H - M.b);
  marks.push('<line x1="' + M.l + '" y1="' + fmt(axisY) + '" x2="' + (W - M.r) + '" y2="' + fmt(axisY) + '" stroke="#263443" stroke-width="1.5"/>');
  marks.push('<line x1="' + fmt(axisX) + '" y1="' + M.t + '" x2="' + fmt(axisX) + '" y2="' + (H - M.b) + '" stroke="#263443" stroke-width="1.5"/>');
  marks.push('<text x="' + (W - M.r) + '" y="' + (H - 14) + '" text-anchor="end" font-family="sans-serif" font-size="12" fill="#263443">' + esc(xLabel || 'x') + '</text>');
  marks.push('<text transform="translate(20 ' + (H - M.b) + ') rotate(-90)" text-anchor="end" font-family="sans-serif" font-size="12" fill="#263443">' + esc(yLabel || 'y') + '</text>');

  return {
    xMin: x0, xMax: x1, yMin: y0, yMax: y1, sx, sy,
    grid: '<g>' + marks.join('') + '</g>'
  };
}

function polyline(points, stroke, extra) {
  if (!points.length) return '';
  return '<polyline points="' + points.join(' ') + '" fill="none" stroke="' + stroke + '" stroke-width="2" ' + (extra || 'stroke-linejoin="round"') + '/>';
}

function circle(x, y, r, fill, stroke) {
  return '<circle cx="' + fmt(x) + '" cy="' + fmt(y) + '" r="' + fmt(r) + '" fill="' + fill + '" stroke="' + (stroke || fill) + '" stroke-width="1.5"/>';
}

function label(x, y, value, fill) {
  return '<text x="' + fmt(x) + '" y="' + fmt(y) + '" font-family="monospace" font-size="11" fill="' + (fill || '#263443') + '">' + esc(value) + '</text>';
}

/* -------------------------------------------------------------------------- */
/* grounded simulations — coordinates are computed from the stored params     */
/* -------------------------------------------------------------------------- */

function simOrbital(p) {
  const a = Math.max(0.1, num(p.semiMajorAxis, 1));
  const e = clampN(num(p.eccentricity, 0.2), 0, 0.95);
  const deg = num(p.trueAnomalyDeg, 30);
  const theta = (deg * Math.PI) / 180;
  const rOf = (t) => (a * (1 - e * e)) / (1 + e * Math.cos(t));
  const rNow = rOf(theta);
  const extent = a * (1 + e) * 1.2;
  const f = makeFrame({ xMin: -extent, xMax: extent, yMin: -extent, yMax: extent, xLabel: 'x [AU]', yLabel: 'y [AU]' });
  const orbit = [];
  for (let i = 0; i <= 360; i += 1) {
    const t = (i * Math.PI) / 180;
    const r = rOf(t);
    orbit.push(fmt(f.sx(r * Math.cos(t))) + ',' + fmt(f.sy(r * Math.sin(t))));
  }
  const px = f.sx(rNow * Math.cos(theta));
  const py = f.sy(rNow * Math.sin(theta));
  const shapes = [
    polyline(orbit, '#2563a6'),
    '<line x1="' + fmt(f.sx(0)) + '" y1="' + fmt(f.sy(0)) + '" x2="' + fmt(px) + '" y2="' + fmt(py) + '" stroke="#d9822b" stroke-width="1.5" stroke-dasharray="5 4"/>',
    circle(f.sx(0), f.sy(0), 8, '#3b6fb5'),
    label(f.sx(0) + 11, f.sy(0) - 9, 'Earth (focus)'),
    circle(px, py, 6, '#d9822b'),
    label(px + 10, py - 8, 'satellite'),
    circle(f.sx(a * (1 - e)), f.sy(0), 3, '#2563a6'),
    label(f.sx(a * (1 - e)) - 10, f.sy(0) + 18, 'periapsis')
  ].join('');
  return {
    frame: f,
    shapes,
    readout: 'a = ' + fmt(a) + ' AU; e = ' + fmt(e) + '; theta = ' + fmt(deg) + ' deg; r = a(1-e^2)/(1+e cos theta) = ' + fmt(rNow) + ' AU'
  };
}

function simProjectile(p) {
  const v0 = Math.max(0.1, num(p.v0, 20));
  const deg = clampN(num(p.angleDeg, 45), 0, 89.9);
  const g = Math.max(0.01, num(p.g, 9.81));
  const th = (deg * Math.PI) / 180;
  const vx = v0 * Math.cos(th);
  const vy = v0 * Math.sin(th);
  const tf = (2 * vy) / g;
  const range = vx * tf;
  const hmax = (vy * vy) / (2 * g);
  const f = makeFrame({ xMin: 0, xMax: range * 1.12, yMin: 0, yMax: hmax * 1.25, xLabel: 'x [m]', yLabel: 'y [m]' });
  const samples = Math.max(24, Math.min(400, Math.round(num(p.samples, 100))));
  const pts = [];
  for (let i = 0; i <= samples; i += 1) {
    const t = (tf * i) / samples;
    const x = vx * t;
    const y = vy * t - 0.5 * g * t * t;
    pts.push(fmt(f.sx(x)) + ',' + fmt(f.sy(Math.max(0, y))));
  }
  const shapes = [
    polyline(pts, '#2563a6'),
    '<line x1="' + fmt(f.sx(0)) + '" y1="' + fmt(f.sy(0)) + '" x2="' + fmt(f.sx(range)) + '" y2="' + fmt(f.sy(0)) + '" stroke="#9aa8b6" stroke-width="1" stroke-dasharray="4 4"/>',
    circle(f.sx(range / 2), f.sy(hmax), 4, '#d9822b'),
    label(f.sx(range / 2) + 8, f.sy(hmax) - 8, 'apex'),
    circle(f.sx(range), f.sy(0), 4, '#2563a6'),
    label(f.sx(range) - 46, f.sy(0) - 10, 'impact')
  ].join('');
  return {
    frame: f,
    shapes,
    readout: 'v0 = ' + fmt(v0) + ' m/s; angle = ' + fmt(deg) + ' deg; g = ' + fmt(g) + ' m/s^2; range = ' + fmt(range) + ' m; h_max = ' + fmt(hmax) + ' m; t_flight = ' + fmt(tf) + ' s'
  };
}

function simWave(p) {
  const A = Math.max(0.01, num(p.amplitude, 1));
  const lambda = Math.max(0.05, num(p.wavelength, 2));
  const phase = (num(p.phaseDeg, 0) * Math.PI) / 180;
  const omega = p.omega != null ? num(p.omega, 2 * Math.PI) : 2 * Math.PI * num(p.frequency, 1);
  const t = num(p.time, 0);
  const k = (2 * Math.PI) / lambda;
  const f = makeFrame({ xMin: 0, xMax: 3 * lambda, yMin: -1.4 * A, yMax: 1.4 * A, xLabel: 'x [m]', yLabel: 'y [m]' });
  const nowPts = [];
  const zeroPts = [];
  const samples = 240;
  for (let i = 0; i <= samples; i += 1) {
    const x = (3 * lambda * i) / samples;
    nowPts.push(fmt(f.sx(x)) + ',' + fmt(f.sy(A * Math.sin(k * x - omega * t + phase))));
    zeroPts.push(fmt(f.sx(x)) + ',' + fmt(f.sy(A * Math.sin(k * x + phase))));
  }
  const shapes = polyline(zeroPts, '#9aa8b6', 'stroke-width="1.5" stroke-dasharray="6 4"') +
    polyline(nowPts, '#2563a6') +
    label(W - M.r - 96, M.t + 16, 'solid: t = ' + fmt(t) + ' s', '#2563a6') +
    label(W - M.r - 96, M.t + 32, 'dashed: t = 0 s', '#5d6b7d');
  return {
    frame: f,
    shapes,
    readout: 'y = A sin(kx - omega t + phi); A = ' + fmt(A) + ' m; lambda = ' + fmt(lambda) + ' m; k = ' + fmt(k) + ' rad/m; omega = ' + fmt(omega) + ' rad/s; phi = ' + fmt(num(p.phaseDeg, 0)) + ' deg'
  };
}

function powerFunction(x, c, power) {
  const integer = Math.abs(power - Math.round(power)) < 1e-9;
  const odd = integer && Math.round(power) % 2 === 1;
  const sign = x < 0 && odd ? -1 : 1;
  return c * sign * Math.pow(Math.abs(x), power);
}

function simFunction(p) {
  const c = num(p.coefficient, 1);
  const power = num(p.power, 2);
  const x0 = num(p.x0, 1);
  const h = 1e-4;
  const slope = (powerFunction(x0 + h, c, power) - powerFunction(x0 - h, c, power)) / (2 * h);
  const y0 = powerFunction(x0, c, power);
  const curve = [];
  let lo = 0;
  let hi = 0;
  const samples = 240;
  for (let i = 0; i <= samples; i += 1) {
    const x = -3 + (6 * i) / samples;
    const y = powerFunction(x, c, power);
    lo = Math.min(lo, y);
    hi = Math.max(hi, y);
  }
  const tx0 = x0 - 1.4;
  const tx1 = x0 + 1.4;
  const ty0 = y0 + slope * (tx0 - x0);
  const ty1 = y0 + slope * (tx1 - x0);
  lo = Math.min(lo, ty0, ty1);
  hi = Math.max(hi, ty0, ty1);
  const pad = Math.max(0.5, (hi - lo) * 0.12);
  const f = makeFrame({ xMin: -3, xMax: 3, yMin: lo - pad, yMax: hi + pad, xLabel: 'x [dimensionless]', yLabel: 'f(x) [dimensionless]' });
  for (let i = 0; i <= samples; i += 1) {
    const x = -3 + (6 * i) / samples;
    curve.push(fmt(f.sx(x)) + ',' + fmt(f.sy(powerFunction(x, c, power))));
  }
  const shapes = [
    polyline(curve, '#2563a6'),
    '<line x1="' + fmt(f.sx(tx0)) + '" y1="' + fmt(f.sy(ty0)) + '" x2="' + fmt(f.sx(tx1)) + '" y2="' + fmt(f.sy(ty1)) + '" stroke="#d9822b" stroke-width="2" stroke-dasharray="7 4"/>',
    circle(f.sx(x0), f.sy(y0), 5, '#d9822b'),
    label(f.sx(x0) + 9, f.sy(y0) - 9, 'x0 = ' + fmt(x0))
  ].join('');
  return {
    frame: f,
    shapes,
    readout: 'f(x) = ' + fmt(c) + ' x^' + fmt(power) + '; x0 = ' + fmt(x0) + '; f\'(x0) ~ (f(x0+h)-f(x0-h))/(2h) = ' + fmt(slope) + '; tangent: y = ' + fmt(y0) + ' + ' + fmt(slope) + '(x - ' + fmt(x0) + ')'
  };
}

function simIntegral(p) {
  let a = num(p.a, 0);
  let b = num(p.b, 2);
  if (!(b > a)) b = a + 1;
  const steps = Math.max(1, Math.min(200, Math.round(num(p.steps, 8))));
  const c = num(p.coefficient, 1);
  const power = num(p.power, 2);
  const h = (b - a) / steps;
  const ys = [];
  for (let i = 0; i <= steps; i += 1) ys.push(powerFunction(a + i * h, c, power));
  let area = 0;
  for (let i = 0; i < steps; i += 1) area += (h / 2) * (ys[i] + ys[i + 1]);
  const hi = Math.max(0.1, ...ys.map(Math.abs));
  const f = makeFrame({ xMin: Math.min(0, a) - 0.3, xMax: b + 0.3, yMin: -0.08 * hi, yMax: hi * 1.2, xLabel: 'x [dimensionless]', yLabel: 'f(x) [dimensionless]' });
  const shapes = [];
  for (let i = 0; i < steps; i += 1) {
    const xa = a + i * h;
    const xb = xa + h;
    shapes.push('<polygon points="' +
      fmt(f.sx(xa)) + ',' + fmt(f.sy(0)) + ' ' +
      fmt(f.sx(xa)) + ',' + fmt(f.sy(ys[i])) + ' ' +
      fmt(f.sx(xb)) + ',' + fmt(f.sy(ys[i + 1])) + ' ' +
      fmt(f.sx(xb)) + ',' + fmt(f.sy(0)) +
      '" fill="#8fbce0" fill-opacity="0.42" stroke="#5b8fbd" stroke-width="0.7"/>');
  }
  const curve = [];
  for (let i = 0; i <= 240; i += 1) {
    const x = a + (h * steps * i) / 240;
    curve.push(fmt(f.sx(x)) + ',' + fmt(f.sy(powerFunction(x, c, power))));
  }
  shapes.push(polyline(curve, '#2563a6'));
  shapes.push(label(f.sx(a) + 4, f.sy(hi * 1.05), 'a = ' + fmt(a)));
  shapes.push(label(f.sx(b) - 44, f.sy(hi * 1.05), 'b = ' + fmt(b)));
  return {
    frame: f,
    shapes: shapes.join(''),
    readout: 'integral from ' + fmt(a) + ' to ' + fmt(b) + ' of ' + fmt(c) + ' x^' + fmt(power) + ' dx; steps = ' + steps + '; trapezoid estimate = ' + fmt(area)
  };
}

function simDipole(p) {
  const d = Math.max(0.15, num(p.separation, 1)) / 2;
  const q = Math.max(0.1, num(p.charge, 1));
  const f = makeFrame({ xMin: -3, xMax: 3, yMin: -3, yMax: 3, xLabel: 'x [arb. units]', yLabel: 'y [arb. units]' });
  const fieldAt = (x, y) => {
    let ex = 0;
    let ey = 0;
    for (const charge of [{ x: -d, q }, { x: d, q: -q }]) {
      const dx = x - charge.x;
      const dy = y;
      const r2 = dx * dx + dy * dy + 0.02;
      const r3 = r2 * Math.sqrt(r2);
      ex += (charge.q * dx) / r3;
      ey += (charge.q * dy) / r3;
    }
    return { ex, ey };
  };
  const shapes = [];
  const seeds = 12;
  let traced = 0;
  for (let s = 0; s < seeds; s += 1) {
    const ang = (2 * Math.PI * s) / seeds;
    let x = -d + 0.22 * Math.cos(ang);
    let y = 0.22 * Math.sin(ang);
    const pts = [];
    for (let i = 0; i < 260; i += 1) {
      pts.push(fmt(f.sx(x)) + ',' + fmt(f.sy(y)));
      const e = fieldAt(x, y);
      const mag = Math.hypot(e.ex, e.ey);
      if (!Number.isFinite(mag) || mag < 1e-9) break;
      x += (0.045 * e.ex) / mag;
      y += (0.045 * e.ey) / mag;
      if (Math.hypot(x - d, y) < 0.16 || Math.hypot(x, y) > 3.4) break;
    }
    if (pts.length > 2) {
      shapes.push(polyline(pts, '#2b78a8', 'stroke-width="1.4"'));
      traced += 1;
    }
  }
  shapes.push('<line x1="' + fmt(f.sx(-d)) + '" y1="' + fmt(f.sy(0)) + '" x2="' + fmt(f.sx(d)) + '" y2="' + fmt(f.sy(0)) + '" stroke="#9aa8b6" stroke-width="1" stroke-dasharray="5 4"/>');
  shapes.push(circle(f.sx(-d), f.sy(0), 13, '#c95246'));
  shapes.push(label(f.sx(-d) - 4, f.sy(0) + 4, '+'));
  shapes.push(circle(f.sx(d), f.sy(0), 13, '#3b6fb5'));
  shapes.push(label(f.sx(d) - 3, f.sy(0) + 4, '-'));
  return {
    frame: f,
    shapes: shapes.join(''),
    readout: 'E(r) = sum q_i (r - r_i)/|r - r_i|^3; charges +q and -q, q = ' + fmt(q) + '; separation = ' + fmt(2 * d) + '; traced field lines = ' + traced
  };
}

function simThermo(p) {
  const v1 = Math.max(0.1, num(p.v1, 1));
  const v2 = Math.max(v1 + 0.1, num(p.v2, 2));
  const v3 = Math.max(v2 + 0.1, v2 * Math.max(1.05, num(p.expansionRatio, 1.8)));
  const p1 = Math.max(1, num(p.p1, 100));
  const gamma = clampN(num(p.gamma, 1.4), 1.01, 2.5);
  const pc = p1 * Math.pow(v2 / v3, gamma);
  const pd = p1 * Math.pow(v1 / v3, gamma);
  const f = makeFrame({ xMin: 0, xMax: v3 * 1.15, yMin: 0, yMax: p1 * 1.2, xLabel: 'V [m^3]', yLabel: 'P [kPa]' });
  const leg = (from, to, pressure, color) => {
    const pts = [];
    for (let i = 0; i <= 60; i += 1) {
      const t = i / 60;
      const v = from + (to - from) * t;
      pts.push(fmt(f.sx(v)) + ',' + fmt(f.sy(pressure(v))));
    }
    return polyline(pts, color);
  };
  const contours = [
    leg(v1, v2, () => p1, '#2563a6'),
    leg(v2, v3, (v) => p1 * Math.pow(v2 / v, gamma), '#d9822b'),
    leg(v3, v3, (v) => pc + (pd - pc) * ((v - v3) / 1e-9), '#7b5fb3'),
    leg(v3, v1, (v) => pd * Math.pow(v3 / v, gamma), '#2f8f6b')
  ];
  const isochoric = '<line x1="' + fmt(f.sx(v3)) + '" y1="' + fmt(f.sy(pc)) + '" x2="' + fmt(f.sx(v3)) + '" y2="' + fmt(f.sy(pd)) + '" stroke="#7b5fb3" stroke-width="2"/>';
  const states = [
    { v: v1, p: p1, name: 'A' }, { v: v2, p: p1, name: 'B' },
    { v: v3, p: pc, name: 'C' }, { v: v3, p: pd, name: 'D' }
  ].map((s) => circle(f.sx(s.v), f.sy(s.p), 4, '#263443') + label(f.sx(s.v) + 7, f.sy(s.p) - 7, s.name)).join('');
  let work = 0;
  const loops = [
    [v1, v2, (v) => p1],
    [v2, v3, (v) => p1 * Math.pow(v2 / v, gamma)],
    [v3, v1, (v) => pd * Math.pow(v3 / v, gamma)]
  ];
  for (const [va, vb, pressure] of loops) {
    const nsteps = 60;
    const h = (vb - va) / nsteps;
    for (let i = 0; i < nsteps; i += 1) work += h * (pressure(va + i * h) + pressure(va + (i + 1) * h)) / 2;
  }
  return {
    frame: f,
    shapes: contours.slice(0, 2).join('') + isochoric + contours.slice(3).join('') + states,
    readout: 'ideal gas: PV = nRT; adiabatic: P V^gamma = const; A->B isobaric, B->C adiabatic, C->D isochoric, D->A adiabatic; gamma = ' + fmt(gamma) + '; net work ~ ' + fmt(work) + ' kJ'
  };
}

function simMolecular(p) {
  const geom = /trigon|planar/i.test(String(p.geometry || p.shape || '')) ? 'trigonal' : 'tetrahedral';
  const bond = Math.max(0.2, num(p.bondLength, 1.4));
  const vectors = geom === 'trigonal'
    ? [0, 1, 2].map((i) => [Math.cos((2 * Math.PI * i) / 3), Math.sin((2 * Math.PI * i) / 3), 0])
    : [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]].map((v) => v.map((c) => c / Math.sqrt(3)));
  const dot = vectors[0].reduce((sum, c, i) => sum + c * vectors[1][i], 0);
  const angle = (Math.acos(clampN(dot, -1, 1)) * 180) / Math.PI;
  const project = (v) => ({
    x: (v[0] - v[1]) * Math.cos(Math.PI / 6) * bond,
    y: (v[2] + (v[0] + v[1]) * Math.sin(Math.PI / 6)) * bond
  });
  const pts = vectors.map(project);
  const extent = bond * 1.7;
  const f = makeFrame({ xMin: -extent, xMax: extent, yMin: -extent, yMax: extent, xLabel: 'projected x [Angstrom]', yLabel: 'projected y [Angstrom]' });
  const shapes = [polyline([f.sx(0) + ',' + f.sy(0), ...pts.map((q) => fmt(f.sx(q.x)) + ',' + fmt(f.sy(q.y))), f.sx(0) + ',' + f.sy(0)], '#9aa8b6', 'stroke-width="1" stroke-dasharray="4 4"')];
  pts.forEach((q, i) => {
    shapes.push('<line x1="' + fmt(f.sx(0)) + '" y1="' + fmt(f.sy(0)) + '" x2="' + fmt(f.sx(q.x)) + '" y2="' + fmt(f.sy(q.y)) + '" stroke="#2563a6" stroke-width="2"/>');
    shapes.push(circle(f.sx(q.x), f.sy(q.y), 12, '#d9822b'));
    shapes.push(label(f.sx(q.x) - 5, f.sy(q.y) + 4, 'A' + (i + 1), '#ffffff'));
  });
  shapes.push(circle(f.sx(0), f.sy(0), 14, '#3b6fb5'));
  shapes.push(label(f.sx(0) - 4, f.sy(0) + 4, 'C', '#ffffff'));
  return {
    frame: f,
    shapes: shapes.join(''),
    readout: 'geometry = ' + geom + '; bond vectors from ' + vectors.length + ' unit vectors; bond length = ' + fmt(bond) + ' A; bond angle = acos(v1 . v2) = ' + fmt(angle) + ' deg; isometric projection'
  };
}

function simControl(p) {
  const k = num(p.gain, 2);
  const h = num(p.feedback, 0.5);
  const loop = k * h;
  const denom = 1 + loop;
  const closed = Math.abs(denom) < 1e-9 ? null : k / denom;
  const f = makeFrame({ xMin: 0, xMax: 10, yMin: 0, yMax: 6, xLabel: 'block position [index]', yLabel: 'signal [dimensionless]' });
  const block = (x, y, w, ht, name, gain) =>
    '<rect x="' + fmt(f.sx(x)) + '" y="' + fmt(f.sy(y + ht)) + '" width="' + fmt(f.sx(x + w) - f.sx(x)) + '" height="' + fmt(f.sy(y) - f.sy(y + ht)) + '" fill="#f8fafc" stroke="#263443" stroke-width="1.5"/>' +
    '<text x="' + fmt(f.sx(x + w / 2)) + '" y="' + fmt(f.sy(y + ht / 2) - 4) + '" text-anchor="middle" font-family="sans-serif" font-size="12" fill="#263443">' + esc(name) + '</text>' +
    '<text x="' + fmt(f.sx(x + w / 2)) + '" y="' + fmt(f.sy(y + ht / 2) + 13) + '" text-anchor="middle" font-family="monospace" font-size="11" fill="#2563a6">' + esc(gain) + '</text>';
  const shapes = [
    block(0.4, 2.7, 1.4, 1.2, 'R', 'r = 1'),
    '<circle cx="' + fmt(f.sx(2.6)) + '" cy="' + fmt(f.sy(3.3)) + '" r="13" fill="#ffffff" stroke="#263443" stroke-width="1.5"/>',
    label(f.sx(2.6) - 3, f.sy(3.3) + 5, '+', '#263443'),
    label(f.sx(2.6) - 18, f.sy(3.3) + 19, '-', '#c95246'),
    block(3.5, 2.7, 2, 1.2, 'G', 'K = ' + fmt(k)),
    block(7.2, 2.7, 1.6, 1.2, 'C', 'y = ' + fmt(closed == null ? 'undefined' : closed)),
    block(4.6, 5, 1.8, 0.9, 'H', 'H = ' + fmt(h)),
    '<path d="M ' + fmt(f.sx(1.8)) + ' ' + fmt(f.sy(3.3)) + ' L ' + fmt(f.sx(2.47)) + ' ' + fmt(f.sy(3.3)) +
      ' M ' + fmt(f.sx(2.73)) + ' ' + fmt(f.sy(3.3)) + ' L ' + fmt(f.sx(3.5)) + ' ' + fmt(f.sy(3.3)) +
      ' M ' + fmt(f.sx(5.5)) + ' ' + fmt(f.sy(3.3)) + ' L ' + fmt(f.sx(7.2)) + ' ' + fmt(f.sy(3.3)) +
      ' M ' + fmt(f.sx(8)) + ' ' + fmt(f.sy(3.3)) + ' L ' + fmt(f.sx(8)) + ' ' + fmt(f.sy(5.45)) +
      ' L ' + fmt(f.sx(6.4)) + ' ' + fmt(f.sy(5.45)) +
      ' M ' + fmt(f.sx(4.6)) + ' ' + fmt(f.sy(5.45)) + ' L ' + fmt(f.sx(2.6)) + ' ' + fmt(f.sy(5.45)) +
      ' L ' + fmt(f.sx(2.6)) + ' ' + fmt(f.sy(3.43)) + '" fill="none" stroke="#2563a6" stroke-width="2" stroke-linejoin="round"/>'
  ].join('');
  return {
    frame: f,
    shapes,
    readout: 'negative feedback: G = K = ' + fmt(k) + '; H = ' + fmt(h) + '; loop gain G*H = ' + fmt(loop) + '; closed loop T = G/(1+G*H) = ' + fmt(closed)
  };
}

function simUnsupported(kind, simulation, kinds) {
  const f = makeFrame({ xMin: 0, xMax: 1, yMin: 0, yMax: 1, xLabel: 'x [not computed]', yLabel: 'y [not computed]' });
  const supported = Object.keys(SIMS).map((key) => key + ' — ' + SIMS[key]).join('; ');
  return {
    frame: f,
    shapes: '<path d="M ' + fmt(f.sx(0)) + ' ' + fmt(f.sy(0)) + ' L ' + fmt(f.sx(1)) + ' ' + fmt(f.sy(1)) + '" stroke="#9aa8b6" stroke-width="1" stroke-dasharray="4 4"/>' +
      label(f.sx(0.06), f.sy(0.82), 'No diagram computed for kind: ' + String(kind || 'unknown'), '#c95246') +
      label(f.sx(0.06), f.sy(0.72), 'No simulation resolved: ' + String(simulation || 'none'), '#c95246') +
      '<text x="' + fmt(f.sx(0.06)) + '" y="' + fmt(f.sy(0.6)) + '" font-family="monospace" font-size="10" fill="#5d6b7d"><tspan x="' + fmt(f.sx(0.06)) + '" dy="0">Supported visualizations (all rendered as SVG):</tspan>' +
      kinds.map((key) => '<tspan x="' + fmt(f.sx(0.06)) + '" dy="14">' + esc(key) + '</tspan>').join('') +
      '<tspan x="' + fmt(f.sx(0.06)) + '" dy="18">Supported simulations:</tspan>' +
      Object.keys(SIMS).map((key) => '<tspan x="' + fmt(f.sx(0.06)) + '" dy="14">' + esc(key) + ' - ' + esc(SIMS[key]) + '</tspan>').join('') +
      '</text>',
    readout: 'supported = ' + supported,
    honest: true
  };
}

const SIM_FNS = {
  orbital: simOrbital, projectile: simProjectile, wave: simWave,
  function: simFunction, integral: simIntegral, dipole: simDipole,
  thermo: simThermo, molecular: simMolecular, control: simControl
};

/* -------------------------------------------------------------------------- */
/* engine                                                                     */
/* -------------------------------------------------------------------------- */

function createVisualizerEngine({ db, contracts, grounding, store, now = () => new Date(), ai = null } = {}) {
  const C = contracts || {};
  const G = grounding || {};
  const S = store || {};
  const kinds = Array.isArray(C.VISUALIZATION_KINDS) && C.VISUALIZATION_KINDS.length ? C.VISUALIZATION_KINDS.slice() : KIND_FALLBACK.slice();
  const TABLE = 'learn3_visualizations';

  function makeId() {
    try {
      if (typeof C.makeId === 'function') return C.makeId('viz');
    } catch (_) { /* fall through */ }
    const basis = 'viz:' + String(now && typeof now === 'function' ? now().toISOString() : Date.now()) + ':' + Math.random();
    try {
      if (typeof C.sha256 === 'function') return 'viz_' + String(C.sha256(basis)).slice(0, 24);
    } catch (_) { /* fall through */ }
    return 'viz_' + basis.replace(/[^a-z0-9]/gi, '').slice(0, 24);
  }

  function stamp() {
    try {
      if (typeof C.nowIso === 'function') return C.nowIso(now());
    } catch (_) { /* fall through */ }
    const d = now && typeof now === 'function' ? now() : new Date();
    return new Date(d).toISOString();
  }

  function normalizeSources(raw) {
    const refs = Array.isArray(raw) ? raw : [];
    let normalized = refs;
    try {
      if (typeof C.sourceList === 'function') {
        const out = C.sourceList(refs);
        if (Array.isArray(out) && out.length) normalized = out;
      }
    } catch (_) { /* keep grounded refs verbatim */ }
    return normalized.map((s) => {
      const ref = s && typeof s === 'object' ? s : {};
      return {
        bookId: ref.bookId != null ? ref.bookId : ref.book_id != null ? ref.book_id : null,
        bookTitle: ref.bookTitle || ref.book_title || ref.title || ref.book || null,
        chapter: ref.chapter != null ? ref.chapter : null,
        page: ref.page != null ? ref.page : null,
        passageId: ref.passageId || ref.passage_id || null,
        quote: cleanText(ref.quote || ref.text || '', 500),
        kind: ref.kind != null ? ref.kind : null
      };
    });
  }

  function assertSources(raw) {
    if (!Array.isArray(raw) || raw.length === 0) return false;
    try {
      if (typeof C.assertGrounded === 'function') {
        C.assertGrounded({ sources: raw });
        return true;
      }
    } catch (_) { return false; }
    return true;
  }

  function resolveSimulation(params, explicit) {
    const fromExplicit = SIMS[ALIASES[normalizeKey(explicit)]] || (SIMS[explicit] ? explicit : null);
    if (fromExplicit) return { simulation: fromExplicit, explicit: true };
    const specified = params.simulation || params.sim || params.model || params.diagram || params.type;
    const fromParam = SIMS[ALIASES[normalizeKey(specified)]] || (SIMS[specified] ? specified : null);
    if (fromParam) return { simulation: fromParam, explicit: true };

    const keys = Object.keys(params).map((k) => String(k).toLowerCase());
    const has = (...wanted) => wanted.every((key) => keys.includes(key));
    if (has('semimajoraxis', 'eccentricity')) return { simulation: 'orbital', explicit: false };
    if (has('v0', 'angledeg') || (has('v0', 'g') && keys.includes('launchspeed'))) return { simulation: 'projectile', explicit: false };
    if (keys.includes('amplitude') && (keys.includes('wavelength') || keys.includes('frequency'))) return { simulation: 'wave', explicit: false };
    if (keys.includes('a') && keys.includes('b') && keys.includes('steps')) return { simulation: 'integral', explicit: false };
    if (has('coefficient', 'power', 'x0')) return { simulation: 'function', explicit: false };
    if (has('dipole', 'charge') || has('separation', 'charge') || keys.includes('fieldlines')) return { simulation: 'dipole', explicit: false };
    if (has('v1', 'v2', 'p1') || keys.includes('gamma')) return { simulation: 'thermo', explicit: false };
    if (keys.includes('geometry') || keys.includes('shape')) return { simulation: 'molecular', explicit: false };
    if (keys.includes('gain') || keys.includes('feedback')) return { simulation: 'control', explicit: false };
    return { simulation: null, explicit: false };
  }

  function serialize(row) {
    if (!row || typeof row !== 'object') return null;
    const config = parseObject(row.config_json != null ? row.config_json : row.config);
    return {
      id: row.id,
      conceptKey: row.concept_key != null ? row.concept_key : row.conceptKey,
      courseId: row.course_id != null ? row.course_id : row.courseId,
      kind: row.kind,
      simulation: config.simulation || null,
      label: row.label,
      params: config.params || {},
      config: config,
      sources: parseArray(row.sources_json != null ? row.sources_json : row.sources),
      createdAt: row.created_at || row.createdAt || null,
      updatedAt: row.updated_at || row.updatedAt || null
    };
  }

  function readRow(id) {
    if (typeof S.get !== 'function') return null;
    try { return S.get(TABLE, String(id)) || null; } catch (_) { return null; }
  }

  function shapeRow(result, id) {
    if (!result) return readRow(id);
    if (Array.isArray(result)) return result[0] || readRow(id);
    if (result.row) return result.row;
    if (result.visualization) return result.visualization;
    if (result.id || result.concept_key) return result;
    return readRow(id);
  }

  function conceptRow(conceptKey) {
    if (!conceptKey || typeof S.get !== 'function') return null;
    try { return S.get('learn3_concepts', String(conceptKey), 'concept_key') || null; } catch (_) { return null; }
  }

  function sourceDescription(sources) {
    if (!sources.length) return 'No grounded source quote is recorded for this visualization.';
    const parts = sources.slice(0, 3).map((s) => {
      const where = [s.bookTitle, s.chapter ? 'ch. ' + s.chapter : null, s.page != null ? 'p. ' + s.page : null].filter(Boolean).join(', ');
      return (where ? where + ': ' : '') + (s.quote ? '"' + s.quote + '"' : 'no quote recorded');
    });
    return 'Grounded source — ' + parts.join(' | ');
  }

  function svgFor(entry, requestedFormat) {
    const config = entry.config && typeof entry.config === 'object' ? entry.config : {};
    const params = config.params && typeof config.params === 'object' ? config.params : {};
    const resolved = resolveSimulation(params, config.simulation);
    const simulation = resolved.simulation;
    const draw = SIM_FNS[simulation] ? SIM_FNS[simulation](params) : simUnsupported(entry.kind, simulation, kinds);
    const safeId = cleanText(String(entry.id || 'viz').replace(/[^a-zA-Z0-9_-]/g, '_'), 60);
    const titleId = 'viz-title-' + safeId;
    const descId = 'viz-desc-' + safeId;
    const readout = String(draw.readout || '').slice(0, 600);
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H +
      '" role="img" aria-labelledby="' + esc(titleId) + ' ' + esc(descId) + '">' +
      '<title id="' + esc(titleId) + '">' + esc(entry.label || 'Concept visualization') + '</title>' +
      '<desc id="' + esc(descId) + '">' + esc(sourceDescription(entry.sources || [])) + '</desc>' +
      '<rect x="0" y="0" width="' + W + '" height="' + H + '" fill="#ffffff"/>' +
      '<text x="' + M.l + '" y="28" font-family="sans-serif" font-size="16" font-weight="600" fill="#263443">' + esc(entry.label || 'Concept visualization') + '</text>' +
      '<text x="' + (W - M.r) + '" y="28" text-anchor="end" font-family="monospace" font-size="11" fill="#5d6b7d">' + esc(String(entry.kind || 'svg')) + ' / SVG</text>' +
      draw.frame.grid + draw.shapes +
      '<rect x="' + M.l + '" y="' + (H - 48) + '" width="' + PW + '" height="30" fill="#f5f7fa" stroke="#e4e9f0"/>' +
      '<text x="' + (M.l + 8) + '" y="' + (H - 29) + '" font-family="monospace" font-size="10.5" fill="#263443">' + esc(readout) + '</text>' +
      '</svg>';
  }

  function mermaidFor(entry) {
    const conceptKey = entry.conceptKey;
    const label = entry.label || conceptKey || 'concept';
    const concept = conceptRow(conceptKey);
    const prerequisites = parseArray(concept && (concept.prerequisites_json || concept.prerequisites));
    const clean = (value) => cleanText(value, 80).replace(/[\[\](){}|"'<>]/g, ' ').replace(/\s+/g, ' ').trim() || 'unnamed';
    const lines = ['graph TD'];
    const targetId = 'C_' + String(conceptKey || 'unknown').replace(/[^a-zA-Z0-9_]/g, '_');
    const targetLabel = clean(label);
    let edges = 0;
    for (const prereq of prerequisites) {
      const key = typeof prereq === 'string' ? prereq : prereq && (prereq.key || prereq.conceptKey || prereq.slug || prereq.prereq_key);
      if (!key || String(key) === String(conceptKey)) continue;
      const prereqRow = conceptRow(key);
      let prereqLabel = key;
      if (typeof G.conceptEvidence === 'function') {
        try {
          const evidence = G.conceptEvidence({ db, conceptKey: String(key), limit: 1 });
          if (evidence && evidence.concept && evidence.concept.label) prereqLabel = evidence.concept.label;
        } catch (_) { /* fall back to the key */ }
      }
      if (!prereqLabel && prereqRow) prereqLabel = prereqRow.label || prereqRow.title || key;
      const sourceId = 'P_' + String(key).replace(/[^a-zA-Z0-9_]/g, '_');
      lines.push('  ' + sourceId + '["' + clean(prereqLabel) + '"] --> ' + targetId + '["' + targetLabel + '"]');
      edges += 1;
    }
    if (!edges) {
      lines.push('  %% No recorded prerequisite chain for this concept; no edges were invented.');
      lines.push('  ' + targetId + '["' + targetLabel + '"]');
    }
    return lines.join('\n') + '\n';
  }

  function list(opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const limit = Math.max(1, Math.min(500, Math.round(num(o.limit, 200))));
    let rows = [];
    try {
      rows = S.list(TABLE, { order: 'created_at DESC', limit }) || [];
    } catch (_) {
      rows = S.list(TABLE, {}) || [];
    }
    const wantedKind = o.kind ? String(o.kind) : null;
    const wantedCourse = o.courseId != null && o.courseId !== '' ? String(o.courseId) : null;
    const out = [];
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const entry = serialize(row);
      if (!entry || !entry.sources || !entry.sources.length) continue;
      if (wantedKind && String(entry.kind) !== wantedKind) continue;
      if (wantedCourse) {
        const c = conceptRow(entry.conceptKey);
        const rowCourse = c && (c.course_id != null ? c.course_id : c.courseId);
        if (String(rowCourse) !== wantedCourse) continue;
      }
      if (out.length < limit) out.push(entry);
    }
    return { ok: true, visualizations: out, items: out, total: out.length, limit };
  }

  function create(input) {
    const data = input && typeof input === 'object' ? input : {};
    const conceptKey = cleanText(data.conceptKey != null ? data.conceptKey : data.concept_key, 200);
    const kind = cleanText(data.kind, 60) || 'svg';
    if (!kinds.includes(kind)) return { ok: false, code: 'INVALID_KIND', supported: kinds.slice() };
    const params = data.params && typeof data.params === 'object' && !Array.isArray(data.params) ? data.params : {};
    if (data.params != null && (typeof data.params !== 'object' || Array.isArray(data.params))) {
      return { ok: false, code: 'INVALID_PARAMS' };
    }

    let evidence = { concept: null, sources: [] };
    if (conceptKey && typeof G.conceptEvidence === 'function') {
      try { evidence = G.conceptEvidence({ db, conceptKey, limit: 20 }) || evidence; } catch (_) { /* no evidence */ }
    }
    const rawSources = Array.isArray(evidence.sources) ? evidence.sources : [];
    if (!rawSources.length || !assertSources(rawSources)) return { ok: false, code: 'NO_SOURCE' };

    const resolved = resolveSimulation(params, data.simulation);
    let label = cleanText(data.label, 160);
    if (!label) label = cleanText((evidence.concept && evidence.concept.label) || conceptKey || SIMS[resolved.simulation] || 'Concept visualization', 160);
    const id = makeId();
    const timestamp = stamp();
    const config = { kind, simulation: resolved.simulation, simulationExplicit: resolved.explicit, params };
    const sources = normalizeSources(rawSources);
    if (typeof S.insert !== 'function') return { ok: false, code: 'STORE_UNAVAILABLE' };
    let inserted;
    try {
      inserted = S.insert(TABLE, {
        id,
        concept_key: conceptKey || null,
        kind,
        label,
        config_json: JSON.stringify(config),
        sources_json: JSON.stringify(sources),
        created_at: timestamp,
        updated_at: timestamp
      });
    } catch (error) {
      return { ok: false, code: 'CREATE_FAILED', error: String(error && error.message ? error.message : error) };
    }
    const row = shapeRow(inserted, id) || readRow(id);
    return { ok: true, visualization: serialize(row) || { id, conceptKey, kind, label, config, sources, createdAt: timestamp, updatedAt: timestamp } };
  }

  function update(id, patch) {
    const existing = readRow(id);
    if (!existing) return { ok: false, code: 'NOT_FOUND' };
    const p = patch && typeof patch === 'object' ? patch : {};
    const current = serialize(existing);
    const config = current.config && typeof current.config === 'object' ? current.config : {};
    const params = p.params && typeof p.params === 'object' && !Array.isArray(p.params)
      ? p.params
      : (config.params && typeof config.params === 'object' ? config.params : {});
    if (p.params != null && (typeof p.params !== 'object' || Array.isArray(p.params))) return { ok: false, code: 'INVALID_PARAMS' };
    const resolved = resolveSimulation(params, p.simulation || (config.simulationExplicit ? config.simulation : null));
    const nextConfig = {
      kind: current.kind,
      simulation: resolved.simulation,
      simulationExplicit: resolved.explicit,
      params
    };
    const label = p.label != null ? cleanText(p.label, 160) : current.label;
    const changes = { label, config_json: JSON.stringify(nextConfig), updated_at: stamp() };
    // sources_json is deliberately absent: grounding cannot be changed by update.
    try {
      S.update(TABLE, String(id), changes, 'id');
    } catch (error) {
      return { ok: false, code: 'UPDATE_FAILED', error: String(error && error.message ? error.message : error) };
    }
    const row = shapeRow(null, id) || readRow(id);
    const result = serialize(row) || Object.assign({}, current, changes, { sources: current.sources, config: nextConfig, params });
    result.config = nextConfig;
    result.params = params;
    result.sources = current.sources;
    return {
      ok: true,
      visualization: result,
      immutable: p.sources != null || p.sources_json != null ? ['sources_json'] : []
    };
  }

  function render(id, opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const format = o.format == null ? 'svg' : String(o.format);
    if (!['svg', 'html', 'mermaid'].includes(format)) return { ok: false, code: 'INVALID_FORMAT', supported: ['svg', 'html', 'mermaid'] };
    const row = readRow(id);
    if (!row) return { ok: false, code: 'NOT_FOUND' };
    const entry = serialize(row);
    if (!entry || !entry.sources || !entry.sources.length) return { ok: false, code: 'NO_SOURCE' };
    if (format === 'mermaid') {
      const text = mermaidFor(entry);
      return { ok: true, format, mermaid: text, text, visualization: entry, sources: entry.sources };
    }
    const svg = svgFor(entry, format);
    if (format === 'html') {
      const items = entry.sources.map((s) => {
        const where = [s.bookTitle, s.chapter ? 'ch. ' + s.chapter : null, s.page != null ? 'p. ' + s.page : null].filter(Boolean).join(', ');
        return '<li>' + esc(where || 'source') + (s.quote ? ' — "' + esc(s.quote) + '"' : '') + '</li>';
      }).join('');
      const html = '<figure>' + svg + '<figcaption>' + esc(entry.label || 'Concept visualization') +
        ' — grounded in: <ul>' + items + '</ul></figcaption></figure>';
      return { ok: true, format, html, svg, content: html, visualization: entry, sources: entry.sources };
    }
    return { ok: true, format, svg, content: svg, visualization: entry, sources: entry.sources };
  }

  return { list, create, update, render };
}

module.exports = createVisualizerEngine;
module.exports.createVisualizerEngine = createVisualizerEngine;
