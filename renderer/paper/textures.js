/* Paper texture catalogue and painting API.
 *
 * Publishes window.PaperTextures with the contract used by journal page
 * rendering and any other surface that wants to wear a paper texture.
 */
(function () {
  'use strict';

  const BUILTIN_TEXTURES = [
    { id: 'paper_plain',      name: 'Plain',      source: 'builtin', builtIn: true, imageUrl: null, grainMode: 'soft',   base: '#fdfcf8', ink: '#5a5a5a' },
    { id: 'paper_lined',      name: 'Lined',      source: 'builtin', builtIn: true, imageUrl: null, grainMode: 'ruled',  base: '#fdfcf7', ink: '#7c9ac2', rule: 'lines' },
    { id: 'paper_grid',       name: 'Grid',       source: 'builtin', builtIn: true, imageUrl: null, grainMode: 'grid',   base: '#ffffff', ink: '#9fb3c8', rule: 'grid' },
    { id: 'paper_dotted',     name: 'Dotted',     source: 'builtin', builtIn: true, imageUrl: null, grainMode: 'dots',   base: '#fdfcf7', ink: '#9aabbf', rule: 'dots' },
    { id: 'paper_kraft',      name: 'Kraft',      source: 'builtin', builtIn: true, imageUrl: null, grainMode: 'fiber',  base: '#d7b98a', ink: '#6b4f2d' },
    { id: 'paper_black',      name: 'Black',      source: 'builtin', builtIn: true, imageUrl: null, grainMode: 'soft',   base: '#1b1d22', ink: '#8a8f98' },
    { id: 'paper_parchment',  name: 'Parchment',  source: 'builtin', builtIn: true, imageUrl: null, grainMode: 'aged',   base: '#efe2c4', ink: '#7a6240' },
    { id: 'paper_blueprint',  name: 'Blueprint',  source: 'builtin', builtIn: true, imageUrl: null, grainMode: 'grid',   base: '#224f93', ink: '#dcecff', rule: 'grid' },
    { id: 'paper_watercolor', name: 'Watercolor', source: 'builtin', builtIn: true, imageUrl: null, grainMode: 'wash',   base: '#faf8f4', ink: '#8fa3b8' },
    { id: 'paper_vellum',     name: 'Vellum',     source: 'builtin', builtIn: true, imageUrl: null, grainMode: 'soft',   base: '#f7f2e8', ink: '#8b8374' }
  ];

  const byId = Object.create(null);
  for (const t of BUILTIN_TEXTURES) byId[t.id] = t;

  function resolve(textureId) {
    if (!textureId) return null;
    const t = byId[String(textureId)];
    if (!t) return null;
    return { id: t.id, name: t.name, source: t.source, builtIn: t.builtIn, imageUrl: t.imageUrl, grainMode: t.grainMode };
  }

  function clamp(n, lo, hi, fallback) {
    const v = Number(n);
    if (!Number.isFinite(v)) return fallback;
    return Math.max(lo, Math.min(hi, v));
  }

  function hexToRgb(hex) {
    const h = String(hex || '').replace('#', '').trim();
    if (h.length === 3) {
      return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16)];
    }
    if (h.length === 6) {
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    }
    return null;
  }

  function mixHex(base, tint, amount) {
    const a = hexToRgb(base);
    const b = hexToRgb(tint);
    if (!a || !b) return base || '#ffffff';
    const t = clamp(amount, 0, 1, 0);
    const r = Math.round(a[0] + (b[0] - a[0]) * t);
    const g = Math.round(a[1] + (b[1] - a[1]) * t);
    const bl = Math.round(a[2] + (b[2] - a[2]) * t);
    return `rgb(${r},${g},${bl})`;
  }

  function cssFor(textureId, strength, tint, grain) {
    const tex = byId[String(textureId)] || null;
    const base = tex ? tex.base : '#fdfcf8';
    const s = clamp(strength, 0, 100, 100) / 100;
    const backgroundColor = tint ? mixHex(base, tint, 0.18) : base;
    const grainOn = grain !== false;
    const opacity = 0.15 + 0.85 * s;
    let filter = 'none';
    if (tex && tex.id === 'paper_black') filter = 'none';
    else if (tex && tex.id === 'paper_kraft') filter = `saturate(${(0.85 + 0.15 * s).toFixed(3)})`;
    else if (tex && tex.id === 'paper_parchment') filter = `sepia(${(0.08 + 0.12 * s).toFixed(3)})`;
    else if (tex && tex.id === 'paper_blueprint') filter = `saturate(${(1.05 + 0.2 * s).toFixed(3)})`;
    else if (tex && tex.id === 'paper_watercolor') filter = `saturate(${(0.9 + 0.2 * s).toFixed(3)})`;
    // Simple procedural grain hint via gradients where useful; actual texture painting is in paint().
    let backgroundImage = 'none';
    let backgroundSize = 'auto';
    let backgroundBlendMode = 'normal';
    if (grainOn && tex && tex.grainMode === 'fiber') {
      backgroundImage = 'repeating-linear-gradient(23deg, rgba(90,60,30,0.03) 0 1px, transparent 1px 6px)';
      backgroundSize = 'auto';
      backgroundBlendMode = 'multiply';
    } else if (grainOn && tex && tex.grainMode === 'wash') {
      backgroundImage = 'radial-gradient(ellipse at 30% 20%, rgba(180,210,230,0.12), transparent 60%), radial-gradient(ellipse at 70% 80%, rgba(210,190,220,0.10), transparent 55%)';
      backgroundBlendMode = 'multiply';
    }
    return { backgroundColor, backgroundImage, backgroundSize, backgroundBlendMode, opacity, filter };
  }

  function paint(ctx, width, height, textureId, strength, grain) {
    if (!ctx) return;
    const tex = byId[String(textureId)] || byId.paper_plain;
    const s = clamp(strength, 0, 100, 100) / 100;
    const grainOn = grain !== false;
    const w = Math.max(1, Number(width) || ctx.canvas && ctx.canvas.width || 1);
    const h = Math.max(1, Number(height) || ctx.canvas && ctx.canvas.height || 1);

    // Base fill
    ctx.save();
    ctx.fillStyle = tex.base;
    ctx.fillRect(0, 0, w, h);

    // Soft grain/noise
    if (grainOn && s > 0) {
      const alphaBase = tex.grainMode === 'soft' ? 0.03 : tex.grainMode === 'aged' ? 0.05 : tex.grainMode === 'fiber' ? 0.045 : 0.025;
      const count = Math.min(8000, Math.round((w * h) / 700));
      for (let i = 0; i < count; i++) {
        const x = (Math.sin(i * 12.9898 + w * 0.13) * 43758.5453 % 1) * w;
        const y = (Math.sin(i * 78.233 + h * 0.17) * 12345.6789 % 1) * h;
        const xx = (x < 0 ? x + w : x) % w;
        const yy = (y < 0 ? y + h : y) % h;
        const dark = (i % 3) === 0;
        ctx.fillStyle = dark ? `rgba(40,30,20,${(alphaBase * s).toFixed(4)})` : `rgba(255,255,255,${(alphaBase * 0.6 * s).toFixed(4)})`;
        ctx.fillRect(xx, yy, 1, 1);
      }
    }

    // Ruling/patterns
    const lineAlpha = 0.12 + 0.28 * s;
    ctx.strokeStyle = tex.ink || '#999';
    ctx.globalAlpha = lineAlpha;
    ctx.lineWidth = 1;

    if (tex.rule === 'lines') {
      const spacing = Math.max(18, Math.round(h / 28));
      for (let y = spacing; y < h; y += spacing) {
        ctx.beginPath();
        ctx.moveTo(0, y + 0.5);
        ctx.lineTo(w, y + 0.5);
        ctx.stroke();
      }
    } else if (tex.rule === 'grid') {
      const spacing = Math.max(18, Math.round(Math.min(w, h) / 24));
      for (let x = spacing; x < w; x += spacing) {
        ctx.beginPath();
        ctx.moveTo(x + 0.5, 0);
        ctx.lineTo(x + 0.5, h);
        ctx.stroke();
      }
      for (let y = spacing; y < h; y += spacing) {
        ctx.beginPath();
        ctx.moveTo(0, y + 0.5);
        ctx.lineTo(w, y + 0.5);
        ctx.stroke();
      }
    } else if (tex.rule === 'dots') {
      const spacing = Math.max(16, Math.round(Math.min(w, h) / 26));
      const r = Math.max(0.8, 1.2 * s);
      ctx.fillStyle = tex.ink || '#999';
      for (let y = spacing; y < h; y += spacing) {
        for (let x = spacing; x < w; x += spacing) {
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } else if (tex.id === 'paper_blueprint') {
      // stronger grid feel already drawn if rule grid; add cross accents lightly
      const spacing = Math.max(60, Math.round(Math.min(w, h) / 8));
      ctx.globalAlpha = lineAlpha * 0.5;
      for (let x = spacing; x < w; x += spacing) {
        ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, h); ctx.stroke();
      }
      for (let y = spacing; y < h; y += spacing) {
        ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(w, y + 0.5); ctx.stroke();
      }
    }

    // Vignette/wash effects per texture
    if (tex.id === 'paper_parchment' || tex.id === 'paper_kraft') {
      const g = ctx.createRadialGradient(w * 0.5, h * 0.45, Math.min(w, h) * 0.2, w * 0.5, h * 0.5, Math.max(w, h) * 0.75);
      g.addColorStop(0, 'rgba(255,255,255,0)');
      g.addColorStop(1, tex.id === 'paper_parchment' ? 'rgba(90,60,30,0.12)' : 'rgba(70,45,20,0.10)');
      ctx.globalAlpha = 1;
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    } else if (tex.id === 'paper_watercolor') {
      const g1 = ctx.createRadialGradient(w * 0.3, h * 0.25, 0, w * 0.3, h * 0.25, Math.max(w, h) * 0.5);
      g1.addColorStop(0, 'rgba(180,210,230,0.10)');
      g1.addColorStop(1, 'rgba(180,210,230,0)');
      ctx.globalAlpha = s;
      ctx.fillStyle = g1; ctx.fillRect(0, 0, w, h);
      const g2 = ctx.createRadialGradient(w * 0.75, h * 0.7, 0, w * 0.75, h * 0.7, Math.max(w, h) * 0.45);
      g2.addColorStop(0, 'rgba(220,200,230,0.08)');
      g2.addColorStop(1, 'rgba(220,200,230,0)');
      ctx.fillStyle = g2; ctx.fillRect(0, 0, w, h);
    } else if (tex.id === 'paper_vellum') {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, 'rgba(255,255,255,0.06)');
      g.addColorStop(1, 'rgba(120,110,90,0.04)');
      ctx.globalAlpha = s;
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }

    ctx.restore();
  }

  window.PaperTextures = {
    BUILTIN_TEXTURES,
    paint,
    cssFor,
    resolve
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = window.PaperTextures;
  }
})();
