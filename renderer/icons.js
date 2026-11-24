/* ============================================================================
   Icons — inline SVG, one visual language.
   Drawn on a 16x16 grid with a 1.5px stroke to match SF Symbols' regular weight
   at our 13px text size. Never an emoji: emoji render in the wrong colour, at
   the wrong weight, and by the wrong font on every machine.
   ========================================================================== */
(() => {
  const P = {
    house: '<path d="M2.5 6.6 8 2.2l5.5 4.4V13a.9.9 0 0 1-.9.9H3.4a.9.9 0 0 1-.9-.9V6.6Z"/><path d="M6.4 13.9V9.3h3.2v4.6"/>',
    books: '<path d="M2.6 3.2h3.1v10.6H2.6z"/><path d="M5.7 3.2h3.1v10.6H5.7z"/><path d="m9.9 3.6 2.9-.8 2 9.9-2.9.8z"/>',
    book: '<path d="M8 4.3S6.5 3.2 3.1 3.2v8.1c3.4 0 4.9 1.1 4.9 1.1s1.5-1.1 4.9-1.1V3.2C9.5 3.2 8 4.3 8 4.3Z"/><path d="M8 4.3v8.1"/>',
    compass: '<circle cx="8" cy="8" r="5.6"/><path d="m10.3 5.7-1.4 3.4-3.4 1.4 1.4-3.4 3.4-1.4Z"/>',
    bookmark: '<path d="M4.2 2.6h7.6v11.1L8 10.4l-3.8 3.3V2.6Z"/>',
    heart: '<path d="M8 13.4S2.6 10.2 2.6 6.6a2.9 2.9 0 0 1 5.4-1.4 2.9 2.9 0 0 1 5.4 1.4c0 3.6-5.4 6.8-5.4 6.8Z"/>',
    cloud: '<path d="M4.6 12.2a2.7 2.7 0 0 1-.3-5.4 3.6 3.6 0 0 1 6.9-1.1 2.6 2.6 0 0 1 .5 5.1"/><path d="M8 7.4v5.2M6.2 10.8 8 12.6l1.8-1.8"/>',
    plus: '<path d="M8 3.4v9.2M3.4 8h9.2"/>',
    gear: '<circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v1.6M8 12.6v1.6M14.2 8h-1.6M3.4 8H1.8M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1M12.4 12.4l-1.1-1.1M4.7 4.7 3.6 3.6"/>',
    sidebar: '<rect x="2" y="3" width="12" height="10" rx="1.6"/><path d="M6.2 3v10"/>',
    split: '<rect x="2.2" y="3.2" width="5" height="9.6" rx="1"/><rect x="8.8" y="3.2" width="5" height="9.6" rx="1"/>',
    search: '<circle cx="7.1" cy="7.1" r="4.3"/><path d="m10.4 10.4 3 3"/>',
    xmark: '<path d="m4.2 4.2 7.6 7.6M11.8 4.2l-7.6 7.6"/>',
    grid: '<rect x="2.2" y="2.6" width="4.8" height="4.8" rx="1"/><rect x="9" y="2.6" width="4.8" height="4.8" rx="1"/><rect x="2.2" y="8.6" width="4.8" height="4.8" rx="1"/><rect x="9" y="8.6" width="4.8" height="4.8" rx="1"/>',
    'grid-compact': '<rect x="2.2" y="2.8" width="3" height="3" rx=".7"/><rect x="6.5" y="2.8" width="3" height="3" rx=".7"/><rect x="10.8" y="2.8" width="3" height="3" rx=".7"/><rect x="2.2" y="7.4" width="3" height="3" rx=".7"/><rect x="6.5" y="7.4" width="3" height="3" rx=".7"/><rect x="10.8" y="7.4" width="3" height="3" rx=".7"/><rect x="2.2" y="12" width="3" height="2" rx=".7"/><rect x="6.5" y="12" width="3" height="2" rx=".7"/><rect x="10.8" y="12" width="3" height="2" rx=".7"/>',
    list: '<path d="M5.4 4.2h8.4M5.4 8h8.4M5.4 11.8h8.4"/><circle cx="2.9" cy="4.2" r=".85" fill="currentColor" stroke="none"/><circle cx="2.9" cy="8" r=".85" fill="currentColor" stroke="none"/><circle cx="2.9" cy="11.8" r=".85" fill="currentColor" stroke="none"/>',
    'list-detail': '<path d="M6.2 3.6h7.6M6.2 6.6h7.6M6.2 11h4.6"/><rect x="2.2" y="2.4" width="2.6" height="3.4" rx=".7"/><path d="M2.6 9.6h6.8M2.6 12.2h6.8"/>',
    shelf: '<path d="M2.9 3.4h2.3v9.2H2.9z"/><path d="M5.9 2.6h2.3v10H5.9z"/><path d="m9.1 3.1 2.2-.5.9 9.9-2.2.5z"/>',
    sort: '<path d="M4.6 2.8v10.4M2.2 10.8l2.4 2.4 2.4-2.4"/><path d="M11.4 13.2V2.8M9 5.2l2.4-2.4 2.4 2.4"/>',
    'chevron-left': '<path d="M9.9 3.4 5.3 8l4.6 4.6"/>',
    'chevron-right': '<path d="M6.1 3.4 10.7 8 6.1 12.6"/>',
    'chevron-up': '<path d="M3.4 10.1 8 5.5l4.6 4.6"/>',
    'chevron-down': '<path d="M3.4 5.9 8 10.5l4.6-4.6"/>',
    note: '<path d="M2.8 2.8h10.4v7.6L9.6 13.2H2.8z"/><path d="M13.2 10.4H9.6v3.6"/>',
    sticky: '<path d="M2.8 2.8h10.4v7.6l-3.6 3.6H2.8z"/><path d="M13.2 10.4H9.6v3.4"/><path d="M5 5.6h6M5 8h3.8"/>',
    pen: '<path d="m2.6 13.4.8-3 7.3-7.3a1.3 1.3 0 0 1 1.9 1.9L5.3 12.3l-2.7 1.1Z"/>',
    highlight: '<path d="M3.2 10.6 9.4 4.4l2.2 2.2-6.2 6.2H3.2v-2.2Z"/><path d="M2.6 13.8h10.8"/>',
    underline: '<path d="M4.4 2.8v4.6a3.6 3.6 0 0 0 7.2 0V2.8"/><path d="M3 13.4h10"/>',
    pin: '<path d="M8 2.4a3.4 3.4 0 0 0-3.4 3.4c0 2.6 3.4 7.2 3.4 7.2s3.4-4.6 3.4-7.2A3.4 3.4 0 0 0 8 2.4Z"/><circle cx="8" cy="5.8" r="1.2"/>',
    speaker: '<path d="M3.4 6.2h2.2L9 3.4v9.2L5.6 9.8H3.4z"/><path d="M11.4 5.8a3 3 0 0 1 0 4.4"/>',
    'speaker-off': '<path d="M3.4 6.2h2.2L9 3.4v9.2L5.6 9.8H3.4z"/><path d="m11.2 6.3 2.8 2.7M14 6.3l-2.8 2.7"/>',
    textformat: '<path d="M2.8 12.6 6.5 3.4h1L11.2 12.6"/><path d="M4.4 9.6h5.2"/>',
    expand: '<path d="M6 2.6H2.6V6M10 2.6h3.4V6M6 13.4H2.6V10M10 13.4h3.4V10"/>',
    trash: '<path d="M2.8 4.6h10.4"/><path d="M6.2 4.6V2.8h3.6v1.8"/><path d="M4.4 4.6 5 13.2h6l.6-8.6"/>',
    pencil: '<path d="m3 13 .6-2.6 6.6-6.6a1.15 1.15 0 0 1 1.6 1.6L5.2 12 3 13Z"/>',
    folder: '<path d="M2.2 4.2a1 1 0 0 1 1-1h3l1.4 1.8h5.2a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1V4.2Z"/>',
    archive: '<rect x="2.2" y="3.4" width="11.6" height="2.6" rx=".7"/><path d="M3.4 6v6.4a1 1 0 0 0 1 1h7.2a1 1 0 0 0 1-1V6"/><path d="M6.3 9.1h3.4"/>',
    check: '<path d="m3.4 8.4 3 3 6.2-6.6"/>',
    shelf: '<path d="M2.9 3.4h2.3v9.2H2.9z"/><path d="M5.9 2.6h2.3v10H5.9z"/><path d="m9.1 3.1 2.2-.5.9 9.9-2.2.5z"/>',
    ellipsis: '<circle cx="3.4" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="12.6" cy="8" r="1" fill="currentColor" stroke="none"/>',
    info: '<circle cx="8" cy="8" r="5.6"/><path d="M8 7.2v3.6M8 5.3v.1"/>',
    clock: '<circle cx="8" cy="8" r="5.6"/><path d="M8 4.8V8l2.3 1.4"/>',
    doc: '<path d="M3.4 2.6h9.2v10.8H3.4z"/><path d="M5.8 6h4.4M5.8 8.4h4.4M5.8 10.8h2.6"/>',
    moon: '<path d="M13.2 9.6A5.6 5.6 0 0 1 6.4 2.8a5.6 5.6 0 1 0 6.8 6.8Z"/>',
    sun: '<circle cx="8" cy="8" r="3"/><path d="M8 1.4v1.7M8 12.9v1.7M14.6 8h-1.7M3.1 8H1.4M12.7 3.3l-1.2 1.2M4.5 11.5l-1.2 1.2M12.7 12.7l-1.2-1.2M4.5 4.5 3.3 3.3"/>',
    arrowLeft: '<path d="M13.4 8H2.6M6.6 4l-4 4 4 4"/>',
    sparkles: '<path d="m8 1.8 1.4 3.8 3.8 1.4-3.8 1.4L8 12.2 6.6 8.4 2.8 7l3.8-1.4L8 1.8ZM12.8 10.8l.7 1.7 1.7.7-1.7.7-.7 1.7-.7-1.7-1.7-.7 1.7-.7.7-1.7Z"/>',
    tag: '<path d="M2.5 8.5V3.5h5l6 6-5 5-6-6Z"/><circle cx="5.5" cy="5.5" r="1" fill="currentColor"/>',
    tree: '<path d="M3 3h3.5v3.5H3zM9.5 9.5H13v3.5H9.5zM3 9.5h3.5V13H3z"/><path d="M4.75 6.5v4.5M6.5 11.25h3"/>',
    route: '<circle cx="3" cy="12.2" r="1.2"/><circle cx="13" cy="3.8" r="1.2"/><path d="M4.2 11.7c3.2 0 2.4-7.4 7.6-7.4"/>',
    alert: '<path d="M8 2.8 14 13H2L8 2.8Z"/><path d="M8 6.4v3.2M8 11.4v.1"/>',
    download: '<path d="M8 2.4v7.4"/><path d="m5 7 3 3 3-3"/><path d="M2.8 12.4h10.4"/>',
    copy: '<rect x="5.4" y="5.4" width="7.8" height="7.8" rx="1.2"/><path d="M10.6 5.4V3.6a1.2 1.2 0 0 0-1.2-1.2H3.8a1.2 1.2 0 0 0-1.2 1.2v5.6a1.2 1.2 0 0 0 1.2 1.2H5.4"/>',
    link: '<path d="M6.6 9.4a2.8 2.8 0 0 0 4 0l1.8-1.8a2.8 2.8 0 0 0-4-4L7.4 4.6"/><path d="M9.4 6.6a2.8 2.8 0 0 0-4 0L3.6 8.4a2.8 2.8 0 0 0 4 4l1-1"/>',
    refresh: '<path d="M13.2 8a5.2 5.2 0 1 1-1.6-3.7"/><path d="M13.4 2.6v3.2h-3.2"/>',
    history: '<path d="M2.8 8a5.2 5.2 0 1 0 1.6-3.7"/><path d="M2.6 2.6v3.2h3.2"/><path d="M8 5.4V8l2 1.2"/>',
    flask: '<path d="M6.2 2.4h3.6"/><path d="M6.9 2.4v3.4L3.4 12a1.2 1.2 0 0 0 1 1.8h7.2a1.2 1.2 0 0 0 1-1.8L9.1 5.8V2.4"/><path d="M4.9 9.6h6.2"/>',
    compass: '<circle cx="8" cy="8" r="5.6"/><path d="m10.2 5.8-1.5 3-2.9 1.4 1.4-3z"/>',
    keyboard: '<rect x="2.2" y="4.2" width="11.6" height="7.6" rx="1.4"/><path d="M4.6 6.6h.1M7 6.6h.1M9.4 6.6h.1M11.4 6.6h.1M4.6 8.6h.1M7 8.6h.1M9.4 8.6h.1M11.4 8.6h.1M5.6 10.4h4.8"/>',
    hand: '<path d="M5.4 8.4V4.6a1 1 0 0 1 2 0v3.2-4a1 1 0 0 1 2 0v4-2.8a1 1 0 0 1 2 0v4.6c0 2.2-1.4 3.8-3.8 3.8S5.4 12 4.6 10.6L3.6 8.8a1 1 0 0 1 1.6-1.2z"/>',
    bell: '<path d="M4.2 11.2V7.4a3.8 3.8 0 0 1 7.6 0v3.8l1 1.2H3.2z"/><path d="M6.6 13.4a1.5 1.5 0 0 0 2.8 0"/>',
    shield: '<path d="M8 2.2 12.6 4v3.6c0 3-1.9 5-4.6 6.2C5.3 12.6 3.4 10.6 3.4 7.6V4z"/><path d="m6 8 1.4 1.4L10.2 6.6"/>',
    gauge: '<path d="M2.6 11.4a5.6 5.6 0 1 1 10.8 0"/><path d="m8 8 2.6-2.2"/><circle cx="8" cy="8" r="1" fill="currentColor" stroke="none"/>',
    accessibility: '<circle cx="8" cy="3.4" r="1.5"/><path d="M3.4 6.2h9.2M8 6.2v3.2M8 9.4 5.8 13.4M8 9.4l2.2 4"/>',
    person: '<circle cx="8" cy="5.4" r="2.6"/><path d="M3.2 13.4c.5-2.6 2.3-3.8 4.8-3.8s4.3 1.2 4.8 3.8"/>',
    command: '<path d="M5.6 5.6H4.4a2 2 0 1 1 2-2v8.8a2 2 0 1 1-2-2h7.2a2 2 0 1 1-2 2V3.6a2 2 0 1 1 2 2z"/>',
    sliders: '<path d="M2.6 5h10.8M2.6 11h10.8"/><circle cx="6" cy="5" r="1.5" fill="var(--bg-elevated)"/><circle cx="10.4" cy="11" r="1.5" fill="var(--bg-elevated)"/>',
    display: '<rect x="2.2" y="3.2" width="11.6" height="8" rx="1.2"/><path d="M6 13.4h4M8 11.2v2.2"/>',
    wave: '<path d="M2.4 8h1.2M5 5.2v5.6M7.4 3.4v9.2M9.8 5.8v4.4M12.4 7.2v1.6M14 8h-.4"/>',
    lock: '<rect x="3.6" y="7" width="8.8" height="6.2" rx="1.4"/><path d="M5.6 7V5.4a2.4 2.4 0 0 1 4.8 0V7"/>',
    bookopen: '<path d="M8 4.2C6.6 3.2 4.8 3 2.8 3.2v9.2c2-.2 3.8 0 5.2 1 1.4-1 3.2-1.2 5.2-1V3.2C11.2 3 9.4 3.2 8 4.2Z"/><path d="M8 4.2v9.2"/>',
    // Learn: the section glyph and the course/cover vocabulary.
    graduation: '<path d="M1.8 6.2 8 3.2l6.2 3L8 9.2 1.8 6.2Z"/><path d="M4.4 7.6v3c0 .8 1.6 1.6 3.6 1.6s3.6-.8 3.6-1.6v-3"/><path d="M13.2 7v4"/>',
    atom: '<circle cx="8" cy="8" r="1.4"/><ellipse cx="8" cy="8" rx="6.2" ry="2.6"/><ellipse cx="8" cy="8" rx="6.2" ry="2.6" transform="rotate(60 8 8)"/><ellipse cx="8" cy="8" rx="6.2" ry="2.6" transform="rotate(120 8 8)"/>',
    orbit: '<circle cx="8" cy="8" r="2.2"/><path d="M2.2 10.6c1.4 1.6 4.6 2 7.4.8 2.8-1.2 4.6-3.6 4.2-5.4"/><path d="M13.8 5.4c-1.4-1.6-4.6-2-7.4-.8C3.6 5.8 1.8 8.2 2.2 10"/>',
    layers: '<path d="m8 2.2 6 3-6 3-6-3 6-3Z"/><path d="m2 8 6 3 6-3"/><path d="m2 11.2 6 3 6-3"/>',
    grip: '<circle cx="6" cy="4" r=".9" fill="currentColor" stroke="none"/><circle cx="10" cy="4" r=".9" fill="currentColor" stroke="none"/><circle cx="6" cy="8" r=".9" fill="currentColor" stroke="none"/><circle cx="10" cy="8" r=".9" fill="currentColor" stroke="none"/><circle cx="6" cy="12" r=".9" fill="currentColor" stroke="none"/><circle cx="10" cy="12" r=".9" fill="currentColor" stroke="none"/>',
    image: '<rect x="2.2" y="3" width="11.6" height="10" rx="1.4"/><circle cx="5.8" cy="6.4" r="1.2"/><path d="m2.6 11.4 3.4-3 2.6 2.2 2.4-2 2.6 2.4"/>',
    upload: '<path d="M8 13.2V4.4"/><path d="m4.8 7.4 3.2-3 3.2 3"/><path d="M2.8 2.6h10.4"/>',
    chart: '<path d="M2.6 13.2V2.8"/><path d="M2.6 13.2h10.8"/><path d="M5.4 10.6V7.8M8.2 10.6V4.6M11 10.6V6.4"/>',
    cpu: '<rect x="4.4" y="4.4" width="7.2" height="7.2" rx="1.2"/><rect x="6.6" y="6.6" width="2.8" height="2.8" rx=".6"/><path d="M6.6 2.2v2.2M9.4 2.2v2.2M6.6 11.6v2.2M9.4 11.6v2.2M2.2 6.6h2.2M2.2 9.4h2.2M11.6 6.6h2.2M11.6 9.4h2.2"/>',
    brain: '<path d="M7.4 3.2A2.4 2.4 0 0 0 3 4.4a2.2 2.2 0 0 0-1 3.8 2.4 2.4 0 0 0 1.4 4.2A2.2 2.2 0 0 0 7.4 13V3.2Z"/><path d="M8.6 3.2A2.4 2.4 0 0 1 13 4.4a2.2 2.2 0 0 1 1 3.8 2.4 2.4 0 0 1-1.4 4.2A2.2 2.2 0 0 1 8.6 13V3.2Z"/><path d="M4.8 6.2h2.2M4.8 9h2.2M9 6.2h2.2M9 9h2.2"/>',
    math: '<path d="M12.4 3.2H3.6l4.2 4.8-4.2 4.8h8.8"/>',
    rocket: '<path d="M8 2.2c2.2 1 3.4 3 3.4 5.2 0 1.4-.6 2.6-1.4 3.4H6c-.8-.8-1.4-2-1.4-3.4 0-2.2 1.2-4.2 3.4-5.2Z"/><circle cx="8" cy="6.4" r="1.2"/><path d="M6 11.4 4.6 13.8M10 11.4l1.4 2.4M8 12v2"/>'
  };

  const NS = 'http://www.w3.org/2000/svg';

  /** Render a named icon as an inline <svg> element. */
  function icon(name, { size = 16, className = '' } = {}) {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.5');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.classList.add('icon');
    if (className) svg.classList.add(...className.split(' ').filter(Boolean));
    svg.innerHTML = P[name] || P.doc;
    return svg;
  }

  /** Replace every `[data-icon]` placeholder inside root with a real icon. */
  function hydrate(root = document) {
    root.querySelectorAll('[data-icon]').forEach((el) => {
      if (el.dataset.iconDone === '1') return;
      const size = Number(el.dataset.iconSize || 16);
      el.dataset.iconDone = '1';
      el.appendChild(icon(el.dataset.icon, { size }));
    });
  }

  window.Icons = { icon, hydrate, names: Object.keys(P) };
})();
