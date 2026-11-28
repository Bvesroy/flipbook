/* ============================================================================
   Research Lab: prompt builders.

   Every export here is a pure function `(context) -> { system, prompt, schema }`.
   No I/O, no model call, no state. The nine builders cover the lab's model
   tasks; the model layer (`llm.js`) supplies the JSON-only output contract and
   validates against the schema each builder returns.

   The schema subset is deliberately the one documented in
   `docs/architecture/RESEARCH_LAB_INTERFACES.md`: `type`, `required`,
   `properties`, `items`, `enum`. Limits are expressed in the prompt text, not
   in extra schema keywords.

   Provenance is the invariant. A supplied evidence id is the ONLY id that may
   appear in a `citations` array; a quote must be copied from supplied text or
   left empty; an author, DOI, page or finding that is not in the context does
   not exist for these prompts.
   ========================================================================== */

const {
  MODES, MODE_LIST, ROLE_LIST, QUESTION_LEVEL_LIST,
  VERDICT_LIST, GAP_KIND_LIST, REPORT_SECTIONS
} = require('./contracts');

/* ------------------------------------------------------------------------- */
/* 1. Shared rules (present in every system prompt)                           */
/* ------------------------------------------------------------------------- */

const ANTI_FABRICATION = [
  'PROVENANCE RULES (absolute):',
  '- Never invent, guess, extrapolate or fill in a source, title, author, DOI, URL, page number, quote, citation or finding.',
  '- Never produce an identifier that is not listed under EVIDENCE IDS in this prompt. Do not renumber or shorten supplied ids.',
  '- Every claim, comparison, gap, question and rationale must cite at least one evidence id supplied in this prompt.',
  '- If the supplied evidence does not support something, omit it or say explicitly that evidence is insufficient. Never substitute a plausible-sounding source.',
  '- Model-written analysis belongs in analysis/reasoning/content fields. A quote field may only contain text supplied here, copied exactly, or be left empty.',
  '- Return exactly one JSON object matching the given schema. No prose before or after it.'
].join('\n');

const MODE_GUIDANCE = `Research modes (contracts.js): ${MODE_LIST.join(', ')}. Use the active mode to set depth and breadth.`;
const LEVEL_GUIDANCE = `Question levels (contracts.js): ${QUESTION_LEVEL_LIST.join(', ')}. Use these exact level values when generating questions.`;
const ROLE_GUIDANCE = `Specialist roles (contracts.js): ${ROLE_LIST.join(', ')}. Use these exact role values when planning agents.`;

/* ------------------------------------------------------------------------- */
/* 2. Context helpers                                                         */
/* ------------------------------------------------------------------------- */

function ctx(context) {
  return context && typeof context === 'object' ? context : {};
}

function str(value) {
  return String(value == null ? '' : value).trim();
}

/** Strings from an array or a newline-separated string; no fabrication. */
function list(value, limit = 40) {
  if (Array.isArray(value)) return value.map(str).filter(Boolean).slice(0, limit);
  if (value == null) return [];
  return str(value).split(/\r?\n/).map(str).filter(Boolean).slice(0, limit);
}

function modeOf(context) {
  const mode = str(context.mode);
  return MODE_LIST.includes(mode) ? mode : MODES.DETAILED;
}

/** Ids supplied in context, in first-seen order, deduplicated. */
function evidenceIds(context) {
  const out = [];
  const candidates = [...list(context.evidenceIds || context.ids || context.citations, 50)];
  if (Array.isArray(context.evidence)) {
    for (const item of context.evidence) {
      if (item && typeof item === 'object') candidates.push(str(item.id || item.evidenceId || item.key));
    }
  }
  for (const value of candidates) {
    if (value && !out.includes(value)) out.push(value);
    if (out.length >= 50) break;
  }
  return out;
}

/** Render only fields that are actually present — never a placeholder value. */
function objectLines(items, keys, limit = 20) {
  if (!Array.isArray(items)) return [];
  return items.slice(0, limit).map((item, index) => {
    if (!item || typeof item !== 'object') return `${index + 1}. ${str(item)}`;
    const parts = [];
    for (const key of keys) {
      const value = item[key];
      if (value != null && str(value)) parts.push(`${key}: ${str(value)}`);
    }
    return parts.length ? `${index + 1}. ${parts.join('; ')}` : '';
  }).filter(Boolean);
}

