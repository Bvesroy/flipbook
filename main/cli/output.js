/**
 * main/cli/output.js
 *
 * Rendering for the CLI: a table when the answer is a list of the same thing, a
 * block of JSON when it is not, and the untouched envelope under `--json`.
 *
 * The human view is for a person at a terminal; `--json` is the contract, and
 * it is the exact envelope the REST and MCP surfaces return, so a script never
 * has to parse prose.
 */

'use strict';

const COLORS = (() => {
  const enabled = process.stdout.isTTY && !process.env.NO_COLOR && process.env.TERM !== 'dumb';
  const wrap = (code) => (text) => (enabled ? `\u001b[${code}m${text}\u001b[0m` : String(text));
  return {
    dim: wrap('2'),
    bold: wrap('1'),
    red: wrap('31'),
    green: wrap('32'),
    yellow: wrap('33'),
    blue: wrap('36'),
    magenta: wrap('35')
  };
})();

const STATE_COLORS = {
  succeeded: COLORS.green,
  running: COLORS.blue,
  queued: COLORS.yellow,
  failed: COLORS.red,
  cancelled: COLORS.dim
};

function terminalWidth() {
  return Math.min(process.stdout.columns || 100, 160);
}

/** Truncate by display width, keeping the tail marker so it reads as truncated. */
function clip(text, width) {
  const value = text == null ? '' : String(text).replace(/\s+/g, ' ').trim();
  if (value.length <= width) return value;
  return `${value.slice(0, Math.max(1, width - 1))}…`;
}

/**
 * @param {Array<{header: string, width: number, value: Function}>} columns
 */
function table(rows, columns) {
  if (!rows || !rows.length) return COLORS.dim('(nothing)') + '\n';
  const width = terminalWidth();
  const total = columns.reduce((sum, column) => sum + column.width + 2, 0);
  const scale = total > width ? (width - 2 * columns.length) / (total - 2 * columns.length) : 1;
  const widths = columns.map((column) => Math.max(4, Math.floor(column.width * scale)));
  const line = (cells) => cells.map((cell, index) => clip(cell, widths[index]).padEnd(widths[index])).join('  ');
  const out = [];
  out.push(COLORS.dim(line(columns.map((column) => column.header))));
  for (const row of rows) {
    out.push(line(columns.map((column) => (column.value(row) == null ? '' : String(column.value(row))))));
  }
  return `${out.join('\n')}\n`;
}

function prettyJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** The shapes worth special-casing; everything else is JSON. */
function renderData(data, { kind = null } = {}) {
  if (data == null) return COLORS.dim('(no data)') + '\n';
  if (typeof data === 'string') return `${data}\n`;

  if (Array.isArray(data) && data.length && data.every((entry) => entry && entry.name && entry.capability)) {
    return table(data, [
      { header: 'TOOL', width: 34, value: (row) => row.name },
      { header: 'CAPABILITY', width: 20, value: (row) => row.capability },
      { header: 'CONFIRM', width: 8, value: (row) => (row.destructive ? 'yes' : '') },
      { header: 'TITLE', width: 40, value: (row) => row.title }
    ]);
  }

  if (data.items && Array.isArray(data.items)) {
    const head = `${COLORS.dim(`${data.page ? data.page.total : data.items.length} hit(s)`)}${
      data.plan ? COLORS.dim(`  ·  ${data.plan.fts5 || '(filter only)'}`) : ''
    }\n`;
    const rows = data.items.map((item) => ({
      title: (item.title || item.name || '').slice(0, 60),
      meta: [item.kind || item.type, item.author, item.course, item.formattedDate].filter(Boolean).join(' · '),
      why: item.why && item.why.length ? item.why.join(', ') : '',
      snippet: item.snippet ? item.snippet.replace(/\s+/g, ' ').slice(0, 80) : ''
    }));
    return (
      head +
      table(rows, [
        { header: 'TITLE', width: 44, value: (row) => row.title },
        { header: 'WHAT', width: 26, value: (row) => row.meta },
        { header: 'MATCHED', width: 16, value: (row) => row.why },
        { header: 'SNIPPET', width: 40, value: (row) => row.snippet }
      ])
    );
  }

  if (data.books && Array.isArray(data.books)) {
    return (
      `${COLORS.dim(`${data.page ? data.page.total : data.books.length} book(s)`)}${
        data.page && data.page.hasMore ? COLORS.dim('  ·  more available with --offset') : ''
      }\n` +
      table(data.books, [
        { header: 'ID', width: 7, value: (row) => row.id },
        { header: 'TITLE', width: 52, value: (row) => row.title },
        { header: 'AUTHOR', width: 24, value: (row) => row.author },
        { header: 'PAGES', width: 6, value: (row) => row.pageCount },
        { header: 'FORMAT', width: 7, value: (row) => row.format }
      ])
    );
  }

  if (data.tasks && Array.isArray(data.tasks)) {
    return (
      `${COLORS.dim(`${data.tasks.length} task(s)`)}${
        data.counts ? COLORS.dim(`  ·  ${Object.entries(data.counts).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join('  ')}`) : ''
      }\n` +
      table(data.tasks, [
        { header: 'TASK', width: 26, value: (row) => row.taskId },
        { header: 'TYPE', width: 20, value: (row) => row.type },
        { header: 'STATUS', width: 10, value: (row) => (STATE_COLORS[row.status] || String)(row.status) },
        { header: 'PROGRESS', width: 9, value: (row) => `${row.progress == null ? 0 : row.progress}%` },
        { header: 'STEP', width: 30, value: (row) => row.step || row.error || '' }
      ])
    );
  }

  if (data.events && Array.isArray(data.events)) {
    return (
      `${COLORS.dim(`${data.events.length} event(s)  ·  last seq ${data.lastSeq}`)}\n` +
      table(data.events, [
        { header: 'SEQ', width: 6, value: (row) => row.seq },
        { header: 'TYPE', width: 26, value: (row) => row.type },
        { header: 'WHEN', width: 10, value: (row) => (row.ts ? String(row.ts).slice(11, 19) : '') },
        { header: 'SOURCE', width: 12, value: (row) => row.source },
        { header: 'PAYLOAD', width: 44, value: (row) => (row.payload ? JSON.stringify(row.payload) : '') }
      ])
    );
  }

  if (data.sessions && Array.isArray(data.sessions)) {
    return table(data.sessions, [
      { header: 'SESSION', width: 28, value: (row) => row.sessionId },
      { header: 'AGENT', width: 18, value: (row) => row.agentName },
      { header: 'PROFILE', width: 11, value: (row) => row.profile },
      { header: 'OPS', width: 6, value: (row) => row.counters && row.counters.operations },
      { header: 'STATE', width: 10, value: (row) => (row.revokedAt ? COLORS.red('revoked') : COLORS.green('active')) },
      { header: 'LABEL', width: 28, value: (row) => row.label }
    ]);
  }

  if (data.operations && Array.isArray(data.operations)) {
    return table(data.operations, [
      { header: 'OPERATION', width: 26, value: (row) => row.operationId },
      { header: 'TOOL', width: 22, value: (row) => row.tool },
      { header: 'STATUS', width: 10, value: (row) => (STATE_COLORS[row.status] || String)(row.status) },
      { header: 'MS', width: 7, value: (row) => row.durationMs },
      { header: 'UNDO', width: 6, value: (row) => (row.rolledBackAt ? 'done' : row.rollback ? 'yes' : '') }
    ]);
  }

  if (data.facets) {
    const facets = data.facets;
    const out = [];
    if (facets.folders && facets.folders.length) {
      out.push(COLORS.bold('folders'));
      out.push(table(facets.folders, [
        { header: 'ID', width: 7, value: (row) => row.id },
        { header: 'NAME', width: 40, value: (row) => row.name },
        { header: 'BOOKS', width: 7, value: (row) => row.count }
      ]));
    }
    for (const key of ['tags', 'courses', 'formats', 'shelves', 'years']) {
      const values = facets[key];
      if (!Array.isArray(values) || !values.length) continue;
      out.push(`${COLORS.bold(key)}  ${COLORS.dim(values.slice(0, 40).map((entry) => (typeof entry === 'object' ? `${entry.name || entry.id || entry.value || entry}${entry.count != null ? ` (${entry.count})` : ''}` : entry)).join('  ·  '))}`);
    }
    return `${out.join('\n')}\n`;
  }

  if (kind === 'tool' && data.name && data.inputSchema) {
    const properties = data.inputSchema.properties || {};
    const required = new Set(data.inputSchema.required || []);
    const rows = Object.entries(properties).map(([name, schema]) => ({
      name: `${name}${required.has(name) ? '*' : ''}`,
      type: schema.type || (schema.anyOf ? 'any' : schema.enum ? 'enum' : ''),
      description: schema.description || (schema.enum ? schema.enum.join('|') : '')
    }));
    return (
      `${COLORS.bold(data.name)}  ${COLORS.dim(data.title || '')}\n${data.description || ''}\n\n` +
      `${COLORS.dim(`capability ${data.capability}${data.destructive ? '  ·  needs confirmation' : ''}`)}\n` +
      table(rows, [
        { header: 'ARGUMENT', width: 26, value: (row) => row.name },
        { header: 'TYPE', width: 10, value: (row) => row.type },
        { header: 'WHAT IT IS', width: 70, value: (row) => row.description }
      ])
    );
  }

  return prettyJson(data);
}

module.exports = { renderData, table, prettyJson, COLORS, clip, terminalWidth };
