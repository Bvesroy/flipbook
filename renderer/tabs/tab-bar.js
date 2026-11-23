/* ============================================================================
   The tab strip.

   Renders the workspace model and translates pointer, keyboard and menu intent
   back into model operations on the TabManager. It keeps no state of its own
   beyond the things that are genuinely about the strip: which tabs are
   multi-selected, which tab is being renamed, and what is being dragged.

   Presentation rules that matter:
   - tabs share the available width down to a floor, then the strip scrolls
     horizontally rather than squeezing titles to nothing;
   - a group is a chip followed by its members, so a group is legible without a
     second row of containers;
   - a colour is a 2px accent on the tab, never a filled background.
   ========================================================================== */
(() => {
  const Model = window.TabModel;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  class TabBar {
    constructor(root, manager) {
      this.root = root;
      this.manager = manager;
      this.scroller = root.querySelector('#tabScroller');
      this.newBtn = root.querySelector('#tabNewBtn');
      this.selection = new Set();
      this.renaming = null;
      this.drag = null;
      this.menu = null;
      this.lastActiveId = null;

      this.newBtn.addEventListener('click', () => manager.newTab());
      this.newBtn.addEventListener('auxclick', (e) => {
        if (e.button === 1) manager.newTab();
      });

      // A trackpad scrolls the strip horizontally, the way a tab strip should.
      this.scroller.addEventListener(
        'wheel',
        (e) => {
          if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
          if (!e.shiftKey && !e.altKey) {
            // Vertical wheel over the strip: scroll it sideways rather than
            // letting the page nod. Shift-wheel keeps the browser default.
            this.scroller.scrollLeft += e.deltaY;
            if (this.scroller.scrollWidth > this.scroller.clientWidth) e.preventDefault();
          }
        },
        { passive: false }
      );

      this.scroller.addEventListener('pointerdown', (e) => {
        if (!e.target.closest('.tab')) this.clearSelection();
        this.closeMenu();
      });

      // Empty space in the strip answers a right-click too, so the two things
      // that have no tab to live on — new tab and reopen — are always one
      // gesture away.
      this.scroller.addEventListener('contextmenu', (e) => {
        if (e.target.closest('.tab') || e.target.closest('.tabgroup')) return;
        e.preventDefault();
        this.openStripMenu(e.clientX, e.clientY);
      });

      document.addEventListener('mousedown', (e) => {
        if (!this.menu) return;
        if (this.menu.contains(e.target)) return;
        this.closeMenu();
      });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && this.menu) {
          e.preventDefault();
          this.closeMenu();
        }
      });
    }

    // ------------------------------- rendering -----------------------------

    animateCloseTab(node, tabId) {
      if (!node) {
        this.manager.closeTab(tabId);
        return;
      }
      const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reduce) {
        this.manager.closeTab(tabId);
        return;
      }
      node.classList.add('is-closing');
      setTimeout(() => {
        this.manager.closeTab(tabId);
      }, 200);
    }

    render(ws) {
      this.ws = ws;
      // Capture First positions for FLIP layout animation
      const firstPositions = new Map();
      this.scroller.querySelectorAll('.tab').forEach((el) => {
        if (el.dataset.tab) firstPositions.set(el.dataset.tab, el.getBoundingClientRect().left);
      });

      const nodes = Model.layout(ws);
      const scrollLeft = this.scroller.scrollLeft;
      const fragment = document.createDocumentFragment();

      for (const node of nodes) {
        if (node.kind === 'group') fragment.appendChild(this.renderGroupChip(node));
        else fragment.appendChild(this.renderTab(node));
      }

      this.scroller.replaceChildren(fragment);

      // Play Invert and Play for FLIP layout transition
      const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (!reduce && firstPositions.size > 0) {
        this.scroller.querySelectorAll('.tab').forEach((el) => {
          const tabId = el.dataset.tab;
          if (firstPositions.has(tabId)) {
            const firstLeft = firstPositions.get(tabId);
            const lastLeft = el.getBoundingClientRect().left;
            const deltaX = firstLeft - lastLeft;
            if (Math.abs(deltaX) > 1) {
              el.style.transform = `translate3d(${deltaX}px, 0, 0)`;
              el.style.transition = 'none';
              requestAnimationFrame(() => {
                el.style.transition = 'transform 260ms cubic-bezier(0.2, 0.85, 0.3, 1)';
                el.style.transform = '';
              });
            }
          }
        });
      }

      // A strip with room to spare should hand it to the tabs, not to a gap.
      this.scroller.classList.toggle('is-sparse', ws.tabs.filter((t) => !this.isHidden(t)).length < 5);
      this.scroller.scrollLeft = scrollLeft;

      this.root.hidden = false;
      this.root.classList.toggle('has-tabs', ws.tabs.length > 0);
      if (this.renaming) this.beginRename(this.renaming);

      if (ws.activeTabId !== this.lastActiveId) {
        this.lastActiveId = ws.activeTabId;
        this.scrollActiveIntoView();
      }
    }

    isHidden(tab) {
      if (!tab.groupId) return false;
      const group = Model.group(this.ws, tab.groupId);
      return Boolean(group && group.collapsed);
    }

    renderTab(node) {
      const { tab } = node;
      const ws = this.ws;
      const isActive = ws.activeTabId === tab.id;
      const accent = Model.colorHex(tab.color);

      const button = el('div', 'tab');
      button.dataset.tab = tab.id;
      button.dataset.index = String(Model.indexOf(ws, tab.id));
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(isActive));
      button.setAttribute('tabindex', isActive ? '0' : '-1');
      button.draggable = true;
      if (isActive) button.classList.add('is-active');
      if (tab.pinned) button.classList.add('is-pinned');
      if (node.groupId) button.classList.add('is-grouped');
      if (tab.color) button.classList.add('is-colored');
      if (this.selection.has(tab.id)) button.classList.add('is-selected');
      if (node.groupId) {
        const group = Model.group(ws, node.groupId);
        if (group) button.dataset.group = group.id;
        const groupHex = group ? Model.colorHex(group.color) : null;
        if (groupHex) button.style.setProperty('--tab-group', groupHex);
      }
      if (accent) button.style.setProperty('--tab-accent', accent);

      const info = this.manager.tabInfo ? this.manager.tabInfo(tab.id) : {};
      const title = Model.displayTitle(tab, info.bookTitle);

      // Status slot: a spinner while the document is being read, a dot when it
      // failed. Audio/AI wave badge when reading aloud or indexing.
      if (info.isSpeaking || info.isIndexing || tab.isProcessing) {
        const wave = el('span', 'tab__wave');
        wave.title = info.isSpeaking ? 'Reading aloud…' : 'AI processing…';
        wave.innerHTML = `
          <span class="tab__wave-bar"></span>
          <span class="tab__wave-bar"></span>
          <span class="tab__wave-bar"></span>
          <span class="tab__wave-bar"></span>
        `;
        button.appendChild(wave);
      }

      const status = el('span', 'tab__status');
      if (tab.status === 'loading') {
        status.classList.add('is-spinner');
        status.title = 'Loading…';
      } else if (tab.status === 'error' || tab.status === 'missing') {
        status.classList.add('is-error');
        status.title = tab.error || 'This document could not be opened';
      } else if (info.cloud) {
        status.classList.add('is-cloud');
        status.title = 'Cloud book — streamed, not stored on this Mac';
      }
      if (status.classList.length || tab.status === 'loading') button.appendChild(status);

      if (tab.pinned) {
        const pin = el('span', 'tab__pin');
        pin.title = 'Pinned';
        if (window.Icons && window.Icons.icon) pin.appendChild(window.Icons.icon('pin', { size: 11 }));
        button.appendChild(pin);
      }

      // A custom glyph takes the leading slot; a pinned tab has earned the pin
      // there instead, so the two never fight over the same 11 pixels.
      if (tab.icon && !tab.pinned && window.Icons && window.Icons.icon) {
        const glyph = el('span', 'tab__icon');
        glyph.title = 'Custom icon';
        glyph.appendChild(window.Icons.icon(tab.icon, { size: 11 }));
        button.appendChild(glyph);
      }

      const label = el('span', 'tab__title', title);
      label.title = title;
      button.appendChild(label);

      if (tab.dirty) {
        const dirty = el('span', 'tab__dirty');
        dirty.title = 'Unsaved annotations';
        button.appendChild(dirty);
      }

      const close = el('button', 'tab__close');
      close.type = 'button';
      close.title = 'Close Tab (⌘W)';
      close.setAttribute('aria-label', `Close ${title}`);
      if (window.Icons && window.Icons.icon) close.appendChild(window.Icons.icon('xmark', { size: 10 }));
      else close.textContent = '×';
      close.addEventListener('click', (e) => {
        e.stopPropagation();
        this.animateCloseTab(button, tab.id);
      });
      button.appendChild(close);

      button.addEventListener('click', (e) => {
        if (this.renaming === tab.id) return;
        if (e.metaKey || e.ctrlKey) {
          this.toggleSelection(tab.id);
          return;
        }
        if (e.shiftKey && this.selection.size) {
          this.selectRange(tab.id);
          return;
        }
        this.selection.clear();
        this.manager.activateTab(tab.id);
      });

      button.addEventListener('dblclick', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.beginRename(tab.id);
      });

      button.addEventListener('auxclick', (e) => {
        if (e.button !== 1) return;
        e.preventDefault();
        this.manager.closeTab(tab.id);
      });

      button.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if (!this.selection.has(tab.id)) {
          this.selection.clear();
          this.render(this.ws);
        }
        this.manager.activateTab(tab.id, { focus: false });
        this.openTabMenu(tab, e.clientX, e.clientY);
      });

      button.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          this.manager.activateTab(tab.id);
        } else if (e.key === 'Backspace' || e.key === 'Delete') {
          e.preventDefault();
          this.manager.closeTab(tab.id);
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          this.focusAdjacent(tab.id, 1);
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          this.focusAdjacent(tab.id, -1);
        }
      });

      this.wireDrag(button, tab);

      return button;
    }

    focusAdjacent(id, dir) {
      const list = Model.reachableTabs(this.ws);
      const at = list.findIndex((t) => t.id === id);
      if (at === -1) return;
      const next = list[(at + dir + list.length) % list.length];
      const node = this.scroller.querySelector(`[data-tab="${next.id}"]`);
      if (node) node.focus();
    }

    renderGroupChip(node) {
      const group = node.group;
      const chip = el('button', 'tabgroup');
      chip.type = 'button';
      chip.dataset.group = group.id;
      chip.draggable = true;
      chip.classList.toggle('is-collapsed', group.collapsed);
      const hex = Model.colorHex(group.color);
      if (hex) chip.style.setProperty('--tab-group', hex);
      chip.title = `${group.name} — ${node.count} tab${node.count === 1 ? '' : 's'} (${group.collapsed ? 'collapsed' : 'expanded'})`;
      chip.setAttribute('aria-expanded', String(!group.collapsed));

      const dot = el('span', 'tabgroup__dot');
      const name = el('span', 'tabgroup__name', group.name);
      const count = el('span', 'tabgroup__count', String(node.count));
      const arrow = el('span', 'tabgroup__arrow');
      arrow.textContent = group.collapsed ? '›' : '⌄';
      chip.append(dot, name, count, arrow);

      chip.addEventListener('click', (e) => {
        e.stopPropagation();
        this.manager.toggleGroup(group.id);
      });
      chip.addEventListener('dblclick', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.beginGroupRename(group.id);
      });
      chip.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        this.openGroupMenu(group, e.clientX, e.clientY);
      });
      this.wireGroupDrag(chip, group);
      return chip;
    }

    scrollActiveIntoView() {
      const active = this.scroller.querySelector('.tab.is-active');
      if (!active) return;
      const strip = this.scroller.getBoundingClientRect();
      const box = active.getBoundingClientRect();
      if (box.left < strip.left + 8) this.scroller.scrollLeft -= strip.left - box.left + 8;
      else if (box.right > strip.right - 8) this.scroller.scrollLeft += box.right - strip.right + 8;
    }

    // ------------------------------- selection -----------------------------

    toggleSelection(id) {
      if (this.selection.has(id)) this.selection.delete(id);
      else this.selection.add(id);
      this.render(this.ws);
    }

    selectRange(id) {
      const list = Model.reachableTabs(this.ws).map((t) => t.id);
      const anchor = [...this.selection].pop();
      const from = list.indexOf(anchor);
      const to = list.indexOf(id);
      if (from === -1 || to === -1) return;
      const [a, b] = from < to ? [from, to] : [to, from];
      for (let i = a; i <= b; i++) this.selection.add(list[i]);
      this.render(this.ws);
    }

    clearSelection() {
      if (!this.selection.size) return;
      this.selection.clear();
      if (this.ws) this.render(this.ws);
    }

    selectedIds(fallback) {
      if (this.selection.has(fallback) && this.selection.size > 1) return [...this.selection];
      if (this.selection.size > 1) return [...this.selection];
      return [fallback];
    }

    // -------------------------------- rename -------------------------------

    beginRename(id) {
      const button = this.scroller.querySelector(`[data-tab="${id}"]`);
      if (!button) return;
      const label = button.querySelector('.tab__title');
      if (!label) return;
      const tab = Model.tab(this.ws, id);
      this.renaming = id;

      const input = el('input', 'tab__rename');
      input.type = 'text';
      input.value = tab.title || label.textContent;
      input.setAttribute('aria-label', 'Tab name');
      input.spellcheck = false;
      label.replaceWith(input);
      input.focus();
      input.select();

      let done = false;
      const finish = (commit) => {
        if (done) return;
        done = true;
        this.renaming = null;
        const value = input.value;
        input.remove();
        if (commit) this.manager.renameTab(id, value);
        else this.render(this.ws);
      };
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finish(false);
        }
      });
      input.addEventListener('blur', () => finish(true));
      input.addEventListener('click', (e) => e.stopPropagation());
      input.addEventListener('dblclick', (e) => e.stopPropagation());
    }

    beginGroupRename(groupId) {
      const chip = this.scroller.querySelector(`.tabgroup[data-group="${groupId}"]`);
      if (!chip) return;
      const name = chip.querySelector('.tabgroup__name');
      if (!name) return;
      const input = el('input', 'tabgroup__rename');
      input.type = 'text';
      input.value = name.textContent;
      name.replaceWith(input);
      input.focus();
      input.select();
      let done = false;
      const finish = (commit) => {
        if (done) return;
        done = true;
        const value = input.value;
        if (commit) this.manager.renameGroup(groupId, value);
        else this.render(this.ws);
      };
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finish(false);
        }
      });
      input.addEventListener('blur', () => finish(true));
      input.addEventListener('click', (e) => e.stopPropagation());
    }

    // ------------------------------- dragging ------------------------------

    wireDrag(node, tab) {
      node.addEventListener('dragstart', (e) => {
        this.drag = { kind: 'tab', id: tab.id };
        node.classList.add('is-dragging');
        try {
          e.dataTransfer.setData('text/plain', tab.id);
          e.dataTransfer.effectAllowed = 'move';
        } catch (_) {}
      });
      node.addEventListener('dragend', () => {
        this.drag = null;
        node.classList.remove('is-dragging');
        this.clearDropMarkers();
      });
      node.addEventListener('dragover', (e) => {
        if (!this.drag || this.drag.kind !== 'tab' || this.drag.id === tab.id) return;
        e.preventDefault();
        const rect = node.getBoundingClientRect();
        const after = e.clientX > rect.left + rect.width / 2;
        this.clearDropMarkers();
        node.classList.add(after ? 'is-drop-after' : 'is-drop-before');
      });
      node.addEventListener('dragleave', () => node.classList.remove('is-drop-before', 'is-drop-after'));
      node.addEventListener('drop', (e) => {
        if (!this.drag || this.drag.kind !== 'tab') return;
        e.preventDefault();
        e.stopPropagation();
        const rect = node.getBoundingClientRect();
        const after = e.clientX > rect.left + rect.width / 2;
        const index = Model.indexOf(this.ws, tab.id) + (after ? 1 : 0);
        this.clearDropMarkers();
        this.manager.reorderTab(this.drag.id, index);
      });
    }

    wireGroupDrag(chip, group) {
      chip.addEventListener('dragstart', (e) => {
        this.drag = { kind: 'group', id: group.id };
        chip.classList.add('is-dragging');
        try {
          e.dataTransfer.setData('text/plain', group.id);
          e.dataTransfer.effectAllowed = 'move';
        } catch (_) {}
      });
      chip.addEventListener('dragend', () => {
        this.drag = null;
        chip.classList.remove('is-dragging');
        this.clearDropMarkers();
      });
      // A tab dropped on a chip joins that group; another chip dropped on it
      // reorders the groups.
      chip.addEventListener('dragover', (e) => {
        if (!this.drag) return;
        if (this.drag.kind === 'tab' || (this.drag.kind === 'group' && this.drag.id !== group.id)) {
          e.preventDefault();
          chip.classList.add('is-drop-target');
        }
      });
      chip.addEventListener('dragleave', () => chip.classList.remove('is-drop-target'));
      chip.addEventListener('drop', (e) => {
        if (!this.drag) return;
        e.preventDefault();
        e.stopPropagation();
        chip.classList.remove('is-drop-target');
        if (this.drag.kind === 'tab') {
          const ids = this.selectedIds(this.drag.id);
          this.manager.assignGroup(ids, group.id);
        } else if (this.drag.kind === 'group') {
          const index = this.ws.groups.findIndex((g) => g.id === group.id);
          this.manager.reorderGroup(this.drag.id, index);
        }
      });
    }

    clearDropMarkers() {
      this.scroller.querySelectorAll('.is-drop-before, .is-drop-after, .is-drop-target').forEach((node) => {
        node.classList.remove('is-drop-before', 'is-drop-after', 'is-drop-target');
      });
    }

    // -------------------------------- menus --------------------------------

    closeMenu() {
      if (!this.menu) return;
      this.menu.remove();
      this.menu = null;
    }

    buildMenu(items) {
      const menu = el('div', 'popover popover--context tabmenu');
      menu.style.position = 'fixed';
      menu.setAttribute('role', 'menu');

      for (const item of items) {
        if (!item) continue;
        if (item.type === 'separator') {
          menu.appendChild(el('div', 'tabmenu__separator'));
          continue;
        }
        if (item.type === 'header') {
          menu.appendChild(el('div', 'tabmenu__header', item.label));
          continue;
        }
        if (item.type === 'glyphs') {
          const grid = el('div', 'tabmenu__glyphs');
          for (const icon of Model.ICONS) {
            const choice = el('button', 'tabmenu__glyph');
            choice.type = 'button';
            choice.title = icon;
            choice.setAttribute('aria-label', icon);
            if (window.Icons && window.Icons.icon) choice.appendChild(window.Icons.icon(icon, { size: 12 }));
            else choice.textContent = icon.slice(0, 1).toUpperCase();
            choice.addEventListener('click', () => {
              this.closeMenu();
              item.run(icon);
            });
            grid.appendChild(choice);
          }
          menu.appendChild(grid);
          continue;
        }
        if (item.type === 'swatches') {
          const grid = el('div', 'tabmenu__swatches');
          for (const color of Model.COLORS) {
            const swatch = el('button', 'tabmenu__swatch');
            swatch.type = 'button';
            swatch.title = color;
            swatch.setAttribute('aria-label', color);
            swatch.style.setProperty('--tab-accent', Model.colorHex(color));
            swatch.addEventListener('click', () => {
              this.closeMenu();
              item.run(color);
            });
            grid.appendChild(swatch);
          }
          const custom = el('label', 'tabmenu__custom');
          custom.title = 'Custom colour…';
          const input = document.createElement('input');
          input.type = 'color';
          input.value = '#8a8580';
          input.addEventListener('input', () => {
            item.run(input.value);
          });
          custom.appendChild(input);
          custom.appendChild(el('span', null, 'Custom…'));
          grid.appendChild(custom);
          const clear = el('button', 'tabmenu__clear', 'No colour');
          clear.type = 'button';
          clear.addEventListener('click', () => {
            this.closeMenu();
            item.run(null);
          });
          grid.appendChild(clear);
          menu.appendChild(grid);
          continue;
        }

        const row = el('button', 'menuitem');
        row.type = 'button';
        row.setAttribute('role', 'menuitem');
        if (item.disabled) {
          row.disabled = true;
          row.classList.add('is-disabled');
        }
        if (item.danger) row.classList.add('is-danger');
        const label = el('span', 'menuitem__label', item.label);
        row.appendChild(label);
        if (item.hint) row.appendChild(el('span', 'metarow__key', item.hint));
        if (item.submenu) {
          row.appendChild(el('span', 'tabmenu__chevron', '›'));
          const sub = this.buildMenu(item.submenu);
          let hideTimer = null;
          const showSub = () => {
            clearTimeout(hideTimer);
            sub.style.position = 'fixed';
            const box = row.getBoundingClientRect();
            sub.style.left = `${Math.round(box.right - 2)}px`;
            sub.style.top = `${Math.round(box.top - 6)}px`;
            document.body.appendChild(sub);
            const sr = sub.getBoundingClientRect();
            if (sr.bottom > window.innerHeight - 8) sub.style.top = `${Math.round(window.innerHeight - sr.height - 8)}px`;
          };
          const hideSub = () => {
            hideTimer = setTimeout(() => sub.remove(), 140);
          };
          row.addEventListener('mouseenter', showSub);
          row.addEventListener('mouseleave', hideSub);
          sub.addEventListener('mouseenter', () => clearTimeout(hideTimer));
          sub.addEventListener('mouseleave', hideSub);
          row.addEventListener('click', (e) => {
            e.stopPropagation();
            showSub();
          });
          row.__submenu = sub;
        } else if (item.run) {
          row.addEventListener('click', () => {
            this.closeMenu();
            item.run();
          });
        }
        menu.appendChild(row);
      }
      return menu;
    }

    openAt(menu, x, y) {
      this.closeMenu();
      document.body.appendChild(menu);
      this.menu = menu;
      const box = menu.getBoundingClientRect();
      const left = Math.min(Math.max(8, x), window.innerWidth - box.width - 8);
      const top = Math.min(Math.max(8, y), window.innerHeight - box.height - 8);
      menu.style.left = `${Math.round(left)}px`;
      menu.style.top = `${Math.round(top)}px`;
      const first = menu.querySelector('.menuitem:not(.is-disabled)');
      if (first) first.focus({ preventScroll: true });
    }

    openTabMenu(tab, x, y) {
      const ids = this.selectedIds(tab.id);
      const multi = ids.length > 1;
      const groups = this.ws.groups || [];

      const moveToGroup = groups.length
        ? [
            {
              label: 'No Group',
              disabled: !tab.groupId,
              run: () => this.manager.assignGroup(ids, null)
            },
            { type: 'separator' },
            ...groups.map((g) => ({
              label: g.name,
              checked: tab.groupId === g.id,
              run: () => this.manager.assignGroup(ids, g.id)
            })),
            { type: 'separator' },
            { label: 'New Group from Selection…', run: () => this.manager.createGroupWithTabs(ids) }
          ]
        : [{ label: 'New Group from Selection…', run: () => this.manager.createGroupWithTabs(ids) }];

      const items = [
        { type: 'header', label: multi ? `${ids.length} tabs selected` : Model.displayTitle(tab, this.manager.tabInfo(tab.id).bookTitle) },
        { label: 'Rename Tab…', hint: '⏎', run: () => this.beginRename(tab.id) },
        {
          label: 'Change Colour',
          submenu: [
            {
              type: 'swatches',
              run: (color) => this.manager.setColor(ids, color)
            },
            { type: 'separator' },
            { label: 'Apply to All Selected', disabled: !multi, run: () => this.manager.setColor(ids, tab.color) }
          ]
        },
        {
          label: 'Tab Icon',
          submenu: [
            { type: 'glyphs', run: (icon) => this.manager.setIcon(ids, icon) },
            { type: 'separator' },
            { label: 'No Icon', disabled: !tab.icon, run: () => this.manager.setIcon(ids, null) }
          ]
        },
        { type: 'separator' },
        { label: tab.pinned ? 'Unpin Tab' : 'Pin Tab', run: () => this.manager.setPinned(tab.id, !tab.pinned) },
        { label: 'Duplicate Tab', run: () => this.manager.duplicateTab(tab.id) },
        { label: 'Move to Group', submenu: moveToGroup },
        { label: 'Split View', hint: '⌘\\', disabled: tab.bookId == null, run: () => this.manager.splitView(tab.id) },
        { type: 'separator' },
        { label: 'Close Tab', hint: '⌘W', run: () => this.manager.closeTab(tab.id) },
        { label: 'Close Other Tabs', disabled: this.ws.tabs.length < 2, run: () => this.manager.closeOtherTabs(tab.id) },
        { label: 'Close Tabs to the Right', run: () => this.manager.closeTabsToRight(tab.id) },
        { type: 'separator' },
        { label: 'Reopen Closed Tab', hint: '⇧⌘T', run: () => this.manager.reopenClosed() }
      ];

      this.openAt(this.buildMenu(items), x, y);
    }

    /** Right-click on the empty part of the strip. */
    openStripMenu(x, y) {
      const items = [
        { label: 'New Tab', hint: '⌘T', run: () => this.manager.newTab() },
        { label: 'Reopen Closed Tab', hint: '⇧⌘T', run: () => this.manager.reopenClosed() },
        { type: 'separator' },
        { label: 'Save Workspace', hint: '⌥⌘S', run: () => this.manager.saveWorkspace() }
      ];
      this.openAt(this.buildMenu(items), x, y);
    }

    openGroupMenu(group, x, y) {
      const items = [
        { type: 'header', label: group.name },
        { label: 'Rename Group…', run: () => this.beginGroupRename(group.id) },
        {
          label: 'Group Colour',
          submenu: [
            { type: 'swatches', run: (color) => this.manager.setGroupColor(group.id, color) },
            { type: 'separator' },
            { label: group.collapsed ? 'Expand Group' : 'Collapse Group', run: () => this.manager.toggleGroup(group.id) }
          ]
        },
        { type: 'separator' },
        { label: group.collapsed ? 'Expand Group' : 'Collapse Group', run: () => this.manager.toggleGroup(group.id) },
        { label: 'Ungroup Tabs', run: () => this.manager.ungroup(group.id) },
        { label: 'Move Group Left', run: () => this.manager.moveGroupBy(group.id, -1) },
        { label: 'Move Group Right', run: () => this.manager.moveGroupBy(group.id, 1) },
        { type: 'separator' },
        { label: 'Close Group', danger: true, run: () => this.manager.closeGroup(group.id) }
      ];
      this.openAt(this.buildMenu(items), x, y);
    }
  }

  window.TabBar = TabBar;
})();