/** The evidence block every prompt embeds: allowed ids + supplied material. */
function evidenceBlock(context) {
  const ids = evidenceIds(context);
  const lines = [
    ...objectLines(context.evidence, ['id', 'title', 'quote', 'abstract', 'analysis', 'source', 'year'], 30),
    ...list(context.evidenceLines || context.passages, 30)
  ];
  return [
    'EVIDENCE IDS (the ONLY ids you may cite):',
    ids.length ? ids.join(', ') : '(none supplied — cite nothing and state that evidence is insufficient)',
    'SUPPLIED EVIDENCE (copy exactly where a quote is required):',
    lines.length ? lines.join('\n') : '(no evidence supplied)'
  ].join('\n');
}

function systemFor(context, task, extras = []) {
  const c = ctx(context);
  return [
    'You are a research lab assistant. Work only from the material supplied in this prompt.',
    task,
    `Active research mode: ${modeOf(c)}. ${MODE_GUIDANCE}`,
    LEVEL_GUIDANCE,
    ROLE_GUIDANCE,
    ...extras.filter(Boolean),
    ANTI_FABRICATION
  ].filter(Boolean).join('\n\n');
}

/** Compose a prompt from labeled blocks plus the mandatory evidence block. */
function promptFor(context, blocks) {
  const c = ctx(context);
  const parts = blocks
    .map(([label, value]) => {
      const text = Array.isArray(value) ? value.map((line) => `- ${line}`).join('\n') : str(value);
      return text ? `${label}:\n${text}` : '';
    })
    .filter(Boolean);
  parts.push(evidenceBlock(c));
  return parts.join('\n\n');
}

/* ------------------------------------------------------------------------- */
/* 3. Prompt builders                                                         */
/* ------------------------------------------------------------------------- */

/** Split one objective into answerable sub-questions and search terms. */
function decompose(context) {
  const c = ctx(context);
  return {
    system: systemFor(c,
      'Decompose the objective into a small set of independent, answerable sub-questions and the search terms needed to investigate them.'),
    prompt: promptFor(c, [
      ['QUESTION', c.question || c.objective],
      ['MODE', modeOf(c)],
      ['DOCUMENT IDS (supplied)', list(c.documentIds, 40)],
      ['SOURCES (supplied)', list(c.sources, 20)],
      ['NOTES', c.notes]
    ]),
    schema: {
      type: 'object',
      required: ['objective', 'subQuestions', 'terms', 'mode'],
      properties: {
        objective: { type: 'string' },
        subQuestions: { type: 'array', items: { type: 'string' } },
        terms: { type: 'array', items: { type: 'string' } },
        mode: { type: 'string', enum: MODE_LIST }
      }
    }
  };
}

/** Assign each sub-question to one specialist role from contracts.js. */
function planAgents(context) {
  const c = ctx(context);
  return {
    system: systemFor(c,
      'Plan a specialist team. One task per agent, each traceable to a sub-question. Use only the listed roles and cite supplied evidence ids for any task that depends on evidence.'),
    prompt: promptFor(c, [
      ['QUESTION', c.question],
      ['OBJECTIVE', c.objective],
      ['SUB-QUESTIONS', list(c.subQuestions || c.decomposition, 20)],
      ['MAX AGENTS', c.maxAgents != null ? String(c.maxAgents) : ''],
      ['AVAILABLE ROLES', ROLE_LIST],
      ['MODE', modeOf(c)]
    ]),
    schema: {
      type: 'object',
      required: ['mode', 'agents'],
      properties: {
        mode: { type: 'string', enum: MODE_LIST },
        agents: {
          type: 'array',
          items: {
            type: 'object',
            required: ['role', 'label', 'task', 'evidenceIds'],
            properties: {
              role: { type: 'string', enum: ROLE_LIST },
              label: { type: 'string' },
              task: { type: 'string' },
              evidenceIds: { type: 'array', items: { type: 'string' } }
            }
          }
        }
      }
    }
  };
}

