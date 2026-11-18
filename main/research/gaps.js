/* ============================================================================
   Research Discovery: research gap detection.

   This is the most dangerous feature in the module, so it is built around what it
   may *not* claim.

   The failure mode it exists to avoid: run a search, get nothing back, and tell
   the operator "this area is unexplored". That statement is almost always false
   — it usually means the query was written in the wrong vocabulary, the sources
   that cover the field are not the ones we asked, or the work is published under
   a name nobody guessed. Presenting that as a gap is the worst kind of error
   because it is actionable and wrong.

   So a gap candidate here is never "nobody has studied this". It is one of:

     `limitation`     — an author *states* a limitation in the abstract. Evidence
                        is quoted. This is the strongest kind because it is
                        somebody's own sentence.
     `method-gap`     — a well-studied problem in this set is dominated by one
                        method family, so other methods are underrepresented
                        *in this corpus*. Scoped to the corpus, explicitly.
     `thin-coverage`  — a sub-topic appears in only a handful of the collected
                        papers. Reported with the counts so the reader sees how
                        thin the sample is.
     `unmeasured`     — a stated limitation that no collected paper's abstract
                        appears to address, phrased as "not addressed in the
                        papers collected here".

   Every candidate carries `evidence` and `scope`. `scope` always names the corpus
   the observation was drawn from, and the whole payload carries a `caveat` string
   that the UI is expected to display verbatim. Anything the corpus cannot support
   is returned as `null`, not as a guess.
   ========================================================================== */

const { limitationPassages, classifyMethodology, keyphrases, stem, tokenize, isContentWord } = require('./text');

/** The sentence that must accompany any gap report. */
const CAVEAT = 'These are observations about the papers Flipbook collected, not a claim that no research exists elsewhere. '
  + 'A small corpus makes everything look underexplored.';

/** A method family must exceed this share before the others count as thin. */
const DOMINANCE_THRESHOLD = 0.6;

/** Minimum papers needed before a distribution is worth describing at all. */
const MIN_CORPUS = 5;

/**
 * Group papers by their methodology id.
 *
 * @param {object[]} papers
 * @returns {{ counts: Map<string, number>, labels: Map<string, string>, total: number, classified: number }}
 */
function methodologyDistribution(papers) {
  const counts = new Map();
  const labels = new Map();
  let classified = 0;
  for (const paper of papers) {
    const method = paper.methodology
      || classifyMethodology(`${paper.title || ''} ${paper.abstract || ''}`);
    if (!method || !method.id) continue;
    counts.set(method.id, (counts.get(method.id) || 0) + 1);
    labels.set(method.id, method.label || method.id);
    classified += 1;
  }
  return { counts, labels, total: papers.length, classified };
}

/**
 * @param {object} [options]
 * @param {object} [options.log]
 */
