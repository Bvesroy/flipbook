/* ============================================================================
   MEGA's public API, the two calls Flipbook needs.

   MEGA has one endpoint: POST a JSON array of commands to
   `https://g.api.mega.co.nz/cs` and get an array back, positionally. Anonymous
   access to a shared folder needs two of them:

     [{"a":"f","c":1,"ca":1,"r":1}]  with `?n=<share root handle>`
         the whole share in one response: every node with its handle, parent
         handle, key field, size and encrypted attributes

     [{"a":"g","g":1,"ssl":2,"p":"<node handle>"}]  with `?n=<share root handle>`
         a short-lived download URL for one node

   Negative numbers are MEGA's error codes. They are mapped here to messages a
   person can act on, because `-9` and `-11` mean very different things: the
   share is gone, or the share is there and the link's key is wrong.
   ========================================================================== */

const API_BASE = 'https://g.api.mega.co.nz/cs';
const DEFAULT_TIMEOUT_MS = 20000;

/** MEGA errors, in the words a reader needs. */
const MEGA_ERRORS = Object.freeze({
  '-3': 'MEGA could not answer that request. Try again in a moment.',
  '-4': 'MEGA is rate limiting Flipbook. Try again in a minute.',
  '-6': 'MEGA refused that request too many times. Try again later.',
  '-9': 'That MEGA folder or file no longer exists.',
  '-11': 'That MEGA link is missing the key that unlocks it.',
  '-16': 'MEGA has blocked that folder. It may have been taken down.',
  '-17': 'That MEGA share has been over its download limit.'
});

class MegaError extends Error {
  constructor(code, message) {
    super(message || MEGA_ERRORS[String(code)] || `MEGA answered with error ${code}`);
    this.name = 'MegaError';
    this.code = 'mega';
    this.megaCode = code;
  }
}

function messageFor(code) {
  return MEGA_ERRORS[String(code)] || `MEGA answered with error ${code}`;
}

let sequence = 0;

/**
 * One API round trip.
 *
 * @param {Array<object>} commands
 * @param {{ shareHandle?: string, timeoutMs?: number, fetchImpl?: Function }} [options]
 * @returns {Promise<Array<any>>} one result per command, in order
 */
async function call(commands, { shareHandle = null, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = null } = {}) {
  const id = String(Date.now() * 1000 + (sequence++ % 1000));
  const query = new URLSearchParams({ id });
  if (shareHandle) query.set('n', shareHandle);
  const url = `${API_BASE}?${query.toString()}`;
  const doFetch = fetchImpl || fetch;

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  let response;
  try {
    response = await doFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(commands),
      signal: controller ? controller.signal : undefined
    });
  } catch (err) {
    const wrapped = new Error(
      err && err.name === 'AbortError'
        ? 'MEGA did not answer in time'
        : `MEGA could not be reached (${(err && err.message) || 'network error'})`
    );
    wrapped.code = 'network';
    throw wrapped;
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (!response.ok) {
    const wrapped = new Error(`MEGA answered HTTP ${response.status}`);
    wrapped.code = 'network';
    throw wrapped;
  }

  let body;
  try {
    body = await response.json();
  } catch (_) {
    const wrapped = new Error('MEGA sent a reply Flipbook could not read');
    wrapped.code = 'network';
    throw wrapped;
  }

  const results = Array.isArray(body) ? body : [body];
  for (const result of results) {
    if (typeof result === 'number' && result < 0) throw new MegaError(result, messageFor(result));
  }
  return results;
}

/**
 * Every node in a public folder share, in one request.
 * @returns {Promise<{ nodes: Array<object>, raw: object }>}
 */
async function listShare(shareHandle, options = {}) {
  if (!shareHandle) throw new Error('A MEGA folder id is required');
  const [reply] = await call([{ a: 'f', c: 1, ca: 1, r: 1 }], { ...options, shareHandle });
  const nodes = (reply && reply.f) || [];
  return { nodes, raw: reply };
}

/**
 * A download URL for one node of a share.
 *
 * A node inside a *folder* share is addressed differently from a file link: the
 * share root travels in the query (`?n=`) and the node handle in the body. Asking
 * with `p` instead answers `-9`, which reads like "the file is gone" and is not.
 * The reply is an object carrying the URL in `fa` (`g` on older responses).
 *
 * @returns {Promise<string>}
 */
async function downloadUrl(shareHandle, nodeHandle, options = {}) {
  if (!shareHandle || !nodeHandle) throw new Error('A MEGA folder id and file id are required');
  const [reply] = await call([{ a: 'g', g: 1, ssl: 2, n: nodeHandle }], { ...options, shareHandle });
  // `g` is the URL; `fa` is a failover spec ("702:0*…"), not a URL.
  const url = typeof reply === 'string' ? reply : (reply && (reply.g || reply.fa));
  if (!url) throw new Error('MEGA did not offer a download for that file');
  return url;
}

/** Is MEGA reachable at all? Used by the diagnostic, never on a hot path. */
async function probe(options = {}) {
  try {
    await call([{ a: 'g', g: 1, p: 'AAAAAAAA' }], options);
    return { ok: true };
  } catch (err) {
    // -9 means the endpoint answered, which is all this asks.
    if (err instanceof MegaError || err.megaCode === -9) return { ok: true };
    return { ok: false, error: err.message, code: err.code || 'network' };
  }
}

module.exports = {
  API_BASE,
  MEGA_ERRORS,
  MegaError,
  messageFor,
  call,
  listShare,
  downloadUrl,
  probe
};
