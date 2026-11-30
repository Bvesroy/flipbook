/* ============================================================================
   renderer/reader/page-context-menu.js
   Reader page right-click context menu component.
   Exposes window.FlipbookPageContextMenu (and module.exports for tests).
   ============================================================================ */
(() => {
  'use strict';

  const VIEW_MODES = Object.freeze([
    { id: 'single', label: 'Single Page View' },
    { id: 'double', label: 'Double Page View' },
    { id: 'book', label: 'Page / Book Flip View' },
    { id: 'scroll', label: 'Single Continuous Space Mode' }
  ]);

  const VIEWPORT_MARGIN = 8;

  const ICONS = {
    annotations: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M11.5 2.5a1.4 1.4 0 0 1 2 2L5.2 12.8 2 13.8l1-3.2 8.5-8.1Z"/><path d="M9.8 4.2l2 2"/></svg>',
    note: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 2.5h9a1 1 0 0 1 1 1v6.8L10.3 13.5H3.5a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Z"/><path d="M10 13.5v-3.2h3.2"/></svg>',
    highlight: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 2.5l4 4-6.2 6.2H3.3v-4l6.2-6.2Z"/><path d="M2.5 14h11"/></svg>',
    single: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="2" width="9" height="12" rx="1.4"/></svg>',
    double: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.5" y="2.5" width="6" height="11" rx="1"/><rect x="8.5" y="2.5" width="6" height="11" rx="1"/></svg>',
    book: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3.5c-1.8-1-4.2-1-6 0v9.5c1.8-1 4.2-1 6 0 1.8-1 4.2-1 6 0V3.5c-1.8-1-4.2-1-6 0Z"/><path d="M8 3.5v9.5"/></svg>',
    scroll: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="1.5" width="8" height="5" rx="1"/><rect x="4" y="8.5" width="8" height="6" rx="1"/></svg>',
    academyNote: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.5 1.8 5.6 8 8.7l6.2-3.1L8 2.5Z"/><path d="M4.2 7v3.6c0 1.2 1.7 2.2 3.8 2.2s3.8-1 3.8-2.2V7"/></svg>',
    academyLink: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6.6 9.4a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2l-1.1 1.1"/><path d="M9.4 6.6a3 3 0 0 0-4.2 0l-2 2a3 3 0 0 0 4.2 4.2l1.1-1.1"/></svg>',
    check: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.2 8.4l3.1 3.1 6.5-6.8"/></svg>'
  };

  let activeMenu = null;

  /**
   * Clamp menu coordinates within viewport bounds.
   */
  function clampPosition(x, y, width, height, viewportWidth, viewportHeight, margin = VIEWPORT_MARGIN) {
    const safeW = Math.max(0, Number(width) || 0);
    const safeH = Math.max(0, Number(height) || 0);
    const vw = Math.max(margin * 2, Number(viewportWidth) || 0);
    const vh = Math.max(margin * 2, Number(viewportHeight) || 0);
    const maxX = Math.max(margin, vw - safeW - margin);
    const maxY = Math.max(margin, vh - safeH - margin);
    const left = Math.max(margin, Math.min(Number(x) || 0, maxX));
    const top = Math.max(margin, Math.min(Number(y) || 0, maxY));
    return { left, top };
  }

  /**
   * Build structured item descriptors for the reader page context menu.
   */
  function buildItems(options = {}) {
    const currentViewMode = options.currentViewMode || 'book';
    const annotationsOpen = Boolean(options.annotationsOpen);
    const pageNumber = Number.isFinite(Number(options.pageNumber)) && Number(options.pageNumber) > 0
      ? Number(options.pageNumber)
      : null;

    const annotationItems = [
      {
        type: 'action',
        id: 'annotations',
        label: annotationsOpen ? 'Hide Annotations' : 'Annotations',
        icon: 'annotations',
        active: annotationsOpen,
        role: 'menuitemcheckbox'
      },
      {
        type: 'action',
        id: 'add-note',
        label: pageNumber ? `Add Note (Page ${pageNumber})` : 'Add Note on Page',
        icon: 'note',
        active: false,
        role: 'menuitem'
      },
      {
        type: 'action',
        id: 'highlight',
        label: pageNumber ? `Highlight (Page ${pageNumber})` : 'Highlight on Page',
        icon: 'highlight',
        active: false,
        role: 'menuitem'
      }
    ];

    const academyItems = [
      {
        type: 'action',
        id: 'academy-save-note',
        label: 'Save to Academy Course Note',
        icon: 'academyNote',
        active: false,
        role: 'menuitem'
      },
      {
        type: 'action',
        id: 'academy-link-lesson',
        label: pageNumber ? `Link Page ${pageNumber} to Academy Lesson` : 'Link Page to Academy Lesson',
        icon: 'academyLink',
        active: false,
        role: 'menuitem'
      }
    ];

    const viewModeItems = VIEW_MODES.map((mode) => ({
      type: 'view-mode',
      id: `view:${mode.id}`,
      viewMode: mode.id,
      label: mode.label,
      icon: mode.id,
      active: currentViewMode === mode.id,
      role: 'menuitemradio'
    }));

    return {
      pageNumber,
      currentViewMode,
      annotationsOpen,
      annotationItems,
      academyItems,
      viewModeItems
    };
  }

  function createSvgSpan(className, svgMarkup) {
    const span = document.createElement('span');
    span.className = className;
    span.setAttribute('aria-hidden', 'true');
    span.innerHTML = svgMarkup || '';
    return span;
  }

  function createMenuItemElement(descriptor, onActivate) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'reader-page-menu__item';
    if (descriptor.active) btn.classList.add('is-active');
    btn.setAttribute('role', descriptor.role || 'menuitem');
    if (descriptor.role === 'menuitemradio' || descriptor.role === 'menuitemcheckbox') {
      btn.setAttribute('aria-checked', descriptor.active ? 'true' : 'false');
    }
    if (descriptor.viewMode) {
      btn.dataset.viewMode = descriptor.viewMode;
    }
    btn.dataset.action = descriptor.id;

    btn.appendChild(createSvgSpan('reader-page-menu__icon', ICONS[descriptor.icon]));

    const label = document.createElement('span');
    label.className = 'reader-page-menu__label';
    label.textContent = descriptor.label;
    btn.appendChild(label);

    btn.appendChild(createSvgSpan('reader-page-menu__check', ICONS.check));

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      onActivate(descriptor);
    });

    return btn;
  }

  function hide() {
    if (!activeMenu) return;
    const closing = activeMenu;
    activeMenu = null;
    closing.cleanup();
    if (closing.element && closing.element.parentNode) {
      closing.element.parentNode.removeChild(closing.element);
    }
    if (typeof closing.onClose === 'function') {
      try {
        closing.onClose();
      } catch (err) {
        console.error('FlipbookPageContextMenu onClose error:', err);
      }
    }
  }

  function show(options = {}) {
    if (typeof document === 'undefined') return null;

    if (options.event && options.preventDefault !== false) {
      if (typeof options.event.preventDefault === 'function') options.event.preventDefault();
      if (typeof options.event.stopPropagation === 'function') options.event.stopPropagation();
    }

    hide();

    const x = options.x != null ? options.x : (options.event ? options.event.clientX : 0);
    const y = options.y != null ? options.y : (options.event ? options.event.clientY : 0);
    const container = options.container || document.body;

    const menuEl = document.createElement('div');
    menuEl.className = 'reader-page-menu';
    menuEl.setAttribute('role', 'menu');
    menuEl.setAttribute('aria-label', 'Reader page options');
    menuEl.tabIndex = -1;

    const model = buildItems(options);

    const header = document.createElement('div');
    header.className = 'reader-page-menu__header';
    const titleSpan = document.createElement('span');
    titleSpan.textContent = 'Page';
    header.appendChild(titleSpan);
    if (model.pageNumber) {
      const badge = document.createElement('span');
      badge.className = 'reader-page-menu__page-badge';
      badge.textContent = `Page ${model.pageNumber}`;
      header.appendChild(badge);
    }
    menuEl.appendChild(header);

    const context = {
      pageNumber: model.pageNumber,
      currentViewMode: model.currentViewMode,
      annotationsOpen: model.annotationsOpen,
      x,
      y
    };

    const handleActivate = (descriptor) => {
      hide();
      try {
        if (descriptor.type === 'view-mode') {
          if (typeof options.onSelectViewMode === 'function') {
            options.onSelectViewMode(descriptor.viewMode, context);
          }
          if (typeof options.onAction === 'function') {
            options.onAction('view-mode', { ...context, viewMode: descriptor.viewMode });
          }
          return;
        }
        if (descriptor.id === 'annotations' && typeof options.onToggleAnnotations === 'function') {
          options.onToggleAnnotations(context);
        } else if (descriptor.id === 'add-note' && typeof options.onAddNote === 'function') {
          options.onAddNote(context);
        } else if (descriptor.id === 'highlight' && typeof options.onHighlightPage === 'function') {
          options.onHighlightPage(context);
        } else if (descriptor.id === 'academy-save-note') {
          if (typeof options.onSaveToAcademyNote === 'function') {
            options.onSaveToAcademyNote(context);
          } else if (typeof window !== 'undefined' && window.FlipbookAcademyReaderBridge && typeof window.FlipbookAcademyReaderBridge.saveToAcademyNote === 'function') {
            window.FlipbookAcademyReaderBridge.saveToAcademyNote(context);
          }
        } else if (descriptor.id === 'academy-link-lesson') {
          if (typeof options.onLinkToAcademyLesson === 'function') {
            options.onLinkToAcademyLesson(context);
          } else if (typeof window !== 'undefined' && window.FlipbookAcademyReaderBridge && typeof window.FlipbookAcademyReaderBridge.linkPageToAcademyLesson === 'function') {
            window.FlipbookAcademyReaderBridge.linkPageToAcademyLesson(context);
          }
        } else if (typeof options.onToggleAnnotations === 'function' && (descriptor.id === 'add-note' || descriptor.id === 'highlight')) {
          options.onToggleAnnotations({ ...context, intent: descriptor.id });
        }
        if (typeof options.onAction === 'function') {
          options.onAction(descriptor.id, context);
        }
      } catch (err) {
        console.error('FlipbookPageContextMenu action error:', err);
      }
    };

    for (const item of model.annotationItems) {
      menuEl.appendChild(createMenuItemElement(item, handleActivate));
    }

    if (model.academyItems && model.academyItems.length) {
      const acadSep = document.createElement('div');
      acadSep.className = 'reader-page-menu__sep';
      acadSep.setAttribute('role', 'separator');
      menuEl.appendChild(acadSep);

      const acadLabel = document.createElement('div');
      acadLabel.className = 'reader-page-menu__section-label';
      acadLabel.textContent = 'Academy';
      menuEl.appendChild(acadLabel);

      for (const item of model.academyItems) {
        menuEl.appendChild(createMenuItemElement(item, handleActivate));
      }
    }

    const sep = document.createElement('div');
    sep.className = 'reader-page-menu__sep';
    sep.setAttribute('role', 'separator');
    menuEl.appendChild(sep);

    const viewLabel = document.createElement('div');
    viewLabel.className = 'reader-page-menu__section-label';
    viewLabel.textContent = 'View Mode';
    menuEl.appendChild(viewLabel);

    for (const item of model.viewModeItems) {
      menuEl.appendChild(createMenuItemElement(item, handleActivate));
    }

    container.appendChild(menuEl);

    const rect = menuEl.getBoundingClientRect();
    const measuredW = rect.width || menuEl.offsetWidth || 240;
    const measuredH = rect.height || menuEl.offsetHeight || 260;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const pos = clampPosition(x, y, measuredW, measuredH, vw, vh);
    menuEl.style.left = `${pos.left}px`;
    menuEl.style.top = `${pos.top}px`;

    const onPointerDown = (e) => {
      if (!menuEl.contains(e.target)) hide();
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        hide();
        return;
      }
      const items = Array.from(menuEl.querySelectorAll('.reader-page-menu__item:not(:disabled)'));
      if (!items.length) return;
      const idx = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        items[(idx + 1) % items.length].focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        items[(idx - 1 + items.length) % items.length].focus();
      } else if (e.key === 'Home') {
        e.preventDefault();
        items[0].focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        items[items.length - 1].focus();
      }
    };
    const onScroll = () => hide();
    const onResize = () => hide();
    const onBlur = () => hide();

    document.addEventListener('mousedown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    if (typeof window !== 'undefined') {
      window.addEventListener('scroll', onScroll, true);
      window.addEventListener('resize', onResize);
      window.addEventListener('blur', onBlur);
    }

    const cleanup = () => {
      document.removeEventListener('mousedown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      if (typeof window !== 'undefined') {
        window.removeEventListener('scroll', onScroll, true);
        window.removeEventListener('resize', onResize);
        window.removeEventListener('blur', onBlur);
      }
    };

    activeMenu = {
      element: menuEl,
      cleanup,
      onClose: options.onClose
    };

    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => menuEl.classList.add('is-open'));
    } else {
      menuEl.classList.add('is-open');
    }

    return {
      element: menuEl,
      close: hide
    };
  }

  function showFromEvent(event, options = {}) {
    return show({ ...options, event });
  }

  function isOpen() {
    return Boolean(activeMenu && activeMenu.element && activeMenu.element.parentNode);
  }

  function getElement() {
    return activeMenu ? activeMenu.element : null;
  }

  const api = {
    VIEW_MODES,
    buildItems,
    clampPosition,
    show,
    showFromEvent,
    hide,
    close: hide,
    isOpen,
    getElement
  };

  if (typeof window !== 'undefined') {
    window.FlipbookPageContextMenu = api;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
