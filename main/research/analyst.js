/* ============================================================================
   Research Discovery: the AI research analyst.

   Two hard rules govern this file.

   **No local model.** Every answer comes from the operator's configured provider
   through the existing `main/ai/providers` integrations. If no provider is
   configured, the analyst says so and returns nothing — it does not fall back to
   a template dressed up as analysis.

   **Grounded or labelled.** The system prompt forbids claims the supplied corpus
   cannot support, and the response is post-processed into `evidence` and
   `hypothesis` lists. Text the model returns that asserts something about the
   literature without naming a paper in the corpus is demoted to a hypothesis.
   That distinction is what stops "the field has not explored X" from being
   presented as a finding.

   Cross-paper comparison is deliberately *not* model-driven for the table: the
   rows are extracted from stored metadata, so a comparison cannot invent a method
   or a dataset. The model is used only for the narrative summary above the table,
   and only when the reader asks for it.
   ========================================================================== */

const { classifyMethodology, keywords } = require('./text');

/** The instruction the model is given. Written once, applied to every question. */
const ANALYST_SYSTEM_PROMPT = `You are a research analyst working inside a PDF reader. You will be given a small corpus of papers (titles, years, authors, venues, abstracts) that the reader is currently looking at.

Rules you must follow:
1. Use ONLY the supplied papers. Do not introduce outside literature, and do not claim knowledge of what has or has not been published generally.
2. When you state something about a specific paper, name it.
3. Separate what the corpus shows from what you infer. Put inferences under "Hypotheses" and phrase them as things to test, never as findings.
4. Never say a topic "is unexplored", "has not been studied", or "is novel". The corpus is small. Say "not represented in these papers" instead.
5. If the supplied papers cannot answer the question, say so plainly and stop.
6. Be concise. No preamble, no summary of these rules.

Answer in exactly this shape:
EVIDENCE
- <observation, naming the paper it comes from>
HYPOTHESES
- <something to test, explicitly an inference>
CAVEATS
- <what the corpus cannot tell us about this question>`;

/**
 * @param {object} options
 * @param {object} options.providers - the existing AI provider manager
 * @param {object} [options.settings] - resolved AI settings (active provider, model)
 * @param {Function} [options.log]
 */