/** Write a sourced report from an already-verified evidence collection. */
function synthesize(context) {
  const c = ctx(context);
  return {
    system: systemFor(c,
      'Synthesize a report from the supplied findings and evidence. Every section must carry citations naming only supplied evidence ids; omit unsupported claims rather than writing them plausibly.'),
    prompt: promptFor(c, [
      ['QUESTION', c.question],
      ['OBJECTIVE', c.objective],
      ['SUB-QUESTIONS', list(c.subQuestions, 20)],
      ['FINDINGS', objectLines(c.findings, ['id', 'agent', 'analysis', 'claim', 'evidenceIds'], 30)],
      ['REPORT SECTIONS (suggested)', REPORT_SECTIONS],
      ['MODE', modeOf(c)]
    ]),
    schema: {
      type: 'object',
      required: ['title', 'summary', 'sections', 'mode'],
      properties: {
        title: { type: 'string' },
        summary: { type: 'string' },
        mode: { type: 'string', enum: MODE_LIST },
        sections: {
          type: 'array',
          items: {
            type: 'object',
            required: ['heading', 'content', 'citations'],
            properties: {
              heading: { type: 'string' },
              content: { type: 'string' },
              citations: { type: 'array', items: { type: 'string' } }
            }
          }
        }
      }
    }
  };
}

/** Decide which evidence-backed findings survive review. */
function reviewFindings(context) {
  const c = ctx(context);
  return {
    system: systemFor(c,
      'Review the supplied findings for grounding and internal consistency. Accept or reject by evidence id only; explain every decision with citations from the supplied ids.'),
    prompt: promptFor(c, [
      ['QUESTION', c.question],
      ['REVIEW CRITERIA', list(c.criteria || c.rubric, 20)],
      ['FINDINGS', objectLines(c.findings, ['id', 'claim', 'analysis', 'evidenceIds', 'confidence'], 30)],
      ['MODE', modeOf(c)]
    ]),
    schema: {
      type: 'object',
      required: ['decision', 'notes', 'accepted', 'rejected', 'citations'],
      properties: {
        decision: { type: 'string', enum: ['accept', 'revise', 'reject'] },
        notes: { type: 'string' },
        accepted: { type: 'array', items: { type: 'string' } },
        rejected: { type: 'array', items: { type: 'string' } },
        citations: { type: 'array', items: { type: 'string' } }
      }
    }
  };
}

/** Check one report section against its citations. */
function reviewSection(context) {
  const c = ctx(context);
  const section = c.section && typeof c.section === 'object' ? c.section : {};
  return {
    system: systemFor(c,
      'Review one report section. Flag any statement that is not supported by a supplied evidence id, and never replace it with an invented source. Suggestions must cite supplied ids.'),
    prompt: promptFor(c, [
      ['QUESTION', c.question],
      ['SECTION HEADING', section.heading || c.heading],
      ['SECTION TEXT', section.content || section.text || c.content],
      ['SECTION CITATIONS', list(section.citations || c.citations, 30)],
      ['REVIEW CRITERIA', list(c.criteria, 20)]
    ]),
    schema: {
      type: 'object',
      required: ['approved', 'issues', 'suggestions', 'citations'],
      properties: {
        approved: { type: 'boolean' },
        issues: { type: 'array', items: { type: 'string' } },
        suggestions: { type: 'array', items: { type: 'string' } },
        citations: { type: 'array', items: { type: 'string' } }
      }
    }
  };
}

/** Generate follow-up questions across all seven contracts.js levels. */
function generateQuestions(context) {
  const c = ctx(context);
  return {
    system: systemFor(c,
      'Generate follow-up research questions spanning the seven listed levels. Each rationale must cite supplied evidence ids; do not assert facts that no supplied source supports.'),
    prompt: promptFor(c, [
      ['QUESTION', c.question],
      ['TOPIC', c.topic || c.objective],
      ['PREFERRED LEVEL', c.level],
      ['COUNT', c.count != null ? String(c.count) : ''],
      ['MODE', modeOf(c)],
      ['KNOWN GAPS', list(c.gaps, 20)]
    ]),
    schema: {
      type: 'object',
      required: ['questions'],
      properties: {
        mode: { type: 'string', enum: MODE_LIST },
        questions: {
          type: 'array',
          items: {
            type: 'object',
            required: ['level', 'question', 'rationale', 'citations'],
            properties: {
              level: { type: 'string', enum: QUESTION_LEVEL_LIST },
              question: { type: 'string' },
              rationale: { type: 'string' },
              citations: { type: 'array', items: { type: 'string' } }
            }
          }
        }
      }
    }
  };
}

