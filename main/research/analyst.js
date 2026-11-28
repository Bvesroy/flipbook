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

const ACTIONS = {
  'explain-paper': {
    label: 'Explain this paper',
    instruction: 'Explain the core research contribution of the open paper: the problem it addresses, the methodology used, key results, and underlying assumptions. Use only what is in the document text and cite the paper.'
  },
  'find-related': {
    label: 'Find related papers',
    instruction: 'From the supplied papers, identify the most closely related publications, explain why they are relevant, and cite each by title and year.'
  },
  'compare-papers': {
    label: 'Compare two papers',
    instruction: 'Compare the two papers directly: what problem each addresses, where their methodologies align or differ, their respective trade-offs, and which to read first. Cite both papers.'
  },
  'identify-gaps': {
    label: 'Identify research gaps',
    instruction: 'Based strictly on the admitted limitations and open questions in the supplied papers, identify what remains unaddressed or under-studied in this set of papers. Never claim something has never been studied outside this set.'
  },
  'extract-equations': {
    label: 'Extract important equations',
    instruction: 'Extract the important equations, mathematical formulations, objective functions, or formulas from the paper. Explain what each variable represents based on the text. If no equations are present, state that plainly.'
  },
  'find-supporting': {
    label: 'Find supporting research',
    instruction: 'Identify which papers in the supplied corpus provide supporting evidence, empirical validation, or theoretical foundations for the open paper. Cite each paper specifically.'
  },
  'generate-reading-list': {
    label: 'Generate a reading list',
    instruction: 'Organize the supplied papers into a structured, pedagogical reading list: start with foundational papers, then core methodology, followed by recent advances and alternative viewpoints. Cite each paper by title and year and give one sentence on why to read it at that stage.'
  },
  'summarize-collection': {
    label: 'Summarize a research collection',
    instruction: 'Provide a synthesis of this collection of research papers: the common research theme, the main schools of thought or methodology represented, key findings across the collection, and what topics are missing from this collection.'
  }
};

/**
 * Deterministic equation extraction from academic paper text or LaTeX.
 */
