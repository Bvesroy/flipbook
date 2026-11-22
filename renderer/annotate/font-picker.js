/**
 * renderer/annotate/font-picker.js
 *
 * Feature 1, requirement 6: the handwriting font picker.
 *
 * A floating panel that previews every installed family on the same sentence,
 * filters by category, search, favourites and recently used, and edits the full
 * typographic state of the thing you are about to write: size, weight, colour,
 * opacity, leading, tracking, alignment, rendering mode, variation strength and
 * ink texture.
 *
 * The panel never owns state. It reads and writes:
 *   - `HandwritingFonts.settings()`   the last-used settings, persisted;
 *   - `engine.updateHandwriting()`    when an object is selected (live apply).
 *
 * Everything it can show is available offline: the catalogue is compiled into
 * `handwriting-fonts.js` and the TTFs ship next to it.
 */
(() => {
  'use strict';

  const M = (typeof window !== 'undefined' && window.AnnotationModel) ||
    (typeof require === 'function' ? require('./model.js') : null);
  const HF = (typeof window !== 'undefined' && window.HandwritingFonts) ||
    (typeof require === 'function' ? require('./handwriting-fonts.js') : null);

  const PANEL_ID = 'hwFontPicker';

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  class HandwritingFontPicker {
    constructor(engine, options = {}) {
      this.engine = engine;
      this.portal = options.portal || document.body;
      this.root = null;
      this.isOpen = false;
      this.settings = HF ? HF.settings() : Object.assign({}, M.HW_DEFAULTS);
      this.filter = { category: 'all', query: '', tab: 'all' };
      this.targetId = null; // object being restyled, or null for "new text"
      this.onApply = options.onApply || null;
      this._escaped = null;
    }

    // -----------------------------------------------------------------------
    // Lifecycle
    // -----------------------------------------------------------------------

    open(targetId = null) {
      this.targetId = targetId || null;
      if (this.targetId) {
        const obj = this.engine.getHandwriting(this.targetId);
        if (obj) this.settings = this._settingsFromObject(obj);
      }
      if (!this.root) this._build();
      this.root.hidden = false;
      this.isOpen = true;
      this._renderAll();
      this._position();
      requestAnimationFrame(() => {
        const search = this.root.querySelector('.hfp__search input');
        if (search) search.focus({ preventScroll: true });
      });
    }

    close() {
      if (!this.root) return;
      this.root.hidden = true;
      this.isOpen = false;
      this.targetId = null;
    }

    toggle(targetId = null) {
      if (this.isOpen && (targetId || null) === this.targetId) this.close();
      else this.open(targetId);
    }

    destroy() {
      if (this.root) this.root.remove();
      this.root = null;
      this.isOpen = false;
    }

    _settingsFromObject(obj) {
      return {
        fontSlug: obj.data.fontSlug,
        fontSize: obj.data.fontSize,
        weight: obj.data.weight,
        color: obj.color,
        opacity: obj.opacity,
        lineSpacing: obj.data.lineSpacing,
        letterSpacing: obj.data.letterSpacing,
        align: obj.data.align,
        mode: obj.data.mode,
        variation: obj.data.variation,
        inkTexture: obj.data.inkTexture
      };
    }

    // -----------------------------------------------------------------------
    // DOM
    // -----------------------------------------------------------------------

    _build() {
      const root = el('section', 'hfp');
      root.id = PANEL_ID;
      root.hidden = true;
      root.setAttribute('role', 'dialog');
      root.setAttribute('aria-label', 'Handwriting font picker');
      root.innerHTML = `
        <header class="hfp__head">
          <div class="hfp__title">
            <span class="hfp__badge">✍</span>
            <span>Handwriting</span>
          </div>
          <div class="hfp__head-actions">
            <button class="hfp__icon" type="button" data-act="close" title="Close (Esc)" aria-label="Close font picker">✕</button>
          </div>
        </header>

        <div class="hfp__search">
          <input type="search" placeholder="Search fonts…" aria-label="Search handwriting fonts" spellcheck="false">
        </div>

        <nav class="hfp__tabs" role="tablist" aria-label="Font views">
          <button class="hfp__tab is-active" type="button" role="tab" data-tab="all">All</button>
          <button class="hfp__tab" type="button" role="tab" data-tab="recent">Recent</button>
          <button class="hfp__tab" type="button" role="tab" data-tab="favorite">Favourites</button>
        </nav>

        <nav class="hfp__cats" aria-label="Font categories"></nav>

        <div class="hfp__list" role="listbox" aria-label="Handwriting fonts"></div>

        <div class="hfp__preview">
          <span class="hfp__preview-label">Preview</span>
          <div class="hfp__preview-text" aria-live="polite"></div>
        </div>

        <div class="hfp__controls">
          <label class="hfp__field">
            <span>Size</span>
            <input type="range" data-ctl="fontSize" min="8" max="96" step="1">
            <output data-out="fontSize"></output>
          </label>
          <label class="hfp__field">
            <span>Weight</span>
            <select data-ctl="weight"></select>
          </label>
          <label class="hfp__field">
            <span>Opacity</span>
            <input type="range" data-ctl="opacity" min="0.1" max="1" step="0.05">
            <output data-out="opacity"></output>
          </label>
          <label class="hfp__field">
            <span>Line spacing</span>
            <input type="range" data-ctl="lineSpacing" min="0.9" max="2.4" step="0.02">
            <output data-out="lineSpacing"></output>
          </label>
          <label class="hfp__field">
            <span>Character spacing</span>
            <input type="range" data-ctl="letterSpacing" min="-0.06" max="0.3" step="0.005">
            <output data-out="letterSpacing"></output>
          </label>
          <label class="hfp__field">
            <span>Variation</span>
            <input type="range" data-ctl="variation" min="0" max="1" step="0.05">
            <output data-out="variation"></output>
          </label>

          <div class="hfp__row">
            <div class="hfp__swatches" role="group" aria-label="Ink colour"></div>
            <label class="hfp__custom" title="Custom ink colour">
              <input type="color" data-ctl="color" aria-label="Custom ink colour">
            </label>
          </div>

          <div class="hfp__row hfp__row--split">
            <div class="hfp__seg" role="group" aria-label="Alignment">
              <button type="button" data-align="left" title="Align left">≡</button>
              <button type="button" data-align="center" title="Align centre">≡</button>
              <button type="button" data-align="right" title="Align right">≡</button>
            </div>
            <div class="hfp__seg" role="group" aria-label="Rendering mode">
              <button type="button" data-mode="exact" title="Exact typography">Exact</button>
              <button type="button" data-mode="natural" title="Natural handwriting">Natural</button>
            </div>
          </div>

          <label class="hfp__toggle">
            <input type="checkbox" data-ctl="inkTexture">
            <span>Ink texture</span>
          </label>
        </div>

        <footer class="hfp__foot">
          <span class="hfp__hint" data-hint>Click the page with the ✍ tool to write.</span>
          <button class="hfp__apply" type="button" data-act="apply">Apply</button>
        </footer>
      `;

      this.portal.appendChild(root);
      this.root = root;
      this._bind();
    }

    _bind() {
      const root = this.root;

      root.addEventListener('pointerdown', (e) => e.stopPropagation());
      root.addEventListener('click', (e) => e.stopPropagation());
      root.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });

      this._escaped = (e) => {
        if (e.key === 'Escape' && this.isOpen) {
          this.close();
          e.stopPropagation();
        }
      };
      document.addEventListener('keydown', this._escaped, true);

      root.addEventListener('click', (e) => {
        const t = e.target;
        if (t.closest('[data-act="close"]')) return this.close();
        if (t.closest('[data-act="apply"]')) return this._apply();

        const tab = t.closest('[data-tab]');
        if (tab) {
          this.filter.tab = tab.dataset.tab;
          this._renderTabs();
          this._renderList();
          return;
        }

        const cat = t.closest('[data-cat]');
        if (cat) {
          this.filter.category = cat.dataset.cat;
          this._renderCats();
          this._renderList();
          return;
        }

        const fav = t.closest('[data-fav]');
        if (fav) {
          HF.toggleFavorite(fav.dataset.fav);
          this._renderList();
          return;
        }

        const row = t.closest('[data-slug]');
        if (row) {
          this._selectFont(row.dataset.slug);
          return;
        }

        const align = t.closest('[data-align]');
        if (align) {
          this._set('align', align.dataset.align);
          return;
        }

        const mode = t.closest('[data-mode]');
        if (mode) {
          this._set('mode', mode.dataset.mode);
          return;
        }

        const swatch = t.closest('[data-color]');
        if (swatch) {
          this._set('color', swatch.dataset.color);
        }
      });

      const search = root.querySelector('.hfp__search input');
      search.addEventListener('input', () => {
        this.filter.query = search.value.trim().toLowerCase();
        this._renderList();
      });

      root.querySelectorAll('[data-ctl]').forEach((input) => {
        const key = input.dataset.ctl;
        const evt = input.type === 'checkbox' ? 'change' : 'input';
        input.addEventListener(evt, () => {
          let value;
          if (input.type === 'checkbox') value = input.checked;
          else if (input.type === 'color') value = input.value;
          else if (input.type === 'range') value = Number(input.value);
          else value = input.value;
          this._set(key, value);
        });
      });
    }

    // -----------------------------------------------------------------------
    // Rendering
    // -----------------------------------------------------------------------

    _renderAll() {
      this._renderCats();
      this._renderTabs();
      this._renderList();
      this._renderControls();
      this._renderPreview();
    }

    _renderTabs() {
      this.root.querySelectorAll('[data-tab]').forEach((b) => {
        const on = b.dataset.tab === this.filter.tab;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-selected', String(on));
      });
    }

    _renderCats() {
      const holder = this.root.querySelector('.hfp__cats');
      const cats = [{ id: 'all', label: 'All styles' }].concat(HF.CATEGORIES);
      holder.replaceChildren(
        ...cats.map((c) => {
          const b = el('button', 'hfp__cat', c.label);
          b.type = 'button';
          b.dataset.cat = c.id;
          b.classList.toggle('is-active', c.id === this.filter.category);
          b.setAttribute('aria-pressed', String(c.id === this.filter.category));
          return b;
        })
      );
    }

    _visibleFonts() {
      const { category, query, tab } = this.filter;
      let list = HF.CATALOG.fonts.slice();
      if (tab === 'recent') {
        const recents = HF.recents();
        list = recents.map((s) => HF.bySlug(s)).filter(Boolean);
        if (!list.length) return [];
      } else if (tab === 'favorite') {
        const favs = HF.favorites();
        list = favs.map((s) => HF.bySlug(s)).filter(Boolean);
        if (!list.length) return [];
      }
      if (category !== 'all') list = list.filter((f) => f.category === category);
      if (query) {
        list = list.filter((f) => {
          const catLabel = (HF.CATEGORIES.find((c) => c.id === f.category) || {}).label || '';
          return `${f.family} ${catLabel} ${f.slug}`.toLowerCase().includes(query);
        });
      }
      return list;
    }

    _renderList() {
      const holder = this.root.querySelector('.hfp__list');
      const fonts = this._visibleFonts();
      if (!fonts.length) {
        const empty = el('p', 'hfp__empty',
          this.filter.tab === 'recent'
            ? 'No recently used fonts yet — pick one and it will appear here.'
            : this.filter.tab === 'favorite'
              ? 'No favourites yet — tap the star on any font.'
              : 'No fonts match that search.');
        holder.replaceChildren(empty);
        return;
      }

      const rows = fonts.map((font) => {
        const row = el('div', 'hfp__font');
        row.dataset.slug = font.slug;
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(font.slug === this.settings.fontSlug));
        if (font.slug === this.settings.fontSlug) row.classList.add('is-active');

        const meta = el('div', 'hfp__font-meta');
        const name = el('span', 'hfp__font-name', font.family);
        const cat = HF.CATEGORIES.find((c) => c.id === font.category);
        const tag = el('span', 'hfp__font-cat', cat ? cat.label : font.category);
        meta.append(name, tag);

        const sample = el('div', 'hfp__font-sample', HF.SAMPLE);
        sample.style.fontFamily = `"${HF.cssFamily(font.slug)}", cursive`;
        sample.style.fontWeight = String(font.defaultWeight || 400);

        const star = el('button', 'hfp__star', HF.isFavorite(font.slug) ? '★' : '☆');
        star.type = 'button';
        star.dataset.fav = font.slug;
        star.setAttribute('aria-label', `${HF.isFavorite(font.slug) ? 'Remove' : 'Add'} ${font.family} ${HF.isFavorite(font.slug) ? 'from' : 'to'} favourites`);
        star.classList.toggle('is-on', HF.isFavorite(font.slug));

        row.append(meta, sample, star);
        return row;
      });
      holder.replaceChildren(...rows);

      // Load the real faces for the visible rows only. The sample is laid out
      // immediately in the fallback so the list never looks empty, then the
      // face swaps in without a layout jump (same metrics box).
      const slugs = new Set(fonts.map((f) => f.slug));
      const active = new Set([this.settings.fontSlug]);
      HF.recents().forEach((s) => active.add(s));
      HF.favorites().forEach((s) => active.add(s));
      for (const slug of HF.CATALOG.fonts.map((f) => f.slug)) {
        if (slugs.has(slug) || active.has(slug)) void HF.loadFamily(slug);
      }
    }

    _renderControls() {
      const s = this.settings;
      const setRange = (key) => {
        const input = this.root.querySelector(`[data-ctl="${key}"]`);
        const out = this.root.querySelector(`[data-out="${key}"]`);
        if (input) input.value = String(s[key]);
        if (out) {
          if (key === 'opacity') out.textContent = `${Math.round(s[key] * 100)}%`;
          else if (key === 'lineSpacing') out.textContent = `${Number(s[key]).toFixed(2)}×`;
          else if (key === 'letterSpacing') out.textContent = `${Math.round(s[key] * 1000) / 1000}em`;
          else if (key === 'variation') out.textContent = `${Math.round(s[key] * 100)}%`;
          else out.textContent = String(Math.round(s[key]));
        }
      };
      ['fontSize', 'opacity', 'lineSpacing', 'letterSpacing', 'variation'].forEach(setRange);

      const weightSel = this.root.querySelector('[data-ctl="weight"]');
      const weights = HF.weightsFor(s.fontSlug);
      const options = [];
      for (let w = weights[0]; w <= weights[weights.length - 1] || options.length === 0; w += 100) {
        options.push(w);
      }
      const unique = Array.from(new Set(weights.concat(options))).sort((a, b) => a - b);
      weightSel.replaceChildren(
        ...unique.map((w) => {
          const o = el('option', null, String(w));
          o.value = String(w);
          return o;
        })
      );
      weightSel.value = String(HF.supportsWeight(s.fontSlug, s.weight) ? s.weight : weights[0]);
      if (weightSel.value) s.weight = Number(weightSel.value);
      weightSel.disabled = unique.length <= 1;

      this.root.querySelector('[data-ctl="color"]').value = s.color;
      this.root.querySelector('[data-ctl="inkTexture"]').checked = Boolean(s.inkTexture);

      const swatches = this.root.querySelector('.hfp__swatches');
      swatches.replaceChildren(
        ...M.PALETTE.map((p) => {
          const b = el('button', 'hfp__swatch');
          b.type = 'button';
          b.dataset.color = p.value;
          b.style.setProperty('--sw', p.value);
          b.title = p.label;
          b.setAttribute('aria-label', p.label);
          b.classList.toggle('is-active', p.value.toLowerCase() === String(s.color).toLowerCase());
          return b;
        })
      );

      this.root.querySelectorAll('[data-align]').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.align === s.align);
      });
      this.root.querySelectorAll('[data-mode]').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.mode === s.mode);
      });

      const hint = this.root.querySelector('[data-hint]');
      const obj = this.targetId ? this.engine.getHandwriting(this.targetId) : null;
      hint.textContent = obj
        ? `Editing page ${obj.page} · ${obj.data.fontFamily || HF.bySlug(obj.data.fontSlug).family}`
        : 'Click the page with the ✍ tool to write.';

      const apply = this.root.querySelector('[data-act="apply"]');
      apply.textContent = obj ? 'Apply to selection' : 'Use these settings';
    }

    _renderPreview() {
      const preview = this.root.querySelector('.hfp__preview-text');
      const font = HF.bySlug(this.settings.fontSlug) || HF.defaultFont();
      const s = this.settings;
      const sample = (this.targetId && this.engine.getHandwriting(this.targetId)?.data.text) || HF.SAMPLE;

      preview.style.fontFamily = `"${HF.cssFamily(font.slug)}", cursive`;
      preview.style.fontWeight = String(HF.supportsWeight(font.slug, s.weight) ? s.weight : font.defaultWeight);
      preview.style.fontSize = `${Math.max(13, Math.min(34, Number(s.fontSize) * 1.1))}px`;
      preview.style.lineHeight = String(s.lineSpacing);
      preview.style.letterSpacing = `${s.letterSpacing}em`;
      preview.style.color = s.color;
      preview.style.opacity = String(s.opacity);
      preview.style.textAlign = s.align;
      preview.dataset.mode = s.mode;
      preview.dataset.ink = s.inkTexture ? 'textured' : 'flat';
      preview.textContent = sample;
      void HF.loadFamily(font.slug).then(() => {
        if (!this.root || !this.isOpen) return;
        preview.style.fontFamily = `"${HF.cssFamily(font.slug)}", cursive`;
      });
    }

    // -----------------------------------------------------------------------
    // Mutations
    // -----------------------------------------------------------------------

    _selectFont(slug) {
      const font = HF.bySlug(slug);
      if (!font) return;
      this.settings.fontSlug = slug;
      if (!HF.supportsWeight(slug, this.settings.weight)) this.settings.weight = font.defaultWeight || 400;
      HF.pushRecent(slug);
      this.settings = HF.saveSettings(this.settings);
      this._renderList();
      this._renderControls();
      this._renderPreview();
      this._pushToTarget();
    }

    _set(key, value) {
      this.settings[key] = value;
      this.settings = HF.saveSettings(this.settings);
      if (key === 'align') this._renderControls();
      if (key === 'mode' || key === 'inkTexture' || key === 'color') this._renderControls();
      if (['fontSize', 'opacity', 'lineSpacing', 'letterSpacing', 'variation'].includes(key)) {
        this._renderControls();
      }
      this._renderPreview();
      this._pushToTarget();
    }

    /** Live-apply while an object is selected; otherwise only default settings. */
    _pushToTarget() {
      if (!this.targetId) return;
      const obj = this.engine.getHandwriting(this.targetId);
      if (!obj) return;
      const s = this.settings;
      const font = HF.bySlug(s.fontSlug);
      this.engine.updateHandwriting(this.targetId, {
        fontSlug: s.fontSlug,
        fontFamily: font ? font.family : null,
        fontFile: font ? (HF.fileFor(font, s.weight) || {}).path || null : null,
        fontSize: Number(s.fontSize),
        weight: Number(s.weight),
        lineSpacing: Number(s.lineSpacing),
        letterSpacing: Number(s.letterSpacing),
        align: s.align,
        mode: s.mode,
        variation: Number(s.variation),
        inkTexture: Boolean(s.inkTexture),
        color: s.color,
        opacity: Number(s.opacity)
      }, { history: false });
    }

    _apply() {
      const s = this.settings;
      const font = HF.bySlug(s.fontSlug);
      HF.pushRecent(s.fontSlug);
      HF.saveSettings(s);
      if (this.onApply) {
        this.onApply({
          fontSlug: s.fontSlug,
          fontFamily: font ? font.family : null,
          fontFile: font ? (HF.fileFor(font, s.weight) || {}).path || null : null,
          fontSize: Number(s.fontSize),
          weight: Number(s.weight),
          lineSpacing: Number(s.lineSpacing),
          letterSpacing: Number(s.letterSpacing),
          align: s.align,
          mode: s.mode,
          variation: Number(s.variation),
          inkTexture: Boolean(s.inkTexture),
          color: s.color,
          opacity: Number(s.opacity)
        }, this.targetId);
      }
      if (this.targetId) {
        this.engine.commitHandwritingStyle(this.targetId);
        this.close();
      }
    }

    // -----------------------------------------------------------------------
    // Placement
    // -----------------------------------------------------------------------

    _position() {
      const root = this.root;
      if (!root) return;
      const width = 372;
      root.style.width = `${width}px`;
      const margin = 12;
      const top = Math.max(margin, Math.min(96, window.innerHeight - 520));
      const host = document.getElementById('reader');
      const hostRect = host ? host.getBoundingClientRect() : { left: 0, right: window.innerWidth };
      const left = Math.max(margin, Math.min(hostRect.right - width - 20, window.innerWidth - width - margin));
      root.style.left = `${left}px`;
      root.style.top = `${top}px`;
      root.style.maxHeight = `${Math.max(320, window.innerHeight - top - margin)}px`;
    }
  }

  const api = { HandwritingFontPicker };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    window.HandwritingFontPicker = api;
  }
})();