function createGapAnalyzer(options = {}) {
  const log = typeof options.log === 'function' ? options.log : () => {};

  /**
   * Find gap candidates in a corpus.
   *
   * @param {object} corpus
   * @param {object}   corpus.anchor   - the open paper
   * @param {object[]} corpus.papers   - papers collected for it (categories flattened)
   * @param {string}   [corpus.label]  - how to describe the corpus in `scope`
   * @returns {{ ok: boolean, reason?: string, candidates: object[], caveat: string, corpusSize: number, distribution: object }}
   */
  function analyze(corpus = {}) {
    const anchor = corpus.anchor || null;
    const papers = (corpus.papers || []).filter((paper) => paper && paper.title);
    const label = corpus.label || (anchor && anchor.title ? `papers discovered around “${anchor.title}”` : 'the collected papers');

    if (papers.length < MIN_CORPUS) {
      // Not "no gaps found" — not enough evidence to look.
      return {
        ok: false,
        reason: 'insufficient-corpus',
        detail: `${papers.length} paper(s) collected; at least ${MIN_CORPUS} are needed before a distribution means anything.`,
        candidates: [],
        caveat: CAVEAT,
        corpusSize: papers.length,
        distribution: null
      };
    }

    const candidates = [];
    const distribution = methodologyDistribution(papers);

    // ---- 1. Stated limitations -------------------------------------------
    // Only from papers whose abstract we actually hold. An abstract that ends in
    // a truncated publisher blurb is skipped rather than mined for a fake gap.
    const limitationEvidence = [];
    for (const paper of [anchor, ...papers]) {
      if (!paper || !paper.abstract) continue;
      const passages = limitationPassages(paper.abstract);
      for (const passage of passages) {
        // `limitationPassages` reports `text` and `cues`; reading `sentence`/`cue`
        // here silently dropped every passage, so this check produced no
        // candidates at all. Both spellings are accepted so the analyzer runs
        // against either shape of the extractor.
        const quote = passage.text || passage.sentence || '';
        if (!quote) continue;
        limitationEvidence.push({
          canonicalKey: paper.canonicalKey || null,
          title: paper.title,
          year: paper.year || null,
          quote,
          cue: (passage.cues && passage.cues[0]) || passage.cue || null
        });
      }
    }

    if (limitationEvidence.length) {
      // Cluster the limitation sentences so five papers saying "small dataset"
      // produce one candidate rather than five identical ones.
      const grouped = new Map();
      for (const evidence of limitationEvidence) {
        const theme = themeOf(evidence.quote);
        if (!theme) continue;
        if (!grouped.has(theme.id)) grouped.set(theme.id, { theme, evidence: [] });
        grouped.get(theme.id).evidence.push(evidence);
      }
      for (const group of grouped.values()) {
        candidates.push({
          id: `limitation:${group.theme.id}`,
          kind: 'limitation',
          title: group.theme.label,
          observation: `${group.evidence.length} collected paper${group.evidence.length === 1 ? '' : 's'} state this limitation directly.`,
          scope: label,
          evidence: group.evidence.slice(0, 4),
          confidence: group.evidence.length >= 3 ? 'supported' : 'single-source',
          suggestion: `Look for work that addresses ${group.theme.label.toLowerCase()}.`
        });
      }
    }

    // ---- 2. Method dominance ---------------------------------------------
    if (distribution.classified >= MIN_CORPUS) {
      const ranked = [...distribution.counts.entries()].sort((a, b) => b[1] - a[1]);
      const [topId, topCount] = ranked[0] || [];
      const share = topId ? topCount / distribution.classified : 0;
      if (topId && share >= DOMINANCE_THRESHOLD && ranked.length >= 2) {
        const others = ranked.slice(1).map(([id, count]) => ({
          id,
          label: distribution.labels.get(id) || id,
          count,
          share: Number((count / distribution.classified).toFixed(2))
        }));
        candidates.push({
          id: `method-gap:${topId}`,
          kind: 'method-gap',
          title: `${distribution.labels.get(topId) || topId} dominates this collection`,
          observation: `${topCount} of ${distribution.classified} classified papers use one approach (${Math.round(share * 100)}%); `
            + `${others.map((entry) => `${entry.label} appears in ${entry.count}`).join(', ')}.`,
          scope: label,
          evidence: others,
          confidence: 'corpus-relative',
          suggestion: `A study using ${others[0] ? others[0].label.toLowerCase() : 'a different method'} on the same question would test whether the result is method-specific.`
        });
      }
    }

    // ---- 3. Thin sub-topics ----------------------------------------------
    // Keyphrases that appear in the anchor and in a minority of the corpus.
    if (anchor) {
      const phraseStats = new Map();
      const anchorPhrases = keyphrases(`${anchor.title || ''} ${anchor.abstract || ''}`, 14);
      const corpusSets = papers.map((paper) => ({
        key: paper.canonicalKey,
        title: paper.title,
        year: paper.year,
        terms: new Set(tokenize(`${paper.title || ''} ${paper.abstract || ''}`).filter(isContentWord).map(stem))
      }));

      for (const phrase of anchorPhrases) {
        const terms = tokenize(phrase).filter(isContentWord).map(stem);
        if (terms.length < 2) continue;
        let hits = 0;
        const hitPapers = [];
        for (const entry of corpusSets) {
          if (terms.every((term) => entry.terms.has(term))) {
            hits += 1;
            hitPapers.push({ title: entry.title, year: entry.year, canonicalKey: entry.key });
          }
        }
        // Thin means "some, but few": zero hits is an absence of evidence, not
        // evidence of a gap, and is deliberately excluded.
        if (hits >= 1 && hits <= Math.max(2, Math.floor(papers.length * 0.15))) {
          phraseStats.set(phrase, { hits, papers: hitPapers });
        }
      }

      for (const [phrase, stat] of [...phraseStats.entries()].slice(0, 4)) {
        candidates.push({
          id: `thin-coverage:${phrase.toLowerCase().replace(/\s+/g, '-')}`,
          kind: 'thin-coverage',
          title: `“${phrase}” appears in few of the collected papers`,
          observation: `Only ${stat.hits} of ${papers.length} collected papers mention this term.`,
          scope: label,
          evidence: stat.papers.slice(0, 3),
          confidence: 'corpus-relative',
          suggestion: `Search explicitly for “${phrase}” before concluding it is underexplored — the term may appear under a different name.`
        });
      }
    }

    // ---- 4. Unmeasured: a stated limitation that no paper addresses -------
    for (const candidate of candidates.filter((entry) => entry.kind === 'limitation')) {
      const theme = candidate.title.toLowerCase();
      const addressed = papers.filter((paper) => {
        const text = `${paper.title || ''} ${paper.abstract || ''}`.toLowerCase();
        return text.includes(theme.split(' ')[0]) && text.length > 0;
      });
      // Only reported when *nothing* in the corpus looks related; the phrasing
      // stays strictly inside the corpus.
      if (!addressed.length) {
        candidate.unmeasured = true;
        candidate.observation += ' No other collected paper in this set appears to address it.';
      }
    }

    // Order: stated limitations first (they are somebody's own words), then
    // corpus-relative distributions.
    const order = { limitation: 0, 'method-gap': 1, 'thin-coverage': 2 };
    candidates.sort((a, b) => (order[a.kind] - order[b.kind])
      || String(a.title).localeCompare(String(b.title)));

    log(`gap analysis: ${papers.length} papers, ${candidates.length} candidates`);

    return {
      ok: true,
      candidates: candidates.slice(0, 10),
      caveat: CAVEAT,
      corpusSize: papers.length,
      distribution: {
        classified: distribution.classified,
        total: distribution.total,
        methods: [...distribution.counts.entries()].map(([id, count]) => ({
          id,
          label: distribution.labels.get(id) || id,
          count,
          share: Number((count / Math.max(1, distribution.classified)).toFixed(2))
        })).sort((a, b) => b.count - a.count)
      },
      // Said out loud so the UI cannot render a gap list without the caveat.
      scopeStatement: `Based on ${papers.length} papers collected for this session.`
    };
  }

  /**
   * Reduce a limitation sentence to a theme.
   *
   * A keyword theme, not a model summary: the point is to group sentences that
   * name the same shortcoming ("small sample", "limited to simulation") so the
   * evidence count is honest. Returns null for a sentence too vague to theme,
   * which is better than emitting an unlabelled "limitation" bucket.
   */
  function themeOf(sentence) {
    const text = String(sentence || '').toLowerCase();
    const themes = [
      { id: 'generalisation', label: 'Generalisation beyond the study setting', terms: ['generaliz', 'generaliz', 'real-world', 'real world', 'external valid', 'single hospital', 'single center', 'single centre', 'domain shift', 'out-of-distribution'] },
      { id: 'scale', label: 'Scale and sample size', terms: ['small sample', 'small dataset', 'limited sample', 'sample size', 'limited data', 'few subjects', 'small cohort', 'small-scale'] },
      { id: 'sim-to-real', label: 'Simulation-to-reality transfer', terms: ['sim-to-real', 'sim to real', 'simulation to reality', 'simulated environ', 'synthetic data', 'reality gap'] },
      { id: 'compute', label: 'Compute and cost', terms: ['computational cost', 'expensive', 'prohibitive', 'compute budget', 'training time', 'resource intensive'] },
      { id: 'labelling', label: 'Dependence on labelled data', terms: ['annotation', 'labelled data', 'labeled data', 'manual label', 'supervision'] },
      { id: 'temporal', label: 'Temporal and distributional drift', terms: ['temporal', 'over time', 'drift', 'seasonal'] },
      { id: 'interpretability', label: 'Interpretability', terms: ['interpretab', 'explainab', 'black box', 'black-box'] },
      { id: 'robustness', label: 'Robustness and failure modes', terms: ['robust', 'failure', 'adversarial', 'sensitivity to'] },
      { id: 'evaluation', label: 'Evaluation methodology', terms: ['benchmark', 'no standard', 'lack of comparab', 'metric'] },
      { id: 'scope', label: 'Narrow study scope', terms: ['limited to', 'only consider', 'restricted to', 'does not consider', 'single task', 'narrow'] }
    ];
    for (const theme of themes) {
      if (theme.terms.some((term) => text.includes(term))) return theme;
    }
    return null;
  }

  return { analyze, themeOf, CAVEAT, MIN_CORPUS, DOMINANCE_THRESHOLD };
}

module.exports = { createGapAnalyzer, CAVEAT, MIN_CORPUS, DOMINANCE_THRESHOLD, methodologyDistribution };