/** Verify a claim strictly against supplied evidence and the verdict enum. */
function verifyClaim(context) {
  const c = ctx(context);
  return {
    system: systemFor(c,
      'Verify the claim only against the supplied evidence. Use one of the listed verdicts, explain the reasoning with citations from the supplied ids, and report contradicting evidence separately instead of discarding it.'),
    prompt: promptFor(c, [
      ['CLAIM', c.claim || c.question],
      ['QUESTION', c.question],
      ['MODE', modeOf(c)],
      ['ADDITIONAL CONTEXT', c.context || c.notes]
    ]),
    schema: {
      type: 'object',
      required: ['verdict', 'reasoning', 'citations'],
      properties: {
        verdict: { type: 'string', enum: VERDICT_LIST },
        reasoning: { type: 'string' },
        citations: { type: 'array', items: { type: 'string' } },
        counterEvidence: { type: 'array', items: { type: 'string' } }
      }
    }
  };
}

/** Classify gaps as acknowledged, inferred or speculative, with citations. */
function identifyGaps(context) {
  const c = ctx(context);
  return {
    system: systemFor(c,
      'Identify research gaps using the three listed gap kinds. An acknowledged gap must be stated by a supplied source; mark a gap inferred from coverage or speculative honestly, and never present a speculative opportunity as a sourced finding.'),
    prompt: promptFor(c, [
      ['QUESTION', c.question],
      ['COVERED', list(c.covered, 30)],
      ['MISSING', list(c.missing, 30)],
      ['FINDINGS', objectLines(c.findings, ['id', 'analysis', 'claim', 'evidenceIds'], 30)],
      ['GAP KINDS (exact values)', GAP_KIND_LIST]
    ]),
    schema: {
      type: 'object',
      required: ['gaps'],
      properties: {
        gaps: {
          type: 'array',
          items: {
            type: 'object',
            required: ['kind', 'description', 'citations'],
            properties: {
              kind: { type: 'string', enum: GAP_KIND_LIST },
              description: { type: 'string' },
              citations: { type: 'array', items: { type: 'string' } },
              suggestion: { type: 'string' }
            }
          }
        }
      }
    }
  };
}

/** Compare supplied papers dimension by dimension, citing supplied ids. */
function comparePapers(context) {
  const c = ctx(context);
  return {
    system: systemFor(c,
      'Compare only the supplied papers. Use supplied metadata and evidence verbatim; never add an author, year, DOI or result that is absent from the context. Every comparison row must cite supplied evidence ids.'),
    prompt: promptFor(c, [
      ['QUESTION', c.question],
      ['PAPERS', objectLines(c.papers, ['id', 'title', 'authors', 'year', 'doi', 'identifier', 'abstract'], 20)],
      ['DIMENSIONS', list(c.dimensions, 20)],
      ['MODE', modeOf(c)]
    ]),
    schema: {
      type: 'object',
      required: ['dimensions', 'comparisons', 'conclusion'],
      properties: {
        mode: { type: 'string', enum: MODE_LIST },
        dimensions: { type: 'array', items: { type: 'string' } },
        comparisons: {
          type: 'array',
          items: {
            type: 'object',
            required: ['dimension', 'paperA', 'paperB', 'citations'],
            properties: {
              dimension: { type: 'string' },
              paperA: { type: 'string' },
              paperB: { type: 'string' },
              citations: { type: 'array', items: { type: 'string' } }
            }
          }
        },
        conclusion: { type: 'string' }
      }
    }
  };
}

module.exports = {
  decompose,
  planAgents,
  synthesize,
  reviewFindings,
  reviewSection,
  generateQuestions,
  verifyClaim,
  identifyGaps,
  comparePapers,
  // Exposed for hermetic tests and for other lab modules that format context.
  evidenceBlock,
  evidenceIds,
  systemFor,
  ANTI_FABRICATION
};
