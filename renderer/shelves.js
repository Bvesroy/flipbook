/* ============================================================================
   Shelves — the lists a reader keeps, and the icon bar that switches to them.

   Contract (interface lock):
     window.Shelves.LISTS                    -> frozen array of list descriptors
     window.Shelves.strip(home, current)     -> Element (the icon bar)
     window.Shelves.booksFor(id, home)       -> Book[] (deduplicated, ordered)
     window.Shelves.countOf(id, home)        -> number
     window.Shelves.labelOf(id)              -> string
     window.Shelves.markOf(id)               -> 'to-read' | 'reading' | 'finished' | null
     window.Shelves.set(book, mark)          -> Promise<void>
     window.Shelves.menuItems(book)          -> context-menu items

   Why the four lists are not the same kind of thing
     Favourites and Reading already exist. `is_favorite` is a flag the library
     has carried since the first release, and "reading" is *derived* from
     recorded activity by `reading_document_stats` — the app would rather show
     what happened than what a reader intended. To Read and Finished had no
     home at all, so they are the one piece of state stored as a manual mark
     (`books.shelf`). A shelf mark therefore never contradicts the analytics: it
     is only ever an addition, which is why Reading is the union of both.

   The bar is a tablist
     One control, one meaning: the chips are mutually exclusive and the home
     page shows exactly one list. Selecting a chip is a filter over the payload
     the front page already has, so switching is a repaint and never a query.
   ========================================================================== */
