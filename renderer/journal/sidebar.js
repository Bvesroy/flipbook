/* ============================================================================
   Journal Studio Sidebar: Notebooks, Collections, Pages & Navigation.

   Provides a clean, collapsible navigation rail for the full-screen Journal
   Studio:
     - Notebooks grouped by Collection (with filter + quick switch)
     - Pages with live-painted thumbnails, drag-and-drop reordering, insert,
       duplicate, delete, and bookmark toggle
     - Navigation tabs: Contents (TOC), Bookmarks, and In-Journal Search
   ========================================================================== */
(() => {
  'use strict';

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function btn(label, className, onClick, title) {
    const node = el('button', className || 'jbtn jbtn--small', label);
    node.type = 'button';
    if (title) {
      node.title = title;
      node.setAttribute('aria-label', title);
    }
    node.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick(e);
    });
    return node;
  }

  function create(options = {}) {
    const {
      container,
      api,
      getDoc,
      getJournals,
      getPageNumber,
      onSelectJournal,
      onSelectPage,
      onInsertPage,
      onDuplicatePage,
      onDeletePage,
      onReorderPages,
      onToggleBookmark,
      onSetCollection,
      onNewJournal
    } = options;

    let activeTab = 'pages'; // 'notebooks' | 'pages' | 'nav'
    let searchQuery = '';
    let searchResults = [];
    let searchReqId = 0;
    let dragFromIndex = null;
    let collectionPickerOpen = false;

    function paintThumb(canvas, doc, page, index) {
      const R = window.JournalPageRenderer;
      const M = window.JournalModel;
      if (!canvas || !R || !M) return;
      const format = M.formatOf(doc && doc.format);
      const w = 72;
      const h = Math.max(56, Math.round(w * (format.height / format.width)));
      canvas.width = w * 2;
      canvas.height = h * 2;
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const safePage = { ...(page || {}), paper: (page && page.paper) || (doc && doc.paper) };
      R.draw(ctx, { page: safePage, index, width: canvas.width, height: canvas.height });
    }

    function pagePreviewLabel(page) {
      if (!page) return 'Blank page';
      if (Array.isArray(page.text)) {
        const first = page.text.find((b) => b && b.text && String(b.text).trim());
        if (first) return String(first.text).trim().slice(0, 40);
      }
      if (Array.isArray(page.stickyNotes) && page.stickyNotes[0] && page.stickyNotes[0].text) {
        return String(page.stickyNotes[0].text).trim().slice(0, 40);
      }
      if (Array.isArray(page.strokes) && page.strokes.length) return 'Sketch';
      if (Array.isArray(page.embeds) && page.embeds.length) return 'Media';
      return 'Blank page';
    }

    function localSearchPages(doc, query) {
      const q = String(query || '').trim().toLowerCase();
      if (!q || !doc || !Array.isArray(doc.pages)) return [];
      const hits = [];
      doc.pages.forEach((page, idx) => {
        const parts = [];
        for (const b of page?.text || []) {
          if (b && b.text) parts.push(String(b.text));
        }
        for (const n of page?.stickyNotes || []) {
          if (n && n.text) parts.push(String(n.text));
        }
        const hay = parts.join(' ');
        const pos = hay.toLowerCase().indexOf(q);
        if (pos !== -1) {
          const start = Math.max(0, pos - 20);
          const excerpt = hay.slice(start, start + 60).trim();
          hits.push({ page: idx + 1, excerpt });
        }
      });
      return hits;
    }

    function renderNotebooks(body, doc) {
      const journals = (typeof getJournals === 'function' ? getJournals() : []) || [];
      const groups = new Map();
      for (const j of journals) {
        const col = (j.collection && String(j.collection).trim()) || 'General';
        if (!groups.has(col)) groups.set(col, []);
        groups.get(col).push(j);
      }

      const topRow = el('div', 'jsidebar__row');
      if (typeof onNewJournal === 'function') {
        topRow.appendChild(btn('+ New Notebook', 'jbtn jbtn--small jbtn--primary', onNewJournal));
      }
      if (doc && typeof onSetCollection === 'function') {
        const colBtn = btn(
          'Move Collection',
          `jbtn jbtn--small${collectionPickerOpen ? ' is-active' : ''}`,
          () => {
            collectionPickerOpen = !collectionPickerOpen;
            render();
          }
        );
        colBtn.setAttribute('aria-expanded', collectionPickerOpen ? 'true' : 'false');
        topRow.appendChild(colBtn);
      }
      body.appendChild(topRow);

      if (collectionPickerOpen && doc && typeof onSetCollection === 'function') {
        const picker = el('div', 'jsidebar__group jsidebar__collection-picker');
        picker.setAttribute('role', 'region');
        picker.setAttribute('aria-label', 'Move to collection');
        picker.appendChild(el('div', 'jsidebar__group-title', 'Move to Collection'));

        const currentCol = (doc.collection && String(doc.collection).trim()) || 'General';
        const existingCols = Array.from(new Set(['General', ...groups.keys()]));
        const chips = el('div', 'jsidebar__row');
        for (const colName of existingCols) {
          const chip = btn(
            colName,
            `jbtn jbtn--tiny${colName === currentCol ? ' is-active' : ''}`,
            () => {
              collectionPickerOpen = false;
              onSetCollection(doc.id, colName);
            }
          );
          chips.appendChild(chip);
        }
        picker.appendChild(chips);

        const colInput = el('input', 'jfield__input');
        colInput.type = 'text';
        colInput.placeholder = 'New or existing collection…';
        colInput.value = currentCol;
        colInput.setAttribute('aria-label', 'Collection name');

        const submitCollection = () => {
          const next = colInput.value.trim();
          if (!next) return;
          collectionPickerOpen = false;
          onSetCollection(doc.id, next);
        };

        colInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            submitCollection();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            collectionPickerOpen = false;
            render();
          }
        });
        picker.appendChild(colInput);

        const pickerActions = el('div', 'jsidebar__row');
        pickerActions.appendChild(btn('Move', 'jbtn jbtn--small jbtn--primary', submitCollection));
        pickerActions.appendChild(
          btn('Cancel', 'jbtn jbtn--small jbtn--quiet', () => {
            collectionPickerOpen = false;
            render();
          })
        );
        picker.appendChild(pickerActions);
        body.appendChild(picker);

        setTimeout(() => {
          colInput.focus();
          colInput.select();
        }, 10);
      }

      if (!journals.length) {
        body.appendChild(el('p', 'jsidebar__empty', 'No notebooks yet.'));
        return;
      }

      for (const [colName, items] of groups.entries()) {
        const sec = el('div', 'jsidebar__group');
        sec.appendChild(el('div', 'jsidebar__group-title', `${colName} (${items.length})`));
        for (const item of items) {
          const active = doc && doc.id === item.id;
          const row = el('button', `jsidebar__item${active ? ' is-active' : ''}`);
          row.type = 'button';
          const title = el('span', 'jsidebar__item-title', item.title || 'Untitled');
          const meta = el('span', 'jsidebar__item-meta', `${item.pageCount || 1}p`);
          row.appendChild(title);
          row.appendChild(meta);
          row.addEventListener('click', () => {
            if (typeof onSelectJournal === 'function') onSelectJournal(item.id);
          });
          sec.appendChild(row);
        }
        body.appendChild(sec);
      }
    }

    function renderPages(body, doc) {
      if (!doc || !Array.isArray(doc.pages)) {
        body.appendChild(el('p', 'jsidebar__empty', 'Open a journal to manage pages.'));
        return;
      }
      const currentPage = typeof getPageNumber === 'function' ? getPageNumber() : 1;
      const bookmarks = new Set(Array.isArray(doc.bookmarks) ? doc.bookmarks : []);

      const actions = el('div', 'jsidebar__row');
      actions.appendChild(btn('+ Page', 'jbtn jbtn--small jbtn--primary', () => onInsertPage && onInsertPage(currentPage), 'Insert page after current'));
      actions.appendChild(btn('Duplicate', 'jbtn jbtn--small', () => onDuplicatePage && onDuplicatePage(currentPage), 'Duplicate current page'));
      actions.appendChild(
        btn(bookmarks.has(currentPage) ? '★' : '☆', 'jbtn jbtn--small', () => onToggleBookmark && onToggleBookmark(currentPage), 'Toggle bookmark')
      );
      body.appendChild(actions);

      const list = el('div', 'jsidebar__pages');
      doc.pages.forEach((page, idx) => {
        const pageNum = idx + 1;
        const isActive = pageNum === currentPage;
        const card = el('div', `jsidebar__page${isActive ? ' is-active' : ''}`);
        card.draggable = true;
        card.dataset.pageIndex = String(idx);

        card.addEventListener('dragstart', (e) => {
          dragFromIndex = idx;
          card.classList.add('is-dragging');
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', String(idx));
          }
        });
        card.addEventListener('dragend', () => {
          dragFromIndex = null;
          card.classList.remove('is-dragging');
          list.querySelectorAll('.is-drop-target').forEach((n) => n.classList.remove('is-drop-target'));
        });
        card.addEventListener('dragover', (e) => {
          e.preventDefault();
          card.classList.add('is-drop-target');
        });
        card.addEventListener('dragleave', () => {
          card.classList.remove('is-drop-target');
        });
        card.addEventListener('drop', (e) => {
          e.preventDefault();
          card.classList.remove('is-drop-target');
          if (dragFromIndex != null && dragFromIndex !== idx && typeof onReorderPages === 'function') {
            onReorderPages(dragFromIndex, idx);
          }
          dragFromIndex = null;
        });

        card.addEventListener('click', () => {
          if (typeof onSelectPage === 'function') onSelectPage(pageNum);
        });

        const canvas = el('canvas', 'jsidebar__thumb');
        paintThumb(canvas, doc, page, idx);
        card.appendChild(canvas);

        const info = el('div', 'jsidebar__page-info');
        const label = el('div', 'jsidebar__page-num', `Page ${pageNum}${bookmarks.has(pageNum) ? ' ★' : ''}`);
        const preview = el('div', 'jsidebar__page-preview', pagePreviewLabel(page));
        info.appendChild(label);
        info.appendChild(preview);

        const pageTools = el('div', 'jsidebar__page-tools');
        pageTools.appendChild(btn('★', `jbtn jbtn--tiny${bookmarks.has(pageNum) ? ' is-bookmarked' : ''}`, () => onToggleBookmark && onToggleBookmark(pageNum), 'Bookmark page'));
        pageTools.appendChild(btn('⧉', 'jbtn jbtn--tiny', () => onDuplicatePage && onDuplicatePage(pageNum), 'Duplicate page'));
        const delBtn = btn('×', 'jbtn jbtn--tiny jbtn--danger', () => onDeletePage && onDeletePage(pageNum), 'Delete page');
        if (doc.pages.length <= 1) delBtn.disabled = true;
        pageTools.appendChild(delBtn);
        info.appendChild(pageTools);

        card.appendChild(info);
        list.appendChild(card);
      });
      body.appendChild(list);
    }

    function renderNavResults(resultsHost, doc) {
      resultsHost.replaceChildren();
      if (searchQuery.trim()) {
        const sec = el('div', 'jsidebar__group');
        sec.appendChild(el('div', 'jsidebar__group-title', `Matches (${searchResults.length})`));
        if (!searchResults.length) {
          sec.appendChild(el('p', 'jsidebar__empty', 'No matches found.'));
        } else {
          for (const hit of searchResults) {
            const row = el('button', 'jsidebar__item');
            row.type = 'button';
            row.appendChild(el('span', 'jsidebar__item-title', hit.excerpt || `Page ${hit.page}`));
            row.appendChild(el('span', 'jsidebar__item-meta', `p.${hit.page}`));
            row.addEventListener('click', () => onSelectPage && onSelectPage(hit.page));
            sec.appendChild(row);
          }
        }
        resultsHost.appendChild(sec);
      }

      // Contents (TOC)
      const toc = window.JournalModel ? window.JournalModel.tocOf(doc) : (doc.toc || []);
      const tocSec = el('div', 'jsidebar__group');
      tocSec.appendChild(el('div', 'jsidebar__group-title', `Contents (${toc.length})`));
      if (!toc.length) {
        tocSec.appendChild(el('p', 'jsidebar__empty', 'Add headings to build contents.'));
      } else {
        for (const item of toc) {
          const row = el('button', 'jsidebar__item');
          row.type = 'button';
          row.appendChild(el('span', 'jsidebar__item-title', item.title || `Page ${item.page}`));
          row.appendChild(el('span', 'jsidebar__item-meta', `p.${item.page}`));
          row.addEventListener('click', () => onSelectPage && onSelectPage(item.page));
          tocSec.appendChild(row);
        }
      }
      resultsHost.appendChild(tocSec);

      // Bookmarks
      const bms = (Array.isArray(doc.bookmarks) ? doc.bookmarks.slice() : []).sort((a, b) => a - b);
      const bmSec = el('div', 'jsidebar__group');
      bmSec.appendChild(el('div', 'jsidebar__group-title', `Bookmarks (${bms.length})`));
      if (!bms.length) {
        bmSec.appendChild(el('p', 'jsidebar__empty', 'No bookmarked pages yet.'));
      } else {
        for (const p of bms) {
          const row = el('button', 'jsidebar__item');
          row.type = 'button';
          row.appendChild(el('span', 'jsidebar__item-title', `Page ${p}`));
          row.appendChild(el('span', 'jsidebar__item-meta', '★'));
          row.addEventListener('click', () => onSelectPage && onSelectPage(p));
          bmSec.appendChild(row);
        }
      }
      resultsHost.appendChild(bmSec);
    }

    function renderNav(body, doc) {
      if (!doc) {
        body.appendChild(el('p', 'jsidebar__empty', 'Open a journal to browse contents.'));
        return;
      }
      const searchBox = el('div', 'jsidebar__search');
      const input = el('input', 'jfield__input');
      input.type = 'search';
      input.placeholder = 'Search in journal…';
      input.setAttribute('aria-label', 'Search in journal');
      input.value = searchQuery;

      const resultsHost = el('div', 'jsidebar__nav-results');

      input.addEventListener('input', async () => {
        searchQuery = input.value;
        const reqId = ++searchReqId;
        const trimmed = searchQuery.trim();
        if (!trimmed) {
          searchResults = [];
          renderNavResults(resultsHost, doc);
          return;
        }
        try {
          const jApi = typeof api === 'function' ? api() : null;
          if (jApi && typeof jApi.search === 'function') {
            const res = await jApi.search(doc.id, trimmed);
            if (reqId !== searchReqId) return;
            searchResults = Array.isArray(res) ? res : (res && res.results) || [];
          } else {
            searchResults = localSearchPages(doc, trimmed);
          }
        } catch (_) {
          if (reqId !== searchReqId) return;
          searchResults = localSearchPages(doc, trimmed);
        }
        renderNavResults(resultsHost, doc);
      });
      searchBox.appendChild(input);
      body.appendChild(searchBox);
      renderNavResults(resultsHost, doc);
      body.appendChild(resultsHost);
    }

    function render() {
      if (!container) return;
      container.replaceChildren();

      const tabs = el('div', 'jsidebar__tabs');
      for (const [id, label] of [['pages', 'Pages'], ['notebooks', 'Notebooks'], ['nav', 'Contents']]) {
        const t = el('button', `jsidebar__tab${activeTab === id ? ' is-active' : ''}`, label);
        t.type = 'button';
        t.addEventListener('click', () => {
          activeTab = id;
          render();
        });
        tabs.appendChild(t);
      }
      container.appendChild(tabs);

      const body = el('div', 'jsidebar__body');
      const doc = typeof getDoc === 'function' ? getDoc() : null;
      if (activeTab === 'notebooks') renderNotebooks(body, doc);
      else if (activeTab === 'nav') renderNav(body, doc);
      else renderPages(body, doc);
      container.appendChild(body);
    }

    render();
    return {
      render,
      setTab(tab) {
        if (['pages', 'notebooks', 'nav'].includes(tab)) {
          activeTab = tab;
          render();
        }
      },
      destroy() {
        if (container) container.replaceChildren();
      }
    };
  }

  window.JournalSidebar = { create };
})();
