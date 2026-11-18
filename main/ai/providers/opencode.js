/* ============================================================================
   Agentic CLI adapter — OpenCode, Kilo, or Antigravity (`agy`).

   These are agentic coding environments, not chat endpoints, so they are
   integrated through the two interfaces they actually support rather than
   through an assumed universal API:

     cli   `run --format default "<prompt>"` in a scratch directory. Non-
           interactive, stdout streamed as it is printed. This is the default
           because it works with a stock install and needs no server.

     http  `POST /session` then `POST /session/{id}/message`, against a server the
           reader started with `opencode serve` (or `kilo serve`). Not all builds
           serve HTTP, and those that do answer in one JSON body rather than as a
           token stream, so this transport reports `canStream: false` and delivers
           the whole answer as a single delta. Claiming otherwise would make the
           UI show a fake typing indicator.

   The three CLIs do not share a command line, so the argument shape is chosen
   from the binary's own name instead of being assumed: OpenCode takes
   `--archived` to keep the reader's sessions out of the agent's history, Kilo
   rejects that flag, and Antigravity takes the prompt as the value of `-p`.

   What it cannot do: embeddings. None of them exposes an embedding endpoint, so
   node vectors are not requested from it and semantic search falls back to BM25 —
   which is a real fallback, not a degraded guess.
   ========================================================================== */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');

const { AI_ERROR } = require('../contracts');
const { AIProviderError, isLocalUrl, redact, getJson, postJson } = require('./base');

const CANDIDATE_BINS = [
  '/opt/homebrew/bin/opencode',
  path.join(os.homedir(), '.opencode', 'bin', 'opencode'),
  '/usr/local/bin/opencode',
  '/opt/homebrew/bin/kilo',
  path.join(os.homedir(), '.local', 'bin', 'agy'),
  '/usr/local/bin/kilo',
  'opencode',
  'kilo',
  'agy'
];

/**
 * The argument shape for each CLI, keyed by the binary's own name.
 *
 * Everything else in the adapter is shared: the same prompt flattening, the same
 * streaming, the same cancellation and the same error classification. Only the
 * command line differs, and guessing it would turn every install into a bug.
 */
const CLI_PROFILES = {
  opencode: {
    label: 'OpenCode',
    // `--archived` keeps the reader's throwaway sessions out of the user's list.
    runArgs: (prompt, model) => ['run', '--format', 'default', '--archived', ...(model ? ['--model', model] : []), prompt],
    listArgs: ['models']
  },
  kilo: {
    label: 'Kilo',
    runArgs: (prompt, model) => ['run', '--format', 'default', ...(model ? ['--model', model] : []), prompt],
    listArgs: ['models']
  },
  agy: {
    label: 'Antigravity',
    // `-p` is print mode: one prompt, one answer, no TUI.
    runArgs: (prompt, model) => ['-p', prompt, ...(model ? ['--model', model] : [])],
    listArgs: null
  }
};

function profileFor(bin) {
  const name = path.basename(String(bin || 'opencode')).toLowerCase();
  if (name.includes('kilo')) return CLI_PROFILES.kilo;
  if (name.includes('agy') || name.includes('antigravity')) return CLI_PROFILES.agy;
  return CLI_PROFILES.opencode;
}

function findBin(explicit) {
  const candidates = explicit ? [explicit] : CANDIDATE_BINS;
  for (const bin of candidates) {
    try {
      const stat = fs.statSync(bin);
      if (stat.isFile()) return bin;
    } catch (err) {
      /* not this one */
    }
  }
  return explicit || 'opencode';
}

/** Flatten the prompt for a CLI that takes one message.
 *
 *  The grounding rules are already the first message; they are prepended so the
 *  agent's own system prompt cannot outrank them by being more recent. */
function flattenMessages(messages) {
  const parts = [];
  for (const m of messages) {
    if (m.role === 'system') parts.push(m.content);
    else if (m.role === 'assistant') parts.push(`Earlier answer:\n${m.content}`);
    else parts.push(m.content);
  }
  return parts.join('\n\n---\n\n');
}