(() => {
  'use strict';

  const LISTS = Object.freeze([
    { id: 'all', label: 'All books', icon: 'books', mark: null, blurb: 'Everything in the library' },
    { id: 'favourites', label: 'Favourites', icon: 'heart', mark: null, blurb: 'Books you starred' },
    { id: 'toRead', label: 'To Read', icon: 'bookmark', mark: 'to-read', blurb: 'Waiting for you' },
    { id: 'reading', label: 'Reading', icon: 'book', mark: 'reading', blurb: 'Started, not finished' },
    { id: 'finished', label: 'Finished', icon: 'check', mark: 'finished', blurb: 'Read to the end' },
    { id: 'read', label: 'Read', icon: 'bookopen', mark: 'read', blurb: 'Already read' }
  ]);

  const byId = (id) => LISTS.find((s) => s.id === id) || LISTS[0];
  const idForMark = (mark) => (mark ? (LISTS.find((s) => s.mark === mark) || {}).id || null : null);

  /** Stable, deduplicated view of a book array. */
  function unique(books) {
    const seen = new Set();
    const out = [];
    for (const book of books || []) {
      if (!book || book.id == null) continue;
      const key = String(book.id);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(book);
    }
    return out;
  }

  /**
   * The books a list holds, given the home payload.
   *
   * Home is the only surface that carries all of these sections at once, so the
   * filter is answered from it. `onReading` is the manual mark; `inProgress` is
   * what the tracker observed. Reading is both, in that order, because a book
   * you are actually in should lead a list you named for it.
   */
  function booksFor(id, home) {
    if (!home) return [];
    switch (id) {
      case 'favourites':
        return unique(home.favorites);
      case 'toRead':
        return unique(home.toRead);
      case 'reading':
        return unique([...(home.inProgress || []), ...(home.onReading || [])]);
      case 'finished':
        return unique(home.finished);
      case 'read':
        return unique(home.read);
      case 'all':
      default:
        return unique([
          ...(home.inProgress || []),
          ...(home.recent || []),
          ...(home.added || []),
          ...(home.favorites || []),
          ...(home.toRead || []),
          ...(home.onReading || []),
          ...(home.finished || []),
          ...(home.read || [])
        ]);
    }
  }

  /** How many books a list holds, from the bounded counts the payload carries. */
  function countOf(id, home) {
    if (!home) return 0;
    const counts = home.shelfCounts || {};
    switch (id) {
      case 'favourites':
        return Number(home.favoriteCount) || (home.favorites || []).length;
      case 'toRead':
        return counts['to-read'] != null ? counts['to-read'] : (home.toRead || []).length;
      case 'reading': {
        const total = unique([...(home.inProgress || []), ...(home.onReading || [])]).length;
        const marked = counts.reading || 0;
        return Math.max(total, marked);
      }
      case 'finished':
        return counts.finished != null ? counts.finished : (home.finished || []).length;
      case 'read':
        return counts.read != null ? counts.read : (home.read || []).length;
      case 'all':
      default:
        return (home.totals && home.totals.books) || booksFor('all', home).length;
    }
  }

  function labelOf(id) {
    return byId(id).label;
  }

  function markOf(id) {
    return byId(id).mark;
  }

  /**
   * Put a book on a shelf, or take it off with `null`.
   *
   * The row is patched in place first so the next repaint is correct even
   * before the reload lands, then the view is refreshed — the counts, the chips
   * and every other section are derived from the payload, so they have to be
   * rebuilt rather than patched.
   */
  async function set(book, mark, { quiet = false } = {}) {
    if (!book || book.id == null) return;
    const value = mark && byId(idForMark(mark)).mark === mark ? mark : null;
    try {
      const result = await window.flipbook.setBookShelf(book.id, value);
      book.shelf = result && result.shelf != null ? result.shelf : null;
      if (!quiet && window.FB && window.FB.toast) {
        const list = idForMark(value);
        window.FB.toast(list ? `Put on ${labelOf(list)}` : 'Taken off the shelves');
      }
      if (window.Library && typeof window.Library.refresh === 'function') {
        await window.Library.refresh();
      }
    } catch (err) {
      if (window.FB && window.FB.toast) {
        window.FB.toast('Could not update the list: ' + err.message, { kind: 'error' });
      }
    }
  }

  /** The three shelf entries a book's context menu carries. */
  function menuItems(book) {
    const current = book && book.shelf ? book.shelf : null;
    return LISTS.filter((s) => s.mark).map((s) => {
      const on = current === s.mark;
      return {
        label: on ? `Take off ${s.label}` : `Put on ${s.label}`,
        icon: s.icon,
        run: () => set(book, on ? null : s.mark)
      };
    });
  }

  /**
   * The icon bar.
   *
   * A chip is a real button in a real tablist: arrow keys move between lists,
   * Home and End jump to the ends, and the selected one is the only tab stop,
   * which is the pattern the rest of the shell already uses for segmented
   * controls.
   */
  /**
   * Build a home-style section for Favourites when HomeRecommendations is active
   * (which otherwise omits the Favorites fallback section) and keep it synced.
   */
  function buildCollectionNode(books, max) {
    const slice = max ? books.slice(0, max) : books;
    const layout = (window.Store && window.Store.state && window.Store.state.layout) || 'grid';
    const lib = window.Library;
    if ((layout === 'list' || layout === 'detail') && lib && typeof lib.bookRow === 'function') {
      const list = document.createElement('div');
      list.className = 'booklist' + (layout === 'detail' ? ' booklist--detail' : '');
      for (const b of slice) list.appendChild(lib.bookRow(b, { detail: layout === 'detail' }));
      return list;
    }
    const grid = document.createElement('div');
    grid.className = 'bookgrid is-entering' + (layout === 'compact' ? ' bookgrid--compact' : '');
    if (lib && typeof lib.bookCard === 'function') {
      slice.forEach((b, i) => {
        const card = lib.bookCard(b, { compact: layout === 'compact' });
        card.style.animationDelay = `${Math.min(300, i * 20)}ms`;
        grid.appendChild(card);
      });
    }
    return grid;
  }

  function syncHomeFavouritesSection(nav, home, current) {
    if (!nav || !nav.isConnected) return;
    const homeEl = nav.closest('.home');
    if (!homeEl) return;

    const existingInjected = homeEl.querySelector('[data-shelf-section="favourites"]');
    if (current !== 'all') {
      if (existingInjected) existingInjected.remove();
      return;
    }

    // Respect the fallback Favorites section if Library.renderHome already mounted one.
    const hasNativeFavSection = Array.from(homeEl.querySelectorAll('.section:not([data-shelf-section="favourites"]) .section__title'))
      .some((el) => {
        const t = (el.textContent || '').trim().toLowerCase();
        return t === 'favorites' || t === 'favourites';
      });
    if (hasNativeFavSection) {
      if (existingInjected) existingInjected.remove();
      return;
    }

    const favs = booksFor('favourites', home);
    if (!favs.length) {
      if (existingInjected) existingInjected.remove();
      return;
    }

    const sec = document.createElement('section');
    sec.className = 'section';
    sec.dataset.shelfSection = 'favourites';

    const head = document.createElement('div');
    head.className = 'section__head';
    const title = document.createElement('h3');
    title.className = 'section__title';
    title.textContent = 'Favourites';
    head.appendChild(title);

    const action = document.createElement('button');
    action.className = 'section__action';
    action.type = 'button';
    action.textContent = 'See all';
    action.addEventListener('click', () => {
      if (window.Store && typeof window.Store.setShelf === 'function') {
        window.Store.setShelf('favourites');
      }
      if (window.Library && typeof window.Library.refresh === 'function') {
        Promise.resolve(window.Library.refresh()).catch(() => {});
      }
    });
    head.appendChild(action);
    sec.appendChild(head);
    sec.appendChild(buildCollectionNode(favs, 6));

    if (existingInjected) {
      existingInjected.replaceWith(sec);
      return;
    }

    const anchor =
      homeEl.querySelector('.home__recommendations') ||
      homeEl.querySelector('.archive') ||
      nav;
    if (anchor && anchor.parentNode === homeEl) {
      anchor.insertAdjacentElement('afterend', sec);
    } else {
      homeEl.appendChild(sec);
    }
  }

  function patchHomeFavoriteState(bookId, isFavorite) {
    const state = window.Store && window.Store.state;
    if (!state) return;
    const key = String(bookId);
    const flag = isFavorite ? 1 : 0;
    let matchedBook = null;

    const scan = (arr) => {
      if (!Array.isArray(arr)) return;
      for (const b of arr) {
        if (b && String(b.id) === key) {
          b.is_favorite = flag;
          if (!matchedBook) matchedBook = b;
        }
      }
    };

    scan(state.books);
    const home = state.home;
    if (!home) return;

    scan(home.inProgress);
    scan(home.recent);
    scan(home.added);
    scan(home.favorites);
    scan(home.toRead);
    scan(home.onReading);
    scan(home.finished);
    scan(home.read);

    const favs = Array.isArray(home.favorites) ? home.favorites : [];
    const alreadyInFavs = favs.some((b) => b && String(b.id) === key);
    if (isFavorite) {
      if (!alreadyInFavs && matchedBook) {
        home.favorites = [matchedBook, ...favs];
      }
      home.favoriteCount = alreadyInFavs
        ? Math.max(home.favorites.length, Number(home.favoriteCount) || 0)
        : Math.max(home.favorites.length, (Number(home.favoriteCount) || 0) + 1);
    } else {
      home.favorites = favs.filter((b) => b && String(b.id) !== key);
      home.favoriteCount = home.favorites.length;
    }

    const nav = document.querySelector('.home .shelfbar');
    if (nav) {
      const chip = nav.querySelector('[data-shelf="favourites"]');
      if (chip) {
        const count = countOf('favourites', home);
        const tally = chip.querySelector('.shelfchip__count');
        if (tally) tally.textContent = String(count);
        chip.setAttribute('aria-label', `Favourites, ${count} ${count === 1 ? 'book' : 'books'}`);
      }
      const currentShelf = state.shelf || 'all';
      syncHomeFavouritesSection(nav, home, currentShelf);
    }
  }

  let _favoriteSyncInstalled = false;

  function installFavoriteSync() {
    if (_favoriteSyncInstalled) return;
    _favoriteSyncInstalled = true;

    if (window.Library && typeof window.Library.toggleFavorite === 'function' && !Object.isFrozen(window.Library)) {
      const origLibToggle = window.Library.toggleFavorite;
      if (!origLibToggle.__shelvesWrapped) {
        const wrapped = async (book, ...rest) => {
          const prevFav = book && book.is_favorite ? 1 : 0;
          const res = await origLibToggle(book, ...rest);
          try {
            const target = book || (window.Store && window.Store.selectedBook && window.Store.selectedBook());
            if (target && target.id != null) {
              const nextFav = target.is_favorite != null ? Boolean(target.is_favorite) : !prevFav;
              patchHomeFavoriteState(target.id, nextFav);
            }
          } catch (_) {}
          return res;
        };
        wrapped.__shelvesWrapped = true;
        window.Library.toggleFavorite = wrapped;
      }
    }

    if (window.Store && typeof window.Store.subscribe === 'function') {
      window.Store.subscribe((s) => {
        if (!s || s.view !== 'home' || !s.home) return;
        const nav = document.querySelector('.home .shelfbar');
        if (nav) {
          queueMicrotask(() => syncHomeFavouritesSection(nav, s.home, s.shelf || 'all'));
        }
      });
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('flipbook:favorite-changed', (e) => {
        const detail = e && e.detail;
        if (detail && detail.bookId != null) {
          patchHomeFavoriteState(detail.bookId, Boolean(detail.isFavorite));
        }
      });
    }
  }

  function strip(home, current) {
    installFavoriteSync();
    const nav = document.createElement('nav');
    nav.className = 'shelfbar';
    nav.setAttribute('role', 'tablist');
    nav.setAttribute('aria-label', 'Reading lists');

    const select = (id) => {
      if (window.Store) window.Store.setShelf(id);
      // The front page is built from the home payload, so picking a list is a
      // repaint of that payload, not a DOM toggle.
      if (window.Library && typeof window.Library.refresh === 'function') {
        Promise.resolve(window.Library.refresh()).catch(() => {});
      }
    };

    for (const list of LISTS) {
      const count = countOf(list.id, home);
      const active = list.id === current;

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'shelfchip' + (active ? ' is-active' : '');
      button.dataset.shelf = list.id;
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(active));
      button.setAttribute('aria-label', `${list.label}, ${count} ${count === 1 ? 'book' : 'books'}`);
      button.title = list.blurb;
      button.tabIndex = active ? 0 : -1;

      const icon = document.createElement('span');
      icon.className = 'shelfchip__icon';
      icon.dataset.icon = list.icon;
      icon.dataset.iconSize = '14';
      icon.setAttribute('aria-hidden', 'true');

      const label = document.createElement('span');
      label.className = 'shelfchip__label';
      label.textContent = list.label;

      const tally = document.createElement('span');
      tally.className = 'shelfchip__count';
      tally.textContent = String(count);

      button.append(icon, label, tally);
      button.addEventListener('click', () => select(list.id));
      button.addEventListener('keydown', (e) => {
        const at = LISTS.findIndex((s) => s.id === list.id);
        let next = null;
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = LISTS[(at + 1) % LISTS.length];
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = LISTS[(at - 1 + LISTS.length) % LISTS.length];
        else if (e.key === 'Home') next = LISTS[0];
        else if (e.key === 'End') next = LISTS[LISTS.length - 1];
        if (!next) return;
        e.preventDefault();
        select(next.id);
        const fresh = nav.querySelector(`[data-shelf="${next.id}"]`);
        if (fresh) fresh.focus();
      });

      nav.appendChild(button);
    }

    if (window.Icons && typeof window.Icons.hydrate === 'function') window.Icons.hydrate(nav);
    queueMicrotask(() => {
      syncHomeFavouritesSection(nav, home, current);
      if (!nav.isConnected) {
        requestAnimationFrame(() => syncHomeFavouritesSection(nav, home, current));
      }
    });
    return nav;
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', installFavoriteSync, { once: true });
    } else {
      installFavoriteSync();
    }
  }

  window.Shelves = { LISTS, strip, booksFor, countOf, labelOf, markOf, idForMark, set, menuItems };
})();
