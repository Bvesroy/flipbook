/* ============================================================================
   Journal Scrapbook: extensible decorative asset library + paper layers.

   Every decoration is data first and paint second. A sticker on a page stores
   only its kind, variant, geometry, colour and optional text/caption; the
   painter is a pure function of that data and the page width, so an asset
   library can grow without changing the stored journal format.

   Assets are optional and independently configurable: a page that has no
   stickers paints exactly as it did before this module existed.
   ========================================================================== */
(() => {
  'use strict';

  const TAU = Math.PI * 2;
  const CATEGORIES = Object.freeze([
    { id: 'tape', label: 'Washi & Tape' },
    { id: 'stamps', label: 'Stamps' },
    { id: 'frames', label: 'Frames & Borders' },
    { id: 'clips', label: 'Clips & Bookmarks' },
    { id: 'notes', label: 'Notes & Labels' },
    { id: 'lines', label: 'Arrows & Dividers' },
    { id: 'botanical', label: 'Botanical' },
    { id: 'stars', label: 'Stars & Geometry' },
    { id: 'handwritten', label: 'Handwritten' },
    { id: 'custom', label: 'Custom Assets' }
  ]);

  const PAPER_TONES = Object.freeze({
    plain: ['#fbf8f1', '#efe9dc'],
    ruled: ['#fcfaf5', '#f0ebdf'],
    dotted: ['#fbfaf6', '#eeeade'],
    grid: ['#f9f8f3', '#eae6da'],
    aged: ['#efe2c8', '#d9c49f'],
    cream: ['#fbf3df', '#ecdfc4'],
    kraft: ['#d6b98f', '#b9996b'],
    black: ['#25272a', '#151719'],
    parchment: ['#f2e8d0', '#ddceac'],
    vintage: ['#efe6d3', '#d8c9ae'],
    blueprint: ['#173049', '#0d2033'],
    scientific: ['#1a2129', '#10151a']
  });

  function seeded(seed) {
    let h = 2166136261 >>> 0;
    const text = String(seed == null ? 'journal' : seed);
    for (let i = 0; i < text.length; i += 1) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return function rng() {
      h += 0x6d2b79f5;
      let t = h;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function clamp(v, min, max, fallback) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function roundRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
  }

  function shade(hex, amount) {
    const raw = String(hex || '').replace('#', '');
    if (raw.length !== 6) return hex || '#8a6a3f';
    const num = parseInt(raw, 16);
    const r = Math.max(0, Math.min(255, ((num >> 16) & 255) + amount));
    const g = Math.max(0, Math.min(255, ((num >> 8) & 255) + amount));
    const b = Math.max(0, Math.min(255, (num & 255) + amount));
    return '#' + [r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('');
  }

  function paperTone(type, darkened) {
    const pair = PAPER_TONES[type] || PAPER_TONES.cream;
    return darkened ? pair[1] : pair[0];
  }

  // ----------------------------- asset registry -----------------------------

  const ASSETS = new Map();

  function define(asset) {
    if (!asset || !asset.id) return null;
    const entry = {
      id: String(asset.id),
      kind: String(asset.kind || 'sticker'),
      label: String(asset.label || asset.id),
      category: String(asset.category || 'notes'),
      defaultW: clamp(asset.defaultW, 0.02, 1, 0.16),
      defaultH: clamp(asset.defaultH, 0.01, 1, 0.1),
      color: asset.color || null,
      text: asset.text || '',
      variant: asset.variant || null,
      tags: Array.isArray(asset.tags) ? asset.tags.slice(0, 12).map(String) : [],
      paint: asset.paint
    };
    ASSETS.set(entry.id, entry);
    return entry;
  }

  function register(asset) { return define(asset); }

  function get(id) { return ASSETS.get(String(id)) || null; }

  function list(options = {}) {
    const category = options.category || null;
    return Array.from(ASSETS.values())
      .filter((asset) => !category || asset.category === category)
      .map((asset) => ({ id: asset.id, kind: asset.kind, label: asset.label, category: asset.category, defaultW: asset.defaultW, defaultH: asset.defaultH, color: asset.color, text: asset.text, variant: asset.variant, tags: asset.tags.slice(), custom: asset.category === 'custom' }));
  }

  function create(id, overrides = {}) {
    const asset = get(id);
    const kind = asset ? asset.kind : (overrides.kind || 'sticker');
    return {
      id: String(overrides.id || ('dec_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7))),
      kind,
      assetId: asset ? asset.id : (overrides.assetId || null),
      variant: overrides.variant || (asset && asset.variant) || null,
      x: clamp(overrides.x, 0, 1, 0.5),
      y: clamp(overrides.y, 0, 1, 0.5),
      w: clamp(overrides.w, 0.01, 1, asset ? asset.defaultW : 0.16),
      h: clamp(overrides.h, 0.01, 1, asset ? asset.defaultH : 0.1),
      rotation: clamp(overrides.rotation, -180, 180, 0),
      color: overrides.color || (asset && asset.color) || null,
      text: overrides.text == null ? ((asset && asset.text) || '') : String(overrides.text).slice(0, 120),
      caption: String(overrides.caption || '').slice(0, 300),
      opacity: clamp(overrides.opacity, 0.05, 1, 0.95),
      zIndex: Math.round(clamp(overrides.zIndex, 0, 1000, 30)),
      groupId: overrides.groupId || null,
      locked: Boolean(overrides.locked),
      targetPage: overrides.targetPage == null ? null : Math.round(clamp(overrides.targetPage, 1, 100000, 1)),
      href: overrides.href || null
    };
  }

  // ------------------------------ painters ----------------------------------

  function drawTape(ctx, w, h, color, variant, rng) {
    const base = color || 'rgba(214,190,140,0.72)';
    ctx.fillStyle = base;
    ctx.beginPath();
    const steps = 9;
    for (let i = 0; i <= steps; i += 1) {
      const x = -w / 2 + (w * i) / steps;
      const edge = (i === 0 || i === steps) ? h * 0.06 : 0;
      const y = -h / 2 + edge + (i === 0 ? rng() * h * 0.08 : 0);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    for (let i = steps; i >= 0; i -= 1) {
      const x = -w / 2 + (w * i) / steps;
      const y = h / 2 - (i === 0 || i === steps ? h * 0.06 : 0) - (i === steps ? rng() * h * 0.08 : 0);
      ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha *= 0.35;
    ctx.strokeStyle = shade('#8a6a3f', 10);
    ctx.lineWidth = Math.max(0.6, h * 0.03);
    if (variant === 'stripes') {
      for (let x = -w / 2 + h * 0.2; x < w / 2; x += h * 0.32) {
        ctx.beginPath();
        ctx.moveTo(x, -h / 2);
        ctx.lineTo(x + h * 0.12, h / 2);
        ctx.stroke();
      }
    } else if (variant === 'dots') {
      for (let x = -w / 2 + h * 0.18; x < w / 2; x += h * 0.3) {
        for (let y = -h / 2 + h * 0.16; y < h / 2; y += h * 0.28) {
          ctx.beginPath();
          ctx.arc(x, y, Math.max(0.6, h * 0.035), 0, TAU);
          ctx.fillStyle = 'rgba(90,70,40,0.5)';
          ctx.fill();
        }
      }
    }
    ctx.globalAlpha /= 0.35;
  }

  function drawStamp(ctx, w, h, color, text, postage) {
    const ink = color || '#7d3b34';
    ctx.strokeStyle = ink;
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    const r = Math.min(w, h) / 2;
    if (postage) {
      const bw = w * 0.9;
      const bh = h * 0.9;
      ctx.lineWidth = Math.max(0.8, r * 0.05);
      ctx.beginPath();
      const teeth = 16;
      for (let i = 0; i <= teeth; i += 1) {
        const x = -bw / 2 + (bw * i) / teeth;
        ctx.lineTo(x, -bh / 2 + (i % 2 ? r * 0.04 : -r * 0.04));
      }
      for (let i = 0; i <= teeth; i += 1) {
        const y = -bh / 2 + (bh * i) / teeth;
        ctx.lineTo(bw / 2 + (i % 2 ? r * 0.04 : -r * 0.04), y);
      }
      for (let i = teeth; i >= 0; i -= 1) {
        const x = -bw / 2 + (bw * i) / teeth;
        ctx.lineTo(x, bh / 2 + (i % 2 ? r * 0.04 : -r * 0.04));
      }
      for (let i = teeth; i >= 0; i -= 1) {
        const y = -bh / 2 + (bh * i) / teeth;
        ctx.lineTo(-bw / 2 + (i % 2 ? r * 0.04 : -r * 0.04), y);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, -h * 0.08, Math.min(w, h) * 0.2, 0, TAU);
      ctx.stroke();
    } else {
      ctx.lineWidth = Math.max(1, r * 0.07);
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.92, 0, TAU);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.78, 0, TAU);
      ctx.stroke();
    }
    ctx.fillStyle = ink;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 ' + Math.max(4, Math.min(w, h) * 0.16).toFixed(1) + 'px Georgia, serif';
    ctx.fillText(String(text || 'ARCHIVE').toUpperCase().slice(0, 12), 0, postage ? h * 0.22 : 0);
  }

  function drawPolaroid(ctx, w, h, color) {
    ctx.fillStyle = color || '#f7f3e9';
    ctx.shadowColor = 'rgba(0,0,0,0.18)';
    ctx.shadowBlur = Math.max(2, h * 0.06);
    ctx.shadowOffsetY = Math.max(1, h * 0.03);
    roundRect(ctx, -w / 2, -h / 2, w, h, Math.min(w, h) * 0.02);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.fillStyle = 'rgba(43,47,52,0.9)';
    ctx.fillRect(-w * 0.42, -h * 0.4, w * 0.84, h * 0.62);
    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    ctx.beginPath();
    ctx.arc(-w * 0.18, -h * 0.18, w * 0.1, 0, TAU);
    ctx.fill();
  }

  function drawPhotoBorder(ctx, w, h, color) {
    ctx.strokeStyle = color || '#3b3a36';
    ctx.lineWidth = Math.max(1, w * 0.018);
    roundRect(ctx, -w / 2, -h / 2, w, h, 1);
    ctx.stroke();
    ctx.fillStyle = ctx.strokeStyle;
    const c = Math.min(w, h) * 0.12;
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      ctx.beginPath();
      ctx.moveTo(sx * w / 2, sy * h / 2 - sy * c);
      ctx.lineTo(sx * w / 2, sy * h / 2);
      ctx.lineTo(sx * w / 2 - sx * c, sy * h / 2);
      ctx.lineWidth = Math.max(1.4, w * 0.02);
      ctx.stroke();
    }
  }

  function drawPaperclip(ctx, w, h, color) {
    ctx.strokeStyle = color || '#8d939b';
    ctx.lineWidth = Math.max(1.2, w * 0.08);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-w * 0.18, h * 0.42);
    ctx.lineTo(-w * 0.18, -h * 0.32);
    ctx.bezierCurveTo(-w * 0.18, -h * 0.62, w * 0.24, -h * 0.62, w * 0.24, -h * 0.32);
    ctx.lineTo(w * 0.24, h * 0.16);
    ctx.bezierCurveTo(w * 0.24, h * 0.38, -w * 0.02, h * 0.38, -w * 0.02, h * 0.16);
    ctx.lineTo(-w * 0.02, -h * 0.2);
    ctx.stroke();
  }

  function drawBookmark(ctx, w, h, color) {
    ctx.fillStyle = color || '#8c3f36';
    ctx.beginPath();
    ctx.moveTo(-w / 2, -h / 2);
    ctx.lineTo(w / 2, -h / 2);
    ctx.lineTo(w / 2, h / 2);
    ctx.lineTo(0, h * 0.28);
    ctx.lineTo(-w / 2, h / 2);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha *= 0.35;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(-w / 2, -h * 0.36, w, Math.max(1, h * 0.06));
    ctx.globalAlpha /= 0.35;
  }

  function drawLabel(ctx, w, h, color, text) {
    ctx.fillStyle = color || '#e7d8b8';
    roundRect(ctx, -w / 2, -h / 2, w, h, Math.min(h * 0.22, 8));
    ctx.fill();
    ctx.strokeStyle = 'rgba(80,66,44,0.45)';
    ctx.lineWidth = Math.max(0.7, h * 0.02);
    ctx.stroke();
    ctx.fillStyle = '#4a4034';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '600 ' + Math.max(5, h * 0.26).toFixed(1) + 'px -apple-system, Helvetica, sans-serif';
    ctx.fillText(String(text || 'LABEL').slice(0, 18), 0, 0);
  }

  function drawArrow(ctx, w, h, color, variant) {
    ctx.strokeStyle = color || '#5d5145';
    ctx.fillStyle = ctx.strokeStyle;
    ctx.lineWidth = Math.max(1.2, h * 0.12);
    ctx.lineCap = 'round';
    ctx.beginPath();
    if (variant === 'curved') {
      ctx.moveTo(-w / 2, h * 0.2);
      ctx.bezierCurveTo(-w * 0.1, -h * 0.5, w * 0.2, h * 0.5, w * 0.46, -h * 0.05);
    } else {
      ctx.moveTo(-w / 2, 0);
      ctx.quadraticCurveTo(0, -h * 0.12, w * 0.46, -h * 0.02);
    }
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(w * 0.46, -h * 0.02);
    ctx.lineTo(w * 0.3, -h * 0.2);
    ctx.lineTo(w * 0.32, h * 0.12);
    ctx.closePath();
    ctx.fill();
  }

  function drawBotanical(ctx, w, h, color) {
    ctx.strokeStyle = color || '#5d6b4a';
    ctx.fillStyle = ctx.strokeStyle;
    ctx.lineWidth = Math.max(1, h * 0.035);
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.quadraticCurveTo(-w * 0.06, 0, 0, -h / 2);
    ctx.stroke();
    for (let i = 0; i < 5; i += 1) {
      const y = -h * 0.32 + i * h * 0.16;
      const side = i % 2 === 0 ? -1 : 1;
      ctx.beginPath();
      ctx.ellipse(side * w * 0.14, y, w * 0.13, h * 0.055, side * 0.5, 0, TAU);
      ctx.globalAlpha *= 0.82;
      ctx.fill();
      ctx.globalAlpha /= 0.82;
    }
  }

  function drawStar(ctx, w, h, color, variant) {
    ctx.fillStyle = color || '#c9a24e';
    ctx.strokeStyle = ctx.fillStyle;
    const points = variant === 'sparkle' ? 4 : 5;
    const outer = Math.min(w, h) * 0.5;
    const inner = outer * (variant === 'sparkle' ? 0.24 : 0.42);
    ctx.beginPath();
    for (let i = 0; i < points * 2; i += 1) {
      const angle = -Math.PI / 2 + (i * Math.PI) / points;
      const r = i % 2 === 0 ? outer : inner;
      const x = Math.cos(angle) * r;
      const y = Math.sin(angle) * r;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fill();
  }

  function drawGeometric(ctx, w, h, color, variant) {
    ctx.strokeStyle = color || '#6c7783';
    ctx.fillStyle = ctx.strokeStyle;
    ctx.lineWidth = Math.max(0.9, h * 0.03);
    if (variant === 'triangles') {
      for (let i = 0; i < 3; i += 1) {
        const s = Math.min(w, h) * (0.42 - i * 0.1);
        ctx.beginPath();
        ctx.moveTo(-s, s);
        ctx.lineTo(0, -s);
        ctx.lineTo(s, s);
        ctx.closePath();
        ctx.stroke();
      }
    } else if (variant === 'dots') {
      for (let x = -2; x <= 2; x += 1) {
        for (let y = -2; y <= 2; y += 1) {
          ctx.beginPath();
          ctx.arc(x * w * 0.12, y * h * 0.12, Math.max(0.8, w * 0.018), 0, TAU);
          ctx.fill();
        }
      }
    } else {
      ctx.beginPath();
      ctx.arc(0, 0, Math.min(w, h) * 0.34, 0, TAU);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-w * 0.36, 0);
      ctx.lineTo(w * 0.36, 0);
      ctx.moveTo(0, -h * 0.36);
      ctx.lineTo(0, h * 0.36);
      ctx.stroke();
    }
  }

  function drawHandwritten(ctx, w, h, color, text) {
    ctx.strokeStyle = color || '#4d5a6b';
    ctx.fillStyle = ctx.strokeStyle;
    ctx.lineWidth = Math.max(1.2, h * 0.05);
    ctx.lineCap = 'round';
    const rng = seeded(text || 'note');
    ctx.beginPath();
    ctx.moveTo(-w / 2, h * 0.1);
    for (let x = -w / 2; x <= w / 2; x += w / 12) {
      ctx.quadraticCurveTo(x + w / 24, (rng() - 0.5) * h * 0.22, x + w / 12, (rng() - 0.5) * h * 0.12);
    }
    ctx.stroke();
    if (text) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '600 ' + Math.max(6, h * 0.34).toFixed(1) + 'px Caveat, Segoe Script, cursive';
      ctx.fillText(String(text).slice(0, 18), 0, -h * 0.08);
    }
  }

  function drawIllustration(ctx, w, h, color, variant) {
    ctx.strokeStyle = color || '#7a6650';
    ctx.fillStyle = ctx.strokeStyle;
    ctx.lineWidth = Math.max(0.9, h * 0.035);
    if (variant === 'sun') {
      ctx.beginPath();
      ctx.arc(0, 0, Math.min(w, h) * 0.24, 0, TAU);
      ctx.stroke();
      for (let i = 0; i < 8; i += 1) {
        const a = (i * TAU) / 8;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * w * 0.2, Math.sin(a) * h * 0.2);
        ctx.lineTo(Math.cos(a) * w * 0.38, Math.sin(a) * h * 0.38);
        ctx.stroke();
      }
    } else {
      ctx.beginPath();
      ctx.moveTo(-w * 0.34, h * 0.28);
      ctx.quadraticCurveTo(-w * 0.1, -h * 0.42, 0, -h * 0.1);
      ctx.quadraticCurveTo(w * 0.18, h * 0.2, w * 0.34, h * 0.28);
      ctx.stroke();
    }
  }

  function drawGenericSticker(ctx, w, h, color, text) {
    ctx.fillStyle = color || 'rgba(232,196,120,0.88)';
    ctx.beginPath();
    ctx.ellipse(0, 0, w / 2, h / 2, 0, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = 'rgba(90,70,40,0.25)';
    ctx.lineWidth = Math.max(0.7, h * 0.02);
    ctx.stroke();
    if (text) {
      ctx.fillStyle = '#3d352a';
      ctx.font = '700 ' + Math.max(5, h * 0.26).toFixed(1) + 'px -apple-system, Helvetica, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(text).slice(0, 12), 0, 0);
    }
  }

  // ------------------------------ library -----------------------------------

  const builtins = [
    { id: 'tape-linen', kind: 'washitape', category: 'tape', label: 'Linen Tape', color: 'rgba(214,190,140,0.78)', defaultW: 0.26, defaultH: 0.055, variant: 'linen' },
    { id: 'tape-stripes', kind: 'washitape', category: 'tape', label: 'Striped Tape', color: 'rgba(184,199,183,0.8)', defaultW: 0.26, defaultH: 0.055, variant: 'stripes' },
    { id: 'tape-dots', kind: 'washitape', category: 'tape', label: 'Dotted Tape', color: 'rgba(214,178,184,0.78)', defaultW: 0.26, defaultH: 0.055, variant: 'dots' },
    { id: 'stamp-vintage', kind: 'stamp', category: 'stamps', label: 'Vintage Stamp', color: '#8a3f36', defaultW: 0.1, defaultH: 0.11, text: 'ARCHIVE' },
    { id: 'stamp-postage', kind: 'postage', category: 'stamps', label: 'Postage Stamp', color: '#4f6b7d', defaultW: 0.11, defaultH: 0.12, text: 'POST' },
    { id: 'frame-polaroid', kind: 'polaroid', category: 'frames', label: 'Polaroid Frame', color: '#f7f3e9', defaultW: 0.3, defaultH: 0.34 },
    { id: 'frame-photo', kind: 'photoborder', category: 'frames', label: 'Photo Border', color: '#3b3a36', defaultW: 0.32, defaultH: 0.28 },
    { id: 'clip-steel', kind: 'paperclip', category: 'clips', label: 'Paper Clip', color: '#8d939b', defaultW: 0.05, defaultH: 0.09 },
    { id: 'bookmark-ribbon', kind: 'bookmark', category: 'clips', label: 'Bookmark', color: '#8c3f36', defaultW: 0.06, defaultH: 0.16 },
    { id: 'label-kraft', kind: 'label', category: 'notes', label: 'Kraft Label', color: '#e7d8b8', defaultW: 0.18, defaultH: 0.06, text: 'LABEL' },
    { id: 'note-sticky', kind: 'sticker', category: 'notes', label: 'Sticker Note', color: '#efdca8', defaultW: 0.13, defaultH: 0.09, text: 'NOTE' },
    { id: 'arrow-hand', kind: 'arrow', category: 'lines', label: 'Hand Arrow', color: '#5d5145', defaultW: 0.22, defaultH: 0.07 },
    { id: 'arrow-curved', kind: 'arrow', category: 'lines', label: 'Curved Arrow', color: '#6a5c4c', defaultW: 0.22, defaultH: 0.09, variant: 'curved' },
    { id: 'botanical-sprig', kind: 'botanical', category: 'botanical', label: 'Botanical Sprig', color: '#5d6b4a', defaultW: 0.12, defaultH: 0.2 },
    { id: 'star-gold', kind: 'star', category: 'stars', label: 'Gold Star', color: '#c9a24e', defaultW: 0.07, defaultH: 0.07 },
    { id: 'star-sparkle', kind: 'star', category: 'stars', label: 'Sparkle', color: '#9fb2c4', defaultW: 0.06, defaultH: 0.06, variant: 'sparkle' },
    { id: 'geo-dots', kind: 'geometric', category: 'stars', label: 'Dot Grid', color: '#6c7783', defaultW: 0.1, defaultH: 0.1, variant: 'dots' },
    { id: 'geo-triangles', kind: 'geometric', category: 'stars', label: 'Triangles', color: '#6c7783', defaultW: 0.1, defaultH: 0.1, variant: 'triangles' },
    { id: 'hand-underline', kind: 'handwritten', category: 'handwritten', label: 'Hand Underline', color: '#4d5a6b', defaultW: 0.2, defaultH: 0.06, text: 'note' },
    { id: 'illustration-sun', kind: 'illustration', category: 'botanical', label: 'Sun Sketch', color: '#8a6a3f', defaultW: 0.09, defaultH: 0.09, variant: 'sun' }
  ];

  for (const asset of builtins) define(asset);

  // --------------------------- paint dispatch -------------------------------

  function paint(ctx, sticker, options = {}) {
    if (!ctx || !sticker) return;
    const width = Math.max(1, options.width || 420);
    const height = Math.max(1, options.height || 595);
    const w = Math.max(4, (sticker.w != null ? sticker.w : (sticker.size || 0.14) * 1.4) * width);
    const h = Math.max(4, (sticker.h != null ? sticker.h : (sticker.size || 0.14) * 0.9) * width);
    const rng = seeded(sticker.id || sticker.assetId || sticker.kind);
    ctx.save();
    ctx.translate(clamp(sticker.x, 0, 1, 0.5) * width, clamp(sticker.y, 0, 1, 0.5) * height);
    ctx.rotate(((sticker.rotation || 0) * Math.PI) / 180);
    ctx.globalAlpha = clamp(sticker.opacity, 0.05, 1, 0.95);
    const color = sticker.color || null;
    const variant = sticker.variant || null;
    const text = sticker.text || sticker.caption || '';
    switch (sticker.kind) {
      case 'washitape': drawTape(ctx, w, h, color, variant, rng); break;
      case 'stamp': drawStamp(ctx, w, h, color, text, false); break;
      case 'postage': drawStamp(ctx, w, h, color, text, true); break;
      case 'polaroid': drawPolaroid(ctx, w, h, color); break;
      case 'photoborder': drawPhotoBorder(ctx, w, h, color); break;
      case 'paperclip': drawPaperclip(ctx, w, h, color); break;
      case 'bookmark': drawBookmark(ctx, w, h, color); break;
      case 'label': drawLabel(ctx, w, h, color, text); break;
      case 'arrow': drawArrow(ctx, w, h, color, variant); break;
      case 'botanical': drawBotanical(ctx, w, h, color); break;
      case 'star': drawStar(ctx, w, h, color, variant); break;
      case 'geometric': drawGeometric(ctx, w, h, color, variant); break;
      case 'illustration': drawIllustration(ctx, w, h, color, variant); break;
      case 'handwritten': drawHandwritten(ctx, w, h, color, text); break;
      case 'custom': drawCustom(ctx, w, h, color, sticker); break;
      default: drawGenericSticker(ctx, w, h, color, text);
    }
    ctx.restore();
  }

  function drawCustom(ctx, w, h, color, sticker) {
    ctx.strokeStyle = color || '#7c8794';
    ctx.lineWidth = Math.max(0.9, w * 0.01);
    ctx.setLineDash([Math.max(2, w * 0.04), Math.max(2, w * 0.03)]);
    roundRect(ctx, -w / 2, -h / 2, w, h, Math.min(w, h) * 0.08);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(0,0,0,0.04)';
    ctx.fill();
    ctx.fillStyle = color || '#7c8794';
    ctx.font = '600 ' + Math.max(5, h * 0.16).toFixed(1) + 'px -apple-system, Helvetica, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(sticker.caption || sticker.text || 'CUSTOM').slice(0, 20), 0, 0);
  }

  // --------------------------- paper layers ---------------------------------

  /** Deterministic torn edge path: the same layer tears the same way twice. */
  function tornPath(ctx, x, y, w, h, seed) {
    const rng = seeded(seed);
    const steps = 14;
    ctx.beginPath();
    ctx.moveTo(x, y);
    // top edge
    for (let i = 1; i <= steps; i += 1) {
      const px = x + (w * i) / steps;
      ctx.lineTo(px, y + (rng() - 0.5) * h * 0.035);
    }
    // right edge
    for (let i = 1; i <= steps; i += 1) {
      const py = y + (h * i) / steps;
      ctx.lineTo(x + w + (rng() - 0.5) * w * 0.03, py);
    }
    // bottom edge
    for (let i = steps; i >= 0; i -= 1) {
      const px = x + (w * i) / steps;
      ctx.lineTo(px, y + h + (rng() - 0.5) * h * 0.035);
    }
    // left edge
    for (let i = steps; i >= 0; i -= 1) {
      const py = y + (h * i) / steps;
      ctx.lineTo(x + (rng() - 0.5) * w * 0.03, py);
    }
    ctx.closePath();
  }

  /** Paint one independent paper sheet beneath the page content. */
  function paintPaperLayer(ctx, layer, options = {}) {
    if (!ctx || !layer) return;
    const width = Math.max(1, options.width || 420);
    const height = Math.max(1, options.height || 595);
    const x = clamp(layer.x, 0, 1, 0.04) * width;
    const y = clamp(layer.y, 0, 1, 0.04) * height;
    const w = clamp(layer.w, 0.05, 1, 0.92) * width;
    const h = clamp(layer.h, 0.05, 1, 0.9) * height;
    const cx = x + w / 2;
    const cy = y + h / 2;
    const tone = paperTone(layer.paper, options.darkened);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(((layer.rotation || 0) * Math.PI) / 180);
    ctx.globalAlpha = clamp(layer.opacity, 0.05, 1, 1);
    ctx.translate(-w / 2, -h / 2);
    if (layer.shadow !== false) {
      ctx.save();
      ctx.shadowColor = 'rgba(28,22,14,0.28)';
      ctx.shadowBlur = Math.max(4, w * 0.02);
      ctx.shadowOffsetY = Math.max(2, h * 0.012);
      ctx.fillStyle = 'rgba(0,0,0,0.001)';
      if (layer.torn) tornPath(ctx, 0, 0, w, h, layer.tornSeed || layer.id); else roundRect(ctx, 0, 0, w, h, 1);
      ctx.fill();
      ctx.restore();
    }
    if (layer.torn) tornPath(ctx, 0, 0, w, h, layer.tornSeed || layer.id); else ctx.beginPath(), ctx.rect(0, 0, w, h);
    ctx.fillStyle = tone;
    ctx.fill();
    ctx.strokeStyle = 'rgba(80,66,44,0.22)';
    ctx.lineWidth = Math.max(0.6, w * 0.0015);
    ctx.stroke();
    ctx.restore();
  }

  function drawPaperLayers(ctx, page, width, height, options = {}) {
    const layers = page && Array.isArray(page.layers) ? page.layers : [];
    const ordered = layers.slice().sort((a, b) => (a.zIndex || 0) - (b.zIndex || 0));
    for (const layer of ordered) paintPaperLayer(ctx, layer, { width, height, darkened: options.darkened });
  }

  /** Bounds used by the canvas overlay for a sticker (x/y are its centre). */
  function stickerBounds(sticker, width, height) {
    const w = clamp(sticker && (sticker.w != null ? sticker.w : (sticker.size || 0.14) * 1.4), 0.01, 1, 0.16);
    const h = clamp(sticker && (sticker.h != null ? sticker.h : (sticker.size || 0.14) * 0.9), 0.01, 1, 0.1);
    const cx = clamp(sticker && sticker.x, 0, 1, 0.5);
    const cy = clamp(sticker && sticker.y, 0, 1, 0.5);
    return { x: cx - w / 2, y: cy - h / 2, w, h, rotation: clamp(sticker && sticker.rotation, -180, 180, 0), zIndex: sticker && sticker.zIndex != null ? sticker.zIndex : 30 };
  }

  const api = {
    CATEGORIES,
    ASSETS: list,
    list,
    get,
    define,
    register,
    create,
    paint,
    paintPaperLayer,
    drawPaperLayers,
    stickerBounds,
    paperTone,
    tornPath
  };

  if (typeof window !== 'undefined') window.JournalScrapbook = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();