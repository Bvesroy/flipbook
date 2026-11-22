/* ============================================================================
   Licences, and the line this library will not cross.

   A texture library that downloads pictures off the internet and paints them
   behind someone's notes has one obligation that cannot be softened: the asset
   must be licensed for that use, and the credit must survive the trip.

   So this module answers exactly three questions, for every source:

     acceptable(license)   may Flipbook store and repaint this asset?
     normalize(...)        what is the canonical record of its licence?
     attribution(...)      what line of credit travels with it?

   The policy:

     - CC0 / public domain / Unsplash License: acceptable, attribution optional
       (we still keep the record, because the source gave us one).
     - CC BY, CC BY-SA, CC BY-ND-free variants: acceptable **with attribution**.
     - CC BY-NC*, CC BY-ND, all-rights-reserved, unknown: refused. Non-commercial
       terms cannot be honoured by an app whose licence does not restrict use,
       and No-Derivatives forbids the recolouring this feature is built on.
       Refusal is a `license` error, not a silent import.
   ========================================================================== */

/**
 * Canonical families. `nc` and `nd` are kept as first-class outcomes rather
 * than as "not ok", because the UI must be able to say *why* a result is greyed
 * out; "No results" would be a lie about a source that answered.
 */
const FAMILIES = {
  cc0: {
    id: 'cc0',
    label: 'CC0 1.0',
    url: 'https://creativecommons.org/publicdomain/zero/1.0/',
    commercial: true,
    derivatives: true,
    attribution: false
  },
  pd: {
    id: 'pd',
    label: 'Public domain',
    url: 'https://creativecommons.org/publicdomain/mark/1.0/',
    commercial: true,
    derivatives: true,
    attribution: false
  },
  unsplash: {
    id: 'unsplash',
    label: 'Unsplash License',
    url: 'https://unsplash.com/license',
    commercial: true,
    derivatives: true,
    attribution: false
  },
  by: {
    id: 'by',
    label: 'CC BY',
    url: 'https://creativecommons.org/licenses/by/4.0/',
    commercial: true,
    derivatives: true,
    attribution: true
  },
  'by-sa': {
    id: 'by-sa',
    label: 'CC BY-SA',
    url: 'https://creativecommons.org/licenses/by-sa/4.0/',
    commercial: true,
    derivatives: true,
    attribution: true,
    shareAlike: true
  },
  'by-nc': {
    id: 'by-nc',
    label: 'CC BY-NC',
    url: 'https://creativecommons.org/licenses/by-nc/4.0/',
    commercial: false,
    derivatives: true,
    attribution: true
  },
  'by-nd': {
    id: 'by-nd',
    label: 'CC BY-ND',
    url: 'https://creativecommons.org/licenses/by-nd/4.0/',
    commercial: true,
    derivatives: false,
    attribution: true
  },
  'by-nc-sa': {
    id: 'by-nc-sa',
    label: 'CC BY-NC-SA',
    url: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    commercial: false,
    derivatives: true,
    attribution: true,
    shareAlike: true
  },
  'by-nc-nd': {
    id: 'by-nc-nd',
    label: 'CC BY-NC-ND',
    url: 'https://creativecommons.org/licenses/by-nc-nd/4.0/',
    commercial: false,
    derivatives: false,
    attribution: true
  },
  reserved: {
    id: 'reserved',
    label: 'All rights reserved',
    url: null,
    commercial: false,
    derivatives: false,
    attribution: true
  },
  unknown: {
    id: 'unknown',
    label: 'Unknown licence',
    url: null,
    commercial: false,
    derivatives: false,
    attribution: true
  }
};

