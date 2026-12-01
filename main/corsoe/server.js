const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const PREFERRED_PORT = 17392;
const HOST = '127.0.0.1';
const DRIVE_ID_PATTERN = /^[a-zA-Z0-9_-]{15,64}$/;
const RANGE_HEADER_PATTERN = /^bytes=\d*-\d*$/;
const ALLOWED_UPSTREAM_HOST_SUFFIXES = ['.google.com', '.googleusercontent.com'];

const INITIAL_CHUNK_BYTES = 1 * 1024 * 1024; // 1 MiB for fast initial playback start
const MAX_CHUNK_BYTES = 2 * 1024 * 1024; // 2 MiB max per 206 chunk

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.eot': 'application/vnd.ms-fontobject',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.ogg': 'video/ogg',
  '.mp3': 'audio/mpeg',
  '.vtt': 'text/vtt; charset=utf-8'
};

let serverInstance = null;
let serverUrl = null;
let startPromise = null;
let allowedDriveFileIds = new Set();
const fileSizeCache = new Map();

function getDefaultAppDir() {
  return path.resolve(__dirname, '..', '..', 'corsoe-app');
}

function loadAllowedDriveFileIds(appDir) {
  const ids = new Set();
  const allowlistPath = path.join(appDir, 'drive-allowlist.json');

  try {
    if (fs.existsSync(allowlistPath)) {
      const parsed = JSON.parse(fs.readFileSync(allowlistPath, 'utf8'));
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === 'string' && DRIVE_ID_PATTERN.test(item.trim())) {
            ids.add(item.trim());
          }
        }
        return ids;
      }
    }
  } catch (err) {
    console.warn('[corsoe] Failed to read drive-allowlist.json, falling back to TS scan:', err.message);
  }

  const dataDir = path.join(appDir, 'src', 'data');
  try {
    const entries = fs.readdirSync(dataDir, { withFileTypes: true });
    const driveIdRegex = /["']?driveFileId["']?\s*:\s*["']([a-zA-Z0-9_-]{15,64})["']/g;
    for (const entry of entries) {
      if (!entry.isFile() || !/^ethicalHacking.*\.ts$/.test(entry.name)) continue;
      const content = fs.readFileSync(path.join(dataDir, entry.name), 'utf8');
      let match;
      while ((match = driveIdRegex.exec(content)) !== null) {
        if (DRIVE_ID_PATTERN.test(match[1])) {
          ids.add(match[1]);
        }
      }
    }
  } catch (err) {
    console.warn('[corsoe] Failed to scan ethicalHacking*.ts for Drive IDs:', err.message);
  }

  return ids;
}

function sendJson(res, statusCode, payload, headOnly = false) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(headOnly ? undefined : body);
}

function isAllowedGoogleHost(urlString) {
  try {
    const parsed = new URL(urlString);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_UPSTREAM_HOST_SUFFIXES.some(
      (suffix) => host === suffix.slice(1) || host.endsWith(suffix)
    );
  } catch {
    return false;
  }
}

function buildDriveDownloadUrl(fileId, confirm = 't', uuid) {
  const params = new URLSearchParams({
    id: fileId,
    export: 'download',
    confirm
  });
  if (uuid) {
    params.set('uuid', uuid);
  }
  return `https://drive.usercontent.google.com/download?${params.toString()}`;
}

async function fetchDriveVideo(fileId, rangeHeader, signal) {
  const headers = {
    'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
    Accept: 'video/mp4,video/*;q=0.9,*/*;q=0.8'
  };
  if (rangeHeader) {
    headers.Range = rangeHeader;
  }

  let upstream = await fetch(buildDriveDownloadUrl(fileId), {
    method: 'GET',
    headers,
    redirect: 'follow',
    signal
  });

  // Handle occasional Google Drive large-file virus-scan HTML interstitial
  const initialType = (upstream.headers.get('content-type') || '').toLowerCase();
  if (upstream.ok && initialType.includes('text/html')) {
    const html = await upstream.text();
    const uuidMatch = html.match(/name="uuid"\s+value="([a-zA-Z0-9_-]+)"/);
    const confirmMatch = html.match(/name="confirm"\s+value="([a-zA-Z0-9_-]+)"/);
    if (uuidMatch) {
      upstream = await fetch(
        buildDriveDownloadUrl(fileId, confirmMatch?.[1] || 't', uuidMatch[1]),
        {
          method: 'GET',
          headers,
          redirect: 'follow',
          signal
        }
      );
    }
  }

  return upstream;
}

