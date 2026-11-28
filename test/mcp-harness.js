/**
 * test/mcp-harness.js
 *
 * A real Flipbook service graph on a throwaway library, wired to a real MCP
 * server over an in-memory transport. Nothing is mocked inside Flipbook: the
 * tools call the same store, learn, journal, text and annotation code the window
 * uses, against a temporary SQLite database, so a passing test means the tool
 * surface works rather than that a stub returned the expected shape.
 */

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');

const { createStore } = require('../main/store');
const { createLearnService } = require('../main/learn/service');
const { createJournalService } = require('../main/journal/service');
const { createTextEngine } = require('../main/text/engine');
const { importPdf } = require('../main/books');
const { loadAnnotations, saveAnnotations, loadLayerState, saveLayerState } = require('../main/annotations');
const { createMcpService } = require('../main/mcp');

const PAGE_TEXTS = [
  'Chapter One. The Cartographer of Small Rooms.',
  'The map was drawn from memory, which is the only map worth having.',
  'Every shelf in the archive answered to a name nobody had written down.',
  'Chapter Two. A Library Borrowed Twice.',
  'She read the same paragraph for an hour and called it research.'
];

/** Build a multi-page PDF with a real text layer, so extraction is native. */
async function makePdf(file, texts = PAGE_TEXTS) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const text of texts) {
    const page = doc.addPage([595, 842]);
    page.drawText(text, { x: 60, y: 760, size: 14, font, color: rgb(0.1, 0.1, 0.1) });
    page.drawText('flipbook mcp fixture', { x: 60, y: 720, size: 9, font, color: rgb(0.4, 0.4, 0.4) });
  }
  doc.setTitle('The Cartographer of Small Rooms');
  doc.setAuthor('Leon Vasari');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, await doc.save());
  return file;
}

function tmpdir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function createHarness(options = {}) {
  const root = tmpdir('flipbook-mcp-');
  const userData = path.join(root, 'userData');
  const booksDir = path.join(userData, 'books');
  const sourceDir = path.join(root, 'incoming');
  const exportDir = path.join(root, 'exports');
  for (const dir of [userData, booksDir, sourceDir, exportDir]) fs.mkdirSync(dir, { recursive: true });

  const store = createStore(path.join(userData, 'flipbook.db'));
  const learn = createLearnService({ db: store.getDb(), userData, appVersion: 'test' });
  const journal = createJournalService({ userData, log: () => {} });
  const text = createTextEngine({
    userDataPath: userData,
    renderPageToPng: async () => {
      throw new Error('OCR is not available in the test harness');
    },
    logger: () => {},
    broadcast: () => {},
    languages: ['en']
  });

  const services = {
    store,
    learn,
    journal,
    text,
    booksDir,
    userData,
    databasePath: path.join(userData, 'flipbook.db'),
    annotations: { loadAnnotations, saveAnnotations, loadLayerState, saveLayerState },
    openTextDocument: (bookId) => {
      const row = store.getBook(bookId);
      if (!row) throw new Error(`No book with id ${bookId}.`);
      const file = row.path || row.file_path || null;
      if (!file) throw new Error('This book has no local file.');
      return text.openBook({ bookId, filePath: path.isAbsolute(file) ? file : path.join(booksDir, file), pageCount: row.page_count, title: row.title });
    },
    trashItem: async (target) => {
      fs.rmSync(target, { recursive: true, force: true });
    },
    onLibraryChanged: () => {},
    version: 'test',
    versions: { electron: 'test', chrome: 'test', node: process.version },
    packaged: false
  };

  // A test must never write the operator's ~/.flipbook/mcp.json.
  process.env.FLIPBOOK_MCP_HOME = process.env.FLIPBOOK_MCP_HOME || root;

  const mcp = createMcpService({
    services,
    userData,
    log: options.log || (() => {}),
    quiet: options.quiet !== false,
    overrides: {
      enabled: true,
      transport: { http: { enabled: options.http === true, port: options.httpPort === undefined ? 0 : options.httpPort } },
      permissions: { mode: options.mode || 'full', grants: options.grants || {} },
      roots: { importRoots: [sourceDir], exportRoots: [exportDir] }
    }
  });
  await mcp.start();

  const { server } = mcp.buildServer();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: options.clientName || 'test-agent', version: '1.0.0' }, { capabilities: {} });
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  const pdfFile = options.withPdf === false ? null : await makePdf(path.join(sourceDir, 'cartographer.pdf'), options.pageTexts || PAGE_TEXTS);
  const secondPdf = options.withSecondPdf ? await makePdf(path.join(sourceDir, 'second.pdf'), ['A second book, for ordering tests.']) : null;

  async function call(name, args = {}) {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content || []).filter((part) => part.type === 'text').map((part) => part.text).join('\n');
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch (_) {
      parsed = { ok: false, raw: text };
    }
    return { ...parsed, isError: Boolean(result.isError), raw: text, content: result.content };
  }

  async function expectOk(name, args) {
    const result = await call(name, args);
    if (!result.ok) {
      throw new Error(`${name} failed: ${result.error ? `${result.error.code}: ${result.error.message}` : result.raw}`);
    }
    return result.data;
  }

  async function expectError(name, args, code) {
    const result = await call(name, args);
    if (result.ok) throw new Error(`${name} unexpectedly succeeded`);
    if (code && result.error.code !== code) {
      throw new Error(`${name} failed with ${result.error.code} (${result.error.message}), expected ${code}`);
    }
    return result.error;
  }

  async function listTools() {
    const out = [];
    let cursor;
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined);
      out.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor);
    return out;
  }

  async function listResources() {
    const page = await client.listResources();
    return page.resources;
  }

  async function readResource(uri) {
    const result = await client.readResource({ uri });
    const first = (result.contents || [])[0];
    return { ...JSON.parse(first.text), isError: Boolean(result.isError) };
  }

  function importFixture(file = 'cartographer.pdf') {
    return importPdf(store, path.join(sourceDir, file), booksDir);
  }

  async function cleanup() {
    try {
      await client.close();
    } catch (_) {}
    try {
      await server.close();
    } catch (_) {}
    try {
      await mcp.stop();
    } catch (_) {}
    try {
      store.getDb().close();
    } catch (_) {}
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch (_) {}
  }

  return {
    root,
    userData,
    booksDir,
    sourceDir,
    exportDir,
    store,
    learn,
    journal,
    text,
    services,
    mcp,
    client,
    server,
    pdfFile,
    secondPdf,
    call,
    expectOk,
    expectError,
    listTools,
    listResources,
    readResource,
    importFixture,
    cleanup
  };
}

module.exports = { createHarness, makePdf, tmpdir, PAGE_TEXTS };