/** Trim, lower-case and strip the punctuation a source is free to add. */
function normalizeToken(value) {
  return String(value == null ? '' : value)
    .toLowerCase()
    .replace(/[_]+/g, '-')
    .replace(/[()]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Map whatever a source calls its licence onto a family.
 *
 * Sources name the same licence four different ways: `cc0`, `CC0 1.0`,
 * `CC0-1.0`, `Creative Commons Zero`, `pd`, `public-domain`, `Public domain`.
 * Anything unrecognised becomes `unknown`, which is refused — an unrecognised
 * licence is not a permissive one.
 */
function classify(...inputs) {
  const tokens = inputs
    .filter((value) => value != null && value !== '')
    .flatMap((value) => String(value).toLowerCase().split(/[\s,;/]+/));
  const joined = normalizeToken(tokens.join('-'));

  if (!joined) return FAMILIES.unknown;

  if (/\bcc0\b|cc-?zero|creative-?commons-?zero|publicdomainzero/.test(joined)) return FAMILIES.cc0;
  if (/\bpdm\b|public-?domain-?mark|public-?domain|no-?known-?copyright|pd-?(us|old|art|self)/.test(joined)) return FAMILIES.pd;
  if (/unsplash/.test(joined)) return FAMILIES.unsplash;

  const ccMatch = joined.match(/cc[-_ ]?(?:by)?[-_ ]?(nc)?[-_ ]?(sa|nd)?/);
  if (ccMatch && /cc/.test(joined) && /by/.test(joined)) {
    const nc = Boolean(ccMatch[1]) || /-nc/.test(joined);
    const shareAlike = /-sa|sa\b/.test(joined);
    const noDerivatives = /-nd/.test(joined);
    if (nc && shareAlike) return FAMILIES['by-nc-sa'];
    if (nc && noDerivatives) return FAMILIES['by-nc-nd'];
    if (nc) return FAMILIES['by-nc'];
    if (noDerivatives) return FAMILIES['by-nd'];
    if (shareAlike) return FAMILIES['by-sa'];
    return FAMILIES.by;
  }

  if (/all-?rights-?reserved|copyright|©/.test(joined)) return FAMILIES.reserved;
  return FAMILIES.unknown;
}

/** Can Flipbook keep this asset and paint it under text? */
function acceptable(family) {
  return Boolean(family && family.commercial && family.derivatives);
}

/**
 * The canonical licence record stored with a texture.
 *
 * @param {object} input
 * @param {string} [input.license]      source's licence name or id
 * @param {string} [input.licenseVersion]
 * @param {string} [input.licenseUrl]
 * @returns {{id:string,label:string,url:string|null,commercial:boolean,derivatives:boolean,attribution:boolean,shareAlike:boolean,ok:boolean}}
 */
function normalize(input = {}) {
  const family = classify(input.license, input.licenseVersion, input.usageTerms);
  const url = typeof input.licenseUrl === 'string' && /^https?:\/\//i.test(input.licenseUrl)
    ? input.licenseUrl
    : family.url;
  return {
    id: family.id,
    label: family.label,
    url,
    commercial: family.commercial,
    derivatives: family.derivatives,
    attribution: family.attribution,
    shareAlike: Boolean(family.shareAlike),
    ok: acceptable(family)
  };
}

/** Strip markup a source may have left in a creator field. */
function plainText(value) {
  return String(value == null ? '' : value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The credit line that travels with an asset, into the library row, the export
 * manifest and the UI. Attribution is never optional in the data model even
 * when the licence does not demand it: a record that says who made the paper is
 * worth having, and a licence that changes at the source is then still traceable.
 */
function attribution({ title, creator, source, license } = {}) {
  const parts = [];
  const name = plainText(title) || plainText(source && source.name) || 'Untitled texture';
  const who = plainText(creator);
  parts.push(who ? `${name} by ${who}` : name);
  if (source && source.label) parts.push(source.label);
  if (license && license.label) parts.push(license.label);
  return parts.join(' · ');
}

/**
 * The `license_ok` integer stored in the row, and the reason a refused asset is
 * refused. Kept here so the source adapters and the download path agree.
 */
function gate(input = {}) {
  const license = normalize(input);
  if (license.ok) return { license, ok: true, reason: null };
  let reason;
  if (!license.commercial) reason = `${license.label} does not permit the use this library needs.`;
  else reason = `${license.label} forbids the recolouring this feature applies.`;
  return { license, ok: false, reason };
}

module.exports = { FAMILIES, classify, acceptable, normalize, attribution, gate, plainText };
