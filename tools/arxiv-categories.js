#!/usr/bin/env node
/* ============================================================================
   Regenerate main/arxiv/categories.json from arXiv's official taxonomy page.

   The portal ships the taxonomy as data rather than as a hardcoded list: this
   script fetches https://arxiv.org/category_taxonomy, parses the group /
   archive / category structure the page publishes, and writes the JSON the app
   reads at runtime. Run it when arXiv adds or renames subjects.

   Usage:
     node tools/arxiv-categories.js            # rewrite the data file
     node tools/arxiv-categories.js --check    # exit 1 if the file is stale
     node tools/arxiv-categories.js --dry-run  # print, write nothing
   ========================================================================== */

const fs = require('node:fs');
const path = require('node:path');

const TAXONOMY_URL = 'https://arxiv.org/category_taxonomy';
const OUT = path.join(__dirname, '..', 'main', 'arxiv', 'categories.json');
const UA = 'Flipbook/1.0 (arXiv research portal; category taxonomy refresh)';

// Archive names the taxonomy page does not spell out, because it lists only the
// subcategories of these two archives. Names as published on arXiv's own
// archive listing.
const ARCHIVE_NAMES = {
  'astro-ph': 'Astrophysics',
  'cond-mat': 'Condensed Matter'
};

function decode(text) {
  return String(text)
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Pull groups, archives and categories out of the taxonomy page.
 *
 * The page marks each group with `accordion-head-grp_<id>` and its categories
 * in a following `accordion-panel-grp_<id>` block, where every category is an
 * `<h4>id <span>(Name)</span></h4>`. Parsing is structural rather than
 * positional: a group with a panel of its own is read from that panel, and a
 * group whose categories sit in the same block is read in place.
 */
function parseTaxonomy(html) {
  const marks = [];
  const marker = /id="accordion-(head|panel)-(grp_[a-z0-9_-]+)"/g;
  let m;
  while ((m = marker.exec(html)) !== null) {
    marks.push({ index: m.index, kind: m[1], id: m[2].replace(/^grp_/, '') });
  }

  // The page publishes two kinds of header and both are taxonomy entries:
  //   <h4>cs.AI <span>(Artificial Intelligence)</span></h4>
  //       a category within an archive
  //   <h3>General Relativity and Quantum Cosmology<br><span>(gr-qc)</span></h3>
  //       an archive that has no subcategories of its own
  // Reading only the first kind silently loses nine real archives (gr-qc,
  // hep-th, quant-ph, ...), which is exactly the "incomplete hardcoded list"
  // problem the data file exists to avoid.
  const h4 = /<h4>\s*([A-Za-z-]+(?:\.[A-Za-z0-9-]+)?)\s*<span>\(([^<]*)\)<\/span>\s*<\/h4>/g;
  const h3 = /<h3>\s*([^<]+?)\s*<br\s*\/?>\s*<span>\(([A-Za-z-]+(?:\.[A-Za-z0-9-]+)?)\)<\/span>\s*<\/h3>/g;

  const groups = [];
  for (let i = 0; i < marks.length; i += 1) {
    const mark = marks[i];
    if (mark.kind !== 'head') continue;
    const headEnd = marks[i + 1] ? marks[i + 1].index : html.length;
    const headBlock = html.slice(mark.index, headEnd);
    const title = /<span class="accordion-caret"[^>]*><\/span>\s*([^<]+?)\s*<\/button>/.exec(headBlock);
    const name = title ? decode(title[1]) : mark.id;

    let body = headBlock;
    if (!/<h4>/.test(headBlock) && marks[i + 1] && marks[i + 1].kind === 'panel') {
      const panelEnd = marks[i + 2] ? marks[i + 2].index : html.length;
      body = html.slice(marks[i + 1].index, panelEnd);
    }

    const entries = [];
    h3.lastIndex = 0;
    let a;
    while ((a = h3.exec(body)) !== null) {
      entries.push({ kind: 'archive', id: a[2], name: decode(a[1]), description: '' });
    }
    h4.lastIndex = 0;
    let c;
    while ((c = h4.exec(body)) !== null) {
      // An archive header may also be reachable as an h4 when it has children;
      // the union below removes that duplicate.
      entries.push({ kind: 'category', id: c[1], name: decode(c[2]), description: '' });
    }
    if (entries.length) groups.push({ id: mark.id, name, entries });
  }
  return groups;
}

/** Fold a flat category list into archives, using the prefix before the dot. */
function groupArchives(group) {
  const archives = new Map();
  const ensure = (id, name) => {
    if (!archives.has(id)) archives.set(id, { id, name: name || ARCHIVE_NAMES[id] || id, categories: [] });
    return archives.get(id);
  };

  const entries = group.entries || group.categories || [];
  const seen = new Set();
  for (const entry of entries) {
    if (!entry || !entry.id) continue;
    const key = `${entry.kind}:${entry.id}`;
    if (seen.has(key)) continue;
    seen.add(key);

    if (entry.kind === 'archive' || !entry.id.includes('.')) {
      // An archive that is its own category (gr-qc, hep-th, quant-ph, and the
      // pre-2007-style bare ids). Its published name is the archive name.
      const archive = ensure(entry.id, entry.name);
      archive.name = entry.name || archive.name;
      archive.self = true;
      continue;
    }
    const prefix = entry.id.slice(0, entry.id.indexOf('.'));
    const name = ARCHIVE_NAMES[prefix] || ensure(prefix).name;
    ensure(prefix, name).categories.push({ id: entry.id, name: entry.name, description: '' });
  }

  return [...archives.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function build(html) {
  const groups = parseTaxonomy(html).map((group) => ({
    id: group.id,
    name: group.name,
    archives: groupArchives(group)
  }));
  return {
    source: TAXONOMY_URL,
    retrieved: new Date().toISOString().slice(0, 10),
    note: 'Generated from the official arXiv taxonomy page by tools/arxiv-categories.js. Do not edit by hand.',
    groups
  };
}

function describe(data) {
  const categories = data.groups.reduce(
    (n, g) => n + g.archives.reduce((k, a) => k + a.categories.length + (a.self ? 1 : 0), 0),
    0
  );
  return {
    groups: data.groups.length,
    archives: data.groups.reduce((n, g) => n + g.archives.length, 0),
    categories
  };
}

function sameAsFile(data) {
  if (!fs.existsSync(OUT)) return false;
  try {
    const existing = JSON.parse(fs.readFileSync(OUT, 'utf8'));
    const shape = (d) =>
      JSON.stringify(
        d.groups.map((g) => [g.id, g.name, g.archives.map((a) => [a.id, a.name, a.categories.map((c) => [c.id, c.name])])])
      );
    return shape(existing) === shape(data);
  } catch (_) {
    return false;
  }
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const res = await fetch(TAXONOMY_URL, { headers: { 'user-agent': UA } });
  if (!res.ok) throw new Error(`taxonomy fetch failed: ${res.status}`);
  const html = await res.text();
  const data = build(html);
  const counts = describe(data);
  if (!counts.categories) throw new Error('the taxonomy page contained no categories; the page structure may have changed');

  if (args.has('--check')) {
    const fresh = sameAsFile(data);
    console.log(fresh ? 'category data is current' : 'category data is stale; run node tools/arxiv-categories.js');
    process.exit(fresh ? 0 : 1);
  }
  if (args.has('--dry-run')) {
    console.log(JSON.stringify({ ...counts, sample: data.groups[0].archives.slice(0, 2) }, null, 2));
    return;
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, `${JSON.stringify(data, null, 1)}\n`);
  console.log(`wrote ${path.relative(process.cwd(), OUT)}: ${counts.groups} groups, ${counts.archives} archives, ${counts.categories} categories`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = { parseTaxonomy, groupArchives, build, describe };