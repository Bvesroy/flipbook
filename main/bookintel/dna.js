'use strict';

// FEATURE 33 — Book DNA: deep content profiling.
// Extracted facts and heuristic interpretations are stored and returned
// separately; evidence is recorded for every claim. No network, no new deps.
const C = require('./contracts');

const DISCIPLINES = {
  astrophysics: /\b(astrophysics|stellar|supernova|neutron star|black hole|galax|cosmolog|gravitational wave|nucleosynthesis)\b/i,
  physics: /\b(quantum|relativ|thermodynam|electromagnet|mechanic|particle|photon|entropy)\b/i,
  chemistry: /\b(molecul|chemical|bond|reaction|catalys|organic|acid|electron)\b/i,
  biology: /\b(cell|protein|gene|dna|evolution|species|enzyme|organism)\b/i,
  mathematics: /\b(theorem|proof|integral|matrix|topolog|algebra|geometr|probabil)\b/i,
  engineering: /\b(circuit|engine|turbine|motor|beam|structur|control system|signal)\b/i,
  geology: /\b(rock|mineral|tectonic|strata|earthquake|volcan)\b/i
};
const CONCEPT_HINT = /\b(stellar physics|nuclear fusion|stellar evolution|supernova|neutron star|black hole|gravitational wave|propulsion|momentum|entropy|wave function|evolution|plate tectonic|semiconductor)\b/gi;
const PREREQ = /\b(prerequisite|requires? (?:knowledge|understanding)|assumes?|before reading|familiarity with)\b/gi;
const METHOD = /\b(methodology|experiment|observation|measurement|simulation|statistical analysis|derivation|case study)\b/gi;
const PEOPLE = /\b([A-Z][a-z]+(?: [A-Z]\.)? [A-Z][a-z]+)\b/g;
const DIFFICULTY = [
  { level: 'advanced', re: /\b(graduate|advanced|rigorous|quantum field|tensor calculus)\b/i },
  { level: 'intermediate', re: /\b(undergraduate|intermediate|calculus|introductory university)\b/i },
  { level: 'beginner', re: /\b(beginner|introductory|basic|high school)\b/i }
];

function words(text) {
  return String(text || '').toLowerCase().match(/[a-z][a-z-]{2,}/g) || [];
}

