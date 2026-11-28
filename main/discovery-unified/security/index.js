/* ============================================================================
   Barrel for discovery-unified security primitives.

   Deliberately does NOT require legal.js: that module is owned by
   api-integrator and may not exist yet in a parallel build. Requiring it here
   would turn a missing file into a hard startup failure for every consumer.
   ========================================================================== */

'use strict';

const urlGuard = require('./url-guard');
const sanitize = require('./sanitize');

module.exports = {
  assertExternalUrl: urlGuard.assertExternalUrl,
  isSafeUrl: urlGuard.isSafeUrl,
  isPrivateAddress: urlGuard.isPrivateAddress,
  isPublicHostname: urlGuard.isPublicHostname,
  normalizeNumericHost: urlGuard.normalizeNumericHost,
  sanitizeQuery: sanitize.sanitizeQuery,
  sanitizeDocument: sanitize.sanitizeDocument,
  sanitizeSearchParams: sanitize.sanitizeSearchParams,
  stripControl: sanitize.stripControl,
  DANGEROUS_KEYS: sanitize.DANGEROUS_KEYS,
  urlGuard,
  sanitize
};