function computeCappedRange(fileId, rawRange) {
  const knownTotal = fileSizeCache.get(fileId);

  if (!rawRange || !RANGE_HEADER_PATTERN.test(rawRange)) {
    const end = knownTotal
      ? Math.min(INITIAL_CHUNK_BYTES - 1, knownTotal - 1)
      : INITIAL_CHUNK_BYTES - 1;
    return `bytes=0-${Math.max(0, end)}`;
  }

  const [, startStr, endStr] = rawRange.match(/^bytes=(\d*)-(\d*)$/) || [];
  if (!startStr && endStr) {
    const suffix = Math.min(parseInt(endStr, 10) || INITIAL_CHUNK_BYTES, MAX_CHUNK_BYTES);
    return `bytes=-${suffix}`;
  }

  const start = parseInt(startStr || '0', 10) || 0;
  const chunkLimit = start === 0 ? INITIAL_CHUNK_BYTES : MAX_CHUNK_BYTES;
  let end = endStr ? parseInt(endStr, 10) : start + chunkLimit - 1;

  if (!Number.isFinite(end) || end < start) {
    end = start + chunkLimit - 1;
  } else if (end - start + 1 > MAX_CHUNK_BYTES) {
    end = start + MAX_CHUNK_BYTES - 1;
  }

  if (knownTotal !== undefined && knownTotal > 0) {
    if (start >= knownTotal) {
      return `bytes=${Math.max(0, knownTotal - 1)}-${knownTotal - 1}`;
    }
    end = Math.min(end, knownTotal - 1);
  }

  return `bytes=${start}-${end}`;
}

async function handleDriveStream(req, res, rawFileId) {
  const fileId = typeof rawFileId === 'string' ? rawFileId.trim() : '';
  const headOnly = req.method === 'HEAD';

  if (!DRIVE_ID_PATTERN.test(fileId) || !allowedDriveFileIds.has(fileId)) {
    sendJson(res, 404, { error: 'Video not found in course catalog' }, headOnly);
    return;
  }

  const rawRange = typeof req.headers.range === 'string' ? req.headers.range.trim() : undefined;
  const cappedRange = computeCappedRange(fileId, rawRange);

  const controller = new AbortController();
  const abortUpstream = () => {
    if (!res.writableEnded) {
      controller.abort();
    }
  };
  req.on('close', abortUpstream);

  try {
    const upstream = await fetchDriveVideo(fileId, cappedRange, controller.signal);

    if (!isAllowedGoogleHost(upstream.url)) {
      controller.abort();
      sendJson(res, 502, { error: 'Invalid upstream video origin' }, headOnly);
      return;
    }

    const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
    const isMediaStream =
      contentType.startsWith('video/') || contentType.includes('application/octet-stream');

    if (!upstream.ok || !isMediaStream) {
      controller.abort();
      sendJson(res, 502, { error: 'Video stream temporarily unavailable' }, headOnly);
      return;
    }

    const contentRange = upstream.headers.get('content-range');
    if (contentRange) {
      const totalMatch = contentRange.match(/\/(\d+)$/);
      if (totalMatch) {
        const parsedTotal = parseInt(totalMatch[1], 10);
        if (Number.isFinite(parsedTotal) && parsedTotal > 0) {
          fileSizeCache.set(fileId, parsedTotal);
        }
      }
    }

    const statusCode = upstream.status === 206 ? 206 : 200;
    const responseHeaders = {
      'Content-Type': contentType.startsWith('video/') ? contentType : 'video/mp4',
      'Accept-Ranges': 'bytes',
      'Content-Disposition': 'inline',
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff'
    };

    const contentLength = upstream.headers.get('content-length');
    if (contentLength) {
      responseHeaders['Content-Length'] = contentLength;
    }

    if (contentRange) {
      responseHeaders['Content-Range'] = contentRange;
    }

    if (headOnly) {
      controller.abort();
      res.writeHead(statusCode, responseHeaders);
      res.end();
      return;
    }

    if (!upstream.body) {
      res.writeHead(502);
      res.end();
      return;
    }

    res.writeHead(statusCode, responseHeaders);
    const nodeStream = Readable.fromWeb(upstream.body);
    await pipeline(nodeStream, res);
  } catch (err) {
    const code = err && err.code;
    const name = err && err.name;
    // Ignore normal client cancellations when user scrubs or switches lectures
    if (name === 'AbortError' || code === 'ERR_STREAM_PREMATURE_CLOSE' || code === 'ECONNRESET') {
      return;
    }
    if (!res.headersSent) {
      sendJson(res, 502, { error: 'Failed to stream lecture video' }, headOnly);
    } else if (!res.writableEnded) {
      res.end();
    }
  } finally {
    req.off('close', abortUpstream);
  }
}

