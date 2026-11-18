/* ============================================================================
   Institutional proxy (EZproxy / Shibboleth).

   This is the only source that may target a private address, because that is
   what an on-campus proxy host often is. The exception is narrow and explicit:
   exactly the host the reader configured, only for the DOI URL they are entitled
   to reach. It is not a general "make the SSRF check lenient" switch.

   The reader must be authenticated in their own browser session for this to
   work — Flipbook sends the request through the same proxy URL, and a proxy that
   answers with a login page yields "Authentication required", not a bypass.

   The builder accepts every proxy URL shape ZotFetch supports:
     https://proxy.uni.edu/login?url={url}   (template)
     https://proxy.uni.edu/?url=             (query parameter)
     https://proxy.uni.edu/proxy?url=        (query string)
     https://proxy.uni.edu                    (bare EZproxy base)
   ========================================================================== */

const { candidate } = require('./common');

/**
 * Compose a proxied target URL from a proxy base and the URL to reach.
 *
 * @param {string} proxyBase
 * @param {string} targetUrl
 * @returns {string}
 */
function buildProxyTargetUrl(proxyBase, targetUrl) {
  const base = String(proxyBase || '').trim();
  const target = String(targetUrl || '').trim();
  if (!base || !target) return target;
  if (base.includes('{url}')) return base.replace('{url}', encodeURIComponent(target));
  if (/([?&]url=)$/i.test(base)) return `${base}${encodeURIComponent(target)}`;
  if (base.includes('?')) {
    const separator = base.endsWith('?') || base.endsWith('&') ? '' : '&';
    return `${base}${separator}url=${encodeURIComponent(target)}`;
  }
  const slash = base.endsWith('/') ? '' : '/';
  return `${base}${slash}login?url=${encodeURIComponent(target)}`;
}

/** True when the proxy base is usable at all. */
function isValidProxyBase(proxyBase) {
  try {
    const url = new URL(String(proxyBase || '').trim());
    return (url.protocol === 'http:' || url.protocol === 'https:') && Boolean(url.hostname);
  } catch (_) {
    return false;
  }
}

function createInstitutionalProxySource() {
  return {
    id: 'institutional-proxy',
    label: 'Institutional proxy',
    isFast: false,
    needs: ['institutionalProxyUrl'],
    enabled(ctx) {
      return Boolean(
        ctx.secrets &&
        ctx.secrets.institutionalProxyUrl &&
        ctx.settings &&
        ctx.settings.institutionalProxyEnabled
      );
    },
    async candidates(ids, ctx) {
      if (!ids.doi) return [];
      // A proxy routes traffic through the reader's institution, so it is only
      // ever used when they switched it on. `enabled` decides that upstream;
      // repeating the check here keeps a direct call from leaking traffic.
      if (!ctx.settings || !ctx.settings.institutionalProxyEnabled) return [];
      const proxyBase = ctx.secrets && ctx.secrets.institutionalProxyUrl;
      if (!isValidProxyBase(proxyBase)) return [];
      const target = `https://doi.org/${encodeURI(ids.doi)}`;
      return [
        candidate({
          sourceId: 'institutional-proxy',
          label: 'Institutional proxy',
          url: buildProxyTargetUrl(proxyBase, target),
          priority: 75,
          kind: 'landing-page',
          meta: { privateHost: ctx.secrets.institutionalProxyHost || '' }
        })
      ];
    }
  };
}

module.exports = { createInstitutionalProxySource, buildProxyTargetUrl, isValidProxyBase };
