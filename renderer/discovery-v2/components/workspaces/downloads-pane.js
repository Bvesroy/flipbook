/* ============================================================================
   Discovery v2 — Parallel Downloads & OpenlibExtended Downloads workspace pane.

   Manages the parallel discovery download queue (bridges.discoveryHub) with
   pause/resume, cancel, retry, clear, concurrency (1-8), and live byte rate,
   alongside OpenlibExtended download status & history (bridges.annas).
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FDE = root.FDE || {};
    root.FDE.workspaces = root.FDE.workspaces || {};
    root.FDE.workspaces.createDownloadsPane = api.createDownloadsPane;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';

  function make(doc, tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function btn(doc, label, className, onClick) {
    const b = make(doc, 'button', className || 'fde-ws__btn', label);
    b.setAttribute('type', 'button');
    if (typeof onClick === 'function') b.addEventListener('click', onClick);
    return b;
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return '0 B';
    if (n < 1024) return n + ' B';
    const units = ['KB', 'MB', 'GB', 'TB'];
    let v = n / 1024;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
    return v.toFixed(v >= 10 ? 0 : 1) + ' ' + units[i];
  }

  function formatRate(bytesPerSecond) {
    const n = Number(bytesPerSecond) || 0;
    if (n <= 0) return '—';
    return formatBytes(n) + '/s';
  }

  function createDownloadsPane(opts) {
    const options = opts || {};
    const doc = options.document || (typeof document !== 'undefined' ? document : null);
    const actions = options.actions || {};
    const bridges = options.bridges || (actions && actions.bridges) || {};

    let destroyed = false;
    let queueItems = [];
    let queueStats = {
      running: 0, queued: 0, done: 0, failed: 0,
      bytes: 0, bytesPerSecond: 0, concurrency: 4, paused: false
    };
    let annasItems = [];
    let annasStatus = null;
    const annasProgress = new Map();
    const unsubs = [];

    const el = make(doc, 'section', 'fde-ws fde-downloads');
    el.setAttribute('aria-label', 'Downloads');

    function hubApi() {
      return bridges.discoveryHub || null;
    }

    function annasApi() {
      return bridges.annas || null;
    }

    async function refreshHubDownloads() {
      const hub = hubApi();
      if (!hub || typeof hub.downloads !== 'function') return;
      try {
        const res = await hub.downloads();
        if (destroyed || !res || res.ok === false) return;
        const val = res.value || res.data || res;
        if (Array.isArray(val.items)) queueItems = val.items;
        if (val.stats && typeof val.stats === 'object') {
          queueStats = Object.assign({}, queueStats, val.stats);
        }
        render();
      } catch (_) { /* non-fatal */ }
    }

    async function refreshAnnasDownloads() {
      const a = annasApi();
      if (!a || typeof a.downloads !== 'function') return;
      try {
        const [dlRes, stRes] = await Promise.all([
          a.downloads({ limit: 50 }).catch(() => null),
          typeof a.downloadStatus === 'function' ? a.downloadStatus().catch(() => null) : Promise.resolve(null)
        ]);
        if (destroyed) return;
        if (dlRes && dlRes.ok !== false) {
          annasItems = dlRes.items || [];
        }
        if (stRes && stRes.ok !== false) {
          annasStatus = stRes;
        }
        render();
      } catch (_) { /* non-fatal */ }
    }

    async function runHubAction(fn) {
      if (typeof fn !== 'function') return;
      try { await fn(); } catch (_) { /* ignore */ }
      void refreshHubDownloads();
    }

    function renderQueueRow(item) {
      const row = make(doc, 'article', 'fde-downloads__row is-' + (item.state || 'queued'));
      const top = make(doc, 'div', 'fde-downloads__row-top');
      const info = make(doc, 'div', 'fde-downloads__row-info');
      info.appendChild(make(doc, 'strong', 'fde-downloads__row-title', item.label || item.title || item.id || 'Download'));
      const metaBits = [
        item.detail,
        item.state,
        item.state === 'running'
          ? formatBytes(item.bytes) + (item.total ? ' / ' + formatBytes(item.total) : '')
          : null,
        item.error
      ].filter(Boolean);
      if (metaBits.length) info.appendChild(make(doc, 'span', 'fde-downloads__row-meta', metaBits.join(' · ')));
      top.appendChild(info);

      const rowActs = make(doc, 'div', 'fde-downloads__row-actions');
      const hub = hubApi();
      if (item.bookId && actions && typeof actions.openBook === 'function') {
        rowActs.appendChild(btn(doc, 'Open Book', 'fde-ws__btn fde-ws__btn--primary fde-ws__btn--xs', () => actions.openBook(item.bookId)));
      }
      if ((item.state === 'queued' || item.state === 'running') && hub && typeof hub.cancelDownload === 'function') {
        rowActs.appendChild(btn(doc, 'Cancel', 'fde-ws__btn fde-ws__btn--xs', () => void runHubAction(() => hub.cancelDownload(item.id))));
      }
      if (item.state === 'failed' && hub && typeof hub.retryDownloads === 'function') {
        rowActs.appendChild(btn(doc, 'Retry', 'fde-ws__btn fde-ws__btn--xs', () => void runHubAction(() => hub.retryDownloads())));
      }
      top.appendChild(rowActs);
      row.appendChild(top);

      const bar = make(doc, 'div', 'fde-downloads__bar');
      const fill = make(doc, 'div', 'fde-downloads__fill');
      const pct = item.percent != null ? Math.max(0, Math.min(100, Number(item.percent))) : (item.state === 'done' ? 100 : 0);
      fill.style.width = (item.state === 'running' && item.percent == null ? 24 : pct) + '%';
      if (item.state === 'running' && item.percent == null) bar.classList.add('is-indeterminate');
      bar.appendChild(fill);
      row.appendChild(bar);
      return row;
    }

    function renderAnnasSection(host) {
      const a = annasApi();
      if (!a) return;
      const sec = make(doc, 'section', 'fde-downloads__section');
      const secHead = make(doc, 'div', 'fde-downloads__section-head');
      const activeList = Array.from(annasProgress.entries()).filter(([, st]) => !['done', 'error', 'cancelled'].includes(st.phase));
      const statusLabel = annasStatus && annasStatus.activeCount != null
        ? ' (' + annasStatus.activeCount + ' active)'
        : (activeList.length ? ' (' + activeList.length + ' active)' : '');
      secHead.appendChild(make(doc, 'h3', 'fde-downloads__section-title', 'OpenlibExtended / Anna’s Archive Downloads' + statusLabel));
      if (typeof a.revealLibrary === 'function') {
        secHead.appendChild(btn(doc, 'Reveal Library', 'fde-ws__btn fde-ws__btn--xs', () => void a.revealLibrary()));
      }
      sec.appendChild(secHead);

      activeList.forEach(([md5, st]) => {
        const row = make(doc, 'article', 'fde-downloads__row is-running');
        const top = make(doc, 'div', 'fde-downloads__row-top');
        const info = make(doc, 'div', 'fde-downloads__row-info');
        info.appendChild(make(doc, 'strong', 'fde-downloads__row-title', st.title || md5));
        const pct = st.percent == null ? null : Math.max(0, Math.min(100, Number(st.percent)));
        const meta = st.phase === 'download'
          ? (pct == null ? formatBytes(st.received) : formatBytes(st.received) + ' / ' + formatBytes(st.total || 0) + ' · ' + pct + '%')
          : String(st.phase || 'active');
        info.appendChild(make(doc, 'span', 'fde-downloads__row-meta', meta));
        top.appendChild(info);
        if (typeof a.cancelDownload === 'function') {
          const acts = make(doc, 'div', 'fde-downloads__row-actions');
          acts.appendChild(btn(doc, 'Cancel', 'fde-ws__btn fde-ws__btn--xs', () => void a.cancelDownload(md5)));
          top.appendChild(acts);
        }
        row.appendChild(top);
        const bar = make(doc, 'div', 'fde-downloads__bar');
        const fill = make(doc, 'div', 'fde-downloads__fill');
        fill.style.width = (pct == null ? 20 : pct) + '%';
        bar.appendChild(fill);
        row.appendChild(bar);
        sec.appendChild(row);
      });

      if (!annasItems.length && !activeList.length) {
        sec.appendChild(make(doc, 'p', 'fde-ws__muted', 'No OpenlibExtended downloads recorded yet.'));
      } else {
        annasItems.slice(0, 12).forEach((item) => {
          const row = make(doc, 'article', 'fde-downloads__row is-' + (item.state || 'done'));
          const top = make(doc, 'div', 'fde-downloads__row-top');
          const info = make(doc, 'div', 'fde-downloads__row-info');
          info.appendChild(make(doc, 'strong', 'fde-downloads__row-title', item.title || item.md5));
          const bits = [item.format ? String(item.format).toUpperCase() : null, item.bytes ? formatBytes(item.bytes) : null, item.mirror, item.state, item.error].filter(Boolean);
          info.appendChild(make(doc, 'span', 'fde-downloads__row-meta', bits.join(' · ')));
          top.appendChild(info);
          const acts = make(doc, 'div', 'fde-downloads__row-actions');
          if (item.bookId && actions && typeof actions.openBook === 'function') {
            acts.appendChild(btn(doc, 'Open Book', 'fde-ws__btn fde-ws__btn--primary fde-ws__btn--xs', () => actions.openBook(item.bookId)));
          }
          if (typeof a.removeDownload === 'function') {
            acts.appendChild(btn(doc, 'Remove', 'fde-ws__btn fde-ws__btn--xs', async () => {
              await a.removeDownload(item.id || item.md5);
              void refreshAnnasDownloads();
            }));
          }
          top.appendChild(acts);
          row.appendChild(top);
          sec.appendChild(row);
        });
      }
      host.appendChild(sec);
    }

    function render() {
      if (destroyed || !doc) return;
      clear(el);

      const hub = hubApi();
      const head = make(doc, 'header', 'fde-ws__head');
      const headText = make(doc, 'div', 'fde-ws__head-text');
      headText.appendChild(make(doc, 'h2', 'fde-ws__title', 'Downloads'));
      const statsText = [
        (queueStats.running || 0) + ' running',
        (queueStats.queued || 0) + ' queued',
        formatRate(queueStats.bytesPerSecond),
        formatBytes(queueStats.bytes) + ' written'
      ].join(' · ');
      headText.appendChild(make(doc, 'p', 'fde-ws__sub', statsText));
      head.appendChild(headText);

      const controls = make(doc, 'div', 'fde-downloads__controls');
      if (hub) {
        controls.appendChild(btn(
          doc,
          queueStats.paused ? 'Resume' : 'Pause',
          'fde-ws__btn fde-ws__btn--sm',
          () => void runHubAction(() => (queueStats.paused ? hub.resumeDownloads() : hub.pauseDownloads()))
        ));
        controls.appendChild(btn(doc, 'Cancel All', 'fde-ws__btn fde-ws__btn--sm', () => void runHubAction(() => hub.cancelAllDownloads())));
        controls.appendChild(btn(doc, 'Retry Failed', 'fde-ws__btn fde-ws__btn--sm', () => void runHubAction(() => hub.retryDownloads())));
        controls.appendChild(btn(doc, 'Clear Finished', 'fde-ws__btn fde-ws__btn--sm', () => void runHubAction(() => hub.clearDownloads())));

        const concWrap = make(doc, 'label', 'fde-downloads__concurrency');
        concWrap.appendChild(make(doc, 'span', null, 'Parallel:'));
        const concSelect = make(doc, 'select', 'fde-ws__select');
        concSelect.setAttribute('aria-label', 'Parallel download concurrency');
        for (let n = 1; n <= 8; n += 1) {
          const opt = make(doc, 'option', null, String(n));
          opt.value = String(n);
          if (Number(queueStats.concurrency || 4) === n) opt.selected = true;
          concSelect.appendChild(opt);
        }
        concSelect.addEventListener('change', () => {
          const val = Math.max(1, Math.min(8, Number(concSelect.value) || 4));
          queueStats.concurrency = val;
          if (typeof hub.setConcurrency === 'function') {
            void runHubAction(() => hub.setConcurrency(val));
          }
        });
        concWrap.appendChild(concSelect);
        controls.appendChild(concWrap);
      }
      controls.appendChild(btn(doc, 'Refresh', 'fde-ws__btn fde-ws__btn--sm', () => {
        void refreshHubDownloads();
        void refreshAnnasDownloads();
      }));
      head.appendChild(controls);
      el.appendChild(head);

      const queueSec = make(doc, 'section', 'fde-downloads__section');
      queueSec.appendChild(make(doc, 'h3', 'fde-downloads__section-title', 'Parallel Download Queue (' + queueItems.length + ')'));
      if (!hub) {
        queueSec.appendChild(make(doc, 'p', 'fde-ws__muted', 'Discovery download bridge is unavailable.'));
      } else if (!queueItems.length) {
        queueSec.appendChild(make(doc, 'p', 'fde-ws__empty', 'The parallel queue is empty. Queue PDFs or papers from All Results, Academic, or Anna’s Archive.'));
      } else {
        queueItems.forEach((item) => queueSec.appendChild(renderQueueRow(item)));
      }
      el.appendChild(queueSec);

      renderAnnasSection(el);
    }

    const hub = hubApi();
    if (hub && typeof hub.onDownloads === 'function') {
      unsubs.push(hub.onDownloads((payload) => {
        if (destroyed || !payload) return;
        if (Array.isArray(payload.items)) queueItems = payload.items;
        if (payload.stats && typeof payload.stats === 'object') {
          queueStats = Object.assign({}, queueStats, payload.stats);
        }
        render();
      }));
    }

    const a = annasApi();
    if (a) {
      if (typeof a.onProgress === 'function') {
        unsubs.push(a.onProgress((payload) => {
          if (destroyed || !payload || !payload.md5) return;
          const prev = annasProgress.get(payload.md5) || {};
          annasProgress.set(payload.md5, Object.assign({}, prev, payload));
          render();
        }));
      }
      if (typeof a.onChanged === 'function') {
        unsubs.push(a.onChanged(() => void refreshAnnasDownloads()));
      }
    }

    render();
    void refreshHubDownloads();
    void refreshAnnasDownloads();

    return {
      el,
      update() {
        /* queue updates arrive via onDownloads/onProgress; refresh lazily when updated */
      },
      destroy() {
        destroyed = true;
        while (unsubs.length) {
          const off = unsubs.pop();
          if (typeof off === 'function') try { off(); } catch (_) { /* ignore */ }
        }
        clear(el);
      }
    };
  }

  return { createDownloadsPane };
});
