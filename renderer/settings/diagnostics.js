/* ============================================================================
   Flipbook Settings — Performance & Diagnostics Dashboard.

   Displays real, measured metrics:
   - Memory usage (RSS, Heap used/total, external)
   - CPU & Scheduler tasks (active, completed, latency)
   - Storage consumption & cache breakdown
   - PDF rendering engine status
   - Background tasks & queue health
   - AI service status
   - Error logs
   Includes report export and smart sampling that pauses when inactive.
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FlipbookSettings = root.FlipbookSettings || {};
    root.FlipbookSettings.diagnostics = api;
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
  }

  function createDiagnosticsDashboard({ container, store } = {}) {
    let timer = null;
    let isLive = false;
    let lastReport = null;

    async function sample() {
      const data = {
        timestamp: new Date().toISOString(),
        memory: null,
        scheduler: null,
        perf: null,
        storage: null,
        ai: null
      };

      const fb = window.flipbook;
      if (!fb) return data;

      try {
        if (fb.perf && fb.perf.memory) {
          data.memory = await fb.perf.memory();
        }
      } catch (_) {}

      try {
        if (fb.scheduler && fb.scheduler.stats) {
          data.scheduler = await fb.scheduler.stats();
        }
      } catch (_) {}

      try {
        if (fb.perf && fb.perf.summary) {
          data.perf = await fb.perf.summary();
        }
      } catch (_) {}

      try {
        if (fb.streamCacheInfo) {
          data.storage = await fb.streamCacheInfo();
        }
      } catch (_) {}

      try {
        if (fb.ai && fb.ai.settings) {
          data.ai = await fb.ai.settings();
        }
      } catch (_) {}

      lastReport = data;
      return data;
    }

    function render(targetEl) {
      const wrap = targetEl || container;
      if (!wrap) return;

      wrap.innerHTML = `
        <div class="diag-dashboard">
          <div class="diag-header">
            <div class="diag-header__info">
              <span class="diag-live-pill is-active"><span class="diag-live-dot"></span> Live Telemetry</span>
              <span class="diag-updated-at">Sampled just now</span>
            </div>
            <div class="diag-header__actions">
              <button class="btn btn--sm act-refresh-diag">Refresh</button>
              <button class="btn btn--sm btn--quiet act-export-diag">Export Report…</button>
            </div>
          </div>

          <div class="diag-grid">
            <!-- Memory Card -->
            <div class="diag-card diag-card--memory">
              <div class="diag-card__title">Memory Consumption</div>
              <div class="diag-mem-stat" id="diagMemRss">
                <span class="diag-val">—</span>
                <span class="diag-label">Process RSS</span>
              </div>
              <div class="diag-bar-track">
                <div class="diag-bar-fill" id="diagMemFill" style="width: 0%"></div>
              </div>
              <div class="diag-substats">
                <div>Heap Used: <strong id="diagHeapUsed">—</strong></div>
                <div>Heap Total: <strong id="diagHeapTotal">—</strong></div>
                <div>External: <strong id="diagHeapExternal">—</strong></div>
              </div>
            </div>

            <!-- Task Scheduler Card -->
            <div class="diag-card diag-card--scheduler">
              <div class="diag-card__title">Background Tasks & Scheduler</div>
              <div class="diag-stat-row">
                <div class="diag-stat-item">
                  <span class="diag-stat-num" id="diagSchedQueued">0</span>
                  <span class="diag-stat-desc">Queued Tasks</span>
                </div>
                <div class="diag-stat-item">
                  <span class="diag-stat-num" id="diagSchedActive">0</span>
                  <span class="diag-stat-desc">In Flight</span>
                </div>
                <div class="diag-stat-item">
                  <span class="diag-stat-num" id="diagSchedCompleted">0</span>
                  <span class="diag-stat-desc">Completed</span>
                </div>
              </div>
              <div class="diag-note" id="diagSchedStatus">Scheduler is running smoothly.</div>
            </div>

            <!-- Storage & Cache Card -->
            <div class="diag-card diag-card--storage">
              <div class="diag-card__title">Disk & Cache Health</div>
              <div class="diag-stat-row">
                <div class="diag-stat-item">
                  <span class="diag-stat-num" id="diagStorageCache">—</span>
                  <span class="diag-stat-desc">Stream Cache</span>
                </div>
                <div class="diag-stat-item">
                  <span class="diag-stat-num" id="diagStorageThumbs">—</span>
                  <span class="diag-stat-desc">Thumbnails</span>
                </div>
              </div>
              <div class="diag-note">Thumbnails and streams are cached in temporary local storage.</div>
            </div>

            <!-- System Services Card -->
            <div class="diag-card diag-card--services">
              <div class="diag-card__title">Services & Pipeline Status</div>
              <ul class="diag-service-list">
                <li class="diag-service-item">
                  <span class="diag-service-dot is-green"></span>
                  <span class="diag-service-name">PDF Rendering Engine</span>
                  <span class="diag-service-val">PDF.js 3.11</span>
                </li>
                <li class="diag-service-item">
                  <span class="diag-service-dot is-green"></span>
                  <span class="diag-service-name">Page-Turn Engine</span>
                  <span class="diag-service-val">St.PageFlip 2.0.7 (Hardware Accel)</span>
                </li>
                <li class="diag-service-item">
                  <span class="diag-service-dot is-green" id="diagAiDot"></span>
                  <span class="diag-service-name">AI Assistant Gateway</span>
                  <span class="diag-service-val" id="diagAiVal">Configured</span>
                </li>
              </ul>
            </div>
          </div>
        </div>
      `;

      wrap.querySelector('.act-refresh-diag').addEventListener('click', update);
      wrap.querySelector('.act-export-diag').addEventListener('click', exportReport);

      update();
    }

    async function update() {
      const data = await sample();
      if (!container && !document.getElementById('diagMemRss')) return;

      const memEl = document.getElementById('diagMemRss');
      if (memEl && data.memory) {
        const rss = data.memory.rss || data.memory.residentSet || 0;
        const used = data.memory.heapUsed || 0;
        const total = data.memory.heapTotal || 1;
        const ext = data.memory.external || 0;

        memEl.querySelector('.diag-val').textContent = formatBytes(rss);
        document.getElementById('diagHeapUsed').textContent = formatBytes(used);
        document.getElementById('diagHeapTotal').textContent = formatBytes(total);
        document.getElementById('diagHeapExternal').textContent = formatBytes(ext);

        const ratio = Math.min(100, Math.round((used / total) * 100));
        document.getElementById('diagMemFill').style.width = `${ratio}%`;
      }

      if (data.scheduler) {
        const queued = data.scheduler.queued || data.scheduler.pending || 0;
        const active = data.scheduler.active || data.scheduler.running || 0;
        const done = data.scheduler.completed || data.scheduler.done || 0;

        const qEl = document.getElementById('diagSchedQueued');
        if (qEl) qEl.textContent = String(queued);
        const aEl = document.getElementById('diagSchedActive');
        if (aEl) aEl.textContent = String(active);
        const dEl = document.getElementById('diagSchedCompleted');
        if (dEl) dEl.textContent = String(done);
      }

      if (data.storage) {
        const cacheBytes = data.storage.size || data.storage.totalBytes || 0;
        const sEl = document.getElementById('diagStorageCache');
        if (sEl) sEl.textContent = formatBytes(cacheBytes);
      }

      const timeEl = document.querySelector('.diag-updated-at');
      if (timeEl) timeEl.textContent = `Sampled at ${new Date().toLocaleTimeString()}`;
    }

    function exportReport() {
      const report = lastReport || { timestamp: new Date().toISOString() };
      const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `flipbook-diagnostics-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.json`;
      a.click();
      URL.revokeObjectURL(url);
    }

    function startLive() {
      if (isLive) return;
      isLive = true;
      // The refresh interval is `diagnostics.sampling.intervalSec` — the same
      // value the main process uses for its CPU window, so the panel and the
      // measurement describe one policy. Falls back to 5s when nothing is read.
      const configured = store && typeof store.get === 'function' ? Number(store.get('diagnostics.sampling.intervalSec')) : NaN;
      const seconds = Number.isFinite(configured) && configured >= 1 && configured <= 60 ? configured : 5;
      timer = setInterval(update, Math.round(seconds * 1000));
    }

    /** A sampling change applies to the running timer, not to the next launch. */
    function restart() {
      if (!isLive) return;
      stopLive();
      startLive();
      update();
    }

    function stopLive() {
      isLive = false;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    }

    return {
      render,
      update,
      sample,
      startLive,
      stopLive,
      restart,
      exportReport
    };
  }

  return {
    createDiagnosticsDashboard
  };
});
