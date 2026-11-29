'use strict';

const C = require('./contracts');
const { ensureBookIntelSchema } = require('./schema');
const { createBookIntelStore } = require('./store');
const { createTextExtractor } = require('./text');
const { createJobQueue } = require('./jobs');
const { createBookIntelGemini, configure: configureGemini } = require('./gemini');

// Kernel composition root. The integration agent creates one instance in
// main/ipc.js, registers every feature service, and starts the job queue.
function createBookIntel({ db, broadcast = () => {}, now = null, concurrency = 2, aiService = null } = {}) {
  if (!db) throw new Error('createBookIntel needs the shared database connection');
  const storeOptions = now ? { db, now } : { db };
  const store = createBookIntelStore(storeOptions);
  const text = createTextExtractor();
  const jobs = createJobQueue({ store, broadcast, concurrency });
  const gemini = createBookIntelGemini({ db, aiService });
  configureGemini({ db, aiService });
  const services = new Map();
  services.set('gemini', gemini);
  let started = false;

  function registerService(name, service) {
    if (!name || !service) throw new Error('registerService needs a name and a service');
    services.set(String(name), service);
    return service;
  }

  function service(name) {
    return services.get(String(name)) || null;
  }

  function requireService(name) {
    const s = service(name);
    if (!s) throw new Error(`bookintel service "${name}" is not registered`);
    return s;
  }

  function start() {
    if (started) return;
    started = true;
    jobs.start();
  }

  function stop() {
    if (!started) return;
    started = false;
    jobs.stop();
    Promise.resolve(text.close()).catch(() => {});
  }

  function status() {
    return {
      ok: true,
      version: C.CONFIDENCE ? 1 : 0,
      services: [...services.keys()],
      jobs: jobs.stats(),
      started,
      analyticsEnabled: store.getSetting('analytics.enabled', true) !== false,
      localOnly: store.getSetting('privacy.localOnly', true) !== false
    };
  }

  return {
    C, store, text, jobs, services, gemini,
    registerService, service, requireService, start, stop, status
  };
}

module.exports = { createBookIntel, ensureBookIntelSchema };
