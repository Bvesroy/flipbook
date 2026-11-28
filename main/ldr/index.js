/* ============================================================================
   Local Deep Research bridge — package barrel.

   Every export is a lazy getter: requiring this file never loads (or fails to
   load) any implementation module, so a missing or half-written module in a
   parallel build cannot break `require('./main/ldr')`. Accessing an export
   whose module is absent yields a stub that returns an 'unavailable' envelope
   instead of throwing.
   ========================================================================== */
'use strict';

const VERSION = '1.0.0';

/** Capability ids advertised by the LDR runtime. */
const FEATURES = Object.freeze([
  'engines',           // Wikipedia, SearXNG, Brave, Google, Tavily, Wayback, GitHub, Guardian, Wikinews, Elasticsearch, local-docs, arXiv, PubMed, Semantic Scholar
  'meta-search',       // fan-out across engines with per-engine isolation
  'strategies',        // quick-summary, detailed-research, report-generation, document-analysis, adaptive-agent
  'chat',              // multi-turn context with streaming events
  'subscriptions',     // news and research subscriptions
  'digests',           // automated digests
  'egress-scopes',     // private, strict, adaptive, public, unprotected
  'providers',         // Ollama, LM Studio, llama.cpp, OpenAI/Anthropic-compatible
  'analytics',         // cost, usage, latency and source health
  'rest-api',          // opt-in, local-only REST server
  'mcp-server',        // opt-in, local-only MCP server
  'rate-limiting',     // adaptive throttling and circuit breakers
  'secure-store',      // encrypted-at-rest store option
  'evals',             // engine/strategy benchmarks
  'runner',            // bounded run queue, cancellation and retry
  'contracts',         // shared channels, envelopes and guards
  'ipc'                // the ldr:* IPC namespace bridge
]);

/** A missing module degrades to an honest failure, never an exception. */
function unavailable(name) {
  return function ldrUnavailable() {
    return {
      ok: false,
      error: `${name} is unavailable in this build.`,
      code: 'unavailable'
    };
  };
}

function expose(name, modulePath, exportName) {
  Object.defineProperty(module.exports, name, {
    enumerable: true,
    configurable: false,
    get() {
      try {
        const module = require(modulePath);
        const value = exportName ? module[exportName] : module;
        if (value !== undefined && value !== null) return value;
      } catch (_) {
        /* module not present yet, or broken: fall through to the stub */
      }
      return unavailable(name);
    }
  });
}

expose('createLdrService', './service', 'createLdrService');
expose('registerLdrIpc', './ipc', 'registerLdrIpc');
expose('contracts', './contracts', null);
expose('createLdrStore', './store', 'createLdrStore');
expose('createEgressGuard', './egress', 'createEgressGuard');
expose('createHttpClient', './http', 'createHttpClient');
expose('createRateLimiter', './ratelimit', 'createRateLimiter');
expose('createRunner', './runner', 'createRunner');
expose('createPromptGuard', './prompt-guard', 'createPromptGuard');
expose('createProviderRegistry', './providers', 'createProviderRegistry');
expose('createAnalytics', './analytics', 'createAnalytics');
expose('createApiServer', './api/server', 'createApiServer');
expose('createMcpServer', './mcp/server', 'createMcpServer');

module.exports.VERSION = VERSION;
module.exports.FEATURES = FEATURES;