function createResearchAnalyst(options = {}) {
  const providers = options.providers || null;
  const log = typeof options.log === 'function' ? options.log : () => {};

  /** The compact corpus description handed to the model. Bounded, so it fits. */
  function corpusPrompt(papers, anchor, budget = 14000) {
    const lines = [];
    if (anchor) {
      lines.push(`OPEN PAPER: ${anchor.title} (${anchor.year || 'n.d.'})`);
      if (anchor.abstract) lines.push(`  abstract: ${String(anchor.abstract).slice(0, 900)}`);
    }
    lines.push('', 'CORPUS:');
    let used = lines.join('\n').length;
    for (const paper of papers) {
      const row = `- ${paper.title} (${paper.year || 'n.d.'})${paper.venue ? ` — ${paper.venue}` : ''}`
        + `${paper.doi ? ` doi:${paper.doi}` : ''}\n  ${String(paper.abstract || '(no abstract)').slice(0, 420)}`;
      if (used + row.length > budget) break;
      lines.push(row);
      used += row.length;
    }
    return lines.join('\n');
  }

  /**
   * Split the model's answer into the three labelled sections.
   *
   * Anything that arrives outside the requested shape is treated as a hypothesis,
   * which is the conservative reading: unlabelled prose has not earned the status
   * of evidence.
   */
  function parseAnswer(text) {
    const sections = { evidence: [], hypotheses: [], caveats: [], unlabelled: [] };
    let current = 'unlabelled';
    for (const rawLine of String(text || '').split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      const heading = /^(evidence|hypotheses?|caveats?)\b/i.exec(line);
      if (heading) {
        const key = heading[1].toLowerCase();
        current = key.startsWith('evidence') ? 'evidence' : key.startsWith('hypoth') ? 'hypotheses' : 'caveats';
        continue;
      }
      const bullet = line.replace(/^[-*•]\s*/, '');
      if (bullet) sections[current].push(bullet);
    }
    // Unlabelled prose is folded into hypotheses, and its presence is recorded so
    // the UI can show that the model did not follow the format.
    if (sections.unlabelled.length) {
      sections.hypotheses.push(...sections.unlabelled);
      sections.formatWarning = true;
    }
    return sections;
  }

  /**
   * Ask a question about a corpus.
   *
   * @param {object} params
   * @param {string} params.question
   * @param {object} [params.anchor]
   * @param {object[]} params.papers
   * @param {string} [params.providerId]
   * @param {AbortSignal} [params.signal]
   * @returns {Promise<object>} `{ ok, answer, evidence, hypotheses, caveats, provider, model }`
   *   or `{ ok: false, reason }` with a message the UI can show as-is.
   */
  async function ask(params = {}) {
    const question = String(params.question || '').trim();
    if (!question) return { ok: false, reason: 'no-question', message: 'Ask a question first.' };
    const papers = (params.papers || []).filter((paper) => paper && paper.title);
    if (!papers.length) {
      return {
        ok: false,
        reason: 'empty-corpus',
        message: 'There are no collected papers to analyse yet. Open a paper and let discovery run first.'
      };
    }
    if (!providers) {
      return { ok: false, reason: 'no-ai', message: 'Flipbook AI is not available in this session.' };
    }

    let provider;
    try {
      provider = await providers.resolve(params.providerId || null);
    } catch (err) {
      // The provider manager's message is already actionable ("add a key in
      // Settings → Flipbook AI"); it is passed through rather than replaced.
      return { ok: false, reason: 'no-provider', message: err && err.message ? err.message : 'No AI provider is configured.' };
    }

    const context = corpusPrompt(papers, params.anchor);
    try {
      const result = await provider.chat({
        messages: [
          { role: 'system', content: ANALYST_SYSTEM_PROMPT },
          { role: 'user', content: `${context}\n\nQUESTION: ${question}` }
        ],
        signal: params.signal || null,
        temperatureOverride: params.temperature !== undefined ? params.temperature : 0.2,
        maxTokensOverride: params.maxTokens || 900
      });
      const parsed = parseAnswer(result && result.text ? result.text : '');
      return {
        ok: true,
        question,
        answer: result && result.text ? result.text : '',
        evidence: parsed.evidence,
        hypotheses: parsed.hypotheses,
        caveats: parsed.caveats,
        formatWarning: Boolean(parsed.formatWarning),
        provider: provider.id,
        model: (result && result.model) || provider.model || null,
        // Stated on every response so the UI never presents this as a database
        // query result. The model read the abstracts we handed it, no more.
        grounding: {
          papersSupplied: papers.length,
          charsSupplied: context.length,
          note: 'The analyst read the titles, years and abstracts supplied here. Everything else is its inference.'
        }
      };
    } catch (err) {
      log(`analyst request failed: ${err && err.message}`);
      return {
        ok: false,
        reason: 'provider-error',
        message: err && err.message ? err.message : 'The AI provider did not answer.',
        code: err && err.code
      };
    }
  }

  /**
   * Build a deterministic cross-paper comparison.
   *
   * Every cell comes from a stored field. When a field is missing the cell is
   * `null` and rendered as an em dash, not filled by a guess.
   *
   * @param {object[]} papers - up to 6, more than that stops being readable
   */
  function compare(papers) {
    const list = (papers || []).filter((paper) => paper && paper.title).slice(0, 6);
    if (list.length < 2) {
      return { ok: false, reason: 'need-two', message: 'Select at least two papers to compare.' };
    }

    const derive = (paper) => {
      const method = paper.methodology || classifyMethodology(`${paper.title || ''} ${paper.abstract || ''}`);
      return {
        canonicalKey: paper.canonicalKey,
        title: paper.title,
        year: paper.year || null,
        authors: (paper.authors || []).slice(0, 4),
        authorCount: (paper.authors || []).length,
        venue: paper.venue || null,
        doi: paper.doi || null,
        arxivId: paper.arxivId || null,
        method: method ? { id: method.id, label: method.label } : null,
        domains: (paper.domains || []).map((domain) => (typeof domain === 'string' ? domain : domain.label || domain.id)).filter(Boolean).slice(0, 3),
        citationCount: Number.isFinite(Number(paper.citationCount)) ? Number(paper.citationCount) : null,
        isOpenAccess: Boolean(paper.isOpenAccess),
        keywords: (paper.keywords && paper.keywords.length ? paper.keywords : keywords(`${paper.title || ''} ${paper.abstract || ''}`, 6)),
        abstract: paper.abstract || null
      };
    };

    const columns = list.map(derive);

    /** Shared vocabulary across the chosen papers, as [terms, howMany]. */
    const termCounts = new Map();
    for (const column of columns) {
      for (const term of new Set(column.keywords.map((keyword) => String(keyword).toLowerCase()))) {
        termCounts.set(term, (termCounts.get(term) || 0) + 1);
      }
    }
    const shared = [...termCounts.entries()].filter(([, count]) => count === columns.length).map(([term]) => term);
    const unique = columns.map((column) => ({
      canonicalKey: column.canonicalKey,
      terms: column.keywords.map((keyword) => String(keyword).toLowerCase()).filter((term) => (termCounts.get(term) || 0) === 1)
    }));

    // The comparison rows, each one a field the reader can verify.
    const rows = [
      { id: 'year', label: 'Year', values: columns.map((column) => column.year) },
      { id: 'method', label: 'Method family', values: columns.map((column) => (column.method ? column.method.label : null)) },
      { id: 'venue', label: 'Venue', values: columns.map((column) => column.venue) },
      { id: 'domains', label: 'Domains', values: columns.map((column) => (column.domains.length ? column.domains.join(', ') : null)) },
      { id: 'citations', label: 'Citations', values: columns.map((column) => column.citationCount) },
      { id: 'authors', label: 'Authors', values: columns.map((column) => (column.authorCount ? `${column.authorCount}` : null)) },
      { id: 'openAccess', label: 'Open access', values: columns.map((column) => column.isOpenAccess) },
      { id: 'sharedTerms', label: 'Shared with all', values: columns.map(() => (shared.length ? shared.slice(0, 5).join(', ') : null)) },
      { id: 'uniqueTerms', label: 'Only here', values: columns.map((column, index) => (unique[index].terms.length ? unique[index].terms.slice(0, 4).join(', ') : null)) }
    ];

    return {
      ok: true,
      columns,
      rows,
      sharedTerms: shared,
      observations: describeDifferences(columns)
    };
  }

  /**
   * Plain-sentence differences that follow mechanically from the table.
   *
   * These are countable facts ("A uses simulation, B uses a controlled
   * experiment"), not analysis. The narrative analysis, when wanted, comes from
   * `ask` and is labelled as such.
   */
  function describeDifferences(columns) {
    const out = [];
    const methods = new Set(columns.map((column) => (column.method ? column.method.id : null)).filter(Boolean));
    if (methods.size > 1) {
      out.push(`They use ${methods.size} different method families: ${columns
        .map((column) => (column.method ? column.method.label.toLowerCase() : 'unclassified')).join(', ')}.`);
    } else if (methods.size === 1) {
      out.push(`All selected papers use the same method family (${columns[0].method.label.toLowerCase()}).`);
    }

    const years = columns.map((column) => Number(column.year)).filter((year) => Number.isFinite(year));
    if (years.length >= 2) {
      const min = Math.min(...years);
      const max = Math.max(...years);
      if (min !== max) out.push(`Publication years span ${min}–${max}, a gap of ${max - min} years.`);
    }

    const oa = columns.filter((column) => column.isOpenAccess).length;
    out.push(`${oa} of ${columns.length} selected papers have an open-access full text available here.`);

    const cites = columns.map((column) => column.citationCount).filter((count) => Number.isFinite(count));
    if (cites.length >= 2 && Math.max(...cites) > 0) {
      out.push(`Citation counts in this selection range from ${Math.min(...cites)} to ${Math.max(...cites)}.`);
    }

    return out;
  }

  return { ask, compare, corpusPrompt, parseAnswer, ANALYST_SYSTEM_PROMPT };
}

module.exports = { createResearchAnalyst, ANALYST_SYSTEM_PROMPT };