async function serveFile(req, res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';

  if (req.method === 'HEAD') {
    const stat = await fsp.stat(filePath);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stat.size
    });
    res.end();
    return;
  }

  const data = await fsp.readFile(filePath);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': data.length
  });
  res.end(data);
}

async function handleStaticRequest(req, res, pathname, distDir) {
  const headOnly = req.method === 'HEAD';
  const relative = pathname.replace(/^\/+/, '');
  const resolved = path.resolve(distDir, relative);

  if (resolved !== distDir && !resolved.startsWith(distDir + path.sep)) {
    sendJson(res, 403, { error: 'Forbidden' }, headOnly);
    return;
  }

  let targetPath = resolved;
  try {
    const stat = await fsp.stat(targetPath);
    if (stat.isDirectory()) {
      targetPath = path.join(targetPath, 'index.html');
    }
    const finalStat = await fsp.stat(targetPath);
    if (finalStat.isFile()) {
      await serveFile(req, res, targetPath);
      return;
    }
  } catch {
    // Fall through to SPA fallback
  }

  const indexPath = path.join(distDir, 'index.html');
  try {
    const indexStat = await fsp.stat(indexPath);
    if (indexStat.isFile()) {
      await serveFile(req, res, indexPath);
      return;
    }
  } catch {
    // dist/index.html missing
  }

  sendJson(res, 404, { error: 'Corsoe build not found' }, headOnly);
}

async function handleRequest(req, res, distDir) {
  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  let pathname;
  try {
    const parsed = new URL(req.url || '/', `http://${HOST}`);
    pathname = decodeURIComponent(parsed.pathname);
  } catch {
    sendJson(res, 400, { error: 'Invalid request URL' }, method === 'HEAD');
    return;
  }

  if (pathname === '/api/health') {
    sendJson(res, 200, { ok: true, driveVideosIndexed: allowedDriveFileIds.size }, method === 'HEAD');
    return;
  }

  const driveMatch = pathname.match(/^\/api\/drive-stream\/([^/]+)$/);
  if (driveMatch) {
    await handleDriveStream(req, res, driveMatch[1]);
    return;
  }

  if (pathname.startsWith('/api/')) {
    sendJson(res, 404, { error: 'Not found' }, method === 'HEAD');
    return;
  }

  await handleStaticRequest(req, res, pathname, distDir);
}

function listenOnPort(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, HOST);
  });
}

async function startCorsoeServer({ appDir = getDefaultAppDir() } = {}) {
  if (serverUrl && serverInstance && serverInstance.listening) {
    return serverUrl;
  }
  if (startPromise) {
    return startPromise;
  }

  startPromise = (async () => {
    const distDir = path.resolve(appDir, 'dist');
    allowedDriveFileIds = loadAllowedDriveFileIds(appDir);

    const server = http.createServer((req, res) => {
      handleRequest(req, res, distDir).catch((err) => {
        console.error('[corsoe] Unhandled request error:', err);
        if (!res.headersSent) {
          sendJson(res, 500, { error: 'Internal server error' }, req.method === 'HEAD');
        } else if (!res.writableEnded) {
          res.end();
        }
      });
    });

    try {
      await listenOnPort(server, PREFERRED_PORT);
    } catch (err) {
      if (err && err.code === 'EADDRINUSE') {
        await listenOnPort(server, 0);
      } else {
        throw err;
      }
    }

    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : PREFERRED_PORT;
    serverInstance = server;
    serverUrl = `http://${HOST}:${port}`;
    return serverUrl;
  })();

  try {
    return await startPromise;
  } finally {
    startPromise = null;
  }
}

async function stopCorsoeServer() {
  if (startPromise) {
    try {
      await startPromise;
    } catch {
      // Ignore startup failure during shutdown
    }
  }

  const server = serverInstance;
  serverInstance = null;
  serverUrl = null;

  if (!server) return;

  await new Promise((resolve) => {
    server.close(() => resolve());
  });
}

function getCorsoeUrl() {
  return serverUrl;
}

module.exports = {
  startCorsoeServer,
  stopCorsoeServer,
  getCorsoeUrl
};
