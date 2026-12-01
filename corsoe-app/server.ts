import express from 'express';
import type { Request, Response } from 'express';
import path from 'path';
import { Readable } from 'stream';
import type { ReadableStream as WebReadableStream } from 'stream/web';
import { pipeline } from 'stream/promises';
import { ETHICAL_HACKING_COURSES } from './src/data/ethicalHackingData.ts';
import { ETHICAL_HACKING_SCRATCH_COURSES } from './src/data/ethicalHackingScratchData.ts';

const PORT = 3000;
const DRIVE_ID_PATTERN = /^[a-zA-Z0-9_-]{15,64}$/;
const RANGE_HEADER_PATTERN = /^bytes=\d*-\d*$/;
const ALLOWED_UPSTREAM_HOST_SUFFIXES = ['.google.com', '.googleusercontent.com'];

// Build strict allowlist of all indexed Google Drive video file IDs at startup
const ALLOWED_DRIVE_FILE_IDS = new Set<string>();
for (const course of [...ETHICAL_HACKING_COURSES, ...ETHICAL_HACKING_SCRATCH_COURSES]) {
  for (const mod of course.modules) {
    if (mod.driveFileId && DRIVE_ID_PATTERN.test(mod.driveFileId)) {
      ALLOWED_DRIVE_FILE_IDS.add(mod.driveFileId);
    }
  }
}

function isAllowedGoogleHost(urlString: string): boolean {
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

function buildDriveDownloadUrl(
  fileId: string,
  confirm = 't',
  uuid?: string
): string {
  const params = new URLSearchParams({
    id: fileId,
    export: 'download',
    confirm,
  });
  if (uuid) {
    params.set('uuid', uuid);
  }
  return `https://drive.usercontent.google.com/download?${params.toString()}`;
}

async function fetchDriveVideo(
  fileId: string,
  rangeHeader: string | undefined,
  signal: AbortSignal
): Promise<globalThis.Response> {
  const headers: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
    Accept: 'video/mp4,video/*;q=0.9,*/*;q=0.8',
  };
  if (rangeHeader) {
    headers.Range = rangeHeader;
  }

  let upstream = await fetch(buildDriveDownloadUrl(fileId), {
    method: 'GET',
    headers,
    redirect: 'follow',
    signal,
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
          signal,
        }
      );
    }
  }

  return upstream;
}

const INITIAL_CHUNK_BYTES = 1 * 1024 * 1024; // 1 MiB for fast initial playback start
const MAX_CHUNK_BYTES = 2 * 1024 * 1024; // 2 MiB max per 206 chunk (well below Cloud Run 32 MiB cap)
const fileSizeCache = new Map<string, number>();

function computeCappedRange(fileId: string, rawRange: string | undefined): string {
  const knownTotal = fileSizeCache.get(fileId);

  if (!rawRange || !RANGE_HEADER_PATTERN.test(rawRange)) {
    const end = knownTotal
      ? Math.min(INITIAL_CHUNK_BYTES - 1, knownTotal - 1)
      : INITIAL_CHUNK_BYTES - 1;
    return `bytes=0-${Math.max(0, end)}`;
  }

  const [, startStr, endStr] = rawRange.match(/^bytes=(\d*)-(\d*)$/) || [];
  if (!startStr && endStr) {
    // Suffix range (e.g. bytes=-50000) — safe to pass through if bounded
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

async function handleDriveStream(req: Request, res: Response): Promise<void> {
  const rawFileId = req.params.fileId;
  const fileId = typeof rawFileId === 'string' ? rawFileId.trim() : '';

  if (!DRIVE_ID_PATTERN.test(fileId) || !ALLOWED_DRIVE_FILE_IDS.has(fileId)) {
    res.status(404).json({ error: 'Video not found in course catalog' });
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
      res.status(502).json({ error: 'Invalid upstream video origin' });
      return;
    }

    const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
    const isMediaStream =
      contentType.startsWith('video/') || contentType.includes('application/octet-stream');

    if (!upstream.ok || !isMediaStream) {
      controller.abort();
      res.status(502).json({ error: 'Video stream temporarily unavailable' });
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
    res.status(statusCode);
    res.setHeader('Content-Type', contentType.startsWith('video/') ? contentType : 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const contentLength = upstream.headers.get('content-length');
    if (contentLength) {
      res.setHeader('Content-Length', contentLength);
    }

    if (contentRange) {
      res.setHeader('Content-Range', contentRange);
    }

    if (req.method === 'HEAD') {
      controller.abort();
      res.end();
      return;
    }

    if (!upstream.body) {
      res.status(502).end();
      return;
    }

    res.flushHeaders();
    const nodeStream = Readable.fromWeb(upstream.body as unknown as WebReadableStream);
    await pipeline(nodeStream, res);
  } catch (err: unknown) {
    const code = (err as { code?: string; name?: string })?.code;
    const name = (err as { name?: string })?.name;
    // Ignore normal client cancellations when user scrubs or switches lectures
    if (name === 'AbortError' || code === 'ERR_STREAM_PREMATURE_CLOSE' || code === 'ECONNRESET') {
      return;
    }
    if (!res.headersSent) {
      res.status(502).json({ error: 'Failed to stream lecture video' });
    } else if (!res.writableEnded) {
      res.end();
    }
  } finally {
    req.off('close', abortUpstream);
  }
}

async function startServer(): Promise<void> {
  const app = express();
  app.disable('x-powered-by');

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, driveVideosIndexed: ALLOWED_DRIVE_FILE_IDS.size });
  });

  app.get('/api/drive-stream/:fileId', handleDriveStream);
  app.head('/api/drive-stream/:fileId', handleDriveStream);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(import.meta.dirname || process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `Athenaeum server running on http://0.0.0.0:${PORT} (${ALLOWED_DRIVE_FILE_IDS.size} Drive videos ready for streaming)`
    );
  });
}

startServer();
