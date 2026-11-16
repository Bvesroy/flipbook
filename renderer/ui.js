/* ============================================================================
   Shared UI utilities: formatting, toasts, modals, appearance.
   Everything that more than one view needs lives here so the views stay about
   their own content.
   ========================================================================== */
(() => {
  const $ = (id) => document.getElementById(id);

  // ------------------------------- formatting ------------------------------

  function formatBytes(bytes) {
    if (!bytes && bytes !== 0) return '';
    if (bytes < 1024) return `${bytes} B`;
    const units = ['KB', 'MB', 'GB'];
    let v = bytes / 1024;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i++;
    }
    return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
  }

  function formatPages(n) {
    if (!n) return '';
    return `${n.toLocaleString()} ${n === 1 ? 'page' : 'pages'}`;
  }

  function formatDate(iso, { relative = true } = {}) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    if (relative) {
      const diff = Date.now() - d.getTime();
      const mins = Math.round(diff / 60000);
      if (mins < 1) return 'Just now';
      if (mins < 60) return `${mins} min ago`;
      const hours = Math.round(mins / 60);
      if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
      const days = Math.round(hours / 24);
      if (days === 1) return 'Yesterday';
      if (days < 7) return `${days} days ago`;
    }
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  /** A greeting that reads like a person wrote it, not a template slot. */
  function greeting() {
    const h = new Date().getHours();
    if (h < 5) return 'Still reading';
    if (h < 12) return 'Good morning';
    if (h < 18) return 'Good afternoon';
    return 'Good evening';
  }

  function plural(n, one, many) {
    return `${n} ${n === 1 ? one : many || one + 's'}`;
  }

  // --------------------------------- covers -------------------------------

  /** Build a file:// URL from an absolute path, escaping each segment. */
  function fileUrl(p) {
    if (!p) return '';
    return 'file://' + p.split('/').map(encodeURIComponent).join('/');
  }

  // --------------------------------- toasts -------------------------------

  const toastStack = () => $('toastStack');

  function toast(message, { kind = 'info', timeout = 3200 } = {}) {
    const stack = toastStack();
    if (!stack) return;
    const el = document.createElement('div');
    el.className = 'toast' + (kind === 'error' ? ' toast--error' : '');
    const iconWrap = document.createElement('span');
    iconWrap.className = 'toast__icon';
    iconWrap.appendChild(window.Icons.icon(kind === 'error' ? 'info' : 'check', { size: 13 }));
    const text = document.createElement('span');
    text.textContent = message;
    el.appendChild(iconWrap);
    el.appendChild(text);
    stack.appendChild(el);
    requestAnimationFrame(() => el.classList.add('is-on'));
    // Exit the way it entered: down and out.
    setTimeout(() => {
      el.classList.remove('is-on');
      setTimeout(() => el.remove(), 240);
    }, timeout);
  }

  // --------------------------------- modal --------------------------------

  let modalResolve = null;

  function openModal({ title, body = '', confirm = 'OK', cancel = 'Cancel', danger = false, input = null }) {
    const scrim = $('modalScrim');
    const titleEl = $('modalTitle');
    const bodyEl = $('modalBody');
    const inputEl = $('modalInput');
    const okBtn = $('modalOk');
    const cancelBtn = $('modalCancel');

    titleEl.textContent = title;
    bodyEl.textContent = body;
    bodyEl.hidden = !body;
    okBtn.textContent = confirm;
    cancelBtn.textContent = cancel;
    okBtn.classList.toggle('btn--danger', danger);
    okBtn.classList.toggle('btn--primary', !danger);

    if (input !== null) {
      inputEl.hidden = false;
      inputEl.value = input;
      inputEl.placeholder = '';
    } else {
      inputEl.hidden = true;
      inputEl.value = '';
    }

    scrim.hidden = false;
    if (input !== null) requestAnimationFrame(() => inputEl.focus());
    else requestAnimationFrame(() => okBtn.focus());

    return new Promise((resolve) => {
      modalResolve = (value) => {
        modalResolve = null;
        scrim.hidden = true;
        document.removeEventListener('keydown', onKey, true);
        okBtn.removeEventListener('click', onOk);
        cancelBtn.removeEventListener('click', onCancel);
        scrim.removeEventListener('mousedown', onScrim);
        resolve(value);
      };
      const finish = (v) => modalResolve && modalResolve(v);
      const onOk = () => finish(input !== null ? inputEl.value : true);
      const onCancel = () => finish(null);
      const onScrim = (e) => {
        if (e.target === scrim) finish(null);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          finish(null);
        } else if (e.key === 'Enter' && (input !== null || document.activeElement === okBtn)) {
          e.preventDefault();
          finish(input !== null ? inputEl.value : true);
        }
      };
      okBtn.addEventListener('click', onOk);
      cancelBtn.addEventListener('click', onCancel);
      scrim.addEventListener('mousedown', onScrim);
      document.addEventListener('keydown', onKey, true);
    });
  }

  const confirmDialog = (title, body, opts = {}) =>
    openModal({ title, body, ...opts }).then((v) => v !== null);
  const promptDialog = (title, value = '', opts = {}) =>
    openModal({ title, input: value, confirm: opts.confirm || 'Save', ...opts });

  // ------------------------------- appearance -----------------------------

  /** Apply the system appearance. Flipbook has no appearance switch: it follows
   *  the OS, as the HIG requires. `theme` is set by the main process event or by
   *  a QA harness; it is never exposed as a user setting. */
  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme === 'dark' ? 'dark' : 'light';
  }

  const mql = window.matchMedia('(prefers-color-scheme: dark)');
  applyTheme(mql.matches ? 'dark' : 'light');
  mql.addEventListener('change', (e) => applyTheme(e.matches ? 'dark' : 'light'));

  // -------------------------------- loading -------------------------------

  function showLoading(text = 'Loading…') {
    const el = $('loading');
    if (!el) return;
    $('loadingText').textContent = text;
    $('loadingFill').style.width = '0%';
    el.hidden = false;
  }

  function setLoadingProgress(ratio, text) {
    const fill = $('loadingFill');
    if (fill) fill.style.width = `${Math.round(Math.max(0, Math.min(1, ratio)) * 100)}%`;
    if (text) $('loadingText').textContent = text;
  }

  function hideLoading() {
    const el = $('loading');
    if (el) el.hidden = true;
  }

  window.FB = {
    $,
    formatBytes,
    formatPages,
    formatDate,
    greeting,
    plural,
    fileUrl,
    toast,
    openModal,
    confirm: confirmDialog,
    prompt: promptDialog,
    applyTheme,
    showLoading,
    setLoadingProgress,
    hideLoading
  };

  // Back-compat with the previous showToast call sites.
  window.showToast = (msg) => toast(msg);
})();
