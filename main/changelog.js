/* ============================================================================
   CHANGELOG parsing for the About page.

   `about.changelog.window` offers two depths — headlines or full notes — and
   the promise only holds if the document is really trimmed. Trimming lives here
   rather than in the window, so the renderer is handed no more than the setting
   allows and the same code answers any other caller.

   A bullet in CHANGELOG.md wraps across several lines; a continuation line
   belongs to the bullet above it.
   ========================================================================== */

'use strict';

const SUMMARY_LINES = 4;

function stripMarkdown(text) {
  return String(text || '').replace(/\*\*/g, '').replace(/`/g, '');
}

/**
 * @param {string} text  CHANGELOG.md
 * @returns {Array<{title: string, groups: string[], lines: string[], hasEntries: boolean}>}
 */
function parseChangelog(text) {
  const sections = [];
  let current = null;
  let bullet = null;

  const flush = () => {
    if (bullet && current) current.lines.push(bullet.trim());
    bullet = null;
  };

  for (const raw of String(text || '').split('\n')) {
    const line = raw.trimEnd();
    const release = /^##\s+(.+)$/.exec(line);
    if (release) {
      flush();
      current = { title: release[1].trim(), groups: [], lines: [] };
      sections.push(current);
      continue;
    }
    const group = /^###\s+(.+)$/.exec(line);
    if (group) {
      flush();
      if (current) current.groups.push(group[1].trim());
      continue;
    }
    if (!current) continue;
    if (/^[-*]\s+/.test(line)) {
      flush();
      bullet = stripMarkdown(line.replace(/^[-*]\s+/, ''));
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    if (bullet) bullet += ` ${stripMarkdown(line.trim())}`;
  }
  flush();

  return sections.map((section) => ({ ...section, hasEntries: section.lines.length > 0 }));
}

/**
 * The releases an About page may show, at the depth asked for.
 *
 * `summary` is one release with its first few lines; `full` is every release
 * with every line. `hidden` counts what was left out, so the page can say so
 * instead of implying the notes are complete.
 */
function changelogSections(text, { window: depth = 'summary', summaryLines = SUMMARY_LINES } = {}) {
  const sections = parseChangelog(text).filter((section) => section.hasEntries);
  if (depth === 'full') {
    return { window: 'full', sections, hidden: 0, truncated: false };
  }
  const shown = sections.slice(0, 1).map((section) => ({
    ...section,
    lines: section.lines.slice(0, summaryLines),
    truncated: section.lines.length > summaryLines
  }));
  return {
    window: 'summary',
    sections: shown,
    hidden: Math.max(0, sections.length - 1),
    truncated: Boolean(shown[0] && shown[0].truncated)
  };
}

module.exports = { parseChangelog, changelogSections, SUMMARY_LINES };
