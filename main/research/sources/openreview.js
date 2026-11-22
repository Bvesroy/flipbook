/* ============================================================================
   OpenReview — open peer review and conference paper platform.

   OpenReview hosts scientific peer review, conference submissions, and published
   proceedings for machine learning and AI venues including NeurIPS, ICLR, and ICML.
   All accepted and public submissions provide open-access PDFs and full review threads.

   Docs:
     - https://docs.openreview.net/
     - https://api2.openreview.net/
   ========================================================================== */

const { getJson, makeSource, clampLimit, queryText, failed, ok } = require('./common');

const API = 'https://api2.openreview.net/notes';

function extractContentValue(field) {
  if (field === null || field === undefined) return null;
  if (typeof field === 'object' && 'value' in field) return field.value;
  return field;
}

function mapNote(note) {
  if (!note || !note.id) return null;
  const content = note.content || {};

  const title = extractContentValue(content.title);
  if (!title) return null;

  const authorsVal = extractContentValue(content.authors);
  const authors = Array.isArray(authorsVal) ? authorsVal : (authorsVal ? [authorsVal] : []);

  const abstract = extractContentValue(content.abstract) || null;
  const keywordsVal = extractContentValue(content.keywords);
  const keywords = Array.isArray(keywordsVal) ? keywordsVal : (keywordsVal ? [keywordsVal] : []);

  const venue = extractContentValue(content.venue) || extractContentValue(content.venueid) || null;
  const timestamp = note.pdate || note.cdate || note.tcdate || note.tmdate;
  const year = timestamp ? new Date(timestamp).getUTCFullYear() : null;
  const publicationDate = timestamp ? new Date(timestamp).toISOString().slice(0, 10) : null;

  const forumId = note.forum || note.id;
  const pdfVal = extractContentValue(content.pdf);
  const pdfUrl = pdfVal && /^https?:\/\//.test(pdfVal)
    ? pdfVal
    : `https://openreview.net/pdf?id=${encodeURIComponent(note.id)}`;

  const landingUrl = `https://openreview.net/forum?id=${encodeURIComponent(forumId)}`;

  // Determine peer review status based on venue
  const isAccepted = venue && !/submitted|under review|rejected/i.test(String(venue));
  const isPeerReviewed = Boolean(isAccepted && /ICLR|NeurIPS|ICML|CVPR|ACL|EMNLP|AAAI|conference|workshop/i.test(String(venue)));

  return {
    source: 'openreview',
    sourceRecordId: note.id,
    title,
    authors: authors.map((a) => String(a).trim()).filter(Boolean),
    abstract,
    keywords,
    venue,
    year,
    publication_date: publicationDate,
    kind: isPeerReviewed ? 'paper' : 'preprint',
    documentType: isPeerReviewed ? 'conference-paper' : 'preprint',
    peerReviewed: isPeerReviewed ? true : false,
    peerReviewStatus: isPeerReviewed ? 'peer-reviewed' : 'preprint',
    isOpenAccess: true,
    oa_status: 'open',
    openAccessStatus: 'open',
    pdfUrl,
    fullTextUrl: landingUrl,
    landingUrl,
    externalUrl: landingUrl
  };
}

function createOpenreviewSource() {
  return makeSource({
    id: 'openreview',
    label: 'OpenReview',
    tier: 2,
    needs: [],
    home: 'https://openreview.net',
    note: 'Open peer review and research platform for AI and machine learning venues.',
    capabilities: {
      search: true,
      byIdentifier: true,
      references: false,
      citations: false,
      openAccess: true,
      downloadUrl: true,
      fullText: true
    },

    async search(ctx, params = {}) {
      const limit = clampLimit(params.limit);
      const query = queryText(params, 'query');
      if (!query) return failed('openreview', 'invalid', 'no query');

      const url = `${API}/search?term=${encodeURIComponent(query)}&limit=${limit}`;
      const res = await getJson(ctx, url, {
        headers: { 'user-agent': 'Flipbook/1.0 (OpenReview Connector)' },
        timeoutMs: 20000
      });

      if (!res.ok) return failed('openreview', res.reason);
      const notes = (res.json && res.json.notes) || (Array.isArray(res.json) ? res.json : []);
      const records = notes.map(mapNote).filter(Boolean);
      return ok('openreview', records);
    },

    async byIdentifier(ctx, ids = {}) {
      const id = ids.openreviewId || ids.id || (ids.doi && /openreview/i.test(ids.doi) ? ids.doi : null);
      if (!id) return null;

      const url = `${API}?id=${encodeURIComponent(id)}`;
      const res = await getJson(ctx, url, {
        headers: { 'user-agent': 'Flipbook/1.0 (OpenReview Connector)' },
        timeoutMs: 15000
      });

      if (!res.ok) return { error: res.reason, record: null };
      const notes = (res.json && res.json.notes) || (Array.isArray(res.json) ? res.json : []);
      if (!notes.length) return { error: 'invalid', record: null };
      const record = mapNote(notes[0]);
      return { error: record ? null : 'invalid', record };
    },

    resolveDownloadUrl(record) {
      if (!record) return null;
      if (record.pdfUrl) return record.pdfUrl;
      const id = record.sourceRecordId || record.id;
      return id ? `https://openreview.net/pdf?id=${encodeURIComponent(id)}` : null;
    }
  });
}

module.exports = { createOpenreviewSource, mapNote };
