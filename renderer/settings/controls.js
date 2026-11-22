/* ============================================================================
   Settings: the controls.

   One function per field type, each returning a real element bound to a real
   value. The rules the whole file follows:

     - a control never writes directly; it calls `onCommit(id, value)` and lets
       the shell decide when to persist. That is what makes the save indicator
       honest — a control that wrote by itself could not report a failure.
     - a control shows the value it was given, and after a commit shows the value
       the service returned, not the value it hoped for.
     - every control is operable from the keyboard and exposes its state through
       ARIA (a switch is `role="switch"` with `aria-checked`).
     - an unavailable setting still renders, disabled, with the reason visible.
       The alternative — hiding it — makes people believe the feature is missing.
   ========================================================================== */

(() => {
  const h = (tag, props = {}, children = []) => {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value == null || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key === 'text') el.textContent = value;
      else if (key === 'html') el.innerHTML = value;
      else if (key === 'dataset') Object.assign(el.dataset, value);
      else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
      else el.setAttribute(key, value === true ? '' : String(value));
    }
    for (const child of [].concat(children)) {
      if (child == null || child === false) continue;
      el.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return el;
  };

  const formatNumber = (value, descriptor) => {
    const step = descriptor.range && descriptor.range.step ? descriptor.range.step : 1;
    const decimals = String(step).includes('.') ? String(step).split('.')[1].length : 0;
    return Number(value).toFixed(decimals) + (descriptor.range && descriptor.range.unit ? descriptor.range.unit : '');
  };

  function toggle({ value, disabled, onCommit }) {
    const el = h('button', {
      class: 'sw-switch',
      type: 'button',
      role: 'switch',
      'aria-checked': String(!!value),
      'aria-label': 'Toggle',
      disabled: !!disabled
    });
    el.addEventListener('click', () => {
      if (disabled) return;
      const next = el.getAttribute('aria-checked') !== 'true';
      el.setAttribute('aria-checked', String(next));
      onCommit(next);
    });
    return { el, set(next) { el.setAttribute('aria-checked', String(!!next)); }, focus() { el.focus(); } };
  }

  function segmented({ descriptor, value, disabled, onCommit }) {
    const group = h('div', { class: 'sw-segment', role: 'group', 'aria-label': descriptor.name });
    const buttons = new Map();
    for (const option of descriptor.options) {
      const button = h('button', {
        type: 'button',
        'aria-pressed': String(option.value === value),
        disabled: !!disabled,
        text: option.label || String(option.value)
      });
      button.addEventListener('click', () => {
        if (disabled) return;
        for (const [key, entry] of buttons) entry.setAttribute('aria-pressed', String(key === option.value));
        onCommit(option.value);
      });
      buttons.set(option.value, button);
      group.append(button);
    }
    return {
      el: group,
      set(next) { for (const [key, entry] of buttons) entry.setAttribute('aria-pressed', String(key === next)); },
      focus() { const first = buttons.get(value) || buttons.values().next().value; if (first) first.focus(); }
    };
  }

  function select({ descriptor, value, disabled, onCommit }) {
    const el = h('select', { class: 'sw-select', disabled: !!disabled, 'aria-label': descriptor.name });
    for (const option of descriptor.options) {
      el.append(h('option', { value: String(option.value), text: option.label || String(option.value) }));
    }
    el.value = String(value);
    el.addEventListener('change', () => onCommit(el.value === String(Number(el.value)) && descriptor.type === 'number' ? Number(el.value) : el.value));
    return { el, set(next) { el.value = String(next); }, focus() { el.focus(); } };
  }

  function slider({ descriptor, value, disabled, onCommit, onPreview }) {
    const range = descriptor.range || { min: 0, max: 100, step: 1 };
    const output = h('output', { text: formatNumber(value, descriptor) });
    const input = h('input', {
      type: 'range',
      min: String(range.min),
      max: String(range.max),
      step: String(range.step || 1),
      value: String(value),
      disabled: !!disabled,
      'aria-label': descriptor.name,
      'aria-valuetext': formatNumber(value, descriptor)
    });
    let timer = null;
    const commitSoon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => onCommit(Number(input.value)), 140);
    };
    input.addEventListener('input', () => {
      output.textContent = formatNumber(input.value, descriptor);
      input.setAttribute('aria-valuetext', formatNumber(input.value, descriptor));
      if (onPreview) onPreview(Number(input.value));
      commitSoon();
    });
    input.addEventListener('change', () => {
      clearTimeout(timer);
      onCommit(Number(input.value));
    });
    const wrap = h('div', { class: 'sw-slider' }, [input, output]);
    return {
      el: wrap,
      set(next) {
        input.value = String(next);
        output.textContent = formatNumber(next, descriptor);
        input.setAttribute('aria-valuetext', formatNumber(next, descriptor));
      },
      focus() { input.focus(); }
    };
  }

  function text({ descriptor, value, disabled, onCommit, placeholder }) {
    const input = h('input', {
      class: 'sw-text',
      type: descriptor.secure ? 'password' : 'text',
      value: value == null ? '' : String(value),
      disabled: !!disabled,
      'aria-label': descriptor.name,
      placeholder: placeholder || (descriptor.secure ? 'Stored in the keychain' : ''),
      autocomplete: 'off',
      spellcheck: 'false'
    });
    let timer = null;
    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => onCommit(input.value), 320);
    });
    input.addEventListener('change', () => {
      clearTimeout(timer);
      onCommit(input.value);
    });
    return { el: input, set(next) { input.value = next == null ? '' : String(next); }, focus() { input.focus(); } };
  }

  function colour({ value, disabled, onCommit }) {
    const input = h('input', { type: 'color', value: value || '#000000', disabled: !!disabled, 'aria-label': 'Colour' });
    const code = h('code', { text: String(value || '') });
    input.addEventListener('input', () => { code.textContent = input.value; });
    input.addEventListener('change', () => onCommit(input.value));
    const wrap = h('div', { class: 'sw-colour' }, [input, code]);
    return {
      el: wrap,
      set(next) { input.value = next || '#000000'; code.textContent = String(next || ''); },
      focus() { input.focus(); }
    };
  }

  function swatches({ descriptor, value, disabled, onCommit }) {
    const colours = {
      system: 'linear-gradient(135deg, #0a84ff 0 50%, #ff375f 50% 100%)',
      blue: '#0a84ff', graphite: '#8e8e93', green: '#28cd41', orange: '#ff9f0a',
      pink: '#ff375f', purple: '#bf5af2', red: '#ff453a', yellow: '#ffd60a'
    };
    const wrap = h('div', { class: 'sw-swatches', role: 'group', 'aria-label': descriptor.name });
    const buttons = new Map();
    for (const option of descriptor.options) {
      if (!colours[option.value]) continue;
      const button = h('button', {
        type: 'button',
        class: 'sw-swatch',
        'aria-label': option.label || option.value,
        'aria-pressed': String(option.value === value),
        disabled: !!disabled,
        title: option.label || option.value
      });
      button.style.background = colours[option.value];
      button.addEventListener('click', () => {
        if (disabled) return;
        for (const [key, entry] of buttons) entry.setAttribute('aria-pressed', String(key === option.value));
        onCommit(option.value);
      });
      buttons.set(option.value, button);
      wrap.append(button);
    }
    return {
      el: wrap,
      set(next) { for (const [key, entry] of buttons) entry.setAttribute('aria-pressed', String(key === next)); },
      focus() { const first = buttons.values().next().value; if (first) first.focus(); }
    };
  }

  /** A comma-separated list, committed as an array of non-empty strings. */
  function list({ descriptor, value, disabled, onCommit }) {
    const input = h('input', {
      class: 'sw-text',
      type: 'text',
      value: (Array.isArray(value) ? value : []).join(', '),
      disabled: !!disabled,
      'aria-label': descriptor.name
    });
    let timer = null;
    const commit = () => {
      const items = input.value.split(',').map((entry) => entry.trim()).filter(Boolean);
      onCommit(items);
    };
    input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(commit, 400); });
    input.addEventListener('change', () => { clearTimeout(timer); commit(); });
    return { el: input, set(next) { input.value = (Array.isArray(next) ? next : []).join(', '); }, focus() { input.focus(); } };
  }

  function action({ label, onClick, disabled, kind }) {
    return h('button', {
      class: `sw-btn${kind === 'primary' ? ' sw-btn--primary' : kind === 'danger' ? ' sw-btn--danger' : ''}`,
      type: 'button',
      text: label,
      disabled: !!disabled,
      onclick: onClick
    });
  }

  /**
   * Render the control for one descriptor.
   * @returns {{el: HTMLElement, set: (v:any)=>void, focus: ()=>void}}
   */
  function controlFor(descriptor, value, { disabled, onCommit, onPreview } = {}) {
    const enabled = !disabled && !descriptor.unavailable;
    const options = descriptor.options || [];
    switch (descriptor.type) {
      case 'boolean':
        return toggle({ value, disabled: !enabled, onCommit });
      case 'enum':
        // A short list reads better as a segmented control; a long one as a
        // menu. Four is the widest row that still fits beside its label.
        if (descriptor.id === 'appearance.accent') return swatches({ descriptor, value, disabled: !enabled, onCommit });
        if (options.length <= 4) return segmented({ descriptor, value, disabled: !enabled, onCommit });
        return select({ descriptor, value, disabled: !enabled, onCommit });
      case 'number':
        if (descriptor.range) return slider({ descriptor, value, disabled: !enabled, onCommit, onPreview });
        return text({ descriptor, value, disabled: !enabled, onCommit });
      case 'array':
        return list({ descriptor, value, disabled: !enabled, onCommit });
      case 'object':
        return h('code', { class: 'sw-kbd', text: `${Object.keys(value || {}).length} bound` });
      case 'string':
        if (/colour|color/.test(descriptor.id) || descriptor.id.endsWith('.colour')) {
          return colour({ value, disabled: !enabled, onCommit });
        }
        return text({ descriptor, value, disabled: !enabled, onCommit });
      default:
        return text({ descriptor, value, disabled: !enabled, onCommit });
    }
  }

  window.SettingsControls = { h, controlFor, action, formatNumber };
})();
