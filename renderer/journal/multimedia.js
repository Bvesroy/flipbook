/* ============================================================================
   Journal multimedia, links, offline math & scientific diagrams.

   Offline-first embed engine for journal pages:
     * Drag-and-drop & file picker insertion (`handleDrop`, `insertFile`,
       `insertFromUrl`) backed by `window.flipbook.journal.assets.save(...)`.
     * Hyperlinks & internal page/journal links (`insertLink`).
     * Offline LaTeX-to-HTML math renderer (`renderMathToHtml`,
       `renderMathElement`, `insertMath`) with zero CDN dependencies.
     * Offline SVG scientific diagram renderer (`renderDiagramToSvg`,
       `renderDiagramElement`, `insertDiagram`) supporting flowcharts,
       coordinate/function plots, and circuit/molecular/labeled schematics.
     * Interactive DOM overlay frame (`renderEmbedFrame`) in normalized 0..1
       page coordinates with layering, rotation, zoom lightbox, and inline
       spec/LaTeX editing.
   ========================================================================== */
(() => {
  'use strict';

  const EMBED_KINDS = Object.freeze([
    'image', 'gif', 'video', 'audio', 'pdf', 'document', 'math', 'diagram', 'link'
  ]);

  const DEFAULT_DIMS = Object.freeze({
    image: { w: 0.42, h: 0.32 },
    gif: { w: 0.40, h: 0.30 },
    video: { w: 0.48, h: 0.34 },
    audio: { w: 0.44, h: 0.13 },
    pdf: { w: 0.44, h: 0.26 },
    document: { w: 0.40, h: 0.14 },
    link: { w: 0.38, h: 0.11 },
    math: { w: 0.46, h: 0.15 },
    diagram: { w: 0.56, h: 0.40 }
  });

  const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'svg', 'bmp', 'avif', 'ico']);
  const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'm4v', 'ogv']);
  const AUDIO_EXTS = new Set(['mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac', 'opus']);

  // ------------------------------- utilities --------------------------------

  function uid(prefix = 'emb') {
    const t = Date.now().toString(36);
    const r = Math.random().toString(36).slice(2, 7);
    return `${prefix}_${t}_${r}`;
  }

  function clamp(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function clamp01(value, fallback = 0) {
    return clamp(value, 0, 1, fallback);
  }

  function escapeHtml(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function extOf(nameOrUrl) {
    const clean = String(nameOrUrl || '').split('?')[0].split('#')[0];
    const dot = clean.lastIndexOf('.');
    return dot >= 0 ? clean.slice(dot + 1).toLowerCase() : '';
  }

  function inferMediaKind(nameOrMime, url = '') {
    let mime = String(nameOrMime || '').toLowerCase();
    const urlStr = String(url || '');
    if (!mime && urlStr.startsWith('data:')) {
      const m = /^data:([^;,]+)/i.exec(urlStr);
      if (m) mime = m[1].toLowerCase();
    }
    const ext = extOf(nameOrMime) || extOf(urlStr);
    if (mime === 'image/gif' || ext === 'gif') return 'gif';
    if (mime.startsWith('image/') || IMAGE_EXTS.has(ext)) return 'image';
    if (mime.startsWith('video/') || VIDEO_EXTS.has(ext)) return 'video';
    if (mime.startsWith('audio/') || AUDIO_EXTS.has(ext)) return 'audio';
    if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
    return 'document';
  }

  function isPageObject(val) {
    if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
    if (typeof Blob !== 'undefined' && val instanceof Blob) return false;
    return Array.isArray(val.embeds) || Array.isArray(val.text) || typeof val.pageNumber === 'number';
  }

  function attachToPage(page, embed) {
    if (!page || typeof page !== 'object') return embed;
    if (!Array.isArray(page.embeds)) page.embeds = [];
    page.embeds.push(embed);
    return embed;
  }

  function normalizeEmbed(raw = {}) {
    const kind = EMBED_KINDS.includes(raw.kind) ? raw.kind : 'document';
    const def = DEFAULT_DIMS[kind] || DEFAULT_DIMS.document;
    const w = clamp(raw.w, 0.05, 1, def.w);
    const h = clamp(raw.h, 0.04, 1, def.h);
    const x = clamp(raw.x, 0, Math.max(0, 1 - 0.05), 0.1);
    const y = clamp(raw.y, 0, Math.max(0, 1 - 0.04), 0.1);
    return {
      id: raw.id ? String(raw.id) : uid('emb'),
      kind,
      assetId: raw.assetId ? String(raw.assetId) : '',
      src: raw.src ? String(raw.src) : '',
      title: raw.title != null ? String(raw.title).slice(0, 300) : '',
      caption: raw.caption != null ? String(raw.caption).slice(0, 1000) : '',
      latex: raw.latex != null ? String(raw.latex).slice(0, 10000) : '',
      diagramSpec: raw.diagramSpec && typeof raw.diagramSpec === 'object' ? raw.diagramSpec : null,
      url: raw.url != null ? String(raw.url).slice(0, 2000) : '',
      targetPage: raw.targetPage != null && Number.isFinite(Number(raw.targetPage))
        ? Math.max(1, Math.round(Number(raw.targetPage)))
        : null,
      x,
      y,
      w,
      h,
      rotation: clamp(raw.rotation, -180, 180, 0),
      zIndex: clamp(raw.zIndex, 0, 1000, 10),
      opacity: clamp01(raw.opacity == null ? 1 : raw.opacity, 1)
    };
  }

  // ------------------------------- CSS injection ----------------------------

  const STYLES = `
.jm-embed-frame {
  position: absolute;
  box-sizing: border-box;
  border-radius: 8px;
  transition: box-shadow 140ms ease, outline-color 140ms ease;
  font-family: -apple-system, "SF Pro Text", "Segoe UI", system-ui, sans-serif;
  user-select: none;
}
.jm-embed-frame--editable { cursor: grab; }
.jm-embed-frame--editable:hover { outline: 1.5px dashed rgba(90, 120, 200, 0.55); }
.jm-embed-frame--selected { outline: 2px solid #4a78e8; box-shadow: 0 4px 18px rgba(20, 40, 90, 0.16); }
.jm-embed-body {
  width: 100%;
  height: 100%;
  overflow: hidden;
  border-radius: 7px;
  display: flex;
  flex-direction: column;
  position: relative;
}
.jm-embed-toolbar {
  position: absolute;
  top: -28px;
  right: 0;
  display: none;
  gap: 4px;
  background: rgba(24, 26, 32, 0.92);
  color: #f4f4f6;
  padding: 3px 6px;
  border-radius: 6px;
  font-size: 11px;
  z-index: 20;
  box-shadow: 0 2px 8px rgba(0,0,0,0.25);
}
.jm-embed-frame--selected .jm-embed-toolbar,
.jm-embed-frame--editable:hover .jm-embed-toolbar {
  display: flex;
  align-items: center;
}
.jm-tool-btn {
  background: transparent;
  border: 0;
  color: inherit;
  cursor: pointer;
  padding: 2px 5px;
  border-radius: 4px;
  font-size: 11px;
  line-height: 1.2;
}
.jm-tool-btn:hover { background: rgba(255,255,255,0.16); }
.jm-tool-btn--danger:hover { background: rgba(220, 68, 68, 0.75); }
.jm-resize-handle {
  position: absolute;
  width: 10px;
  height: 10px;
  background: #ffffff;
  border: 2px solid #4a78e8;
  border-radius: 2px;
  z-index: 25;
  display: none;
  box-sizing: border-box;
}
.jm-embed-frame--selected .jm-resize-handle,
.jm-embed-frame--editable:hover .jm-resize-handle {
  display: block;
}
.jm-resize-handle--nw { top: -5px; left: -5px; cursor: nwse-resize; }
.jm-resize-handle--ne { top: -5px; right: -5px; cursor: nesw-resize; }
.jm-resize-handle--sw { bottom: -5px; left: -5px; cursor: nesw-resize; }
.jm-resize-handle--se { bottom: -5px; right: -5px; cursor: nwse-resize; }
.jm-rotate-handle {
  position: absolute;
  top: -26px;
  left: 50%;
  transform: translateX(-50%);
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #ffffff;
  border: 1.5px solid #4a78e8;
  color: #4a78e8;
  font-size: 11px;
  line-height: 15px;
  text-align: center;
  cursor: grab;
  z-index: 25;
  display: none;
  box-shadow: 0 1px 4px rgba(0,0,0,0.18);
  user-select: none;
}
.jm-embed-frame--selected .jm-rotate-handle,
.jm-embed-frame--editable:hover .jm-rotate-handle {
  display: block;
}
.jm-editor-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.jm-preset-btn {
  border: 1px solid #d0d7e4;
  background: #f4f7fc;
  color: #2b4478;
  border-radius: 4px;
  padding: 2px 6px;
  font-size: 10px;
  cursor: pointer;
}
.jm-preset-btn:hover { background: #e6eefc; }
.jm-media-img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
  border-radius: 6px;
  cursor: zoom-in;
}
.jm-media-video {
  width: 100%;
  height: 100%;
  background: #0d0f14;
  border-radius: 6px;
  object-fit: contain;
}
.jm-caption {
  font-size: 11px;
  line-height: 1.3;
  color: rgba(40, 40, 46, 0.78);
  padding: 4px 6px 2px;
  text-align: center;
  flex-shrink: 0;
}
.jm-card {
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  border: 1px solid rgba(120, 125, 140, 0.28);
  background: rgba(250, 250, 252, 0.94);
  color: #1f232b;
  border-radius: 8px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 8px;
  box-shadow: 0 1px 4px rgba(0,0,0,0.06);
}
.jm-card-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.jm-badge {
  flex-shrink: 0;
  padding: 4px 8px;
  border-radius: 5px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  background: #e6ebf5;
  color: #2b4478;
}
.jm-badge--pdf { background: #fbe8e8; color: #9c2b2b; }
.jm-badge--audio { background: #e8f4ee; color: #1f6b47; }
.jm-badge--link { background: #e8f0fe; color: #1a56db; }
.jm-card-meta { min-width: 0; flex: 1; }
.jm-card-title {
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.jm-card-sub {
  font-size: 11px;
  color: #5b6270;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.jm-action-btn {
  align-self: flex-start;
  border: 1px solid rgba(74, 120, 232, 0.38);
  background: #eef3fe;
  color: #1f4ab8;
  border-radius: 6px;
  padding: 4px 10px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.jm-action-btn:hover { background: #dfe9fd; }
.jm-pdf-preview {
  flex: 1;
  min-height: 60px;
  border: 1px solid rgba(0,0,0,0.08);
  border-radius: 5px;
  background: #f4f5f7;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}
.jm-pdf-preview iframe {
  width: 100%;
  height: 100%;
  border: 0;
  pointer-events: none;
}
.jm-audio-player { width: 100%; height: 32px; }
.jm-link-card {
  cursor: pointer;
  flex-direction: row;
  align-items: center;
}
.jm-link-card:hover { background: rgba(238, 244, 255, 0.98); border-color: rgba(74, 120, 232, 0.5); }

/* Offline Math */
.jm-math {
  font-family: "Latin Modern Math", "STIX Two Math", "Cambria Math", "Times New Roman", Georgia, serif;
  color: inherit;
  line-height: 1.35;
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.12em;
}
.jm-math--display {
  display: flex;
  justify-content: center;
  width: 100%;
  padding: 6px 8px;
  box-sizing: border-box;
  font-size: 1.15em;
}
.jm-math-box {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 6px 10px;
  box-sizing: border-box;
  background: rgba(255, 255, 255, 0.72);
  border: 1px solid rgba(120, 130, 150, 0.18);
  border-radius: 7px;
  overflow: auto;
}
.jm-frac {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  vertical-align: middle;
  margin: 0 0.16em;
  font-size: 0.9em;
}
.jm-frac-num {
  border-bottom: 1.25px solid currentColor;
  padding: 0 0.25em 0.08em;
  text-align: center;
}
.jm-frac-den {
  padding: 0.08em 0.25em 0;
  text-align: center;
}
.jm-sqrt {
  display: inline-flex;
  align-items: stretch;
  vertical-align: middle;
  margin: 0 0.1em;
}
.jm-sqrt-idx {
  font-size: 0.65em;
  align-self: flex-start;
  margin-right: -0.15em;
}
.jm-sqrt-rad {
  font-size: 1.18em;
  line-height: 1;
  padding-right: 0.05em;
}
.jm-sqrt-body {
  border-top: 1.25px solid currentColor;
  padding: 0.08em 0.2em 0;
}
.jm-supsub {
  display: inline-flex;
  flex-direction: column;
  vertical-align: middle;
  font-size: 0.72em;
  line-height: 1.05;
  margin-left: 0.04em;
}
.jm-limits {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  vertical-align: middle;
  margin: 0 0.14em;
}
.jm-limits-top, .jm-limits-bot { font-size: 0.68em; line-height: 1.05; }
.jm-limits-op { font-size: 1.28em; line-height: 1; }
.jm-op { font-style: normal; margin: 0 0.12em; }
.jm-var { font-style: italic; }
.jm-text { font-style: normal; font-family: -apple-system, "Segoe UI", sans-serif; font-size: 0.92em; }
.jm-accent { display: inline-flex; flex-direction: column; align-items: center; vertical-align: bottom; line-height: 1; }
.jm-accent-mark { font-size: 0.7em; margin-bottom: -0.22em; }
.jm-overline { border-top: 1.2px solid currentColor; padding-top: 0.05em; }
.jm-underline { border-bottom: 1.2px solid currentColor; padding-bottom: 0.05em; }
.jm-matrix-wrap {
  display: inline-flex;
  align-items: center;
  vertical-align: middle;
  margin: 0 0.14em;
}
.jm-delim { font-size: 1.35em; font-weight: 300; line-height: 1; padding: 0 0.06em; }
.jm-matrix {
  border-collapse: collapse;
  display: inline-table;
  vertical-align: middle;
}
.jm-matrix td {
  padding: 0.14em 0.36em;
  text-align: center;
}
.jm-cases td { text-align: left; }

/* Diagram & Inline Editor */
.jm-diagram-box {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: rgba(255, 255, 255, 0.92);
  border: 1px solid rgba(120, 130, 150, 0.22);
  border-radius: 8px;
  overflow: hidden;
}
.jm-diagram-svg-wrap {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4px;
}
.jm-diagram-svg-wrap svg {
  width: 100%;
  height: 100%;
  max-width: 100%;
  max-height: 100%;
  display: block;
}
.jm-editor-panel {
  position: absolute;
  inset: 0;
  background: rgba(252, 253, 255, 0.98);
  z-index: 30;
  display: flex;
  flex-direction: column;
  padding: 8px;
  gap: 6px;
  border-radius: 8px;
  box-sizing: border-box;
}
.jm-editor-textarea {
  flex: 1;
  width: 100%;
  box-sizing: border-box;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 1.4;
  border: 1px solid #cbd2e0;
  border-radius: 5px;
  padding: 6px;
  resize: none;
}
.jm-editor-preview {
  max-height: 42%;
  overflow: auto;
  border: 1px dashed #d3dae6;
  border-radius: 5px;
  padding: 4px;
  background: #fff;
}
.jm-editor-actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}
.jm-lightbox {
  position: fixed;
  inset: 0;
  background: rgba(10, 12, 18, 0.86);
  z-index: 99999;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}
.jm-lightbox img {
  max-width: 92vw;
  max-height: 90vh;
  object-fit: contain;
  border-radius: 6px;
  box-shadow: 0 12px 48px rgba(0,0,0,0.5);
}
`;

  function ensureStyles() {
    if (typeof document === 'undefined' || !document.head) return;
    if (document.getElementById('jm-multimedia-styles')) return;
    const style = document.createElement('style');
    style.id = 'jm-multimedia-styles';
    style.textContent = STYLES;
    document.head.appendChild(style);
  }

  // ---------------------- 1. Offline-First Assets & Drop --------------------

  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      if (!file) return reject(new Error('No file provided'));
      if (typeof FileReader !== 'undefined') {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result || '');
          const comma = result.indexOf(',');
          resolve(comma >= 0 ? result.slice(comma + 1) : result);
        };
        reader.onerror = () => reject(reader.error || new Error('Failed to read file'));
        reader.readAsDataURL(file);
        return;
      }
      if (typeof file.arrayBuffer === 'function' && typeof Buffer !== 'undefined') {
        file.arrayBuffer().then((buf) => resolve(Buffer.from(buf).toString('base64')), reject);
        return;
      }
      reject(new Error('FileReader unavailable'));
    });
  }

  function getAssetsApi(apiOverride) {
    if (apiOverride && apiOverride.assets) return apiOverride.assets;
    if (typeof window !== 'undefined' && window.flipbook && window.flipbook.journal && window.flipbook.journal.assets) {
      return window.flipbook.journal.assets;
    }
    return null;
  }

  async function saveAssetOffline(journalId, file, apiOverride) {
    const assetsApi = getAssetsApi(apiOverride);
    const name = file && file.name ? file.name : 'asset';
    const mimeType = file && file.type ? file.type : '';

    if (assetsApi && typeof assetsApi.save === 'function' && journalId) {
      let dataBase64 = '';
      try {
        dataBase64 = await readFileAsBase64(file);
      } catch (_) {
        dataBase64 = '';
      }
      if (dataBase64 || (file && file.path)) {
        const saved = await assetsApi.save(journalId, {
          name,
          mimeType,
          dataBase64: dataBase64 || undefined,
          sourcePath: file && file.path ? file.path : undefined
        });
        return {
          assetId: saved && saved.assetId ? saved.assetId : '',
          src: (saved && (saved.fileUrl || saved.url)) || '',
          name: (saved && saved.name) || name,
          mimeType: (saved && saved.mimeType) || mimeType
        };
      }
    }

    let fallbackSrc = '';
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof Blob !== 'undefined' && file instanceof Blob) {
      fallbackSrc = URL.createObjectURL(file);
    } else if (file && file.path) {
      fallbackSrc = file.path.startsWith('file://') ? file.path : `file://${file.path}`;
    }
    return { assetId: '', src: fallbackSrc, name, mimeType };
  }

  async function insertFile(arg1, arg2, arg3) {
    let page = null;
    let file = arg1;
    let options = arg2 || {};
    if (isPageObject(arg1)) {
      page = arg1;
      file = arg2;
      options = arg3 || {};
    }
    if (!file) throw new Error('insertFile requires a File or Blob');
    const kind = options.kind || inferMediaKind(file.type || file.name, file.name);
    const saved = await saveAssetOffline(options.journalId, file, options.api);
    const embed = normalizeEmbed({
      ...options,
      kind,
      assetId: saved.assetId,
      src: saved.src,
      title: options.title != null ? options.title : (saved.name || 'File')
    });
    attachToPage(page, embed);
    if (typeof options.onInsert === 'function') options.onInsert(embed);
    return embed;
  }

  function parseLinkTarget(raw) {
    const text = String(raw || '').trim();
    const pageOnly = text.match(/^#page=(\d+)$/i);
    if (pageOnly) {
      return { isInternal: true, journalId: null, targetPage: Math.max(1, Number(pageOnly[1])), url: text };
    }
    const journalRef = text.match(/^journal:([a-zA-Z0-9_-]+)(?:#page=(\d+))?$/i);
    if (journalRef) {
      return {
        isInternal: true,
        journalId: journalRef[1],
        targetPage: journalRef[2] ? Math.max(1, Number(journalRef[2])) : 1,
        url: text
      };
    }
    return { isInternal: false, journalId: null, targetPage: null, url: text };
  }

  function insertLink(arg1, arg2, arg3) {
    let page = null;
    let urlOrTarget = arg1;
    let options = arg2 || {};
    if (isPageObject(arg1)) {
      page = arg1;
      if (arg2 && typeof arg2 === 'object') {
        urlOrTarget = arg2.url || (arg2.targetPage ? `#page=${arg2.targetPage}` : '');
        options = { ...arg2, ...(arg3 || {}) };
      } else {
        urlOrTarget = arg2;
        options = arg3 || {};
      }
    } else if (arg1 && typeof arg1 === 'object') {
      urlOrTarget = arg1.url || (arg1.targetPage ? `#page=${arg1.targetPage}` : '');
      options = { ...arg1, ...(arg2 || {}) };
    }

    const parsed = parseLinkTarget(urlOrTarget);
    const resolvedPage = options.targetPage != null ? options.targetPage : parsed.targetPage;
    const resolvedUrl = parsed.url || (resolvedPage ? `#page=${resolvedPage}` : '');
    let defaultTitle = resolvedUrl;
    if (parsed.isInternal || resolvedPage) {
      defaultTitle = parsed.journalId
        ? `Journal ${parsed.journalId} · Page ${resolvedPage}`
        : `Go to Page ${resolvedPage}`;
    } else {
      try {
        const u = new URL(resolvedUrl);
        defaultTitle = u.hostname + (u.pathname && u.pathname !== '/' ? u.pathname : '');
      } catch (_) {
        /* keep raw url */
      }
    }
    const embed = normalizeEmbed({
      ...options,
      kind: 'link',
      url: resolvedUrl,
      targetPage: resolvedPage,
      title: options.title || defaultTitle
    });
    attachToPage(page, embed);
    if (typeof options.onInsert === 'function') options.onInsert(embed);
    return embed;
  }

  function insertFromUrl(arg1, arg2, arg3) {
    let page = null;
    let url = arg1;
    let options = arg2 || {};
    if (isPageObject(arg1)) {
      page = arg1;
      url = arg2;
      options = arg3 || {};
    }
    const clean = String(url || '').trim();
    if (!clean) throw new Error('insertFromUrl requires a non-empty URL');
    const parsed = parseLinkTarget(clean);
    if (parsed.isInternal) return insertLink(page || clean, page ? clean : options, page ? options : undefined);

    const inferred = options.kind || inferMediaKind('', clean);
    const kind = inferred === 'document' && /^https?:\/\//i.test(clean) ? 'link' : inferred;
    if (kind === 'link') return insertLink(page || clean, page ? clean : options, page ? options : undefined);

    const embed = normalizeEmbed({
      ...options,
      kind,
      src: clean,
      url: clean,
      title: options.title || (clean.startsWith('data:') ? 'Embedded Media' : clean.split('/').pop().split('?')[0]) || 'Media'
    });
    attachToPage(page, embed);
    if (typeof options.onInsert === 'function') options.onInsert(embed);
    return embed;
  }

  async function handleDrop(event, arg2, arg3) {
    if (!event) return [];
    if (typeof event.preventDefault === 'function') event.preventDefault();
    if (typeof event.stopPropagation === 'function') event.stopPropagation();

    let page = null;
    let options = arg2 || {};
    if (isPageObject(arg2)) {
      page = arg2;
      options = arg3 || {};
    }

    const dt = event.dataTransfer;
    if (!dt) return [];

    let baseX = options.x != null ? options.x : 0.12;
    let baseY = options.y != null ? options.y : 0.12;
    const host = options.pageElement || event.currentTarget;
    if (host && typeof host.getBoundingClientRect === 'function' && Number.isFinite(event.clientX)) {
      const rect = host.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        baseX = clamp((event.clientX - rect.left) / rect.width - 0.15, 0.03, 0.72, baseX);
        baseY = clamp((event.clientY - rect.top) / rect.height - 0.10, 0.03, 0.78, baseY);
      }
    }

    const inserted = [];
    let files = dt.files ? Array.from(dt.files) : [];
    if (files.length === 0 && dt.items) {
      files = Array.from(dt.items)
        .filter((it) => it && it.kind === 'file' && typeof it.getAsFile === 'function')
        .map((it) => it.getAsFile())
        .filter(Boolean);
    }
    for (let i = 0; i < files.length; i += 1) {
      const embed = await insertFile(page, files[i], {
        ...options,
        x: clamp01(baseX + i * 0.03, baseX),
        y: clamp01(baseY + i * 0.03, baseY)
      });
      inserted.push(embed);
    }

    if (inserted.length === 0 && typeof dt.getData === 'function') {
      const uri = (dt.getData('text/uri-list') || '').trim();
      const plain = (dt.getData('text/plain') || '').trim();
      const candidate = uri || plain;
      if (/^(https?:\/\/|file:\/\/|data:|#page=|journal:)/i.test(candidate)) {
        inserted.push(insertFromUrl(page, candidate, { ...options, x: baseX, y: baseY }));
      } else if (plain) {
        if (typeof options.onInsertText === 'function') {
          const textItem = options.onInsertText(plain, { x: baseX, y: baseY });
          if (textItem) inserted.push(textItem);
        } else if (page && Array.isArray(page.text)) {
          const block = {
            id: uid('blk'),
            style: 'body',
            text: plain,
            x: baseX,
            y: baseY,
            w: 0.48
          };
          page.text.push(block);
          inserted.push(block);
        } else {
          const noteEmbed = normalizeEmbed({
            ...options,
            kind: 'document',
            title: plain.slice(0, 80),
            caption: plain.length > 80 ? plain.slice(0, 300) : '',
            x: baseX,
            y: baseY
          });
          attachToPage(page, noteEmbed);
          if (typeof options.onInsert === 'function') options.onInsert(noteEmbed);
          inserted.push(noteEmbed);
        }
      }
    }
    return inserted;
  }

  // ---------------------- 2. Offline LaTeX Math Renderer --------------------

  const MATH_SYMBOLS = {
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ϵ', varepsilon: 'ε',
    zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ',
    lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', varpi: 'ϖ',
    rho: 'ρ', varrho: 'ϱ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ',
    phi: 'ϕ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
    Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
    Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
    infty: '∞', partial: '∂', nabla: '∇', hbar: 'ℏ', ell: 'ℓ', wp: '℘',
    Re: 'ℜ', Im: 'ℑ', aleph: 'ℵ',
    pm: '±', mp: '∓', times: '×', div: '÷', cdot: '·', ast: '∗', star: '⋆',
    circ: '∘', bullet: '•', oplus: '⊕', otimes: '⊗',
    leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠',
    approx: '≈', equiv: '≡', sim: '∼', simeq: '≃', cong: '≅', propto: '∝',
    ll: '≪', gg: '≫', prec: '≺', succ: '≻',
    in: '∈', notin: '∉', ni: '∋', subset: '⊂', subseteq: '⊆', supset: '⊃', supseteq: '⊇',
    cup: '∪', cap: '∩', setminus: '∖', emptyset: '∅', varnothing: '∅',
    forall: '∀', exists: '∃', nexists: '∄', neg: '¬', lnot: '¬', land: '∧', lor: '∨',
    to: '→', rightarrow: '→', leftarrow: '←', leftrightarrow: '↔',
    Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', iff: '⇔', implies: '⇒',
    mapsto: '↦', uparrow: '↑', downarrow: '↓',
    therefore: '∴', because: '∵', angle: '∠', triangle: '△', degree: '°', prime: '′',
    dots: '…', ldots: '…', cdots: '⋯', vdots: '⋮', ddots: '⋱',
    quad: '\u2003', qquad: '\u2003\u2003', ',': '\u2006', ';': '\u2005', ':': '\u2005', '!': '',
    '{': '{', '}': '}', '|': '‖', '%': '%', '&': '&', $: '$', '#': '#', _: '_'
  };

  const BIG_OPS = {
    sum: '∑', prod: '∏', coprod: '∐',
    int: '∫', iint: '∬', iiint: '∭', oint: '∮',
    bigcup: '⋃', bigcap: '⋂', bigoplus: '⨁', bigotimes: '⨂',
    lim: 'lim', limsup: 'lim sup', liminf: 'lim inf',
    max: 'max', min: 'min', sup: 'sup', inf: 'inf', arg: 'arg', det: 'det'
  };

  const NAMED_FUNCS = new Set([
    'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan',
    'sinh', 'cosh', 'tanh', 'log', 'ln', 'exp', 'dim', 'ker', 'deg', 'gcd', 'Pr', 'mod'
  ]);

  const ACCENTS = {
    vec: '→', hat: '^', bar: '¯', tilde: '~', dot: '˙', ddot: '¨'
  };

  function tokenizeLatex(src) {
    const tokens = [];
    let i = 0;
    const s = String(src || '');
    while (i < s.length) {
      const ch = s[i];
      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }
      if (ch === '\\') {
        if (i + 1 < s.length && !/[a-zA-Z]/.test(s[i + 1])) {
          const sym = s[i + 1];
          tokens.push({ type: sym === '\\' ? 'rowsep' : 'cmd', value: sym });
          i += 2;
          continue;
        }
        let j = i + 1;
        while (j < s.length && /[a-zA-Z]/.test(s[j])) j += 1;
        tokens.push({ type: 'cmd', value: s.slice(i + 1, j) });
        i = j;
        continue;
      }
      if (ch === '{' || ch === '}' || ch === '[' || ch === ']' || ch === '^' || ch === '_' || ch === '&') {
        tokens.push({ type: ch, value: ch });
        i += 1;
        continue;
      }
      if (/[0-9]/.test(ch)) {
        let j = i;
        while (j < s.length && /[0-9.]/.test(s[j])) j += 1;
        tokens.push({ type: 'num', value: s.slice(i, j) });
        i = j;
        continue;
      }
      if (/[a-zA-Z]/.test(ch)) {
        tokens.push({ type: 'var', value: ch });
        i += 1;
        continue;
      }
      tokens.push({ type: 'op', value: ch });
      i += 1;
    }
    return tokens;
  }

  function parseMathTokens(tokens) {
    let pos = 0;
    const peek = () => tokens[pos] || null;
    const next = () => tokens[pos++] || null;

    function parseGroupOrAtom() {
      const tok = peek();
      if (!tok) return '';
      if (tok.type === '{') {
        next();
        const inner = parseSequence(['}']);
        if (peek() && peek().type === '}') next();
        return inner;
      }
      return parseAtom();
    }

    function parseOptionalBracket() {
      if (peek() && peek().type === '[') {
        next();
        const inner = parseSequence([']']);
        if (peek() && peek().type === ']') next();
        return inner;
      }
      return null;
    }

    function parseEnvironment(envName) {
      const rows = [[]];
      while (pos < tokens.length) {
        const tok = peek();
        if (tok.type === 'cmd' && tok.value === 'end') {
          next();
          if (peek() && peek().type === '{') {
            next();
            while (peek() && peek().type !== '}') next();
            if (peek() && peek().type === '}') next();
          }
          break;
        }
        if (tok.type === 'rowsep') {
          next();
          rows.push([]);
          continue;
        }
        if (tok.type === '&') {
          next();
          continue;
        }
        const cell = parseSequence(['&', 'rowsep', 'endEnv']);
        rows[rows.length - 1].push(cell);
      }

      const delimMap = {
        pmatrix: ['(', ')'],
        bmatrix: ['[', ']'],
        Bmatrix: ['{', '}'],
        vmatrix: ['|', '|'],
        Vmatrix: ['‖', '‖'],
        cases: ['{', ''],
        matrix: ['', ''],
        aligned: ['', '']
      };
      const [left, right] = delimMap[envName] || ['', ''];
      const tableClass = envName === 'cases' ? 'jm-matrix jm-cases' : 'jm-matrix';
      const rowsHtml = rows
        .filter((r) => r.length > 0)
        .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`)
        .join('');
      const leftHtml = left ? `<span class="jm-delim">${escapeHtml(left)}</span>` : '';
      const rightHtml = right ? `<span class="jm-delim">${escapeHtml(right)}</span>` : '';
      return `<span class="jm-matrix-wrap">${leftHtml}<table class="${tableClass}">${rowsHtml}</table>${rightHtml}</span>`;
    }

    function parseAtom() {
      const tok = next();
      if (!tok) return '';
      if (tok.type === '{') {
        const inner = parseSequence(['}']);
        if (peek() && peek().type === '}') next();
        return inner;
      }
      if (tok.type === 'num') return `<span class="jm-num">${escapeHtml(tok.value)}</span>`;
      if (tok.type === 'var') return `<span class="jm-var">${escapeHtml(tok.value)}</span>`;
      if (tok.type === 'op' || tok.type === '[' || tok.type === ']') {
        const ch = tok.value === '-' ? '−' : tok.value;
        return `<span class="jm-op">${escapeHtml(ch)}</span>`;
      }
      if (tok.type === 'cmd') {
        const cmd = tok.value;
        if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac') {
          const num = parseGroupOrAtom();
          const den = parseGroupOrAtom();
          return `<span class="jm-frac"><span class="jm-frac-num">${num}</span><span class="jm-frac-den">${den}</span></span>`;
        }
        if (cmd === 'binom') {
          const n = parseGroupOrAtom();
          const k = parseGroupOrAtom();
          return `<span class="jm-matrix-wrap"><span class="jm-delim">(</span><span class="jm-frac"><span style="padding:0 0.2em">${n}</span><span style="padding:0 0.2em">${k}</span></span><span class="jm-delim">)</span></span>`;
        }
        if (cmd === 'sqrt') {
          const idx = parseOptionalBracket();
          const body = parseGroupOrAtom();
          const idxHtml = idx ? `<sup class="jm-sqrt-idx">${idx}</sup>` : '';
          return `<span class="jm-sqrt">${idxHtml}<span class="jm-sqrt-rad">√</span><span class="jm-sqrt-body">${body}</span></span>`;
        }
        if (cmd === 'left' || cmd === 'right') {
          const d = next();
          if (!d || d.value === '.') return '';
          const sym = d.type === 'cmd' ? (MATH_SYMBOLS[d.value] || d.value) : d.value;
          return `<span class="jm-delim">${escapeHtml(sym)}</span>`;
        }
        if (cmd === 'begin') {
          let envName = 'matrix';
          if (peek() && peek().type === '{') {
            next();
            const parts = [];
            while (peek() && peek().type !== '}') parts.push(next().value);
            if (peek() && peek().type === '}') next();
            envName = parts.join('');
          }
          return parseEnvironment(envName);
        }
        if (cmd === 'text' || cmd === 'mathrm' || cmd === 'operatorname') {
          const rawText = extractPlainGroup();
          return `<span class="jm-text">${escapeHtml(rawText)}</span>`;
        }
        if (cmd === 'mathbf' || cmd === 'boldsymbol') {
          return `<strong class="jm-op">${parseGroupOrAtom()}</strong>`;
        }
        if (cmd === 'mathit') {
          return `<em class="jm-var">${parseGroupOrAtom()}</em>`;
        }
        if (cmd === 'mathbb' || cmd === 'mathcal') {
          return `<span class="jm-op" style="font-weight:600">${parseGroupOrAtom()}</span>`;
        }
        if (cmd === 'overline') {
          return `<span class="jm-overline">${parseGroupOrAtom()}</span>`;
        }
        if (cmd === 'underline') {
          return `<span class="jm-underline">${parseGroupOrAtom()}</span>`;
        }
        if (ACCENTS[cmd]) {
          const body = parseGroupOrAtom();
          return `<span class="jm-accent"><span class="jm-accent-mark">${ACCENTS[cmd]}</span><span>${body}</span></span>`;
        }
        if (BIG_OPS[cmd]) {
          return { bigOp: BIG_OPS[cmd] };
        }
        if (NAMED_FUNCS.has(cmd)) {
          return `<span class="jm-op">${escapeHtml(cmd)}</span>`;
        }
        if (Object.prototype.hasOwnProperty.call(MATH_SYMBOLS, cmd)) {
          return `<span class="jm-op">${escapeHtml(MATH_SYMBOLS[cmd])}</span>`;
        }
        return `<span class="jm-op">${escapeHtml(cmd)}</span>`;
      }
      return '';
    }

    function extractPlainGroup() {
      if (!peek() || peek().type !== '{') {
        const t = next();
        return t ? t.value : '';
      }
      next();
      let depth = 1;
      const out = [];
      while (pos < tokens.length && depth > 0) {
        const t = next();
        if (t.type === '{') depth += 1;
        else if (t.type === '}') depth -= 1;
        else out.push(t.value);
      }
      return out.join(' ');
    }

    function parseSequence(stopTypes = []) {
      const parts = [];
      while (pos < tokens.length) {
        const tok = peek();
        if (stopTypes.includes(tok.type)) break;
        if (stopTypes.includes('endEnv') && tok.type === 'cmd' && tok.value === 'end') break;

        let base = parseAtom();
        let sup = null;
        let sub = null;
        while (peek() && (peek().type === '^' || peek().type === '_')) {
          const op = next().type;
          const val = parseGroupOrAtom();
          if (op === '^') sup = val;
          else sub = val;
        }

        if (base && typeof base === 'object' && base.bigOp) {
          if (sup != null || sub != null) {
            parts.push(
              `<span class="jm-limits">` +
              `<span class="jm-limits-top">${sup != null ? sup : ''}</span>` +
              `<span class="jm-limits-op">${escapeHtml(base.bigOp)}</span>` +
              `<span class="jm-limits-bot">${sub != null ? sub : ''}</span>` +
              `</span>`
            );
          } else {
            parts.push(`<span class="jm-limits-op">${escapeHtml(base.bigOp)}</span>`);
          }
        } else if (sup != null && sub != null) {
          parts.push(`${base}<span class="jm-supsub"><sup>${sup}</sup><sub>${sub}</sub></span>`);
        } else if (sup != null) {
          parts.push(`${base}<sup class="jm-supsub">${sup}</sup>`);
        } else if (sub != null) {
          parts.push(`${base}<sub class="jm-supsub">${sub}</sub>`);
        } else {
          parts.push(base);
        }
      }
      return parts.join('');
    }

    return parseSequence([]);
  }

  function renderMathToHtml(latex, options = {}) {
    const displayMode = options.displayMode !== false;
    const tokens = tokenizeLatex(latex);
    const body = parseMathTokens(tokens);
    const cls = displayMode ? 'jm-math jm-math--display' : 'jm-math';
    const styles = [];
    if (options.fontSize) styles.push(`font-size:${escapeHtml(String(options.fontSize))}`);
    if (options.color) styles.push(`color:${escapeHtml(String(options.color))}`);
    const styleAttr = styles.length ? ` style="${styles.join(';')}"` : '';
    return `<span class="${cls}"${styleAttr}>${body}</span>`;
  }

  function renderMathElement(latexOrEmbed, options = {}) {
    ensureStyles();
    const latex = typeof latexOrEmbed === 'string'
      ? latexOrEmbed
      : (latexOrEmbed && latexOrEmbed.latex) || '';
    const el = document.createElement('div');
    el.className = 'jm-math-box';
    el.innerHTML = renderMathToHtml(latex, options);
    return el;
  }

  function insertMath(arg1, arg2, arg3) {
    let page = null;
    let latex = arg1;
    let options = arg2 || {};
    if (isPageObject(arg1)) {
      page = arg1;
      latex = arg2;
      options = arg3 || {};
    }
    const embed = normalizeEmbed({
      ...options,
      kind: 'math',
      latex: String(latex || ''),
      title: options.title || 'Equation'
    });
    attachToPage(page, embed);
    if (typeof options.onInsert === 'function') options.onInsert(embed);
    return embed;
  }

  // ---------------------- 3. Safe Math Expression Evaluator -----------------

  const MATH_FUNCS = {
    sin: Math.sin, cos: Math.cos, tan: Math.tan,
    asin: Math.asin, acos: Math.acos, atan: Math.atan,
    sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh,
    sqrt: Math.sqrt, cbrt: Math.cbrt, abs: Math.abs,
    log: Math.log10, log10: Math.log10, log2: Math.log2, ln: Math.log,
    exp: Math.exp, pow: Math.pow, min: Math.min, max: Math.max,
    floor: Math.floor, ceil: Math.ceil, round: Math.round, sign: Math.sign
  };

  function compileMathFn(expr) {
    const src = String(expr || 'x').replace(/^y\s*=\s*/i, '').replace(/\bMath\./g, '').trim();
    const toks = [];
    let i = 0;
    while (i < src.length) {
      const ch = src[i];
      if (/\s/.test(ch)) { i += 1; continue; }
      if (/[0-9.]/.test(ch)) {
        let j = i;
        while (j < src.length && /[0-9.eE+-]/.test(src[j])) {
          if ((src[j] === '+' || src[j] === '-') && src[j - 1] !== 'e' && src[j - 1] !== 'E') break;
          j += 1;
        }
        toks.push({ t: 'num', v: Number(src.slice(i, j)) });
        i = j;
        continue;
      }
      if (/[a-zA-Z_]/.test(ch)) {
        let j = i;
        while (j < src.length && /[a-zA-Z0-9_]/.test(src[j])) j += 1;
        toks.push({ t: 'id', v: src.slice(i, j) });
        i = j;
        continue;
      }
      if ('+-*/^%(),'.includes(ch)) {
        toks.push({ t: ch, v: ch });
        i += 1;
        continue;
      }
      throw new Error(`Unexpected character in expression: ${ch}`);
    }

    function parseExpr(state, xVal) {
      let left = parseTerm(state, xVal);
      while (state.p < toks.length && (toks[state.p].t === '+' || toks[state.p].t === '-')) {
        const op = toks[state.p++].t;
        const right = parseTerm(state, xVal);
        left = op === '+' ? left + right : left - right;
      }
      return left;
    }

    function parseTerm(state, xVal) {
      let left = parsePower(state, xVal);
      while (state.p < toks.length && (toks[state.p].t === '*' || toks[state.p].t === '/' || toks[state.p].t === '%')) {
        const op = toks[state.p++].t;
        const right = parsePower(state, xVal);
        left = op === '*' ? left * right : op === '/' ? left / right : left % right;
      }
      return left;
    }

    function parsePower(state, xVal) {
      const base = parseUnary(state, xVal);
      if (state.p < toks.length && toks[state.p].t === '^') {
        state.p += 1;
        return Math.pow(base, parsePower(state, xVal));
      }
      return base;
    }

    function parseUnary(state, xVal) {
      if (state.p < toks.length && toks[state.p].t === '-') {
        state.p += 1;
        return -parseUnary(state, xVal);
      }
      if (state.p < toks.length && toks[state.p].t === '+') {
        state.p += 1;
        return parseUnary(state, xVal);
      }
      return parsePrimary(state, xVal);
    }

    function parsePrimary(state, xVal) {
      const tok = toks[state.p];
      if (!tok) return NaN;
      if (tok.t === 'num') { state.p += 1; return tok.v; }
      if (tok.t === '(') {
        state.p += 1;
        const val = parseExpr(state, xVal);
        if (toks[state.p] && toks[state.p].t === ')') state.p += 1;
        return val;
      }
      if (tok.t === 'id') {
        state.p += 1;
        const name = tok.v.toLowerCase();
        if (name === 'x') return xVal;
        if (name === 'pi') return Math.PI;
        if (name === 'e') return Math.E;
        if (name === 'tau') return Math.PI * 2;
        if (MATH_FUNCS[name] && toks[state.p] && toks[state.p].t === '(') {
          state.p += 1;
          const args = [parseExpr(state, xVal)];
          while (toks[state.p] && toks[state.p].t === ',') {
            state.p += 1;
            args.push(parseExpr(state, xVal));
          }
          if (toks[state.p] && toks[state.p].t === ')') state.p += 1;
          return MATH_FUNCS[name](...args);
        }
      }
      return NaN;
    }

    return (xVal) => {
      try {
        return parseExpr({ p: 0 }, xVal);
      } catch (_) {
        return NaN;
      }
    };
  }

  // ---------------------- 4. Offline SVG Scientific Diagrams ----------------

  function renderFlowchartSvg(spec, width, height, palette) {
    const nodes = Array.isArray(spec.nodes) ? spec.nodes : [];
    const edges = Array.isArray(spec.edges) ? spec.edges : [];
    const dir = spec.direction === 'LR' ? 'LR' : 'TB';
    const positioned = new Map();

    nodes.forEach((n, idx) => {
      const w = Number(n.w) || 120;
      const h = Number(n.h) || 46;
      const defaultX = dir === 'LR' ? 60 + idx * 170 : width / 2;
      const defaultY = dir === 'LR' ? height / 2 : 55 + idx * 92;
      const cx = n.x != null ? Number(n.x) : defaultX;
      const cy = n.y != null ? Number(n.y) : defaultY;
      positioned.set(String(n.id != null ? n.id : idx), {
        ...n,
        id: String(n.id != null ? n.id : idx),
        cx, cy, w, h
      });
    });

    const edgeSvg = edges.map((e) => {
      const from = positioned.get(String(e.from));
      const to = positioned.get(String(e.to));
      if (!from || !to) return '';
      const dx = to.cx - from.cx;
      const dy = to.cy - from.cy;
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len;
      const uy = dy / len;
      const startX = from.cx + ux * (from.w * 0.48);
      const startY = from.cy + uy * (from.h * 0.48);
      const endX = to.cx - ux * (to.w * 0.52);
      const endY = to.cy - uy * (to.h * 0.52);
      const stroke = escapeHtml(e.color || palette.edge);
      const dash = e.style === 'dashed' ? ' stroke-dasharray="6,4"' : e.style === 'dotted' ? ' stroke-dasharray="2,3"' : '';
      const marker = e.arrow === false ? '' : ' marker-end="url(#jm-arrow)"';
      const midX = (startX + endX) / 2;
      const midY = (startY + endY) / 2;
      const label = e.label
        ? `<rect x="${midX - 24}" y="${midY - 9}" width="48" height="18" rx="4" fill="${palette.bg}" opacity="0.9"/><text x="${midX}" y="${midY + 4}" text-anchor="middle" font-size="10" fill="${palette.text}">${escapeHtml(e.label)}</text>`
        : '';
      return `<line x1="${startX.toFixed(1)}" y1="${startY.toFixed(1)}" x2="${endX.toFixed(1)}" y2="${endY.toFixed(1)}" stroke="${stroke}" stroke-width="1.75"${dash}${marker}/>${label}`;
    }).join('');

    const nodeSvg = Array.from(positioned.values()).map((n) => {
      const fill = escapeHtml(n.fill || palette.nodeFill);
      const stroke = escapeHtml(n.stroke || palette.nodeStroke);
      const textCol = escapeHtml(n.textColor || palette.text);
      const x0 = n.cx - n.w / 2;
      const y0 = n.cy - n.h / 2;
      let shapeEl = '';
      if (n.shape === 'diamond') {
        const pts = `${n.cx},${y0} ${n.cx + n.w / 2},${n.cy} ${n.cx},${y0 + n.h} ${x0},${n.cy}`;
        shapeEl = `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="1.75"/>`;
      } else if (n.shape === 'circle') {
        const r = Math.min(n.w, n.h) / 2;
        shapeEl = `<circle cx="${n.cx}" cy="${n.cy}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="1.75"/>`;
      } else if (n.shape === 'ellipse') {
        shapeEl = `<ellipse cx="${n.cx}" cy="${n.cy}" rx="${n.w / 2}" ry="${n.h / 2}" fill="${fill}" stroke="${stroke}" stroke-width="1.75"/>`;
      } else {
        const rx = n.shape === 'stadium' ? n.h / 2 : n.shape === 'round' ? 10 : 4;
        shapeEl = `<rect x="${x0}" y="${y0}" width="${n.w}" height="${n.h}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="1.75"/>`;
      }
      return `${shapeEl}<text x="${n.cx}" y="${n.cy + 4}" text-anchor="middle" font-size="12" font-weight="600" fill="${textCol}">${escapeHtml(n.label || n.id)}</text>`;
    }).join('');

    return `${edgeSvg}${nodeSvg}`;
  }

  function renderPlotSvg(spec, width, height, palette) {
    const pad = { left: 48, right: 20, top: 30, bottom: 38 };
    const pw = Math.max(40, width - pad.left - pad.right);
    const ph = Math.max(40, height - pad.top - pad.bottom);

    const xRange = Array.isArray(spec.xRange) && spec.xRange.length === 2
      ? spec.xRange
      : [spec.xMin != null ? spec.xMin : -10, spec.xMax != null ? spec.xMax : 10];
    const yRange = Array.isArray(spec.yRange) && spec.yRange.length === 2
      ? spec.yRange
      : [spec.yMin != null ? spec.yMin : -10, spec.yMax != null ? spec.yMax : 10];
    const xMin = Number(xRange[0]);
    const xMax = Number(xRange[1]) === xMin ? xMin + 1 : Number(xRange[1]);
    const yMin = Number(yRange[0]);
    const yMax = Number(yRange[1]) === yMin ? yMin + 1 : Number(yRange[1]);

    const sx = (x) => pad.left + ((x - xMin) / (xMax - xMin)) * pw;
    const sy = (y) => pad.top + ph - ((y - yMin) / (yMax - yMin)) * ph;

    const parts = [];
    if (spec.grid !== false) {
      for (let i = 0; i <= 4; i += 1) {
        const gx = pad.left + (pw * i) / 4;
        const gy = pad.top + (ph * i) / 4;
        const xv = xMin + ((xMax - xMin) * i) / 4;
        const yv = yMax - ((yMax - yMin) * i) / 4;
        parts.push(`<line x1="${gx.toFixed(1)}" y1="${pad.top}" x2="${gx.toFixed(1)}" y2="${pad.top + ph}" stroke="${palette.grid}" stroke-width="1"/>`);
        parts.push(`<line x1="${pad.left}" y1="${gy.toFixed(1)}" x2="${pad.left + pw}" y2="${gy.toFixed(1)}" stroke="${palette.grid}" stroke-width="1"/>`);
        parts.push(`<text x="${gx.toFixed(1)}" y="${pad.top + ph + 14}" text-anchor="middle" font-size="10" fill="${palette.muted}">${Number(xv.toFixed(2))}</text>`);
        parts.push(`<text x="${pad.left - 6}" y="${(gy + 3).toFixed(1)}" text-anchor="end" font-size="10" fill="${palette.muted}">${Number(yv.toFixed(2))}</text>`);
      }
    }

    if (spec.axes !== false) {
      const axY = yMin <= 0 && yMax >= 0 ? sy(0) : pad.top + ph;
      const axX = xMin <= 0 && xMax >= 0 ? sx(0) : pad.left;
      parts.push(`<line x1="${pad.left}" y1="${axY.toFixed(1)}" x2="${pad.left + pw}" y2="${axY.toFixed(1)}" stroke="${palette.axis}" stroke-width="1.5"/>`);
      parts.push(`<line x1="${axX.toFixed(1)}" y1="${pad.top}" x2="${axX.toFixed(1)}" y2="${pad.top + ph}" stroke="${palette.axis}" stroke-width="1.5"/>`);
    }

    if (spec.xLabel) {
      parts.push(`<text x="${pad.left + pw / 2}" y="${height - 6}" text-anchor="middle" font-size="11" fill="${palette.text}">${escapeHtml(spec.xLabel)}</text>`);
    }
    if (spec.yLabel) {
      parts.push(`<text x="14" y="${pad.top + ph / 2}" text-anchor="middle" font-size="11" fill="${palette.text}" transform="rotate(-90 14 ${pad.top + ph / 2})">${escapeHtml(spec.yLabel)}</text>`);
    }

    const fnList = [];
    if (spec.fn) fnList.push({ fn: spec.fn, color: spec.color || '#2563eb', strokeWidth: 2 });
    if (Array.isArray(spec.functions)) fnList.push(...spec.functions);

    const colors = ['#2563eb', '#dc2626', '#059669', '#d97706', '#7c3aed'];
    fnList.forEach((item, idx) => {
      const evalFn = compileMathFn(item.fn);
      const samples = 140;
      let d = '';
      let penDown = false;
      for (let i = 0; i <= samples; i += 1) {
        const xv = xMin + ((xMax - xMin) * i) / samples;
        const yv = evalFn(xv);
        if (!Number.isFinite(yv) || yv < yMin - (yMax - yMin) * 2 || yv > yMax + (yMax - yMin) * 2) {
          penDown = false;
          continue;
        }
        const px = sx(xv).toFixed(1);
        const py = sy(yv).toFixed(1);
        d += penDown ? ` L${px},${py}` : ` M${px},${py}`;
        penDown = true;
      }
      if (d) {
        const col = escapeHtml(item.color || colors[idx % colors.length]);
        const dash = item.dashed ? ' stroke-dasharray="5,4"' : '';
        parts.push(`<path d="${d}" fill="none" stroke="${col}" stroke-width="${Number(item.strokeWidth) || 2}"${dash}/>`);
      }
    });

    const seriesList = Array.isArray(spec.series) ? spec.series : [];
    seriesList.forEach((s, idx) => {
      const col = escapeHtml(s.color || colors[(idx + fnList.length) % colors.length]);
      const pts = Array.isArray(s.points) ? s.points : [];
      if (s.mode === 'scatter') {
        pts.forEach(([x, y]) => {
          if (Number.isFinite(x) && Number.isFinite(y)) {
            parts.push(`<circle cx="${sx(x).toFixed(1)}" cy="${sy(y).toFixed(1)}" r="3.5" fill="${col}"/>`);
          }
        });
      } else {
        const poly = pts
          .filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y))
          .map(([x, y]) => `${sx(x).toFixed(1)},${sy(y).toFixed(1)}`)
          .join(' ');
        if (poly) parts.push(`<polyline points="${poly}" fill="none" stroke="${col}" stroke-width="2"/>`);
      }
    });

    return parts.join('');
  }

  function renderSchematicSvg(spec, palette) {
    const items = Array.isArray(spec.primitives)
      ? spec.primitives
      : Array.isArray(spec.elements)
        ? spec.elements
        : Array.isArray(spec.components)
          ? spec.components
          : [];

    return items.map((p) => {
      const hasCoords = p.x != null || p.y != null;
      const hasEndpoints = p.x1 != null || p.x2 != null || p.y1 != null || p.y2 != null;
      const kind = String(p.kind || p.type || (hasCoords && !hasEndpoints ? 'box' : '')).toLowerCase();
      const col = escapeHtml(p.color || p.stroke || palette.text);
      const fill = escapeHtml(p.fill || 'none');
      const sw = Number(p.strokeWidth) || 1.8;

      if (kind === 'box' || kind === 'rect') {
        const x = Number(p.x) || 0;
        const y = Number(p.y) || 0;
        const w = Number(p.w) || 80;
        const h = Number(p.h) || 40;
        const lbl = p.label ? `<text x="${x + w / 2}" y="${y + h / 2 + 4}" text-anchor="middle" font-size="11" fill="${col}">${escapeHtml(p.label)}</text>` : '';
        return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${Number(p.rx) || 4}" fill="${fill}" stroke="${col}" stroke-width="${sw}"/>${lbl}`;
      }
      if (kind === 'circle' || kind === 'atom') {
        const cx = Number(p.x != null ? p.x : p.cx) || 0;
        const cy = Number(p.y != null ? p.y : p.cy) || 0;
        const r = Number(p.r) || (kind === 'atom' ? 16 : 22);
        const atomFill = p.fill || (kind === 'atom' ? palette.nodeFill : 'none');
        const text = p.symbol || p.label || '';
        const charge = p.charge ? `<tspan dy="-6" font-size="9">${escapeHtml(p.charge)}</tspan>` : '';
        return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${escapeHtml(atomFill)}" stroke="${col}" stroke-width="${sw}"/>` +
          (text ? `<text x="${cx}" y="${cy + 4}" text-anchor="middle" font-size="12" font-weight="700" fill="${col}">${escapeHtml(text)}${charge}</text>` : '');
      }
      if (kind === 'text' || kind === 'label') {
        return `<text x="${Number(p.x) || 0}" y="${Number(p.y) || 0}" font-size="${Number(p.fontSize) || 12}" fill="${col}">${escapeHtml(p.text || p.label || '')}</text>`;
      }
      if (kind === 'ground') {
        const x = Number(p.x) || 0;
        const y = Number(p.y) || 0;
        return `<line x1="${x}" y1="${y}" x2="${x}" y2="${y + 12}" stroke="${col}" stroke-width="${sw}"/>` +
          `<line x1="${x - 12}" y1="${y + 12}" x2="${x + 12}" y2="${y + 12}" stroke="${col}" stroke-width="${sw}"/>` +
          `<line x1="${x - 8}" y1="${y + 17}" x2="${x + 8}" y2="${y + 17}" stroke="${col}" stroke-width="${sw}"/>` +
          `<line x1="${x - 4}" y1="${y + 22}" x2="${x + 4}" y2="${y + 22}" stroke="${col}" stroke-width="${sw}"/>`;
      }

      // Two-point primitives: wire, line, arrow, bond, resistor, capacitor, inductor, battery, diode, switch
      const x1 = Number(p.x1) || 0;
      const y1 = Number(p.y1) || 0;
      const x2 = Number(p.x2) || x1 + 60;
      const y2 = Number(p.y2) || y1;
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      const len = Math.hypot(x2 - x1, y2 - y1) || 1;
      const angle = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI;

      if (kind === 'bond') {
        const order = p.order || 1;
        const ux = (-(y2 - y1) / len) * 3.5;
        const uy = ((x2 - x1) / len) * 3.5;
        if (order === 2) {
          return `<line x1="${x1 + ux}" y1="${y1 + uy}" x2="${x2 + ux}" y2="${y2 + uy}" stroke="${col}" stroke-width="${sw}"/>` +
            `<line x1="${x1 - ux}" y1="${y1 - uy}" x2="${x2 - ux}" y2="${y2 - uy}" stroke="${col}" stroke-width="${sw}"/>`;
        }
        if (order === 3) {
          return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${col}" stroke-width="${sw}"/>` +
            `<line x1="${x1 + ux * 1.3}" y1="${y1 + uy * 1.3}" x2="${x2 + ux * 1.3}" y2="${y2 + uy * 1.3}" stroke="${col}" stroke-width="${sw}"/>` +
            `<line x1="${x1 - ux * 1.3}" y1="${y1 - uy * 1.3}" x2="${x2 - ux * 1.3}" y2="${y2 - uy * 1.3}" stroke="${col}" stroke-width="${sw}"/>`;
        }
        const dash = order === 'dashed' ? ' stroke-dasharray="4,3"' : '';
        return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${col}" stroke-width="${order === 'wedge' ? sw * 2.4 : sw}"${dash}/>`;
      }

      if (kind === 'resistor') {
        const body = `M0,0 L${len * 0.25},0 L${len * 0.31},-8 L${len * 0.41},8 L${len * 0.51},-8 L${len * 0.61},8 L${len * 0.71},-8 L${len * 0.75},0 L${len},0`;
        const lbl = (p.label || p.value) ? `<text x="${mx}" y="${my - 12}" text-anchor="middle" font-size="10" fill="${col}">${escapeHtml(p.label || p.value)}</text>` : '';
        return `<path d="${body}" transform="translate(${x1},${y1}) rotate(${angle.toFixed(1)})" fill="none" stroke="${col}" stroke-width="${sw}"/>${lbl}`;
      }
      if (kind === 'capacitor') {
        const c1 = len * 0.45;
        const c2 = len * 0.55;
        const lbl = (p.label || p.value) ? `<text x="${mx}" y="${my - 14}" text-anchor="middle" font-size="10" fill="${col}">${escapeHtml(p.label || p.value)}</text>` : '';
        return `<g transform="translate(${x1},${y1}) rotate(${angle.toFixed(1)})" stroke="${col}" stroke-width="${sw}">` +
          `<line x1="0" y1="0" x2="${c1}" y2="0"/><line x1="${c1}" y1="-10" x2="${c1}" y2="10"/>` +
          `<line x1="${c2}" y1="-10" x2="${c2}" y2="10"/><line x1="${c2}" y1="0" x2="${len}" y2="0"/></g>${lbl}`;
      }
      if (kind === 'battery' || kind === 'voltage') {
        const c1 = len * 0.45;
        const c2 = len * 0.55;
        const lbl = (p.label || p.value) ? `<text x="${mx}" y="${my - 15}" text-anchor="middle" font-size="10" fill="${col}">${escapeHtml(p.label || p.value)}</text>` : '';
        return `<g transform="translate(${x1},${y1}) rotate(${angle.toFixed(1)})" stroke="${col}" stroke-width="${sw}">` +
          `<line x1="0" y1="0" x2="${c1}" y2="0"/><line x1="${c1}" y1="-12" x2="${c1}" y2="12"/>` +
          `<line x1="${c2}" y1="-6" x2="${c2}" y2="6" stroke-width="${sw * 1.4}"/><line x1="${c2}" y1="0" x2="${len}" y2="0"/></g>${lbl}`;
      }
      if (kind === 'inductor') {
        const a = len * 0.25;
        const step = (len * 0.5) / 4;
        let d = `M0,0 L${a},0`;
        for (let k = 0; k < 4; k += 1) {
          d += ` A${(step / 2).toFixed(1)},8 0 0,1 ${(a + (k + 1) * step).toFixed(1)},0`;
        }
        d += ` L${len},0`;
        return `<path d="${d}" transform="translate(${x1},${y1}) rotate(${angle.toFixed(1)})" fill="none" stroke="${col}" stroke-width="${sw}"/>`;
      }
      if (kind === 'diode' || kind === 'led') {
        const c1 = len * 0.42;
        const c2 = len * 0.58;
        return `<g transform="translate(${x1},${y1}) rotate(${angle.toFixed(1)})" stroke="${col}" stroke-width="${sw}" fill="none">` +
          `<line x1="0" y1="0" x2="${c1}" y2="0"/>` +
          `<polygon points="${c1},-9 ${c2},0 ${c1},9" fill="${col}"/>` +
          `<line x1="${c2}" y1="-9" x2="${c2}" y2="9"/>` +
          `<line x1="${c2}" y1="0" x2="${len}" y2="0"/></g>`;
      }
      const marker = kind === 'arrow' ? ' marker-end="url(#jm-arrow)"' : '';
      const lbl = p.label ? `<text x="${mx}" y="${my - 6}" text-anchor="middle" font-size="10" fill="${col}">${escapeHtml(p.label)}</text>` : '';
      return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${col}" stroke-width="${sw}"${marker}/>${lbl}`;
    }).join('');
  }

  function renderDiagramToSvg(spec = {}, options = {}) {
    const s = spec && typeof spec === 'object' ? spec : {};
    const width = clamp(options.width || s.width, 160, 2000, 480);
    const height = clamp(options.height || s.height, 120, 2000, 320);
    const dark = (options.theme || s.theme) === 'dark';
    const palette = dark
      ? { bg: '#161922', text: '#eceff4', muted: '#9aa4b2', axis: '#cbd5e1', grid: '#262b38', edge: '#94a3b8', nodeFill: '#222836', nodeStroke: '#60a5fa' }
      : { bg: '#ffffff', text: '#1e2430', muted: '#64748b', axis: '#334155', grid: '#e2e8f0', edge: '#475569', nodeFill: '#f8fafc', nodeStroke: '#2563eb' };

    const type = String(s.type || 'flowchart').toLowerCase();
    let inner = '';
    if (type === 'plot' || type === 'graph' || s.fn || s.functions || s.series) {
      inner = renderPlotSvg(s, width, height, palette);
    } else if (type === 'schematic' || type === 'circuit' || type === 'molecular' || s.primitives || s.elements || s.components) {
      inner = renderSchematicSvg(s, palette);
    } else {
      inner = renderFlowchartSvg(s, width, height, palette);
    }

    const title = s.title
      ? `<text x="${width / 2}" y="18" text-anchor="middle" font-size="13" font-weight="700" fill="${palette.text}">${escapeHtml(s.title)}</text>`
      : '';

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" height="100%" role="img" aria-label="${escapeHtml(s.title || 'Scientific Diagram')}">` +
      `<defs><marker id="jm-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,1 L9,5 L0,9 z" fill="${palette.edge}"/></marker></defs>` +
      `<rect width="${width}" height="${height}" fill="${escapeHtml(s.background || palette.bg)}" rx="6"/>` +
      `${title}${inner}</svg>`;
  }

  function renderDiagramElement(specOrEmbed, options = {}) {
    ensureStyles();
    const spec = specOrEmbed && specOrEmbed.diagramSpec ? specOrEmbed.diagramSpec : specOrEmbed;
    const box = document.createElement('div');
    box.className = 'jm-diagram-box';
    const wrap = document.createElement('div');
    wrap.className = 'jm-diagram-svg-wrap';
    wrap.innerHTML = renderDiagramToSvg(spec, options);
    box.appendChild(wrap);
    return box;
  }

  function insertDiagram(arg1, arg2, arg3) {
    let page = null;
    let diagramSpec = arg1;
    let options = arg2 || {};
    if (isPageObject(arg1)) {
      page = arg1;
      diagramSpec = arg2;
      options = arg3 || {};
    }
    const spec = diagramSpec && typeof diagramSpec === 'object' ? diagramSpec : { type: 'flowchart', nodes: [], edges: [] };
    const embed = normalizeEmbed({
      ...options,
      kind: 'diagram',
      diagramSpec: spec,
      title: options.title || spec.title || 'Diagram'
    });
    attachToPage(page, embed);
    if (typeof options.onInsert === 'function') options.onInsert(embed);
    return embed;
  }

  // ---------------------- 5. Interactive Embed Frame Overlay ----------------

  function openLightbox(src, alt) {
    if (typeof document === 'undefined') return;
    ensureStyles();
    const overlay = document.createElement('div');
    overlay.className = 'jm-lightbox';
    const img = document.createElement('img');
    img.src = src;
    img.alt = alt || '';
    overlay.appendChild(img);
    const close = () => {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
    };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    overlay.addEventListener('click', close);
    document.addEventListener('keydown', onKey);
    document.body.appendChild(overlay);
  }

  const MATH_PRESETS = [
    { label: 'Fraction', value: '\\frac{a + b}{c}' },
    { label: 'Integral', value: '\\int_{0}^{\\infty} e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}' },
    { label: 'Sum', value: '\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}' },
    { label: 'Matrix', value: '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}' }
  ];

  const DIAGRAM_PRESETS = [
    {
      label: 'Flowchart',
      value: {
        type: 'flowchart',
        title: 'Process Flow',
        nodes: [
          { id: 'a', label: 'Start', x: 90, y: 60 },
          { id: 'b', label: 'Process', x: 240, y: 60 },
          { id: 'c', label: 'Done', x: 390, y: 60 }
        ],
        edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }]
      }
    },
    {
      label: 'Plot',
      value: { type: 'plot', title: 'Wave', fn: 'sin(x) * 2', xRange: [-6, 6], yRange: [-3, 3] }
    },
    {
      label: 'Schematic',
      value: {
        type: 'schematic',
        title: 'RC Circuit',
        primitives: [
          { kind: 'battery', x1: 60, y1: 200, x2: 60, y2: 80, label: '5V' },
          { kind: 'resistor', x1: 60, y1: 80, x2: 240, y2: 80, label: '1kΩ' },
          { kind: 'capacitor', x1: 240, y1: 80, x2: 240, y2: 200, label: '10µF' },
          { kind: 'wire', x1: 240, y1: 200, x2: 60, y2: 200 }
        ]
      }
    }
  ];

  function openInlineEditor(frame, embed, options) {
    const existing = frame.querySelector('.jm-editor-panel');
    if (existing) { existing.remove(); return; }

    const isMath = embed.kind === 'math';
    const panel = document.createElement('div');
    panel.className = 'jm-editor-panel';
    panel.addEventListener('pointerdown', (e) => e.stopPropagation());

    const presetsBar = document.createElement('div');
    presetsBar.className = 'jm-editor-presets';
    const presets = isMath ? MATH_PRESETS : DIAGRAM_PRESETS;
    presets.forEach((p) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'jm-preset-btn';
      b.textContent = p.label;
      b.addEventListener('click', () => {
        textarea.value = isMath ? p.value : JSON.stringify(p.value, null, 2);
        updatePreview();
      });
      presetsBar.appendChild(b);
    });

    const textarea = document.createElement('textarea');
    textarea.className = 'jm-editor-textarea';
    textarea.value = isMath
      ? (embed.latex || '')
      : JSON.stringify(embed.diagramSpec || { type: 'flowchart', nodes: [], edges: [] }, null, 2);

    const preview = document.createElement('div');
    preview.className = 'jm-editor-preview';

    const updatePreview = () => {
      if (isMath) {
        preview.innerHTML = renderMathToHtml(textarea.value, { displayMode: true });
      } else {
        try {
          const parsed = JSON.parse(textarea.value);
          preview.innerHTML = renderDiagramToSvg(parsed);
        } catch (err) {
          preview.textContent = `Invalid JSON: ${err.message}`;
        }
      }
    };
    textarea.addEventListener('input', updatePreview);
    updatePreview();

    const actions = document.createElement('div');
    actions.className = 'jm-editor-actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'jm-action-btn';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', () => panel.remove());

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'jm-action-btn';
    saveBtn.textContent = 'Apply';
    saveBtn.addEventListener('click', () => {
      if (isMath) {
        embed.latex = textarea.value;
      } else {
        try {
          embed.diagramSpec = JSON.parse(textarea.value);
          if (embed.diagramSpec && embed.diagramSpec.title) embed.title = String(embed.diagramSpec.title);
        } catch (_) {
          return;
        }
      }
      if (typeof options.onUpdate === 'function') options.onUpdate({ ...embed });
      panel.remove();
      const body = frame.querySelector('.jm-embed-body');
      if (body) {
        const old = body.querySelector('.jm-math-box, .jm-diagram-box');
        if (old) old.remove();
        const nextEl = isMath ? renderMathElement(embed) : renderDiagramElement(embed, options);
        body.insertBefore(nextEl, body.firstChild);
      }
    });

    actions.append(cancelBtn, saveBtn);
    panel.append(presetsBar, textarea, preview, actions);
    frame.appendChild(panel);
    textarea.focus();
  }

  function applyFrameGeometry(frame, embed) {
    frame.style.left = `${(embed.x * 100).toFixed(3)}%`;
    frame.style.top = `${(embed.y * 100).toFixed(3)}%`;
    frame.style.width = `${(embed.w * 100).toFixed(3)}%`;
    frame.style.height = `${(embed.h * 100).toFixed(3)}%`;
    frame.style.zIndex = String(embed.zIndex);
    frame.style.opacity = String(embed.opacity);
    frame.style.transform = embed.rotation ? `rotate(${embed.rotation}deg)` : '';
  }

  function attachInteractiveHandles(frame, embed, options) {
    const win = typeof window !== 'undefined' ? window : null;
    const isInteractiveChild = (target) => {
      if (!target || !target.closest) return false;
      return Boolean(
        target.closest('.jm-embed-toolbar, .jm-resize-handle, .jm-rotate-handle, .jm-editor-panel, button, input, textarea, select, audio, video')
      );
    };

    const startPointerTrack = (onMove, onEnd) => {
      if (!win) return;
      const handleMove = (ev) => onMove(ev);
      const handleUp = (ev) => {
        win.removeEventListener('pointermove', handleMove);
        win.removeEventListener('pointerup', handleUp);
        win.removeEventListener('pointercancel', handleUp);
        onEnd(ev);
      };
      win.addEventListener('pointermove', handleMove);
      win.addEventListener('pointerup', handleUp);
      win.addEventListener('pointercancel', handleUp);
    };

    // Drag to position
    frame.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.button != null) return;
      if (typeof options.onSelect === 'function') options.onSelect(embed, frame);
      if (isInteractiveChild(e.target)) return;
      const parent = frame.parentElement;
      if (!parent || typeof parent.getBoundingClientRect !== 'function') return;
      const rect = parent.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const startX = e.clientX;
      const startY = e.clientY;
      const origX = embed.x;
      const origY = embed.y;
      let moved = false;

      startPointerTrack(
        (ev) => {
          const dxPx = ev.clientX - startX;
          const dyPx = ev.clientY - startY;
          if (Math.hypot(dxPx, dyPx) > 3) moved = true;
          if (!moved) return;
          embed.x = clamp(origX + dxPx / rect.width, 0, Math.max(0, 1 - embed.w), origX);
          embed.y = clamp(origY + dyPx / rect.height, 0, Math.max(0, 1 - embed.h), origY);
          applyFrameGeometry(frame, embed);
        },
        () => {
          if (moved) {
            frame._jmDraggedAt = Date.now();
            if (typeof options.onUpdate === 'function') {
              options.onUpdate({ x: embed.x, y: embed.y });
            }
          }
        }
      );
    });

    // 4-corner resize handles
    for (const dir of ['nw', 'ne', 'sw', 'se']) {
      const handle = document.createElement('div');
      handle.className = `jm-resize-handle jm-resize-handle--${dir}`;
      handle.dataset.handle = dir;
      handle.title = 'Drag to resize';
      handle.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        e.preventDefault();
        const parent = frame.parentElement;
        if (!parent || typeof parent.getBoundingClientRect !== 'function') return;
        const rect = parent.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;

        const startX = e.clientX;
        const startY = e.clientY;
        const orig = { x: embed.x, y: embed.y, w: embed.w, h: embed.h };
        let changed = false;

        startPointerTrack(
          (ev) => {
            const dx = (ev.clientX - startX) / rect.width;
            const dy = (ev.clientY - startY) / rect.height;
            changed = true;
            if (dir.includes('e')) {
              embed.w = clamp(orig.w + dx, 0.06, 1 - orig.x, orig.w);
            }
            if (dir.includes('s')) {
              embed.h = clamp(orig.h + dy, 0.04, 1 - orig.y, orig.h);
            }
            if (dir.includes('w')) {
              const nextX = clamp(orig.x + dx, 0, orig.x + orig.w - 0.06, orig.x);
              embed.w = clamp(orig.w + (orig.x - nextX), 0.06, 1 - nextX, orig.w);
              embed.x = nextX;
            }
            if (dir.includes('n')) {
              const nextY = clamp(orig.y + dy, 0, orig.y + orig.h - 0.04, orig.y);
              embed.h = clamp(orig.h + (orig.y - nextY), 0.04, 1 - nextY, orig.h);
              embed.y = nextY;
            }
            applyFrameGeometry(frame, embed);
          },
          () => {
            if (changed && typeof options.onUpdate === 'function') {
              options.onUpdate({ x: embed.x, y: embed.y, w: embed.w, h: embed.h });
            }
          }
        );
      });
      frame.appendChild(handle);
    }

    // Rotation handle
    const rotHandle = document.createElement('div');
    rotHandle.className = 'jm-rotate-handle';
    rotHandle.textContent = '↻';
    rotHandle.title = 'Drag to rotate';
    rotHandle.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (typeof frame.getBoundingClientRect !== 'function') return;
      const box = frame.getBoundingClientRect();
      const cx = box.left + box.width / 2;
      const cy = box.top + box.height / 2;
      let changed = false;

      startPointerTrack(
        (ev) => {
          changed = true;
          let deg = (Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180) / Math.PI + 90;
          while (deg > 180) deg -= 360;
          while (deg < -180) deg += 360;
          if (ev.shiftKey) {
            deg = Math.round(deg / 15) * 15;
          } else {
            deg = Math.round(deg);
          }
          embed.rotation = clamp(deg, -180, 180, 0);
          applyFrameGeometry(frame, embed);
        },
        () => {
          if (changed && typeof options.onUpdate === 'function') {
            options.onUpdate({ rotation: embed.rotation });
          }
        }
      );
    });
    frame.appendChild(rotHandle);
  }

  function renderEmbedFrame(rawEmbed, options = {}) {
    ensureStyles();
    const embed = normalizeEmbed(rawEmbed);
    const isEditable = options.editable === true ||
      (options.editable !== false && (typeof options.onUpdate === 'function' || typeof options.onDelete === 'function'));

    const frame = document.createElement('div');
    frame.className = 'jm-embed-frame';
    if (isEditable) frame.classList.add('jm-embed-frame--editable');
    if (options.selected) frame.classList.add('jm-embed-frame--selected');
    frame.dataset.embedId = embed.id;
    frame.dataset.embedKind = embed.kind;

    applyFrameGeometry(frame, embed);

    const body = document.createElement('div');
    body.className = 'jm-embed-body';

    const resolveSrc = async () => {
      if (embed.src) return embed.src;
      const assetsApi = getAssetsApi(options.api);
      if (embed.assetId && options.journalId && assetsApi && typeof assetsApi.resolve === 'function') {
        const resolved = await assetsApi.resolve(options.journalId, embed.assetId);
        if (resolved) {
          embed.src = typeof resolved === 'string' ? resolved : (resolved.fileUrl || resolved.path || '');
          return embed.src;
        }
      }
      return '';
    };

    if (embed.kind === 'image' || embed.kind === 'gif') {
      const img = document.createElement('img');
      img.className = 'jm-media-img';
      img.alt = embed.title || 'Journal image';
      img.draggable = false;
      resolveSrc().then((src) => { if (src) img.src = src; });
      img.addEventListener('click', (e) => {
        if (isEditable) return;
        e.stopPropagation();
        if (img.src) openLightbox(img.src, img.alt);
      });
      body.appendChild(img);
    } else if (embed.kind === 'video') {
      const video = document.createElement('video');
      video.className = 'jm-media-video';
      video.controls = true;
      video.playsInline = true;
      resolveSrc().then((src) => { if (src) video.src = src; });
      body.appendChild(video);
    } else if (embed.kind === 'audio') {
      const card = document.createElement('div');
      card.className = 'jm-card';
      card.innerHTML = `<div class="jm-card-row"><span class="jm-badge jm-badge--audio">AUDIO</span><div class="jm-card-meta"><div class="jm-card-title">${escapeHtml(embed.title || 'Audio Clip')}</div></div></div>`;
      const audio = document.createElement('audio');
      audio.className = 'jm-audio-player';
      audio.controls = true;
      resolveSrc().then((src) => { if (src) audio.src = src; });
      card.appendChild(audio);
      body.appendChild(card);
    } else if (embed.kind === 'pdf') {
      const card = document.createElement('div');
      card.className = 'jm-card';
      card.innerHTML = `<div class="jm-card-row"><span class="jm-badge jm-badge--pdf">PDF</span><div class="jm-card-meta"><div class="jm-card-title">${escapeHtml(embed.title || 'PDF Document')}</div><div class="jm-card-sub">${embed.targetPage ? `Page ${embed.targetPage}` : 'Offline attachment'}</div></div></div>`;
      const preview = document.createElement('div');
      preview.className = 'jm-pdf-preview';
      resolveSrc().then((src) => {
        if (src) {
          const iframe = document.createElement('iframe');
          iframe.src = embed.targetPage ? `${src}#page=${embed.targetPage}` : src;
          iframe.title = embed.title || 'PDF preview';
          preview.appendChild(iframe);
        } else {
          preview.textContent = 'PDF Preview';
        }
      });
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'jm-action-btn';
      openBtn.textContent = 'Open in Tab';
      openBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof options.onOpenPdf === 'function') options.onOpenPdf(embed.src || embed);
        else if (typeof options.onNavigate === 'function') options.onNavigate({ embed, url: embed.src, targetPage: embed.targetPage });
      });
      card.append(preview, openBtn);
      body.appendChild(card);
    } else if (embed.kind === 'document') {
      const card = document.createElement('div');
      card.className = 'jm-card';
      const ext = extOf(embed.title || embed.src).toUpperCase() || 'FILE';
      card.innerHTML = `<div class="jm-card-row"><span class="jm-badge">${escapeHtml(ext)}</span><div class="jm-card-meta"><div class="jm-card-title">${escapeHtml(embed.title || 'Document')}</div><div class="jm-card-sub">${escapeHtml(embed.caption || 'Offline attachment')}</div></div></div>`;
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'jm-action-btn';
      openBtn.textContent = 'Open File';
      openBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof options.onOpenFile === 'function') options.onOpenFile(embed);
        else if (typeof options.onNavigate === 'function') options.onNavigate({ embed, url: embed.src || embed.url });
      });
      card.appendChild(openBtn);
      body.appendChild(card);
    } else if (embed.kind === 'link') {
      const parsed = parseLinkTarget(embed.url || (embed.targetPage ? `#page=${embed.targetPage}` : ''));
      const targetPage = embed.targetPage || parsed.targetPage;
      const card = document.createElement('div');
      card.className = 'jm-card jm-link-card';
      const badgeText = (parsed.isInternal || targetPage) ? (targetPage ? `P.${targetPage}` : 'LINK') : 'URL';
      const subText = embed.url || (targetPage ? `#page=${targetPage}` : '');
      card.innerHTML = `<span class="jm-badge jm-badge--link">${escapeHtml(badgeText)}</span><div class="jm-card-meta"><div class="jm-card-title">${escapeHtml(embed.title || subText)}</div><div class="jm-card-sub">${escapeHtml(subText)}</div></div>`;
      card.addEventListener('click', (e) => {
        if (frame._jmDraggedAt && Date.now() - frame._jmDraggedAt < 250) return;
        e.stopPropagation();
        if (targetPage && typeof options.onNavigatePage === 'function') {
          options.onNavigatePage(targetPage, embed);
        } else if (typeof options.onNavigate === 'function') {
          options.onNavigate({ ...parsed, targetPage, embed });
        } else if (embed.url && /^https?:\/\//i.test(embed.url) && typeof window !== 'undefined' && typeof window.open === 'function') {
          window.open(embed.url, '_blank', 'noopener,noreferrer');
        }
      });
      body.appendChild(card);
    } else if (embed.kind === 'math') {
      const mathEl = renderMathElement(embed, { displayMode: true });
      if (isEditable) {
        mathEl.addEventListener('dblclick', (e) => {
          e.stopPropagation();
          openInlineEditor(frame, embed, options);
        });
      }
      body.appendChild(mathEl);
    } else if (embed.kind === 'diagram') {
      const diagEl = renderDiagramElement(embed, options);
      if (isEditable) {
        diagEl.addEventListener('dblclick', (e) => {
          e.stopPropagation();
          openInlineEditor(frame, embed, options);
        });
      }
      body.appendChild(diagEl);
    }

    if (embed.caption && embed.kind !== 'document') {
      const cap = document.createElement('div');
      cap.className = 'jm-caption';
      cap.textContent = embed.caption;
      body.appendChild(cap);
    }

    frame.appendChild(body);

    if (isEditable) {
      const toolbar = document.createElement('div');
      toolbar.className = 'jm-embed-toolbar';
      toolbar.addEventListener('pointerdown', (e) => e.stopPropagation());

      if (embed.kind === 'math' || embed.kind === 'diagram') {
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'jm-tool-btn';
        editBtn.textContent = 'Edit';
        editBtn.addEventListener('click', () => openInlineEditor(frame, embed, options));
        toolbar.appendChild(editBtn);
      }

      const fwd = document.createElement('button');
      fwd.type = 'button';
      fwd.className = 'jm-tool-btn';
      fwd.textContent = '▲';
      fwd.title = 'Bring forward';
      fwd.addEventListener('click', () => {
        if (typeof options.onBringForward === 'function') {
          options.onBringForward(embed);
        } else {
          embed.zIndex = Math.min(1000, (embed.zIndex || 10) + 1);
          frame.style.zIndex = String(embed.zIndex);
          if (typeof options.onUpdate === 'function') options.onUpdate({ zIndex: embed.zIndex });
        }
      });
      toolbar.appendChild(fwd);

      const bwd = document.createElement('button');
      bwd.type = 'button';
      bwd.className = 'jm-tool-btn';
      bwd.textContent = '▼';
      bwd.title = 'Send backward';
      bwd.addEventListener('click', () => {
        if (typeof options.onSendBackward === 'function') {
          options.onSendBackward(embed);
        } else {
          embed.zIndex = Math.max(0, (embed.zIndex || 10) - 1);
          frame.style.zIndex = String(embed.zIndex);
          if (typeof options.onUpdate === 'function') options.onUpdate({ zIndex: embed.zIndex });
        }
      });
      toolbar.appendChild(bwd);

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'jm-tool-btn jm-tool-btn--danger';
      del.textContent = '✕';
      del.title = 'Delete';
      del.addEventListener('click', () => {
        if (typeof options.onDelete === 'function') options.onDelete(embed);
        else frame.remove();
      });
      toolbar.appendChild(del);

      frame.appendChild(toolbar);
      attachInteractiveHandles(frame, embed, options);
    }

    return frame;
  }

  // ------------------------------- exports ----------------------------------

  const api = {
    EMBED_KINDS,
    normalizeEmbed,
    inferMediaKind,
    parseLinkTarget,
    handleDrop,
    insertFile,
    insertFromUrl,
    insertMath,
    insertDiagram,
    insertLink,
    renderEmbedFrame,
    renderMathElement,
    renderDiagramElement,
    renderMathToHtml,
    renderDiagramToSvg
  };

  if (typeof window !== 'undefined') window.JournalMultimedia = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