function createOpencodeProvider({
  id = 'opencode',
  label = 'OpenCode',
  baseUrl = 'http://127.0.0.1:4096',
  model = '',
  transport = 'auto',
  binPath = null,
  cwd = null,
  timeoutMs = 300000,
  fetchImpl = globalThis.fetch,
  spawnImpl = spawn,
  execImpl = execFile
} = {}) {
  const bin = findBin(binPath);
  const profile = profileFor(bin);
  const cliName = profile.label;
  const workdir = cwd || fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-opencode-'));
  let modelsCache = null;

  function parseModels(stdout) {
    return String(stdout || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#') && line.includes('/'));
  }

  async function listModels({ refresh = false } = {}) {
    if (modelsCache && !refresh) return modelsCache;
    // Antigravity has no model listing command; an empty list means "whatever
    // this CLI is configured with", which the UI already understands.
    if (!profile.listArgs) { modelsCache = []; return modelsCache; }
    const out = await new Promise((resolve) => {
      const child = execImpl(bin, profile.listArgs, { timeout: 30000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
        resolve({ code: error ? 1 : 0, stdout: String(stdout || '') });
      });
      child.on('error', () => {});
    });
    modelsCache = out.code === 0 ? parseModels(out.stdout) : [];
    return modelsCache;
  }

  async function chatViaCli({ messages, signal, onDelta, modelOverride }) {
    const prompt = flattenMessages(messages);
    const wantedModel = modelOverride || model;
    const args = profile.runArgs(prompt, wantedModel);

    return new Promise((resolve, reject) => {
      let text = '';
      let stderr = '';
      let settled = false;
      const child = spawnImpl(bin, args, {
        cwd: workdir,
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe']
      });

      const finish = (err, result) => {
        if (settled) return;
        settled = true;
        if (signal) signal.removeEventListener('abort', onAbort);
        if (err) reject(err);
        else resolve(result);
      };

      const onAbort = () => {
        try { child.kill('SIGTERM'); } catch (e) { /* already gone */ }
        setTimeout(() => { try { child.kill('SIGKILL'); } catch (e) { /* already gone */ } }, 1500).unref?.();
        finish(new AIProviderError('Generation cancelled', { code: AI_ERROR.ABORTED, providerId: id }));
      };

      if (signal) {
        if (signal.aborted) { onAbort(); return; }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      const timer = setTimeout(() => {
        try { child.kill('SIGTERM'); } catch (e) { /* already gone */ }
        finish(new AIProviderError(`${cliName} did not finish in time.`, { code: AI_ERROR.PROVIDER_TIMEOUT, providerId: id }));
      }, timeoutMs);
      timer.unref?.();

      child.stdout.on('data', (chunk) => {
        const piece = chunk.toString('utf8');
        text += piece;
        if (onDelta) onDelta(piece);
      });
      child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
      child.on('error', (err) => {
        clearTimeout(timer);
        finish(new AIProviderError(`OpenCode could not be started (${err.message}).`, { code: AI_ERROR.PROVIDER_UNREACHABLE, providerId: id }));
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0 && !text.trim()) {
          // The CLI puts the reason on stderr, in colour. Surfacing it turns
          // "exited with status 1" into "Insufficient balance", which is the
          // difference between a bug report and a fix.
          const reason = cliReason(stderr) || cliReason(text);
          finish(new AIProviderError(
            reason ? `${cliName} could not answer: ${reason}` : `${cliName} exited with status ${code}.`,
            { code: AI_ERROR.PROVIDER_HTTP, providerId: id, detail: redact(stderr).slice(-800) }
          ));
          return;
        }
        // Name the CLI when no model was pinned: "default" alone tells the
        // reader nothing about which agent answered.
        finish(null, { text, usage: null, model: wantedModel || `${cliName} default` });
      });
    });
  }

  /** Last meaningful line of a CLI's stderr, without ANSI colour or the banner. */
  function cliReason(text) {
    const clean = String(text || '')
      .replace(/\u001b\[[0-9;]*m/g, '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !/^>\s/.test(line) && !/^build ·/.test(line));
    const withError = clean.filter((line) => /error|insufficient|unauthor|rate|quota|balance/i.test(line));
    const pick = (withError.length ? withError : clean).slice(-1)[0] || '';
    return pick.replace(/^Error:\s*/i, '').slice(0, 300);
  }

  async function chatViaHttp({ messages, signal, onDelta, modelOverride }) {
    const base = String(baseUrl || '').replace(/\/+$/, '');
    const session = await postJson(`${base}/session`, { title: 'Flipbook AI' }, { signal, fetchImpl, providerId: id });
    session.cleanup();
    const sessionId = session.json && (session.json.id || (session.json.info && session.json.info.id));
    if (!sessionId) {
      throw new AIProviderError('The OpenCode server did not return a session id.', { code: AI_ERROR.BAD_RESPONSE, providerId: id });
    }
    const wantedModel = modelOverride || model;
    const body = { parts: [{ type: 'text', text: flattenMessages(messages) }] };
    if (wantedModel) body.model = wantedModel;
    const reply = await postJson(`${base}/session/${sessionId}/message`, body, { signal, fetchImpl, providerId: id });
    reply.cleanup();
    const parts = (reply.json && reply.json.parts) || [];
    const text = parts.filter((p) => p && p.type === 'text' && p.text).map((p) => p.text).join('\n');
    if (!text) {
      throw new AIProviderError('The OpenCode server returned no text.', { code: AI_ERROR.BAD_RESPONSE, providerId: id });
    }
    if (onDelta) onDelta(text);
    return { text, usage: null, model: wantedModel || 'default' };
  }

  async function chat({ messages, signal = null, onDelta = null, modelOverride = null }) {
    if (transport === 'http') return chatViaHttp({ messages, signal, onDelta, modelOverride });
    if (transport === 'cli') return chatViaCli({ messages, signal, onDelta, modelOverride });
    // auto: prefer HTTP when a server answers, else the CLI.
    if (baseUrl) {
      try {
        const probe = await getJson(`${String(baseUrl).replace(/\/+$/, '')}/app`, { fetchImpl, providerId: id, timeoutMs: 1200 });
        if (probe) return chatViaHttp({ messages, signal, onDelta, modelOverride });
      } catch (err) {
        /* no server: fall through to the CLI */
      }
    }
    return chatViaCli({ messages, signal, onDelta, modelOverride });
  }

  async function embed() {
    throw new AIProviderError(
      `${cliName} has no embedding endpoint. Pick an Ollama or OpenAI-compatible model for semantic indexing; keyword search still works without one.`,
      { code: AI_ERROR.NOT_CONFIGURED, providerId: id }
    );
  }

  async function health() {
    const base = String(baseUrl || '').replace(/\/+$/, '');
    if (base) {
      try {
        await getJson(`${base}/app`, { fetchImpl, providerId: id, timeoutMs: 1500 });
        return { ok: true, models: await listModels(), message: `OpenCode server at ${base}`, local: isLocalUrl(base), transport: 'http' };
      } catch (err) {
        /* no server */
      }
    }
    const exists = fs.existsSync(bin);
    if (!exists) {
      return { ok: false, models: [], message: `${cliName} is not installed or not on PATH. Point Flipbook at opencode, kilo or agy in Settings → Flipbook AI.`, code: AI_ERROR.PROVIDER_UNREACHABLE, local: true, transport: 'cli' };
    }
    return {
      ok: true,
      models: await listModels(),
      message: `${cliName} CLI at ${bin}`,
      local: false,
      transport: 'cli'
    };
  }

  return {
    id,
    kind: 'opencode',
    label,
    baseUrl,
    model,
    embedModel: '',
    // Transport decides locality: a local CLI still talks to whatever model
    // OpenCode is configured with, which may be a cloud provider.
    local: transport === 'http' ? isLocalUrl(baseUrl) : false,
    canStream: transport !== 'http',
    canEmbed: false,
    capabilities: { stream: transport !== 'http', embeddings: false, models: true },
    privacyNote: transport === 'http'
      ? `Runs through the CLI agent's server at ${baseUrl}. Which model answers depends on how that CLI is configured.`
      : `Runs through the ${cliName} CLI on this machine. Which model answers depends on how ${cliName} is configured, and may be a cloud provider.`,
    chat,
    embed,
    health,
    models: async (opts) => listModels(opts)
  };
}

module.exports = { createOpencodeProvider, findBin, flattenMessages, profileFor, CANDIDATE_BINS, CLI_PROFILES };
