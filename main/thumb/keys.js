/**
 * Document identity and thumbnail cache keys.
 *
 * A cache key has to answer one question: "is this the same picture?" It is
 * built from the document's identity (where the bytes live) and its version
 * (which bytes), so a renamed file keeps its thumbnail and an edited file
 * loses it.
 *
 * Keys are stable across restarts by construction: nothing time-based, random
 * or process-local goes into them.
 */

const crypto = require('node:crypto');

/**
 * Render sizes. One document render feeds every variant, so the tiers exist to
 * avoid shipping a 480px image to a 28px list row — not to cause extra work.
 */
const VARIANTS = {
  list: { name: 'list', width: 112, maxHeight: 168, quality: 78 },
  grid: { name: 'grid', width: 320, maxHeight: 460, quality: 84 },
  large: { name: 'large', width: 480, maxHeight: 680, quality: 86 }
};

const VARIANT_ORDER = ['large', 'grid', 'list'];

function variantSpec(variant) {
  return VARIANTS[variant] || VARIANTS.grid;
}

/** The widest variant a request needs, which is what actually gets rendered. */
function widestVariant(variants) {
  for (const name of VARIANT_ORDER) {
    if (variants.includes(name)) return name;
  }
  return 'grid';
}

function sha(parts, length = 20) {
  return crypto.createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, length);
}

/**
 * Version tag for a file on disk.
 *
 * Size plus mtime identifies a revision for every practical purpose and costs
 * one stat. The inode is included because a replaced-in-place file can land on
 * the same second at the same size.
 */
function fileVersion(stat) {
  if (!stat) return 'nostat';
  return sha([stat.size, Math.round(stat.mtimeMs), stat.ino || 0], 16);
}

/**
 * Version tag for a remote document.
 *
 * The ETag is authoritative when a host sends one. Otherwise the reported
 * length plus the URL is the best stable signal available, and the cloud cache
 * falls back to a time-to-live revalidation.
 */
function remoteVersion({ etag, length, revision } = {}) {
  if (revision) return sha(['rev', revision], 16);
  if (etag) return sha(['etag', etag], 16);
  if (length != null) return sha(['len', String(length)], 16);
  return 'unversioned';
}

/** Identity of a local document: the resolved path. */
function localIdentity(filePath) {
  return ['local', require('node:path').resolve(filePath)].join(':');
}

/** Identity of a remote document: provider id when known, else the URL. */
function remoteIdentity({ url, remoteId, provider } = {}) {
  if (provider && remoteId) return ['remote', provider, remoteId].join(':');
  if (remoteId) return ['remote', 'id', remoteId].join(':');
  return ['remote', 'url', String(url || '')].join(':');
}

/** The cache key for a document revision. */
function docKey(identity, version) {
  return sha([identity, version], 20);
}

/** The cache key for one rendered size of one revision. */
function variantKey(key, variant) {
  return `${key}-${variantSpec(variant).name}`;
}

module.exports = {
  VARIANTS,
  VARIANT_ORDER,
  variantSpec,
  widestVariant,
  fileVersion,
  remoteVersion,
  localIdentity,
  remoteIdentity,
  docKey,
  variantKey
};