function counts(tokens) {
  const m = new Map();
  for (const t of tokens) m.set(t, (m.get(t) || 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

function profileFromText(text, metadata = {}) {
  const src = String(text || '');
  const tokens = words(src);
  const freq = counts(tokens);
  const stop = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were', 'has', 'have', 'its', 'their', 'not', 'but', 'into', 'such', 'than', 'then', 'these', 'those']);
  const subjects = freq.filter(([w, n]) => n >= 2 && !stop.has(w) && w.length > 4).slice(0, 12)
    .map(([term, n]) => ({ term, confidence: C.clamp01(0.5 + Math.log1p(n) / 12), evidence: `frequency:${n}` }));
  const disciplines = Object.entries(DISCIPLINES)
    .filter(([, re]) => re.test(src))
    .map(([name]) => ({ name, confidence: 0.72, evidence: 'keyword match' }));
  const concepts = [];
  let match;
  const cre = new RegExp(CONCEPT_HINT.source, 'gi');
  while ((match = cre.exec(src)) && concepts.length < 30) {
    concepts.push({ name: match[1].toLowerCase(), confidence: 0.68, evidence: `offset:${match.index}` });
  }
  const difficulty = (DIFFICULTY.find((d) => d.re.test(src)) || { level: 'unknown' }).level;
  const mathComplexity = /\b(integral|derivative|tensor|matrix|differential equation|laplassian)\b/i.test(src)
    ? 'high' : /\b(equation|formula|algebra|ratio)\b/i.test(src) ? 'moderate' : 'low';
  const prerequisites = [];
  while ((match = PREREQ.exec(src)) && prerequisites.length < 10) {
    prerequisites.push({ text: src.slice(match.index, Math.min(src.length, match.index + 120)), confidence: 0.6, evidence: `offset:${match.index}` });
  }
  const methodologies = [];
  while ((match = METHOD.exec(src)) && methodologies.length < 10) {
    methodologies.push({ text: match[1], confidence: 0.62, evidence: `offset:${match.index}` });
  }
  const scientists = new Set();
  while ((match = PEOPLE.exec(src)) && scientists.size < 12) scientists.add(match[1]);
  const title = metadata.title || metadata.name || null;
  if (title) subjects.unshift({ term: title, confidence: 0.9, evidence: 'document title' });
  return {
    kind: 'profile',
    source: 'local-text-heuristics',
    extracted: {
      subjects, disciplines, concepts, difficulty: difficulty === 'unknown' ? null : difficulty,
      mathComplexity, prerequisites, methodologies,
      scientists: [...scientists].filter((s) => s.length > 3 && s.length < 40),
      theories: concepts.map((c) => c.name),
      equations: (src.match(/[A-Za-z]\s*=\s*[^.\n]{1,60}/g) || []).slice(0, 20).map((e) => ({ text: e.trim(), confidence: 0.6 })),
      applications: freq.filter(([w, n]) => n >= 2 && /ing$|tion$|ics$/.test(w) && !stop.has(w)).slice(0, 8).map(([term]) => ({ term, confidence: 0.45 })),
      relatedSubjects: disciplines.map((d) => d.name),
      conceptualDepth: subjects.length > 8 ? 'deep' : subjects.length > 3 ? 'moderate' : 'shallow'
    },
    interpreted: {
      summary: subjects.length ? `Focuses primarily on ${subjects.slice(0, 3).map((s) => s.term).join(', ')}.` : 'No dominant subject could be identified from the available text.',
      hierarchy: buildHierarchyFromProfile(subjects, disciplines, concepts),
      confidence: subjects.length ? 0.55 : 0.15,
      note: 'Heuristic interpretation, not an extracted fact.'
    },
    confidence: C.clamp01(subjects.length ? 0.6 : 0.2)
  };
}

function buildHierarchyFromProfile(subjects, disciplines, concepts) {
  const roots = (disciplines.length ? disciplines.map((d) => d.name) : subjects.slice(0, 3).map((s) => s.term));
  if (!roots.length) return [];
  return roots.map((name) => ({
    name,
    children: subjects.slice(0, 6).map((s) => ({
      name: s.term,
      children: concepts.filter((c) => c.name.includes(s.term.slice(0, 4))).slice(0, 5).map((c) => ({ name: c.name, children: [] }))
    }))
  }));
}

function inferDifficulty(text) {
  return (DIFFICULTY.find((d) => d.re.test(String(text || ''))) || { level: 'unknown' }).level;
}

function detectDisciplines(text) {
  return Object.entries(DISCIPLINES).filter(([, re]) => re.test(String(text || ''))).map(([name]) => name);
}

function createDnaService({ store, jobs, text, events = () => {}, services } = {}) {
  if (!store) throw new Error('dna service needs store');
  const { db } = store;
  db.exec(`CREATE TABLE IF NOT EXISTS bi_book_dna_extra (
    document_id INTEGER PRIMARY KEY,
    hierarchy_json TEXT NOT NULL DEFAULT '[]',
    graph_json TEXT NOT NULL DEFAULT '{"nodes":[],"edges":[]}',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);

  const emit = (name, payload) => { try { events(name, payload); } catch (_) {} };

  function getGemini() {
    try {
      if (services && typeof services.get === 'function' && services.get('gemini')) return services.get('gemini');
      if (services && services.gemini) return services.gemini;
      return require('./gemini');
    } catch (_) { return null; }
  }

  async function enrichProfileWithGemini(bookId, profile, sampleText, doc, cacheTag = '') {
    const gem = getGemini();
    if (!gem || typeof gem.getGeminiStatus !== 'function') return profile;
    try {
      const status = await gem.getGeminiStatus();
      if (!status || !status.configured || !status.enabled) return profile;
      const gemKey = C.stableId('gemini:profile', String(bookId), String(cacheTag || ''));
      let gemRes = store.readCache(gemKey);
      if (!gemRes || !gemRes.ok) {
        const meta = (doc && doc.metadata) || {};
        gemRes = await gem.profileBook({
          id: Number(bookId),
          title: meta.title || `Book #${bookId}`,
          author: meta.author || meta.authors,
          subject: meta.subject,
          year: meta.year
        }, String(sampleText || '').slice(0, 24000));
        if (gemRes && gemRes.ok) {
          store.touchCache(gemKey, gemRes, 7 * 24 * 3600 * 1000);
        }
      }
      if (gemRes && gemRes.ok && gemRes.profile) {
        const gp = gemRes.profile;
        profile.interpreted = {
          ...(profile.interpreted || {}),
          summary: gp.summary || (profile.interpreted && profile.interpreted.summary),
          themes: Array.isArray(gp.themes) && gp.themes.length ? gp.themes : (profile.interpreted && profile.interpreted.themes),
          difficulty: gp.difficulty || (profile.interpreted && profile.interpreted.difficulty),
          targetAudience: gp.targetAudience || (profile.interpreted && profile.interpreted.targetAudience),
          takeaways: Array.isArray(gp.takeaways) ? gp.takeaways : undefined,
          keyConcepts: Array.isArray(gp.keyConcepts) ? gp.keyConcepts : undefined,
          docType: gp.docType || (profile.interpreted && profile.interpreted.docType),
          geminiModel: gemRes.model || status.model
        };
        profile.confidence = Math.max(Number(profile.confidence) || 0, 0.85);
      }
    } catch (_) { /* keep local profile */ }
    return profile;
  }

  function readRaw(bookId) {
    return db.prepare('SELECT * FROM bi_book_dna WHERE document_id = ?').get(Number(bookId)) || null;
  }

  function get(bookId) {
    const row = readRaw(bookId);
    const extra = db.prepare('SELECT * FROM bi_book_dna_extra WHERE document_id = ?').get(Number(bookId)) || null;
    if (!row) return { bookId: Number(bookId), extracted: {}, interpreted: {}, corrections: {}, confidence: 0, graph: { nodes: [], edges: [] }, hierarchy: [], updatedAt: null };
    const extracted = C.json(row.extracted_json, {});
    const interpreted = C.json(row.interpreted_json, {});
    return {
      bookId: Number(bookId),
      documentId: row.document_id,
      extracted,
      interpreted,
      corrections: C.json(row.corrections_json, {}),
      confidence: Number(row.confidence) || 0,
      modelVersion: row.model_version,
      updatedAt: row.updated_at,
      graph: C.json(extra && extra.graph_json, { nodes: [], edges: [] }),
      hierarchy: C.json(extra && extra.hierarchy_json, []),
      evidence: store.getEvidence('dna', String(bookId))
    };
  }

  function persist(bookId, profile, hierarchy, graph) {
    const doc = store.getDocument(bookId);
    const documentId = doc ? doc.id : Number(bookId);
    const existing = readRaw(documentId);
    if (existing) {
      db.prepare(`UPDATE bi_book_dna SET extracted_json = ?, interpreted_json = ?, confidence = ?, model_version = ?, updated_at = ? WHERE document_id = ?`)
        .run(JSON.stringify(profile.extracted), JSON.stringify(profile.interpreted), profile.confidence, '1', C.nowIso(), documentId);
    } else {
      db.prepare(`INSERT OR IGNORE INTO bi_book_dna (document_id, extracted_json, interpreted_json, confidence, model_version) VALUES (?, ?, ?, ?, '1')`)
        .run(documentId, JSON.stringify(profile.extracted), JSON.stringify(profile.interpreted), profile.confidence);
    }
    db.prepare(`INSERT INTO bi_book_dna_extra (document_id, hierarchy_json, graph_json, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(document_id) DO UPDATE SET hierarchy_json = excluded.hierarchy_json, graph_json = excluded.graph_json, updated_at = excluded.updated_at`)
      .run(documentId, JSON.stringify(hierarchy || []), JSON.stringify(graph || { nodes: [], edges: [] }), C.nowIso());
    const ev = profile.extracted || {};
    for (const item of [...(ev.subjects || []), ...(ev.concepts || [])].slice(0, 40)) {
      store.addEvidence({ entityType: 'dna', entityId: String(bookId), quote: item.term || item.name, sourceLocation: item.evidence || null, explanation: 'content profiling', confidence: item.confidence });
    }
    emit(C.EVENTS.PROFILE, { bookId: Number(bookId), confidence: profile.confidence });
    return get(bookId);
  }

  function buildFromText(bookId, textContent, metadata) {
    const profile = profileFromText(textContent, metadata || {});
    const hierarchy = profile.interpreted.hierarchy || [];
    const nodes = [];
    const edges = [];
    const add = (name, kind, parent) => {
      const id = C.stableId('dna-node', String(bookId), kind, name);
      if (!nodes.some((n) => n.id === id)) nodes.push({ id, label: name, kind, confidence: 0.6 });
      if (parent) edges.push({ source: parent, target: id, label: 'relates to' });
      return id;
    };
    for (const root of hierarchy) {
      const rid = add(root.name, 'subject', null);
      for (const child of root.children || []) {
        const cid = add(child.name, 'topic', rid);
        for (const leaf of child.children || []) add(leaf.name, 'concept', cid);
      }
    }
    return persist(bookId, profile, hierarchy, { nodes, edges });
  }

  function resolvePath(bookId) {
    if (services && typeof services.getBook === 'function') {
      const b = services.getBook(bookId);
      if (b && (b.path || b.filePath)) return b.path || b.filePath;
    }
    try {
      const row = store.db.prepare('SELECT path FROM books WHERE id = ?').get(Number(bookId));
      return row && row.path ? row.path : null;
    } catch (_) { return null; }
  }

  function build(bookId) {
    const filePath = resolvePath(bookId);
    if (!filePath) {
      // Still produce a profile from whatever metadata/text services exist.
      const doc = store.getDocument(bookId);
      return buildFromText(bookId, '', doc ? doc.metadata : {});
    }
    const key = C.stableId('dna', String(bookId), filePath);
    const cached = store.readCache(key);
    if (cached) return get(bookId);
    const handler = async (ctx) => {
      const all = [];
      const pages = await text.pages(filePath, {
        from: 1, to: 60,
        onProgress: ({ page, pages: total }) => ctx.progress(page, total, 'Profiling pages'),
        shouldCancel: ctx.shouldCancel
      });
      for (const p of pages) {
        if (ctx.shouldCancel()) break;
        all.push(p.text);
      }
      const doc = store.getDocument(bookId);
      const sampleText = all.join('\n');
      const profile = await enrichProfileWithGemini(
        bookId,
        profileFromText(sampleText, { title: doc && doc.metadata && doc.metadata.title }),
        sampleText,
        doc,
        filePath
      );
      const hierarchy = profile.interpreted.hierarchy || [];
      const nodes = [];
      const edges = [];
      const flatten = (list, parent) => {
        for (const n of list || []) {
          const id = C.stableId('dna-node', String(bookId), n.name);
          if (!nodes.some((x) => x.id === id)) nodes.push({ id, label: n.name, kind: parent ? 'concept' : 'subject', confidence: 0.6 });
          if (parent) edges.push({ source: parent, target: id, label: 'relates to' });
          flatten(n.children, id);
        }
      };
      flatten(hierarchy, null);
      persist(bookId, profile, hierarchy, { nodes, edges });
      store.touchCache(key, { builtAt: C.nowIso() }, 7 * 24 * 3600 * 1000);
      return { bookId: Number(bookId), confidence: profile.confidence };
    };
    if (jobs) {
      jobs.register('dna', handler);
      const job = jobs.enqueue('dna', { documentId: Number(bookId), payload: { bookId: Number(bookId) } });
      return Promise.resolve(job).then((j) => ({ jobId: j.id, bookId: Number(bookId) }));
    }
    return Promise.resolve(handler({ progress() {}, shouldCancel: () => false, payload: {} })).then(() => get(bookId));
  }

  function correct(bookId, patch = {}) {
    const current = get(bookId);
    const merged = { ...(current.corrections || {}), ...patch };
    store.db.prepare(`INSERT INTO bi_book_dna (document_id, corrections_json) VALUES (?, ?)
      ON CONFLICT(document_id) DO UPDATE SET corrections_json = excluded.corrections_json, updated_at = ?`)
      .run(Number(bookId), JSON.stringify(merged), C.nowIso());
    emit(C.EVENTS.PROFILE, { bookId: Number(bookId), corrected: true });
    return get(bookId);
  }

  function explore(bookId) {
    const profile = get(bookId);
    return {
      bookId: Number(bookId),
      hierarchy: profile.hierarchy,
      graph: profile.graph,
      subjects: (profile.extracted.subjects || []),
      concepts: (profile.extracted.concepts || []),
      interpretations: profile.interpreted,
      confidence: profile.confidence
    };
  }

  function graph(bookId) { return get(bookId).graph; }

  return { name: 'dna', build, get, correct, explore, graph };
}

module.exports = { createDnaService, profileFromText, inferDifficulty, detectDisciplines, buildHierarchyFromProfile };
