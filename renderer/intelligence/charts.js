/* ============================================================================
   Intelligence charts.

   Hand-built SVG. No chart dependency is added to a CSP that only allows
   'self' scripts, and a dependency would not make these shapes clearer.

   Conventions every chart follows:
     - colour comes from CSS custom properties, never from a literal in JS
     - every mark that carries a value has a tooltip and a focusable twin
     - a chart with no data renders an empty state, not an axis with no marks
   ========================================================================== */
(() => {
  const SVG = 'http://www.w3.org/2000/svg';
  const PALETTE = 6;

  function svgEl(name, attrs = {}) {
    const node = document.createElementNS(SVG, name);
    for (const [key, value] of Object.entries(attrs)) {
      if (value == null) continue;
      node.setAttribute(key, String(value));
    }
    return node;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
  }

  // ------------------------------- tooltip --------------------------------

  let tip = null;

  function tipNode() {
    if (tip && document.body.contains(tip)) return tip;
    tip = el('div', 'intel-tip');
    tip.setAttribute('role', 'status');
    tip.hidden = true;
    document.body.appendChild(tip);
    return tip;
  }

  function showTip(event, title, rows) {
    const node = tipNode();
    node.replaceChildren();
    const head = el('div', 'intel-tip__title', title);
    node.appendChild(head);
    for (const row of rows || []) {
      if (!row) continue;
      const line = el('div', 'intel-tip__row');
      const key = el('span', 'intel-tip__key', row.label);
      const value = el('span', 'intel-tip__value', row.value);
      line.append(key, value);
      node.appendChild(line);
    }
    node.hidden = false;
    const rect = node.getBoundingClientRect();
    const x = Math.min(window.innerWidth - rect.width - 12, Math.max(12, event.clientX + 14));
    const y = Math.max(12, event.clientY - rect.height - 14);
    node.style.left = `${Math.round(x)}px`;
    node.style.top = `${Math.round(y)}px`;
  }

  function hideTip() {
    if (tip) tip.hidden = true;
  }

  function attachTip(node, title, rows) {
    node.addEventListener('pointerenter', (event) => showTip(event, title, rows));
    node.addEventListener('pointermove', (event) => showTip(event, title, rows));
    node.addEventListener('pointerleave', hideTip);
    node.addEventListener('focus', () => {
      const box = node.getBoundingClientRect();
      showTip({ clientX: box.left + box.width / 2, clientY: box.top }, title, rows);
    });
    node.addEventListener('blur', hideTip);
  }

  // ------------------------------- helpers --------------------------------

  function niceMax(value) {
    const n = Number(value) || 0;
    if (n <= 0) return 1;
    const magnitude = 10 ** Math.floor(Math.log10(n));
    const scaled = n / magnitude;
    const step = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10;
    return step * magnitude;
  }

  function formatMinutes(value) {
    const n = Number(value) || 0;
    if (n >= 120) return `${Math.round(n / 60)}h`;
    if (n >= 60) return `${(n / 60).toFixed(1)}h`;
    return `${Math.round(n)}m`;
  }

  /** Axis ticks are short; the tooltip keeps the full period label. */
  function tickLabel(value) {
    const text = String(value == null ? '' : value);
    const week = /^(\d{4})-W(\d{1,2})$/.exec(text);
    if (week) return `W${week[2]}`;
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (day) {
      const date = new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
      return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    }
    return text;
  }

  function emptyState(message) {
    const wrap = el('div', 'intel-empty');
    wrap.appendChild(el('p', 'intel-empty__text', message));
    return wrap;
  }

  function legend(items, { onSelect = null } = {}) {
    const wrap = el('div', 'intel-legend');
    items.forEach((item, index) => {
      const button = el('button', 'intel-legend__item');
      button.type = 'button';
      const swatch = el('span', `intel-swatch intel-series--${(item.colorIndex || index) % PALETTE}`);
      button.appendChild(swatch);
      button.appendChild(el('span', 'intel-legend__label', item.label));
      if (item.value != null) button.appendChild(el('span', 'intel-legend__value', item.value));
      if (onSelect) {
        button.classList.add('is-interactive');
        button.addEventListener('click', () => onSelect(item));
      }
      wrap.appendChild(button);
    });
    return wrap;
  }

  // ----------------------------- line / area ------------------------------

  /**
   * Reading activity over time, with an optional ghost of the previous period.
   * @param {{points: {label:string, value:number}[], compare?: number[], compareLabel?: string, height?: number, unit?: string, onPoint?: Function}} options
   */
  function activityChart({ points, compare = null, compareLabel = 'Previous period', height = 210, unit = 'minutes' } = {}) {
    const series = Array.isArray(points) ? points : [];
    if (!series.length || series.every((p) => !p.value)) {
      return emptyState('No reading activity in this period yet.');
    }
    const width = 720;
    const pad = { top: 18, right: 16, bottom: 26, left: 42 };
    const innerW = width - pad.left - pad.right;
    const innerH = height - pad.top - pad.bottom;
    const max = niceMax(Math.max(...series.map((p) => p.value || 0), ...(compare || [0])));
    const stepX = series.length > 1 ? innerW / (series.length - 1) : innerW;
    const xAt = (i) => pad.left + i * stepX;
    const yAt = (value) => pad.top + innerH - ((Number(value) || 0) / max) * innerH;

    const svg = svgEl('svg', {
      class: 'intel-chart',
      viewBox: `0 0 ${width} ${height}`,
      preserveAspectRatio: 'xMidYMid meet',
      role: 'img',
      'aria-label': `Reading activity: ${series.length} days`
    });

    for (let i = 0; i <= 3; i++) {
      const y = pad.top + (innerH / 3) * i;
      svg.appendChild(svgEl('line', { class: 'intel-gridline', x1: pad.left, x2: width - pad.right, y1: y, y2: y }));
      const label = svgEl('text', { class: 'intel-axis', x: pad.left - 8, y: y + 3, 'text-anchor': 'end' });
      label.textContent = formatMinutes(max - (max / 3) * i);
      svg.appendChild(label);
    }

    if (compare && compare.length === series.length && compare.some((v) => v > 0)) {
      const ghost = compare.map((value, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(value).toFixed(1)}`).join(' ');
      svg.appendChild(svgEl('path', { class: 'intel-line intel-line--ghost', d: ghost }));
    }

    const line = series.map((point, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(point.value).toFixed(1)}`).join(' ');
    const area = `${line} L${xAt(series.length - 1).toFixed(1)},${pad.top + innerH} L${xAt(0).toFixed(1)},${pad.top + innerH} Z`;
    svg.appendChild(svgEl('path', { class: 'intel-area', d: area }));
    svg.appendChild(svgEl('path', { class: 'intel-line', d: line }));

    // A dot only where reading happened; a dot on every zero looks like data.
    series.forEach((point, index) => {
      if (!point.value) return;
      svg.appendChild(svgEl('circle', {
        class: 'intel-dot',
        cx: xAt(index).toFixed(1),
        cy: yAt(point.value).toFixed(1),
        r: 2.4
      }));
    });

    const labelCount = Math.min(6, series.length);
    for (let i = 0; i < labelCount; i++) {
      const index = Math.round((i / Math.max(1, labelCount - 1)) * (series.length - 1));
      const text = svgEl('text', {
        class: 'intel-axis',
        x: xAt(index),
        y: height - 8,
        'text-anchor': i === 0 ? 'start' : i === labelCount - 1 ? 'end' : 'middle'
      });
      text.textContent = series[index].label;
      svg.appendChild(text);
    }

    // Hover/focus targets: one column per point, wide enough to hit.
    series.forEach((point, index) => {
      const hit = svgEl('rect', {
        class: 'intel-hit',
        x: xAt(index) - stepX / 2,
        y: pad.top,
        width: Math.max(stepX, 6),
        height: innerH,
        tabindex: 0,
        role: 'button',
        'aria-label': `${point.label}: ${formatMinutes(point.value)}`
      });
      attachTip(hit, point.label, [
        { label: 'Reading', value: formatMinutes(point.value) },
        compare && compare[index] != null ? { label: compareLabel, value: formatMinutes(compare[index]) } : null,
        point.pages != null ? { label: 'Pages', value: String(point.pages) } : null
      ].filter(Boolean));
      if (point.onPoint) hit.addEventListener('click', () => point.onPoint(point));
      svg.appendChild(hit);
    });

    const wrap = el('div', 'intel-chart-wrap');
    wrap.appendChild(svg);
    if (compare && compare.some((v) => v > 0)) {
      const key = el('div', 'intel-chart-key');
      const current = el('span', 'intel-chart-key__item');
      current.appendChild(el('span', 'intel-swatch intel-series--0'));
      current.appendChild(el('span', null, 'This period'));
      const previous = el('span', 'intel-chart-key__item');
      previous.appendChild(el('span', 'intel-swatch intel-swatch--ghost'));
      previous.appendChild(el('span', null, compareLabel));
      key.append(current, previous);
      wrap.appendChild(key);
    }
    return wrap;
  }

  // -------------------------------- bars ----------------------------------

  /**
   * Horizontal bars for ranked, named values (subjects, engagement metrics).
   * DOM, not SVG: the labels are text and should wrap and select like text.
   */
  function barList(items, { format = formatMinutes, onSelect = null, showValue = true, maxItems = 10 } = {}) {
    const list = (items || []).slice(0, maxItems);
    if (!list.length) return emptyState('Nothing to rank yet.');
    const max = Math.max(...list.map((item) => Number(item.value) || 0), 1);
    const wrap = el('div', 'intel-barlist');
    list.forEach((item) => {
      const row = el(onSelect ? 'button' : 'div', 'intel-barrow');
      if (onSelect) {
        row.type = 'button';
        row.addEventListener('click', () => onSelect(item));
      }
      const head = el('div', 'intel-barrow__head');
      head.appendChild(el('span', 'intel-barrow__label', item.label));
      if (showValue) head.appendChild(el('span', 'intel-barrow__value', item.display != null ? item.display : format(item.value)));
      const track = el('div', 'intel-barrow__track');
      const fill = el('div', `intel-barrow__fill intel-series--${(item.colorIndex || 0) % PALETTE}`);
      fill.style.width = `${Math.max(1.5, ((Number(item.value) || 0) / max) * 100)}%`;
      track.appendChild(fill);
      row.append(head, track);
      if (item.note) row.appendChild(el('span', 'intel-barrow__note', item.note));
      attachTip(row, item.label, [
        { label: item.valueLabel || 'Value', value: item.display != null ? item.display : format(item.value) },
        ...(item.tipRows || [])
      ]);
      wrap.appendChild(row);
    });
    return wrap;
  }

  /** Vertical bars for month/week totals. */
  function columnChart(buckets, { height = 180, unit = 'minutes' } = {}) {
    const rows = (buckets || []).filter(Boolean);
    if (!rows.length || rows.every((row) => !row.minutes)) return emptyState('No reading activity to chart yet.');
    const width = 720;
    const pad = { top: 14, right: 8, bottom: 24, left: 36 };
    const innerW = width - pad.left - pad.right;
    const innerH = height - pad.top - pad.bottom;
    const max = niceMax(Math.max(...rows.map((row) => row.minutes || 0)));
    const slot = innerW / rows.length;
    const barW = Math.max(2, Math.min(28, slot * 0.62));
    const svg = svgEl('svg', {
      class: 'intel-chart',
      viewBox: `0 0 ${width} ${height}`,
      preserveAspectRatio: 'xMidYMid meet',
      role: 'img',
      'aria-label': `Reading by period: ${rows.length} periods`
    });
    for (let i = 0; i <= 2; i++) {
      const y = pad.top + (innerH / 2) * i;
      svg.appendChild(svgEl('line', { class: 'intel-gridline', x1: pad.left, x2: width - pad.right, y1: y, y2: y }));
      const label = svgEl('text', { class: 'intel-axis', x: pad.left - 6, y: y + 3, 'text-anchor': 'end' });
      label.textContent = formatMinutes(max - (max / 2) * i);
      svg.appendChild(label);
    }
    rows.forEach((row, index) => {
      const h = Math.max(1, ((Number(row.minutes) || 0) / max) * innerH);
      const x = pad.left + index * slot + (slot - barW) / 2;
      const rect = svgEl('rect', {
        class: 'intel-col',
        x,
        y: pad.top + innerH - h,
        width: barW,
        height: h,
        rx: Math.min(3, barW / 2),
        tabindex: 0,
        'aria-label': `${row.label}: ${formatMinutes(row.minutes)}`
      });
      attachTip(rect, row.label, [
        { label: 'Reading', value: formatMinutes(row.minutes) },
        { label: 'Documents', value: String(row.documents || 0) },
        { label: 'Pages', value: String(row.pages || 0) }
      ]);
      svg.appendChild(rect);
      if (rows.length <= 9 || index % Math.ceil(rows.length / 8) === 0) {
        const label = svgEl('text', {
          class: 'intel-axis',
          x: x + barW / 2,
          y: height - 7,
          'text-anchor': 'middle'
        });
        label.textContent = tickLabel(row.label);
        svg.appendChild(label);
      }
    });
    const wrap = el('div', 'intel-chart-wrap');
    wrap.appendChild(svg);
    void unit;
    return wrap;
  }

  /** Stacked columns for subject evolution. */
  function stackedChart({ buckets = [], series = [] } = {}) {
    if (!buckets.length || !series.length) return emptyState('Not enough dated reading activity to show how subjects changed.');
    const width = 720;
    const height = 200;
    const pad = { top: 12, right: 8, bottom: 26, left: 36 };
    const innerW = width - pad.left - pad.right;
    const innerH = height - pad.top - pad.bottom;
    const totals = buckets.map((_, index) => series.reduce((n, s) => n + (Number(s.values[index]) || 0), 0));
    const max = niceMax(Math.max(...totals, 1));
    const slot = innerW / buckets.length;
    const barW = Math.max(2, Math.min(30, slot * 0.66));
    const svg = svgEl('svg', {
      class: 'intel-chart',
      viewBox: `0 0 ${width} ${height}`,
      preserveAspectRatio: 'xMidYMid meet',
      role: 'img',
      'aria-label': 'Subject activity over time'
    });
    for (let i = 0; i <= 2; i++) {
      const y = pad.top + (innerH / 2) * i;
      svg.appendChild(svgEl('line', { class: 'intel-gridline', x1: pad.left, x2: width - pad.right, y1: y, y2: y }));
      const label = svgEl('text', { class: 'intel-axis', x: pad.left - 6, y: y + 3, 'text-anchor': 'end' });
      label.textContent = formatMinutes(max - (max / 2) * i);
      svg.appendChild(label);
    }
    buckets.forEach((bucket, index) => {
      let yCursor = pad.top + innerH;
      series.forEach((s, seriesIndex) => {
        const value = Number(s.values[index]) || 0;
        if (!value) return;
        const h = (value / max) * innerH;
        const x = pad.left + index * slot + (slot - barW) / 2;
        const rect = svgEl('rect', {
          class: `intel-seg intel-series--${seriesIndex % PALETTE}`,
          x,
          y: yCursor - h,
          width: barW,
          height: h,
          tabindex: 0,
          'aria-label': `${bucket.label}, ${s.label}: ${formatMinutes(value)}`
        });
        attachTip(rect, `${bucket.label} · ${s.label}`, [{ label: 'Reading', value: formatMinutes(value) }]);
        svg.appendChild(rect);
        yCursor -= h;
      });
      if (buckets.length <= 9 || index % Math.ceil(buckets.length / 9) === 0) {
        const text = svgEl('text', {
          class: 'intel-axis',
          x: pad.left + index * slot + slot / 2,
          y: height - 8,
          'text-anchor': 'middle'
        });
        text.textContent = tickLabel(bucket.label);
        svg.appendChild(text);
      }
    });
    const wrap = el('div', 'intel-chart-wrap');
    wrap.appendChild(svg);
    wrap.appendChild(legend(series.map((s, index) => ({ label: s.label, colorIndex: index }))));
    return wrap;
  }

  // ------------------------------- treemap --------------------------------

  function worstRatio(row, rowArea, side) {
    let worst = 0;
    for (const item of row) {
      const area = Math.max(item.area, 0.0001);
      worst = Math.max(worst, (side * side * area) / (rowArea * rowArea), (rowArea * rowArea) / (side * side * area));
    }
    return worst;
  }

  /** Squarified treemap: keeps cells close to square so labels stay readable. */
  function squarify(items, x, y, width, height) {
    const total = items.reduce((n, item) => n + item.value, 0) || 1;
    const scale = (width * height) / total;
    let remaining = items
      .map((item) => ({ ...item, area: Math.max(item.value, total * 0.004) * scale }))
      .sort((a, b) => b.area - a.area);
    const rects = [];
    let cx = x;
    let cy = y;
    let cw = width;
    let ch = height;
    let guard = 0;
    while (remaining.length && guard < 200) {
      guard += 1;
      const side = Math.min(cw, ch);
      const row = [];
      let rowArea = 0;
      let best = Infinity;
      while (remaining.length) {
        const item = remaining[0];
        const next = [...row, item];
        const nextArea = rowArea + item.area;
        const ratio = worstRatio(next, nextArea, side);
        if (!row.length || ratio <= best) {
          row.push(item);
          rowArea = nextArea;
          remaining.shift();
          best = ratio;
        } else break;
      }
      if (cw >= ch) {
        const stripW = Math.min(cw, rowArea / Math.max(ch, 0.001));
        let oy = cy;
        for (const item of row) {
          const h = item.area / Math.max(stripW, 0.001);
          rects.push({ ...item, x: cx, y: oy, w: stripW, h });
          oy += h;
        }
        cx += stripW;
        cw -= stripW;
      } else {
        const stripH = Math.min(ch, rowArea / Math.max(cw, 0.001));
        let ox = cx;
        for (const item of row) {
          const w = item.area / Math.max(stripH, 0.001);
          rects.push({ ...item, x: ox, y: cy, w, h: stripH });
          ox += w;
        }
        cy += stripH;
        ch -= stripH;
      }
    }
    return rects;
  }

  /**
   * Topic treemap. Area is weighted interest, not document count: the question
   * this answers is "what took my time", and a stack of unread files is not time.
   */
  function treemap(nodes, { onSelect = null, height = 260 } = {}) {
    const items = (nodes || []).filter((node) => node.value > 0);
    if (!items.length) return emptyState('No subject weight to visualise yet.');
    const width = 720;
    const rects = squarify(items, 0, 0, width, height);
    const svg = svgEl('svg', {
      class: 'intel-treemap',
      viewBox: `0 0 ${width} ${height}`,
      preserveAspectRatio: 'xMidYMid meet',
      role: 'group',
      'aria-label': 'Subject distribution by weighted interest'
    });
    rects.forEach((rect, index) => {
      const group = svgEl('g', {
        class: 'intel-cell',
        tabindex: 0,
        role: 'button',
        'aria-label': `${rect.label}: ${formatMinutes(rect.minutes || 0)}`
      });
      group.appendChild(svgEl('rect', {
        class: `intel-cell__box intel-series--${(rect.colorIndex || index) % PALETTE}`,
        x: rect.x + 1,
        y: rect.y + 1,
        width: Math.max(0, rect.w - 2),
        height: Math.max(0, rect.h - 2),
        rx: 4
      }));
      if (rect.w > 54 && rect.h > 26) {
        const label = svgEl('text', {
          class: 'intel-cell__label',
          x: rect.x + 8,
          y: rect.y + 17
        });
        label.textContent = rect.label;
        group.appendChild(label);
        if (rect.h > 42) {
          const value = svgEl('text', {
            class: 'intel-cell__value',
            x: rect.x + 8,
            y: rect.y + 33
          });
          value.textContent = rect.display || formatMinutes(rect.minutes || 0);
          group.appendChild(value);
        }
      }
      attachTip(group, rect.label, [
        { label: 'Reading', value: formatMinutes(rect.minutes || 0) },
        { label: 'Share', value: `${rect.share != null ? Math.round(rect.share * 100) : 0}%` },
        { label: 'Documents', value: String(rect.documentCount || 0) }
      ]);
      if (onSelect) {
        group.addEventListener('click', () => onSelect(rect));
        group.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onSelect(rect);
          }
        });
      }
      svg.appendChild(group);
    });
    const wrap = el('div', 'intel-chart-wrap');
    wrap.appendChild(svg);
    return wrap;
  }

  // ------------------------------- sunburst -------------------------------

  function arcPath(cx, cy, r0, r1, a0, a1) {
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const p = (r, a) => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
    const [x0, y0] = p(r1, a0);
    const [x1, y1] = p(r1, a1);
    const [x2, y2] = p(r0, a1);
    const [x3, y3] = p(r0, a0);
    return `M${x0.toFixed(1)},${y0.toFixed(1)} A${r1},${r1} 0 ${large} 1 ${x1.toFixed(1)},${y1.toFixed(1)} L${x2.toFixed(1)},${y2.toFixed(1)} A${r0},${r0} 0 ${large} 0 ${x3.toFixed(1)},${y3.toFixed(1)} Z`;
  }

  function sunburst(disciplines, { onSelect = null, height = 280 } = {}) {
    const items = (disciplines || []).filter((d) => d.score > 0);
    if (!items.length) return emptyState('No subject weight to visualise yet.');
    const size = 720;
    const cx = size / 2;
    const cy = height / 2 + 4;
    const r0 = Math.min(height * 0.2, 58);
    const r1 = Math.min(height * 0.34, 100);
    const r2 = Math.min(height * 0.47, 138);
    const total = items.reduce((n, d) => n + d.score, 0) || 1;
    const svg = svgEl('svg', {
      class: 'intel-sunburst',
      viewBox: `0 0 ${size} ${height}`,
      preserveAspectRatio: 'xMidYMid meet',
      role: 'group',
      'aria-label': 'Subject and subtopic distribution'
    });
    let angle = -Math.PI / 2;
    items.forEach((discipline, index) => {
      const span = (discipline.score / total) * Math.PI * 2;
      const start = angle;
      const end = angle + span;
      angle = end;
      const group = svgEl('g', { class: 'intel-arc', tabindex: 0, role: 'button', 'aria-label': discipline.label });
      group.appendChild(svgEl('path', {
        class: `intel-arc__path intel-series--${index % PALETTE}`,
        d: arcPath(cx, cy, r0, r1, start, end)
      }));
      if (span > 0.22) {
        const mid = (start + end) / 2;
        const label = svgEl('text', {
          class: 'intel-arc__label',
          x: cx + Math.cos(mid) * ((r0 + r1) / 2),
          y: cy + Math.sin(mid) * ((r0 + r1) / 2) + 3,
          'text-anchor': 'middle'
        });
        label.textContent = discipline.label.length > 22 ? `${discipline.label.slice(0, 21)}…` : discipline.label;
        group.appendChild(label);
      }
      attachTip(group, discipline.label, [
        { label: 'Reading', value: formatMinutes(discipline.minutes) },
        { label: 'Share', value: `${Math.round(discipline.weightPercent)}%` },
        { label: 'Documents', value: String(discipline.documentCount) }
      ]);
      if (onSelect) {
        group.addEventListener('click', () => onSelect(discipline));
        group.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onSelect(discipline);
          }
        });
      }
      svg.appendChild(group);

      const children = (discipline.subtopics || []).slice(0, 8);
      const childTotal = children.reduce((n, child) => n + child.score, 0);
      if (childTotal > 0 && span > 0.08) {
        let childAngle = start;
        children.forEach((child, childIndex) => {
          const childSpan = (child.score / childTotal) * span;
          const childStart = childAngle;
          const childEnd = childAngle + childSpan;
          childAngle = childEnd;
          const childGroup = svgEl('g', { class: 'intel-arc intel-arc--child', tabindex: 0, role: 'button', 'aria-label': child.label });
          childGroup.appendChild(svgEl('path', {
            class: `intel-arc__path intel-series--${index % PALETTE} intel-arc__path--shade-${childIndex % 3}`,
            d: arcPath(cx, cy, r1 + 2, r2, childStart, childEnd)
          }));
          attachTip(childGroup, `${discipline.label} · ${child.label}`, [
            { label: 'Reading', value: formatMinutes(child.minutes) },
            { label: 'Documents', value: String(child.documentCount) }
          ]);
          if (onSelect) childGroup.addEventListener('click', () => onSelect({ ...child, parentLabel: discipline.label }));
          svg.appendChild(childGroup);
        });
      }
    });
    const wrap = el('div', 'intel-chart-wrap');
    wrap.appendChild(svg);
    return wrap;
  }

  // ------------------------------- sparkline ------------------------------

  function sparkline(values, { width = 108, height = 28, compare = null } = {}) {
    const list = (values || []).map((v) => Number(v) || 0);
    if (!list.length) return document.createComment('no sparkline');
    const max = Math.max(...list, ...(compare || [0]), 1);
    const xAt = (i) => (i / Math.max(1, list.length - 1)) * width;
    const yAt = (v) => height - 2 - (v / max) * (height - 4);
    const svg = svgEl('svg', {
      class: 'intel-spark',
      viewBox: `0 0 ${width} ${height}`,
      preserveAspectRatio: 'none',
      'aria-hidden': 'true'
    });
    if (compare && compare.length === list.length) {
      svg.appendChild(svgEl('path', {
        class: 'intel-spark__ghost',
        d: compare.map((v, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(' ')
      }));
    }
    svg.appendChild(svgEl('path', {
      class: 'intel-spark__line',
      d: list.map((v, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(' ')
    }));
    return svg;
  }

  // -------------------------------- donut ---------------------------------

  function donut(value, { size = 92, label = '', sublabel = '' } = {}) {
    const pct = Math.max(0, Math.min(100, Number(value) || 0));
    const r = size / 2 - 7;
    const c = 2 * Math.PI * r;
    const svg = svgEl('svg', {
      class: 'intel-donut',
      viewBox: `0 0 ${size} ${size}`,
      role: 'img',
      'aria-label': `${label}: ${pct}%`
    });
    svg.appendChild(svgEl('circle', {
      class: 'intel-donut__track',
      cx: size / 2,
      cy: size / 2,
      r,
      fill: 'none',
      'stroke-width': 8
    }));
    svg.appendChild(svgEl('circle', {
      class: 'intel-donut__value',
      cx: size / 2,
      cy: size / 2,
      r,
      fill: 'none',
      'stroke-width': 8,
      'stroke-dasharray': `${(c * pct) / 100} ${c}`,
      'stroke-linecap': 'round',
      transform: `rotate(-90 ${size / 2} ${size / 2})`
    }));
    const number = svgEl('text', {
      class: 'intel-donut__number',
      x: size / 2,
      y: size / 2 + 2,
      'text-anchor': 'middle'
    });
    number.textContent = `${Math.round(pct)}%`;
    svg.appendChild(number);
    if (sublabel) {
      const sub = svgEl('text', { class: 'intel-donut__label', x: size / 2, y: size / 2 + 16, 'text-anchor': 'middle' });
      sub.textContent = sublabel;
      svg.appendChild(sub);
    }
    return svg;
  }

  // ------------------------------- heatmap --------------------------------

  /**
   * GitHub-style contribution grid. Columns are weeks, rows are weekdays.
   * Level thresholds come from the data's own quartiles, so the scale reflects
   * this reader's habit rather than an arbitrary minutes cutoff.
   */
  function heatmap(cal, { onSelectDay = null } = {}) {
    const days = cal && Array.isArray(cal.days) ? cal.days : [];
    if (!days.length) return emptyState('No activity yet.');
    const byDay = new Map(days.map((day) => [day.day, day]));
    const first = new Date(days[0].day + 'T12:00:00');
    const cell = 11;
    const gap = 3;
    const left = 26;
    const top = 16;
    const startOffset = (first.getDay() + 6) % 7;
    const weekCount = Math.ceil((days.length + startOffset) / 7);
    const width = left + weekCount * (cell + gap);
    const height = top + 7 * (cell + gap) + 8;
    const svg = svgEl('svg', {
      class: 'intel-heatmap',
      viewBox: `0 0 ${width} ${height}`,
      role: 'group',
      'aria-label': 'Reading activity for the last 12 months'
    });

    ['Mon', 'Wed', 'Fri'].forEach((name, index) => {
      const text = svgEl('text', { class: 'intel-axis', x: 0, y: top + (index * 2 + 1) * (cell + gap) + 9 });
      text.textContent = name;
      svg.appendChild(text);
    });

    let lastMonth = null;
    days.forEach((day, index) => {
      const date = new Date(day.day + 'T12:00:00');
      const slot = index + startOffset;
      const column = Math.floor(slot / 7);
      const row = slot % 7;
      const x = left + column * (cell + gap);
      const y = top + row * (cell + gap);
      const rect = svgEl('rect', {
        class: `intel-heat intel-heat--${day.level || 0}`,
        x,
        y,
        width: cell,
        height: cell,
        rx: 2,
        tabindex: 0,
        role: 'button',
        'aria-label': `${day.day}: ${formatMinutes(day.minutes)}`
      });
      attachTip(rect, new Date(day.day + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }), [
        { label: 'Reading', value: formatMinutes(day.minutes) },
        { label: 'Pages', value: String(day.pages || 0) },
        { label: 'Sessions', value: String(day.sessions || 0) }
      ]);
      if (onSelectDay) {
        rect.addEventListener('click', () => onSelectDay(day));
        rect.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onSelectDay(day);
          }
        });
      }
      svg.appendChild(rect);

      const month = day.day.slice(0, 7);
      if (month !== lastMonth) {
        const label = svgEl('text', {
          class: 'intel-axis',
          x,
          y: 10
        });
        label.textContent = date.toLocaleDateString(undefined, { month: 'short' });
        svg.appendChild(label);
        lastMonth = month;
      }
    });

    // Scale legend: fewer / more, with the four level swatches.
    const legendWrap = el('div', 'intel-heat-legend');
    legendWrap.appendChild(el('span', 'intel-heat-legend__label', 'Less'));
    for (let level = 0; level <= 4; level++) {
      const swatch = el('span', `intel-heat-swatch intel-heat--${level}`);
      legendWrap.appendChild(swatch);
    }
    legendWrap.appendChild(el('span', 'intel-heat-legend__label', 'More'));
    const thresholds = cal.thresholds && cal.thresholds.length
      ? ` ≤${Math.round(cal.thresholds[0])}m · ≤${Math.round(cal.thresholds[1])}m · ≤${Math.round(cal.thresholds[2])}m · >${Math.round(cal.thresholds[2])}m`
      : '';
    if (thresholds) legendWrap.title = `Level thresholds:${thresholds}`;

    const wrap = el('div', 'intel-chart-wrap intel-chart-wrap--heat');
    const scroller = el('div', 'intel-heat-scroll');
    scroller.appendChild(svg);
    wrap.appendChild(scroller);
    wrap.appendChild(legendWrap);
    void byDay;
    return wrap;
  }

  window.IntelCharts = {
    PALETTE,
    formatMinutes,
    emptyState,
    legend,
    attachTip,
    activityChart,
    barList,
    columnChart,
    stackedChart,
    treemap,
    sunburst,
    sparkline,
    donut,
    heatmap,
    svgEl,
    el
  };
})();
