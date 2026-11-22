/* ============================================================================
   Research Librarian: the quality control agent.

   It does two things, in this order:

     1. A deterministic audit that always runs. It checks the proposal against
        the document it came from: is there a subject, is any concept backed by a
        verbatim quote, does the model's subject agree with the document's own
        terminology, is the summary long enough to mean anything.
     2. An optional deep-tier review, only for a proposal the first pass already
        found weak. The deep model is an auditor here, never the primary
        classifier, so a document is not paid for twice to reach the same answer.

   The agent can lower confidence and add issues. It cannot raise confidence above
   the proposal by more than 0.1, and it cannot turn a contradictory proposal into
   a consistent one. That asymmetry is the point: review exists to catch
   overconfidence, not to launder it.
   ========================================================================== */

const { qualityMessages } = require('../prompts');
const { normalizeQuality } = require('../validate');
const { ERROR, PROMPT_VERSION } = require('../contracts');

const PENALTY = { high: 0.14, medium: 0.07, low: 0.03 };

function normalizeLabel(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function labelsOverlap(a, b) {
  const left = new Set(normalizeLabel(a).split(' ').filter((word) => word.length > 3));
  const right = new Set(normalizeLabel(b).split(' ').filter((word) => word.length > 3));
  if (!left.size || !right.size) return false;
  for (const word of left) if (right.has(word)) return true;
  return false;
}

function deterministicAudit({ classification, local, metadata, settings }) {
  const issues = [];
  const total = Number(classification.evidenceTotal) || 0;
  const verified = Number(classification.evidenceVerified) || 0;

  if (!classification.primarySubject) {
    issues.push({ field: 'primarySubject', problem: 'No primary subject could be established from the sampled text.', severity: 'high' });
  }
  if (total > 0 && verified / total < 0.5) {
    issues.push({
      field: 'concepts',
      problem: `Only ${verified} of ${total} concepts are backed by a verbatim passage in the document.`,
      severity: 'medium'
    });
  }
  if (total === 0) {
    issues.push({ field: 'concepts', problem: 'No scientific concepts were extracted.', severity: 'medium' });
  }
  if (!classification.summary || classification.summary.length < 60) {
    issues.push({ field: 'summary', problem: 'The summary is too short to describe the document.', severity: 'low' });
  }
  const heuristicSubject = local && local.classification && local.classification.primarySubject;
  if (classification.primarySubject && heuristicSubject && !labelsOverlap(classification.primarySubject, heuristicSubject)) {
    issues.push({
      field: 'primarySubject',
      problem: `The model chose “${classification.primarySubject}”, while the document's own terminology points to “${heuristicSubject}”.`,
      severity: 'medium'
    });
  }
  if (metadata && metadata.changes && Object.keys(metadata.changes).length && Number(metadata.confidence) < 0.5) {
    issues.push({ field: 'metadata', problem: 'Bibliographic changes are proposed but the extraction confidence is low.', severity: 'low' });
  }

  let confidence = Number(classification.confidence) || 0;
  for (const issue of issues) confidence -= PENALTY[issue.severity] || 0.05;
  confidence = Math.max(0.15, Math.min(1, confidence));

  const verdict = issues.some((issue) => issue.severity === 'high') || confidence < 0.35
    ? 'contradictory'
    : issues.length || confidence < settings.reviewThreshold
      ? 'weak'
      : 'consistent';

  return { verdict, confidence, issues, explanation: null };
}

function createQualityAgent({ gateway, getSettings, logger = () => {} } = {}) {
  async function run({ doc, classification, local, metadata, signal = null } = {}) {
    const settings = getSettings();
    const audit = deterministicAudit({ classification, local, metadata, settings });
    const needsDeep = settings.escalateLowConfidence
      && settings.enabledAgents.quality
      && (audit.verdict === 'contradictory' || audit.confidence < settings.reviewThreshold)
      && Number(classification.confidence) < settings.reviewThreshold + 0.1;

    let reviewed = {
      verdict: audit.verdict,
      adjustedConfidence: audit.confidence,
      issues: audit.issues,
      explanation: null,
      provider: 'local',
      model: 'rules',
      promptVersion: PROMPT_VERSION,
      escalated: false
    };

    if (!needsDeep) {
      reviewed.explanation = audit.issues.length
        ? `Automatic check: ${audit.issues.map((issue) => issue.problem).join(' ')}`
        : 'Automatic check found no contradictions or unsupported claims.';
      return reviewed;
    }

    try {
      const result = await gateway.chat({
        task: 'quality',
        tier: 'deep',
        messages: qualityMessages(doc, classification, local && local.signals ? local.signals : {}),
        signal,
        contentHash: doc.hash,
        json: true,
        maxTokens: 900,
        cacheOptions: { schema: 'quality-v1', proposal: classification.primarySubject }
      });
      const normalized = normalizeQuality(result.json, classification);
      const issues = [...audit.issues, ...normalized.issues];
      reviewed = {
        verdict: normalized.verdict === 'consistent' && audit.verdict !== 'consistent' ? audit.verdict : normalized.verdict,
        // The audit is a floor: a review may lower the score, not inflate it.
        adjustedConfidence: Math.min(audit.confidence, normalized.adjustedConfidence),
        issues,
        explanation: normalized.explanation,
        provider: result.providerId,
        model: result.model,
        promptVersion: PROMPT_VERSION,
        escalated: true,
        cached: result.cached
      };
    } catch (err) {
      if (err && err.code === ERROR.CANCELLED) throw err;
      logger(`quality review skipped: ${err && err.message}`);
      reviewed.explanation = audit.issues.length
        ? `Automatic check: ${audit.issues.map((issue) => issue.problem).join(' ')}`
        : 'Automatic check found no contradictions; the deeper review was unavailable.';
    }
    return reviewed;
  }

  return { run, deterministicAudit };
}

module.exports = { createQualityAgent, deterministicAudit, labelsOverlap };