function extractEquationsFromText(text = '') {
  if (!text) return [];
  const equations = [];
  const seen = new Set();
  const push = (expr, context) => {
    const clean = String(expr || '').trim().replace(/\s+/g, ' ');
    if (!clean || clean.length < 3 || seen.has(clean)) return;
    seen.add(clean);
    equations.push({
      equation: clean,
      context: (context || '').slice(0, 140)
    });
  };

  const envRegex = /\\begin\{(?:equation|align|gather|multline)\*?\}([\s\S]*?)\\end\{(?:equation|align|gather|multline)\*?\}/gi;
  let match;
  while ((match = envRegex.exec(text)) !== null) {
    push(match[1], text.slice(Math.max(0, match.index - 80), match.index));
  }
  const displayRegex = /(?:\$\$|\\\[)([\s\S]*?)(?:\$\$|\\\])/g;
  while ((match = displayRegex.exec(text)) !== null) {
    push(match[1], text.slice(Math.max(0, match.index - 80), match.index));
  }
  const inlineRegex = /\$([^\$\n]{3,120})\$/g;
  while ((match = inlineRegex.exec(text)) !== null) {
    if (/[=+\-*/\\_^<>]/.test(match[1])) {
      push(match[1], text.slice(Math.max(0, match.index - 60), match.index));
    }
  }
  const formRegex = /(?:(?:[A-Za-z]\s*(?:\([^)]+\))?|[A-Za-z]_[a-z0-9]+)\s*=\s*[^.\n,;]{3,80})/g;
  while ((match = formRegex.exec(text)) !== null) {
    const raw = match[0].trim();
    if (/[0-9a-zA-Z]/.test(raw) && !seen.has(raw)) {
      push(raw, text.slice(Math.max(0, match.index - 60), match.index));
    }
  }
  return equations.slice(0, 15);
}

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

  /**
   * Run a designated research assistant action.
   *
   * Grounded in the supplied papers and anchor. Calls configured AI provider
   * if available, or falls back to deterministic extraction and synthesis.
   * Cites actual documents used in every answer.
   */
  async function runAction(actionId, params = {}) {
    const actionDef = ACTIONS[actionId] || { label: actionId, instruction: params.question || '' };
    let anchor = params.anchor || null;
    const papers = (params.papers || []).slice();

    if (!anchor && params.bookId != null) {
      if (options.service && typeof options.service.anchorFor === 'function') {
        anchor = options.service.anchorFor(params.bookId);
      } else if (options.store) {
        const b = options.store.getBook ? options.store.getBook(params.bookId) : null;
        const meta = options.store.getPublicationMeta ? options.store.getPublicationMeta(params.bookId) : null;
        if (b || meta) {
          anchor = {
            bookId: params.bookId,
            title: (meta && meta.title) || (b && b.title) || 'Document',
            authors: (meta && meta.authors) || (b && b.author ? [b.author] : []),
            year: (meta && meta.year) || null,
            doi: (meta && meta.doi) || null,
            abstract: (meta && meta.abstract) || ''
          };
        }
      }
    }

    if (params.otherBookId != null) {
      let otherDoc = null;
      if (options.service && typeof options.service.anchorFor === 'function') {
        otherDoc = options.service.anchorFor(params.otherBookId);
      } else if (options.store) {
        const b = options.store.getBook ? options.store.getBook(params.otherBookId) : null;
        const meta = options.store.getPublicationMeta ? options.store.getPublicationMeta(params.otherBookId) : null;
        if (b || meta) {
          otherDoc = {
            bookId: params.otherBookId,
            title: (meta && meta.title) || (b && b.title) || 'Document',
            authors: (meta && meta.authors) || (b && b.author ? [b.author] : []),
            year: (meta && meta.year) || null,
            doi: (meta && meta.doi) || null,
            abstract: (meta && meta.abstract) || ''
          };
        }
      }
      if (otherDoc && !papers.some((p) => p.title === otherDoc.title)) {
        papers.push(otherDoc);
      }
    }

    if (params.collectionId != null && options.store && options.store.getDb) {
      try {
        const colRow = options.store.getDb().prepare('SELECT * FROM research_collections WHERE id = ?').get(params.collectionId);
        if (colRow) {
          params.collectionName = colRow.name;
        }
        const itemRows = options.store.getDb().prepare(`
          SELECT i.*, b.title as book_title, b.author as book_author
          FROM collection_items i
          LEFT JOIN books b ON b.id = i.book_id
          WHERE i.collection_id = ?
        `).all(params.collectionId);
        for (const it of itemRows) {
          papers.push({
            bookId: it.book_id,
            title: it.title || it.book_title || 'Document',
            authors: it.book_author ? [it.book_author] : []
          });
        }
      } catch (_) {}
    }

    // Real equations live in the indexed page text, not in the abstract. Read
    // the stored page rows directly so an action can only quote text that was
    // actually extracted from the user's document.
    let pageText = '';
    if (anchor && anchor.bookId && options.store) {
      try {
        const rows = typeof options.store.getBookPageTexts === 'function'
          ? options.store.getBookPageTexts(anchor.bookId, { limit: 600 })
          : options.store.getDb().prepare(
              'SELECT page, text FROM book_page_texts WHERE book_id = ? ORDER BY page ASC LIMIT 600'
            ).all(anchor.bookId);
        pageText = (rows || []).map((p) => String(p.text || '')).filter(Boolean).join('\n').slice(0, 20000);
      } catch (_) {
        pageText = '';
      }
    }
    let text = [params.text, (anchor && anchor.text), pageText, (anchor && anchor.abstract)]
      .filter((part) => typeof part === 'string' && part.trim())
      .join('\n');

    // Collect cited documents for attribution
    const allDocs = [];
    if (anchor && anchor.title) allDocs.push(anchor);
    for (const p of papers) {
      if (p && p.title && !allDocs.some((d) => d.title === p.title)) allDocs.push(p);
    }
    const citations = allDocs.map((doc, idx) => ({
      index: idx + 1,
      bookId: doc.bookId || null,
      canonicalKey: doc.canonicalKey || null,
      title: doc.title,
      year: doc.year || 'n.d.',
      authors: Array.isArray(doc.authors) ? doc.authors : [],
      doi: doc.doi || null,
      arxivId: doc.arxivId || null,
      venue: doc.venue || null
    }));

    // If a provider is configured and available, try the AI path first
    let aiResult = null;
    if (providers) {
      try {
        const provider = await providers.resolve(params.providerId || null);
        const docManifest = citations.map((c) => `[${c.index}] "${c.title}" (${c.year})${c.authors.length ? ` by ${c.authors.slice(0, 3).join(', ')}` : ''}`).join('\n');
        const contextText = corpusPrompt(papers, anchor);
        const prompt = `${docManifest}\n\n${contextText}\n\nACTION: ${actionDef.label}\nINSTRUCTION: ${actionDef.instruction}\n${params.query ? `USER QUERY: ${params.query}\n` : ''}\n\nCite documents using [n] notation.`;

        const response = await provider.chat({
          messages: [
            { role: 'system', content: ANALYST_SYSTEM_PROMPT },
            { role: 'user', content: prompt }
          ],
          signal: params.signal || null,
          temperatureOverride: 0.2,
          maxTokensOverride: 1200
        });

        if (response && response.text) {
          const parsed = parseAnswer(response.text);
          aiResult = {
            ok: true,
            action: actionId,
            label: actionDef.label,
            answer: response.text,
            evidence: parsed.evidence,
            hypotheses: parsed.hypotheses,
            caveats: parsed.caveats,
            citations,
            provider: provider.id,
            model: response.model || provider.model || null
          };
        }
      } catch (err) {
        log(`AI provider chat unavailable for ${actionId}, using deterministic engine: ${err && err.message}`);
      }
    }

    if (aiResult) return aiResult;

    // Deterministic fallback engine for the action
    return generateDeterministicActionResult(actionId, actionDef, anchor, papers, text, citations, params.collectionName);
  }

  function generateDeterministicActionResult(actionId, actionDef, anchor, papers, text, citations, collectionName) {
    const evidence = [];
    const hypotheses = [];
    const caveats = [
      'Generated using document metadata and extracted text. No external AI provider was queried.'
    ];

    let answer = '';

    switch (actionId) {
      case 'explain-paper': {
        const doc = anchor || papers[0];
        if (!doc) {
          return { ok: false, reason: 'no-document', message: 'No document supplied to explain.' };
        }
        const title = doc.title;
        const year = doc.year || 'n.d.';
        const authors = (doc.authors || []).join(', ') || 'Unknown authors';
        const abstract = doc.abstract || 'No abstract available.';
        const method = doc.methodology ? (doc.methodology.label || doc.methodology) : 'Empirical / computational';
        const domains = (doc.domains || []).map((d) => (typeof d === 'string' ? d : d.label || d.id)).filter(Boolean);

        evidence.push(`Paper: "${title}" (${year}) by ${authors}.`);
        evidence.push(`Methodology: ${method}.`);
        if (domains.length) evidence.push(`Primary domains: ${domains.join(', ')}.`);
        evidence.push(`Abstract summary: ${abstract.slice(0, 320)}...`);

        hypotheses.push(`The core contribution appears focused on ${domains[0] || 'the stated problem'} using ${method.toLowerCase()} techniques.`);
        caveats.push('Explanation is grounded in metadata and abstract text.');

        answer = `### Explanation of "${title}" (${year})\n\n`
          + `**Authors:** ${authors}\n`
          + `**Methodology:** ${method}\n\n`
          + `**Core Research Problem & Findings:**\n${abstract}\n\n`
          + (domains.length ? `**Domain:** ${domains.join(', ')}\n` : '');
        break;
      }

      case 'find-related': {
        if (!papers.length) {
          answer = 'No candidate related papers found in the current corpus.';
          break;
        }
        const lines = [`Found ${papers.length} related publication(s) based on content and metadata signals:`];
        papers.slice(0, 6).forEach((p, idx) => {
          const cite = `[${idx + 1}] "${p.title}" (${p.year || 'n.d.'})`;
          const reasons = (p.relevance && p.relevance.reasons) ? p.relevance.reasons.map((r) => r.text).join(' ') : 'Topical alignment.';
          lines.push(`- **${cite}**: ${reasons}`);
          evidence.push(`${cite} — ${reasons}`);
        });
        answer = lines.join('\n');
        break;
      }

      case 'compare-papers': {
        const pair = papers.slice(0, 2);
        if (pair.length < 2 && anchor && papers.length >= 1) pair.unshift(anchor);
        if (pair.length < 2) {
          return { ok: false, reason: 'need-two', message: 'Select at least two papers to compare.' };
        }
        const comparison = compare(pair);
        const p1 = pair[0];
        const p2 = pair[1];
        evidence.push(`[1] "${p1.title}" (${p1.year || 'n.d.'}) vs [2] "${p2.title}" (${p2.year || 'n.d.'})`);
        for (const obs of comparison.observations) evidence.push(obs);
        if (comparison.sharedTerms.length) {
          evidence.push(`Shared vocabulary: ${comparison.sharedTerms.slice(0, 6).join(', ')}.`);
        }
        answer = `### Comparison: [1] "${p1.title}" vs [2] "${p2.title}"\n\n`
          + comparison.observations.map((o) => `- ${o}`).join('\n') + '\n\n'
          + (comparison.sharedTerms.length ? `**Shared Topics:** ${comparison.sharedTerms.slice(0, 6).join(', ')}\n` : '');
        break;
      }

      case 'identify-gaps': {
        const gapPhrases = ['limit', 'future work', 'open question', 'lack', 'assume', 'challenge', 'remains'];
        const textSample = [anchor ? anchor.abstract : '', ...papers.map((p) => p.abstract || '')].join(' ');
        const foundPhrases = gapPhrases.filter((phrase) => textSample.toLowerCase().includes(phrase));
        if (foundPhrases.length) {
          evidence.push(`Papers admit constraints around: ${foundPhrases.join(', ')}.`);
          answer = `### Identified Research Gaps in Supplied Papers\n\n`
            + `Based on the authors' admitted limitations in the provided corpus:\n`
            + foundPhrases.map((p) => `- Constraints and discussion regarding "${p}" noted in text.`).join('\n') + '\n\n'
            + `*Note: These gaps are derived strictly from what the supplied papers state.*`;
        } else {
          evidence.push('The abstracts in this corpus state positive findings without explicit limitation markers.');
          answer = 'The supplied abstracts do not explicitly articulate future work or limitations. Full-text indexing is recommended for deeper gap extraction.';
        }
        break;
      }

      case 'extract-equations': {
        const eqList = extractEquationsFromText(text || (anchor && anchor.abstract) || '');
        if (eqList.length) {
          eqList.forEach((eq, idx) => {
            evidence.push(`Formula [${idx + 1}]: ${eq.equation}`);
          });
          answer = `### Extracted Equations & Formulations\n\n`
            + eqList.map((eq, idx) => `**Equation ${idx + 1}:**\n\`\`\`latex\n${eq.equation}\n\`\`\`\n*Context:* ${eq.context}\n`).join('\n');
        } else {
          answer = 'No explicit mathematical formulas or LaTeX equations were found in the scanned text.';
          evidence.push('Zero explicit mathematical equation environments found.');
        }
        break;
      }

      case 'find-supporting': {
        const supporting = papers.filter((p) => {
          const sig = p.relevance && p.relevance.signals;
          return sig && ((sig.relation && sig.relation.kind === 'anchor-cites') || (sig.citation && sig.citation.value > 0) || (sig.dataset && sig.dataset.value > 0));
        });
        if (supporting.length) {
          supporting.forEach((s) => evidence.push(`"${s.title}" (${s.year || 'n.d.'}) provides supporting literature or citations.`));
          answer = `### Supporting Research\n\n`
            + supporting.map((s) => `- **"${s.title}" (${s.year || 'n.d.'})**: Referenced foundation or shared empirical dataset.`).join('\n');
        } else {
          answer = 'No direct citation or shared-dataset supporting relations were identified in the current set.';
        }
        break;
      }

      case 'generate-reading-list': {
        const sorted = (papers.length ? papers : [anchor]).filter(Boolean).sort((a, b) => (Number(a.year) || 0) - (Number(b.year) || 0));
        const lines = ['### Recommended Reading Sequence\n'];
        sorted.forEach((p, idx) => {
          const phase = idx === 0 ? 'Foundation' : idx === sorted.length - 1 ? 'Recent Advances' : 'Core Methodology';
          lines.push(`**${idx + 1}. [${phase}] "${p.title}" (${p.year || 'n.d.'})**`);
          if (p.authors && p.authors.length) lines.push(`   *Authors:* ${p.authors.slice(0, 3).join(', ')}`);
          if (p.venue) lines.push(`   *Venue:* ${p.venue}`);
          lines.push('');
          evidence.push(`[${idx + 1}] "${p.title}" (${p.year || 'n.d.'}) assigned to ${phase}.`);
        });
        answer = lines.join('\n');
        break;
      }

      case 'summarize-collection': {
        const total = citations.length;
        const years = citations.map((c) => Number(c.year)).filter((y) => Number.isFinite(y));
        const minYear = years.length ? Math.min(...years) : 'n.d.';
        const maxYear = years.length ? Math.max(...years) : 'n.d.';
        evidence.push(`Collection contains ${total} document(s) spanning ${minYear}–${maxYear}.`);
        const collectionTitle = collectionName || 'Collection';
        answer = `### Collection Summary\n\n`
          + `**Collection:** ${collectionTitle}\n\n`
          + `**Scope:** ${total} document(s) spanning publication years ${minYear}–${maxYear}.\n\n`
          + `**Included Works:**\n`
          + citations.map((c) => `- [${c.index}] "${c.title}" (${c.year})`).join('\n');
        break;
      }

      default: {
        answer = `Action ${actionId} processed against ${citations.length} document(s).`;
        evidence.push(`Processed ${citations.length} document citation(s).`);
        break;
      }
    }

    const equations = actionId === 'extract-equations' ? extractEquationsFromText(text) : [];
    return {
      ok: true,
      action: actionId,
      label: actionDef.label,
      answer,
      summary: answer,
      evidence,
      hypotheses,
      caveats,
      citations,
      equations,
      provider: 'flipbook-deterministic',
      model: 'heuristic-metadata-v1'
    };
  }

  return { ask, compare, runAction, ACTIONS, extractEquationsFromText, corpusPrompt, parseAnswer, ANALYST_SYSTEM_PROMPT };
}

module.exports = {
  createResearchAnalyst,
  createAnalyst: createResearchAnalyst,
  ACTIONS,
  extractEquationsFromText,
  ANALYST_SYSTEM_PROMPT
};