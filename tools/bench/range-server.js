// A local HTTP server that behaves like a cloud file host, for benchmarks.
//
// It supports the things the reader has to cope with in the real world:
// byte ranges with 206 and Content-Range, ETag/If-None-Match revalidation,
// If-Range, servers that ignore Range and answer 200 with the whole body,
// artificial latency, throttling, and connections that die mid-response.
//
// It counts what it served, which is the only honest way to say "this open
// transferred 118 KB of a 12 MB document".

const http = require('node:http');

/**
 * @param {object} opts
 * @param {Buffer} opts.body
 * @param {number} [opts.latencyMs]        simulated round-trip time per request
 * @param {number} [opts.throttleBps]      bytes per second for the response body
 * @param {boolean} [opts.noRange]         ignore Range and answer 200 + full body
 * @param {string} [opts.etag]
 * @param {number} [opts.abortAfterBytes]  destroy the socket after N body bytes
 * @param {string} [opts.contentType]
 */
function createRangeServer({
  body,
  latencyMs = 0,
  throttleBps = 0,
  noRange = false,
  etag = null,
  abortAfterBytes = 0,
  contentType = 'application/pdf'
} = {}) {
  let current = body;
  let currentEtag = etag || `"v1-${current.length}"`;
  let abortedOnce = false;

  const stats = {
    requests: 0,
    rangeRequests: 0,
    fullRequests: 0,
    notModified: 0,
    bytesServed: 0,
    aborted: 0,
    requestLog: []
  };

  const delay = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

  const server = http.createServer(async (req, res) => {
    stats.requests++;
    const entry = { method: req.method, range: req.headers.range || null, status: 0, bytes: 0 };
    stats.requestLog.push(entry);
    await delay(latencyMs);

    const ifNoneMatch = req.headers['if-none-match'];
    if (ifNoneMatch && ifNoneMatch === currentEtag) {
      stats.notModified++;
      entry.status = 304;
      res.writeHead(304, { ETag: currentEtag });
      res.end();
      return;
    }

    const headers = {
      'Content-Type': contentType,
      'Accept-Ranges': noRange ? 'none' : 'bytes',
      'Content-Length': String(current.length),
      ETag: currentEtag,
      'Last-Modified': new Date(1700000000000).toUTCString()
    };

    if (req.method === 'HEAD') {
      entry.status = 200;
      res.writeHead(200, headers);
      res.end();
      return;
    }

    const range = req.headers.range;
    let start = 0;
    let end = current.length - 1;
    let partial = false;

    if (range && !noRange) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (m) {
        if (m[1] !== '') {
          start = Number(m[1]);
          end = m[2] === '' ? current.length - 1 : Math.min(Number(m[2]), current.length - 1);
        } else if (m[2] !== '') {
          start = Math.max(0, current.length - Number(m[2]));
          end = current.length - 1;
        }
        partial = true;
      }
    }

    if (partial && start >= current.length) {
      entry.status = 416;
      res.writeHead(416, { 'Content-Range': `bytes */${current.length}` });
      res.end();
      return;
    }

    const slice = current.subarray(start, end + 1);
    const status = partial ? 206 : 200;
    const responseHeaders = { ...headers, 'Content-Length': String(slice.length) };
    if (partial) {
      responseHeaders['Content-Range'] = `bytes ${start}-${end}/${current.length}`;
      stats.rangeRequests++;
    } else {
      stats.fullRequests++;
    }
    entry.status = status;
    entry.bytes = slice.length;
    res.writeHead(status, responseHeaders);

    if (abortAfterBytes > 0 && !abortedOnce && slice.length > abortAfterBytes) {
      abortedOnce = true;
      stats.bytesServed += abortAfterBytes;
      res.write(slice.subarray(0, abortAfterBytes));
      setTimeout(() => {
        stats.aborted++;
        entry.status = 'aborted';
        res.destroy();
      }, 5);
      return;
    }

    if (throttleBps > 0) {
      const chunk = Math.max(1024, Math.floor(throttleBps / 20));
      let offset = 0;
      const pump = () => {
        if (offset >= slice.length) {
          res.end();
          return;
        }
        const part = slice.subarray(offset, Math.min(offset + chunk, slice.length));
        offset += part.length;
        stats.bytesServed += part.length;
        res.write(part);
        setTimeout(pump, 50);
      };
      pump();
      return;
    }

    stats.bytesServed += slice.length;
    res.end(slice);
  });

  return {
    listen() {
      return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
          const { port } = server.address();
          resolve(`http://127.0.0.1:${port}/doc.pdf`);
        });
      });
    },
    stats,
    resetStats() {
      stats.requests = 0;
      stats.rangeRequests = 0;
      stats.fullRequests = 0;
      stats.notModified = 0;
      stats.bytesServed = 0;
      stats.aborted = 0;
      stats.requestLog.length = 0;
      abortedOnce = false;
    },
    /** Publish a new revision: new bytes, new ETag. */
    replace(nextBody) {
      current = nextBody;
      currentEtag = `"v${Date.now()}-${nextBody.length}"`;
    },
    close() {
      return new Promise((resolve) => server.close(resolve));
    }
  };
}

module.exports = { createRangeServer };
