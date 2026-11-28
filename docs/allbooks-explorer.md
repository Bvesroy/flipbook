# All Books Explorer

The **Explore** button opens a single panel over the content area for browsing the
whole library by category, graph, covers, or recommendations. It is an additive
upgrade: it adds one toolbar button, one panel, and a few new sort choices. It does
not replace or rearrange anything you already use.

## The Explore button

**Explore** sits in the toolbar next to **Sort**. Clicking it opens the explorer
panel; clicking it again closes it. While the panel is open, the ordinary grid/list
view is paused. When you close it, the previous grid or list view is restored
exactly as it was. The button reports its open/closed state to assistive technology.

## Sorting options

Sorting lives in the existing **Sort** menu. The upgrade adds five new choices;
everything already in the menu keeps its current behavior.

### New sorts

| Menu label | `data-sort` | What it means |
| --- | --- | --- |
| Publication Year | `published_at` | Sorts by the year taken from the book's publication date (the first four characters of its ISO date). The `year` value is an alias for this same sort — there is no separate menu entry. Books with no date go last. |
| Subcategory | `subcategory` | Alphabetical by subcategory, ignoring capitalisation. Books with no subcategory go last. |
| Reading Progress | `reading_progress` | Sorts by how far you have read: last page divided by total page count, using only books that have both values. Books with no progress data go last. |
| Most Opened | `most_opened` | Sorts by how many times a book appears in your reading history. Books that have never been opened go last. |
| Interest Relevance | `interest` | Sorts by how closely a book matches your research interests: the summed weight of interests whose domain matches the book's category, title, or description (case-insensitive). Books with no match go last. |

Every new sort is computed in the database across the entire library, not by
reordering the page you happen to be looking at, and it respects the current
page size and offset. Books with no value always sort last. Ties are resolved by
title, A–Z. New sorts start ascending; pick **Descending** in the **Order** menu to
reverse them.

### Existing sorts (unchanged)

Date Added (`created_at`), Title (`title`), Category (`category`), Author
(`author`), Recently Opened (`last_opened_at`), Last Modified (`modified_at`),
File Type (`format`), Length (`page_count`), and File Size (`size_bytes`) behave
exactly as before.

### Search relevance

The explorer has one search box for the whole panel. It uses the app's universal
search, so matches are ranked by that search's existing relevance order — this is
a search result ranking, not an extra entry in the Sort menu. Matched text is
highlighted in the results.

## The four modes

Use the mode control in the explorer to switch between four local views. Switching
modes does not change your books or categories.

- **Hierarchy** — shows the category tree with book counts and breadcrumbs you can
  follow. Drag a book onto a category to file it there, or out of a category to
  remove just that one filing. Book titles are real links that open the book.
- **Graph** — shows the library in the existing knowledge graph, scoped to your
  books. Zoom, pan, search, and filters come from the graph engine; clicking a book
  opens it. The graph is hosted only by this panel, so close the explorer before
  opening a graph elsewhere.
- **Visual Grid** — shows book cards grouped by category, each group expandable or
  collapsible. Cover thumbnails load as you scroll to them.
- **Discovery** — shows recommendations with a short explanation of *why* each
  book was suggested and the source behind it. Dismiss a suggestion to hide it for
  the current session.

## Organizing books

- **Drag and drop** — moving a book into a category adds one category link and
  never replaces the book's other categories; dragging it out removes only that
  one link.
- **Category merge** — merging one category into another moves all of its books
  and subcategories into the target, then removes the now-empty source category.
  The app refuses to merge a category into itself or into one of its own
  descendants, and refuses missing categories. No files or paths change.
- **Bulk selection** — select several books and apply one operation to all of them
  through the app's existing batch action.

## Explanations and dismissals

Recommendations in Discovery show why they were suggested and where the signal
came from. **Dismiss** hides a card in the current view only; it is local UI state
and is not saved, so dismissed cards can appear again in a later session.

## What stays untouched

This upgrade is additive by design. It does not touch your content or the features
you already rely on:

- Original files, folders, cloud links, and offline copies are never moved,
  deleted, rewritten, or unlinked.
- Grid and list modes, the reader, 3D page turn, and existing book actions all
  keep working. Normal view returns as soon as you close the explorer.
- Existing features, menu entries, IPC channels, and the preload bridge are
  intact; the explorer panel adds no new privileged channels of its own.
- The Leon Vasari archival effects, PanelUI components, and settings all remain
  in place.

## Rollback

Removing the upgrade is a small, reversible change: delete the one **Explore**
button and its two stylesheet/script tags, plus the three bridge lines and three
category registrations that back the new sorts. The explorer module, styles, sort
branches, tests, and this guide then become inert and can be removed
independently. There is no schema migration and no data loss.
