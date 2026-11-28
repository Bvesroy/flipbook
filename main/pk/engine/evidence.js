'use strict';

let contracts = {};
try {
  contracts = require('../contracts') || {};
} catch (_) {
  contracts = {};
}

function ok(v) {
  if (v && typeof v === 'object' && v.ok === true) return v;
  return Object.assign({ ok: true }, v || {});
}

function fail(code, message) {
  return { ok: false, code: code || 'error', message: message || String(code || 'error') };
}

function clamp01(n) {
  n = Number(n);
  if (!isFinite(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

const CAVEATS = {
  evidence: 'Evidence shows the exact passage and source recorded here; a claim without supporting evidence is labelled unverified rather than stated as a fact.'
};

const VERDICTS = [
  'directly-supported',
  'supported-by-multiple',
  'partially-supported',
  'contradicted',
  'inferred',
  'unverified',
  'insufficient-evidence'
];

function safeCall(o, m) {
  try {
    if (!o || typeof o[m] !== 'function') return null;
    const a = Array.prototype.slice.call(arguments, 2);
    return o[m].apply(o, a);
  } catch (_) {
    return null;
  }
}

function asOkPromise(promise) {
  try {
    Object.defineProperty(promise, 'ok', { value: true, enumerable: false, configurable: true });
  } catch (_) {}
  return promise;
}

function createEvidenceEngine(ctx) {
  ctx = ctx || {};
  const store = ctx.store || {};
  const services = ctx.services || {};
  const log = typeof ctx.log === 'function' ? ctx.log : function () {};

  function record(p) {
    try {
      p = p || {};
      if (!p.claim || typeof p.claim !== 'string' || !p.claim.trim()) return fail('invalid-input', 'claim must be a non-empty string');
      if (!p.quote || typeof p.quote !== 'string' || !p.quote.trim()) return fail('invalid-input', 'quote must be a non-empty string');
      if (!p.source_ref || typeof p.source_ref !== 'string' || !p.source_ref.trim()) return fail('invalid-input', 'source_ref must be a non-empty string');

      const claim = {
        text: p.claim,
        verdict: p.verdict || 'unverified',
        classification: p.classification || 'unverified',
        status: p.status || 'recorded',
        source_ids: [],
        quote: p.quote,
        page: p.page || null,
        published_at: p.published_at || null,
        author: p.author || '',
        evidence_kind: p.evidence_kind || 'passage',
        rationale: p.rationale || '',
        provider: p.provider || 'unknown',
        model: p.model || 'unknown'
      };

      const saved = safeCall(store.claims, 'save', claim);
      if (!saved || saved.ok === false) {
        return fail(saved && saved.code ? saved.code : 'store-error', (saved && saved.message) || 'failed to save claim');
      }
      const savedRow = saved && saved.claim ? saved.claim : claim;
      const id = saved && saved.id != null ? saved.id : (savedRow && savedRow.id != null ? savedRow.id : null);

      safeCall(store, 'insert', 'pk_evidence', {
        claim_id: id,
        source_ref: p.source_ref,
        source_type: p.source_type || 'library',
        quote: p.quote,
        page: p.page || null,
        published_at: p.published_at || null,
        author: p.author || '',
        kind: p.evidence_kind || 'passage',
        url: p.url || ''
      });

      return ok({
        id: id,
        claim: savedRow,
        caveat: CAVEATS.evidence,
        contentOrigin: p.contentOrigin || 'extracted-document'
      });
    } catch (e) {
      return fail('internal-error', e && e.message ? e.message : String(e));
    }
  }

  function claims(p) {
    try {
      p = p || {};
      const limit = Math.min(Number(p.limit) > 0 ? Number(p.limit) : 100, 200);
      const res = safeCall(store.claims, 'list', { limit: limit });
      const items = res && Array.isArray(res.items) ? res.items : (Array.isArray(res) ? res : []);
      return ok({ items: items, count: items.length, caveat: CAVEATS.evidence });
    } catch (e) {
      return fail('internal-error', e && e.message ? e.message : String(e));
    }
  }

  function trace(p) {
    try {
      p = p || {};
      const id = p.id != null ? p.id : p.claim_id;
      const res = safeCall(store.claims, 'trace', id);
      if (!res || res.ok === false) return fail((res && res.code) || 'not-found', (res && res.message) || 'claim not found');
      const claim = res.claim || null;
      const evidence = res.evidence || [];
      const sources = res.sources || [];
      const chain = Array.isArray(res.chain) && res.chain.length ? res.chain : [{ claim: claim, evidence: evidence }];
      return ok({ claim: claim, evidence: evidence, sources: sources, chain: chain, caveat: CAVEATS.evidence });
    } catch (e) {
      return fail('internal-error', e && e.message ? e.message : String(e));
    }
  }

  function mapVerdict(v) {
    switch (v) {
      case 'supported':
      case 'supported-by-multiple':
        return 'supported-by-multiple';
      case 'partially-supported':
      case 'context-dependent':
        return 'partially-supported';
      case 'contradicted':
        return 'contradicted';
      case 'insufficient-evidence':
        return 'insufficient-evidence';
      case 'inferred':
        return 'inferred';
      case 'directly-supported':
        return 'directly-supported';
      default:
        return 'unverified';
    }
  }

  function verify(p) {
    p = p || {};
    const payload = {
      claim: p.claim || p.query,
      limit: Math.min(Number(p.limit) > 0 ? Number(p.limit) : 40, 120),
      documentIds: p.documentIds,
      sources: p.sources
    };

    const work = Promise.resolve()
      .then(function () {
        let result = safeCall(services.researchLab, 'verify', payload);
        if (result && typeof result.then === 'function') return result;
        return result;
      })
      .then(function (result) {
        try {
          if (result && result.ok === false) return fail(result.code || 'verify-failed', result.message || 'verification failed');
          if (result && Object.prototype.hasOwnProperty.call(result, 'data')) result = result.data;
          result = result || {};
          const verdict = mapVerdict(result.verdict || result.classification || p.verdict);
          const explanation = result.scoringRule ? String(result.scoringRule) : 'No scoring explanation was provided; no numeric certainty is asserted.';
          return ok({
            verdict: verdict,
            classification: verdict,
            confidence: result.confidence,
            scoringRule: result.scoringRule,
            explanation: explanation,
            supportingPassages: result.supportingPassages || [],
            contradictingPassages: result.contradictingPassages || [],
            caveat: CAVEATS.evidence
          });
        } catch (e) {
          return fail('internal-error', e && e.message ? e.message : String(e));
        }
      })
      .catch(function (e) {
        return fail('verify-error', e && e.message ? e.message : String(e));
      });

    return asOkPromise(work);
  }

  function classify(p) {
    try {
      p = p || {};
      const support = Number(p.supportingCount) > 0 ? Number(p.supportingCount) : 0;
      const contradictions = Number(p.contradictingCount) > 0 ? Number(p.contradictingCount) : 0;
      const origin = String(p.origin || '').toLowerCase();
      const isCitation = /citation|user|source|document|library|extract/.test(origin);
      const isDerived = /ai|derived|inferred|model|generated/.test(origin);

      let classification = 'unverified';
      if (contradictions > support) {
        classification = 'contradicted';
      } else if (support === 1 && contradictions === 0 && isCitation) {
        classification = 'directly-supported';
      } else if (support >= 2) {
        classification = 'supported-by-multiple';
      } else if (support > 0 && contradictions > 0) {
        classification = 'partially-supported';
      } else if (isDerived) {
        classification = 'inferred';
      } else if (support === 0 && contradictions === 0) {
        classification = 'insufficient-evidence';
      }

      const explanation = 'supporting=' + support + ', contradicting=' + contradictions + ', origin=' + (origin || 'unspecified') + ' yields ' + classification + '.';
      return ok({ classification: classification, explanation: explanation, caveat: CAVEATS.evidence });
    } catch (e) {
      return fail('internal-error', e && e.message ? e.message : String(e));
    }
  }

  return {
    record: record,
    claims: claims,
    trace: trace,
    verify: verify,
    classify: classify,
    CAVEATS: CAVEATS,
    VERDICTS: VERDICTS,
    ok: ok,
    fail: fail,
    clamp01: clamp01
  };
}

module.exports = { createEvidenceEngine: createEvidenceEngine };
