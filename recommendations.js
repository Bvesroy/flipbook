// main/intelligence/recommendations.js
//
// Recommendations with a stated reason and a real source.
//
// Three sources are allowed, and every recommendation says which one it used:
//
//   library-metadata     your own documents' subjects, topics and keywords
//   reference-list       references captured for papers you have read
//   discovery-catalogue  rows already in the discovery database (real papers,
//                        real citation counts), never invented titles
//
// When a source has nothing, fewer recommendations are returned. An empty
// recommendation list is a truthful state; a padded one is not.
'use strict';

const { slug, round, clamp01, logNorm, parseJson, parseList } = require('./util');

function hasTable(db, name) {
  try {
    return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(name));
  } catch (_) {
    return false;
  }
}

function all(db, sql, params = []) {
  try {
    return db.prepare(sql).all(...params);
  } catch (_) {
    return [];
  }
}

function evidence(label, detail, extra = {}) {
  return Object.assign({ label, detail }, extra);
}

function dedupe(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const key = slug(item.title);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function scoreFor(base, { documents = 0, minutes = 0, concepts = 0 }) {
  return round(clamp01(base + 0.15 * logNorm(documents, 4) + 0.1 * logNorm(minutes, 120) + 0.1 * logNorm(concepts, 4)), 3);
}

/**
 * @param {object} input
 *   db, models, interests, totals, insights
 */
function buildRecommendations({ db, models, interests, totals, insights = [] }) {
  const out = [];
  const libraryByTitle = new Map(models.map((m) => [String(m.title || '').toLowerCase().trim(), m]));
  const libraryBookIds = new Set(models.map((m) => m.id));
  const libraryResearchKeys = new Set(models.map((m) => m.researchKey).filter(Boolean));
  const primary = interests.primary[0] || interests.disciplines[0] || null;

  // ---- 1. Recurring concepts without a dedicated document ----------------
  const dedicated = new Set();
  for (const book of models) {
    for (const tag of [...book.disciplines, ...book.subtopics]) dedicated.add(slug(tag.label));
  }
  for (const concept of interests.frequentConcepts) {
    if (concept.documentCount < 2 || dedicated.has(concept.slug)) continue;
    const books = models.filter((m) => concept.documentIds.includes(m.id));
    out.push({
      id: `gap:concept:${concept.slug}`,
      kind: 'knowledge-gap',
      title: `Study ${concept.label} directly`,
      why: `${concept.label} appears in ${concept.documentCount} of your documents, but none of them is filed under it as a subject. A document that treats it head-on would connect work you already have.`,
      source: 'library-metadata',
      confidence: scoreFor(0.45, { documents: concept.documentCount, minutes: concept.minutes, concepts: 1 }),
      evidence: [
        evidence('Occurrences', `${concept.documentCount} documents`, { bookIds: concept.documentIds }),
        evidence('Where it appears', books.slice(0, 4).map((b) => b.title).join(' · '), { bookIds: books.slice(0, 4).map((b) => b.id) })
      ],
      action: { type: 'library', label: `Search “${concept.label}”`, payload: { query: concept.label } }
    });
    if (out.length >= 3) break;
  }

  // ---- 2. Adjacent fields connected by shared concepts ------------------
  if (primary) {
    const adjacent = interests.connections
      .filter((c) => (c.a.slug === primary.slug || c.b.slug === primary.slug) && c.sharedConcepts >= 1)
      .map((c) => {
        const other = c.a.slug === primary.slug ? c.b : c.a;
        const otherTopic = interests.disciplines.find((d) => d.slug === other.slug);
        return { connection: c, other, otherTopic };
      })
      .filter((entry) => entry.otherTopic && entry.otherTopic.minutes < Math.max(30, primary.minutes * 0.5))
      .slice(0, 2);
    for (const { connection, other, otherTopic } of adjacent) {
      const otherBooks = models.filter((m) => m.disciplines.some((d) => slug(d.label) === other.slug));
      out.push({
        id: `field:${primary.slug}:${other.slug}`,
        kind: 'related-field',
        title: `Explore ${other.label}`,
        why: `${other.label} shares ${connection.sharedConcepts} concepts with ${primary.label} in your own documents${connection.sharedBooks ? ` and appears alongside it in ${connection.sharedBooks} of them` : ''}, but has only ${otherTopic.minutes} minutes of reading time.`,
        source: 'library-metadata',
        confidence: scoreFor(0.42, { documents: otherTopic.documentCount, minutes: otherTopic.minutes, concepts: connection.sharedConcepts }),
        evidence: [
          evidence('Shared concepts', connection.concepts.slice(0, 5).join(' · '), { concepts: connection.concepts }),
          evidence('Shared documents', `${connection.sharedBooks} documents`, { bookIds: connection.bookIds }),
          evidence('Current coverage', `${otherTopic.documentCount} documents · ${otherTopic.minutes} minutes`, {})
        ],
        action: { type: 'topic', label: `Open ${other.label}`, payload: { topicId: otherTopic.id } }
      });
    }
  }

  // ---- 3. Foundational references ---------------------------------------
  const readPapers = models.filter((m) => m.isPaper && m.minutes > 0 && Array.isArray(m.researchReferences) && m.researchReferences.length);
  const referenceCounts = new Map();
  for (const paper of readPapers) {
    const seen = new Set();
    for (const reference of paper.researchReferences) {
      const title = typeof reference === 'string' ? reference : reference && (reference.title || reference.name);
      if (!title) continue;
      const clean = String(title).trim();
      if (clean.length < 8) continue;
      if (seen.has(clean.toLowerCase())) continue;
      seen.add(clean.toLowerCase());
      const entry = referenceCounts.get(clean) || { title: clean, citedBy: [], count: 0 };
      entry.citedBy.push(paper.id);
      entry.count += 1;
      referenceCounts.set(clean, entry);
    }
  }
  const missingReferences = [...referenceCounts.values()]
    .filter((entry) => !libraryByTitle.has(entry.title.toLowerCase()))
    .sort((a, b) => b.count - a.count)
    .slice(0, 4);
  for (const reference of missingReferences) {
    const citedByModels = models.filter((m) => reference.citedBy.includes(m.id));
    out.push({
      id: `foundation:${slug(reference.title)}`,
      kind: 'foundational',
      title: reference.title,
      why: `This work is cited by ${reference.count} papers you have read (${citedByModels.slice(0, 3).map((m) => m.title).join(', ')}) and is not in your library.`,
      source: 'reference-list',
      confidence: scoreFor(0.5, { documents: reference.count, minutes: totals.readingMinutes, concepts: 1 }),
      evidence: [
        evidence('Cited by', citedByModels.map((m) => m.title).join(' · '), { bookIds: reference.citedBy }),
        evidence('Citation count', `${reference.count} of your read papers`, {})
      ],
      action: { type: 'library', label: 'Search your library', payload: { query: reference.title } }
    });
  }

  // ---- 4. Citation edges from the discovery graph ------------------------
  if (hasTable(db, 'research_edges') && hasTable(db, 'research_papers') && libraryResearchKeys.size) {
    const keyList = [...libraryResearchKeys];
    const placeholders = keyList.map(() => '?').join(',');
    const edges = all(
      db,
      `SELECT * FROM research_edges WHERE kind = 'citation' AND from_key IN (${placeholders}) ORDER BY strength DESC LIMIT 80`,
      keyList
    );
    const candidateKeys = [...new Set(edges.map((edge) => edge.to_key))].filter((key) => !libraryResearchKeys.has(key)).slice(0, 20);
    if (candidateKeys.length) {
      const paperPlaceholders = candidateKeys.map(() => '?').join(',');
      const papers = all(db, `SELECT * FROM research_papers WHERE canonical_key IN (${paperPlaceholders})`, candidateKeys);
      const byKey = new Map(papers.map((paper) => [paper.canonical_key, paper]));
      const counts = new Map();
      for (const edge of edges) {
        if (!byKey.has(edge.to_key)) continue;
        counts.set(edge.to_key, (counts.get(edge.to_key) || 0) + 1);
      }
      const ordered = [...counts.entries()].sort((a, b) => b[1] - a[1] || (Number(byKey.get(b[0]).citation_count) || 0) - (Number(byKey.get(a[0]).citation_count) || 0)).slice(0, 3);
      for (const [key, count] of ordered) {
        const paper = byKey.get(key);
        if (!paper || !paper.title) continue;
        const citedBy = models.filter((m) => m.researchKey && edges.some((edge) => edge.from_key === m.researchKey && edge.to_key === key));
        out.push({
          id: `citation:${key}`,
          kind: 'advanced',
          title: String(paper.title),
          why: `Cited by ${count} of your documents in the discovery graph${paper.year ? ` · ${paper.year}` : ''}${paper.citation_count != null ? ` · ${paper.citation_count} citations` : ''}. It is not in your library.`,
          source: 'discovery-catalogue',
          confidence: scoreFor(0.5, { documents: count, minutes: totals.readingMinutes, concepts: 1 }),
          evidence: [
            evidence('Citation edges', `${count} of your documents cite it`, { bookIds: citedBy.map((m) => m.id) }),
            evidence('Record', paper.venue || paper.publisher || 'Discovery catalogue', {})
          ],
          action: paper.landing_url || paper.pdf_url
            ? { type: 'external', label: 'Open paper', payload: { url: paper.landing_url || paper.pdf_url } }
            : { type: 'library', label: 'Search your library', payload: { query: String(paper.title) } }
        });
      }
    }
  }

  // ---- 5. Advanced direction from the discovery catalogue ---------------
  if (hasTable(db, 'research_papers') && primary) {
    const domainKey = slug(primary.label);
    const rows = all(db, 'SELECT * FROM research_papers WHERE citation_count IS NOT NULL ORDER BY citation_count DESC LIMIT 300');
    const relevant = rows.filter((row) => {
      if (libraryResearchKeys.has(row.canonical_key)) return false;
      if (row.title && libraryByTitle.has(String(row.title).toLowerCase().trim())) return false;
      const domains = parseList(row.domains).map(slug);
      const keywords = parseList(row.keywords).map(slug);
      return domains.some((d) => d.includes(domainKey) || domainKey.includes(d)) || keywords.some((k) => k.includes(domainKey));
    }).slice(0, 2);
    for (const row of relevant) {
      out.push({
        id: `direction:${row.canonical_key}`,
        kind: 'advanced',
        title: String(row.title || 'Untitled paper'),
        why: `A highly cited result in ${primary.label} that is absent from your library${row.citation_count != null ? ` (${row.citation_count} citations)` : ''}. Useful as a next step after the work you already read in this area.`,
        source: 'discovery-catalogue',
        confidence: scoreFor(0.4, { documents: 1, minutes: primary.minutes, concepts: 1 }),
        evidence: [
          evidence('Field', primary.label, {}),
          evidence('Catalogue record', [row.year, row.venue].filter(Boolean).join(' · ') || 'Discovery catalogue', {})
        ],
        action: row.landing_url || row.pdf_url
          ? { type: 'external', label: 'Open paper', payload: { url: row.landing_url || row.pdf_url } }
          : { type: 'library', label: 'Search your library', payload: { query: String(row.title || '') } }
      });
    }
  }

  // ---- 6. Interdisciplinary bridge --------------------------------------
  const bridge = interests.connections
    .filter((c) => c.sharedConcepts >= 2)
    .map((connection) => {
      const shared = connection.concepts.slice(0, 3);
      const dedicatedBridge = models.filter((m) => {
        const labels = m.disciplines.map((d) => slug(d.label));
        return labels.includes(connection.a.slug) && labels.includes(connection.b.slug);
      });
      return { connection, shared, dedicatedBridge };
    })
    .filter((entry) => entry.dedicatedBridge.length === 0)
    .sort((a, b) => b.connection.sharedConcepts - a.connection.sharedConcepts)[0];
  if (bridge && bridge.shared.length) {
    out.push({
      id: `bridge:${bridge.connection.a.slug}:${bridge.connection.b.slug}`,
      kind: 'interdisciplinary',
      title: `Connect ${bridge.connection.a.label} and ${bridge.connection.b.label}`,
      why: `The two fields share ${bridge.connection.sharedConcepts} concepts in your library — ${bridge.shared.join(', ')} — but no single document you own is filed under both. A bridging paper would join two bodies of work you already have.`,
      source: 'library-metadata',
      confidence: scoreFor(0.44, { documents: bridge.connection.sharedBooks, minutes: totals.readingMinutes, concepts: bridge.connection.sharedConcepts }),
      evidence: [
        evidence('Shared concepts', bridge.shared.join(' · '), { concepts: bridge.shared }),
        evidence('Documents involved', `${bridge.connection.sharedBooks}`, { bookIds: bridge.connection.bookIds })
      ],
      action: { type: 'library', label: `Search “${bridge.shared[0]}”`, payload: { query: bridge.shared[0] } }
    });
  }

  // ---- 7. Thin coverage in the primary field ----------------------------
  if (primary && primary.documentCount > 0 && primary.documentCount <= 3 && primary.minutes > 20) {
    out.push({
      id: `depth:${primary.slug}`,
      kind: 'knowledge-gap',
      title: `Broaden ${primary.label}`,
      why: `You have spent ${primary.minutes} minutes in ${primary.label} across only ${primary.documentCount} ${primary.documentCount === 1 ? 'document' : 'documents'}. Depth in a field usually needs more than one source.`,
      source: 'library-metadata',
      confidence: scoreFor(0.4, { documents: primary.documentCount, minutes: primary.minutes, concepts: 1 }),
      evidence: [
        evidence('Coverage', `${primary.documentCount} documents`, { bookIds: primary.bookIds }),
        evidence('Reading time', `${primary.minutes} minutes`, {})
      ],
      action: { type: 'library', label: `Search ${primary.label}`, payload: { query: primary.label } }
    });
  }

  // ---- 8. A subtopic you have only one document for ---------------------
  // This is a real gap the reader can close immediately: the subtopic exists in
  // their own library, was read, and has no second source behind it.
  const thinSubtopics = [];
  for (const discipline of interests.disciplines) {
    for (const subtopic of discipline.subtopics || []) {
      if (subtopic.documentCount !== 1 || subtopic.minutes < 5) continue;
      thinSubtopics.push({ discipline, subtopic });
    }
  }
  thinSubtopics.sort((a, b) => b.subtopic.minutes - a.subtopic.minutes);
  for (const { discipline, subtopic } of thinSubtopics.slice(0, 2)) {
    const books = models.filter((m) => subtopic.bookIds.includes(m.id));
    out.push({
      id: `subtopic:${discipline.slug}:${subtopic.slug}`,
      kind: 'knowledge-gap',
      title: `Find a second source on ${subtopic.label}`,
      why: `${subtopic.label} is read for ${subtopic.minutes} minutes in ${discipline.label}, but it rests on one document in your library. A second treatment is what turns a single paper into a subject.`,
      source: 'library-metadata',
      confidence: scoreFor(0.42, { documents: 1, minutes: subtopic.minutes, concepts: 1 }),
      evidence: [
        evidence('Only document', books.map((b) => b.title).join(' · '), { bookIds: subtopic.bookIds }),
        evidence('Reading time', `${subtopic.minutes} minutes in ${discipline.label}`, {})
      ],
      action: { type: 'library', label: `Search “${subtopic.label}”`, payload: { query: subtopic.label } }
    });
  }

  // ---- 9. Unread documents already in the leading field -----------------
  if (primary) {
    const unread = models
      .filter((model) => !model.opened && model.disciplines.some((d) => slug(d.label) === primary.slug))
      .sort((a, b) => (b.citationCount || 0) - (a.citationCount || 0) || (b.year || 0) - (a.year || 0))
      .slice(0, 3);
    if (unread.length) {
      out.push({
        id: `next-read:${primary.slug}`,
        kind: 'next-read',
        title: `Read what you already have on ${primary.label}`,
        why: `${unread.length} ${unread.length === 1 ? 'document' : 'documents'} in this subject ${unread.length === 1 ? 'is' : 'are'} in your library but ${unread.length === 1 ? 'has' : 'have'} never been opened. This is the shortest path to more depth in the field you already spend the most time in.`,
        source: 'library-metadata',
        confidence: scoreFor(0.5, { documents: unread.length, minutes: primary.minutes, concepts: 1 }),
        evidence: unread.map((book) => evidence(book.title, [book.year, book.venue].filter(Boolean).join(' · ') || 'In your library', { bookIds: [book.id] })),
        action: { type: 'book', label: 'Open the top result', payload: { bookId: unread[0].id } }
      });
    }
  }

  const seen = new Set();
  return dedupe(out)
    .filter((item) => {
      if (seen.has(item.kind)) return item.confidence >= 0.5;
      seen.add(item.kind);
      return true;
    })
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, 12)
    .map((item, index) => ({ ...item, rank: index + 1 }));
}

module.exports = { buildRecommendations };
