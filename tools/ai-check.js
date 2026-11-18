// Verify Flipbook AI in the real application: real window, real renderer, real
// pdf.js, a real HTTP provider and a throwaway library of benchmark fixtures.
//
// The unit tests prove each layer and the pipeline test proves the service. This
// walks the *reader's* workflow end to end and prints one line per requirement:
//
//   ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     --no-sandbox tools/ai-check.js [--visible]
//
// --visible leaves the window on screen. It never touches the reader's own
// library: the store and the PDFs live in a temporary user-data directory.

const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const VISIBLE = process.argv.includes('--visible');
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-ai-check-'));

// Seed before Electron is ready: the app registers its scheme at require time.
const seeded = spawnSync(process.execPath, [path.join(__dirname, 'seed-check-library.js'), userDataDir], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  encoding: 'utf8'
});
if (seeded.status !== 0) {
  process.stdout.write(`seeding failed: ${seeded.stderr || seeded.stdout}\n`);
  process.exit(1);
}

process.env.FLIPBOOK_USER_DATA = userDataDir;
process.env.FLIPBOOK_DISABLE_THUMBNAIL_WARMUP = '1';

const { app, BrowserWindow } = require('electron');

// ---------------------------------------------------------------- checks ----

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}\n`);
}

// ------------------------------------------------------- fake provider ------

const requests = [];

function excerptFrom(prompt) {
  const match = /\[S1\]\s*([^\n]{24,180})/.exec(prompt);
  const raw = match ? match[1].trim() : 'the document has an introduction';
  return raw.replace(/\s+/g, ' ').slice(0, 160).replace(/[”"]+$/, '');
}

const server = http.createServer((req, res) => {
  if (req.url.endsWith('/models')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'fixture-model' }] }));
    return;
  }
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    const payload = JSON.parse(body);
    requests.push(payload);
    const prompt = payload.messages.map((m) => m.content).join('\n');
    const lastUser = [...payload.messages].reverse().find((m) => m.role === 'user');
    const question = lastUser ? String(lastUser.content) : '';
    const quoted = excerptFrom(prompt);
    // "appendix" is the question this check uses to prove an unsupported answer
    // is withheld: the model answers, cites nothing, and must not be shown.
    const pieces = /appendix/i.test(question)
      ? ['The document does not discuss that at all.', ' It seems to be about something else entirely.']
      : [
          'The document opens by stating ',
          `“${quoted}” [S1]. `,
          'The following pages repeat the same passage, so the point is consistent across the text [S1].'
        ];
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    let i = 0;
    const tick = () => {
      if (i < pieces.length) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: pieces[i++] } }] })}\n\n`);
        setTimeout(tick, 12);
      } else {
        res.write('data: [DONE]\n\n');
        res.end();
      }
    };
    tick();
  });
});

const errors = [];
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (_ev, level, msg) => {
    if (level >= 2) errors.push(msg);
  });
  if (!VISIBLE) win.show = () => {};
});

process.chdir(ROOT);
require(path.join(ROOT, 'main.js'));

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}/v1`;

  await app.whenReady();
  let win = BrowserWindow.getAllWindows()[0] || null;
  for (let i = 0; i < 60 && !win; i++) {
    await wait(100);
    win = BrowserWindow.getAllWindows()[0] || null;
  }
  if (!win) throw new Error('the application window never appeared');
  if (win.webContents.isLoading()) {
    await new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
  }
  await wait(1200);

  const js = async (code) => {
    try {
      return await win.webContents.executeJavaScript(`(async () => { ${code} })()`);
    } catch (err) {
      err.message += `\n--- renderer console ---\n${errors.join('\n')}`;
      throw err;
    }
  };

  const seededIds = JSON.parse(fs.readFileSync(path.join(userDataDir, 'seeded.json'), 'utf8'));
  const bookId = seededIds.standard;
  const bookPath = path.join(userDataDir, 'library', 'standard.pdf');
  const hashBefore = crypto.createHash('sha256').update(fs.readFileSync(bookPath)).digest('hex');

  // ---- 1. provider configuration, no restart ----
  const providerState = await js(`
    const api = window.flipbook.aiAssist;
    const res = await api.updateSettings({
      activeProviderId: 'custom',
      providers: { custom: { kind: 'openai', label: 'Local test endpoint', baseUrl: ${JSON.stringify(baseUrl)},
        model: 'fixture-model', enabled: true, needsKey: false, transport: 'http' } }
    });
    const list = await api.providers();
    return { ok: res.ok, providers: list.data.map((p) => ({ id: p.id, active: p.active, local: p.local, configured: p.configured })) };
  `);
  check('provider is selectable and takes effect without a restart', providerState.ok && providerState.providers.some((p) => p.active && p.id === 'custom'));

  // ---- 2. open the document and the panel ----
  const opened = await js(`
    await window.FB.applyTheme('light');
    await window.Reader.openBook(${JSON.stringify(bookId)});
    for (let i = 0; i < 60; i++) {
      if (window.Reader.pageElement(window.Reader.page())) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    await window.AIAssistant.open();
    return { page: window.Reader.page(), total: window.Reader.total, panel: !document.getElementById('aiPanel').hidden };
  `);
  check('the reader opens and the assistant panel attaches to the document', opened.panel && opened.total > 1, `pages=${opened.total}`);

  // ---- 3. background indexing reports progress ----
  const indexing = await js(`
    const seen = [];
    const off = window.flipbook.aiAssist.onIndex((event) => seen.push(event));
    for (let i = 0; i < 200; i++) {
      const status = await window.flipbook.aiAssist.doc(${JSON.stringify(bookId)});
      if (status.ok && status.data.indexed) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    off();
    const status = await window.flipbook.aiAssist.doc(${JSON.stringify(bookId)});
    return { seen: seen.map((e) => e.phase), status: status.data };
  `);
  check('indexing runs in the background with progress events',
    indexing.status.indexed && indexing.seen.some((p) => p === 'extract'),
    `pages=${indexing.status.pageCount} chunks=${indexing.status.chunkCount} modes=${[...new Set(indexing.seen)].join(',')}`);

  await wait(400);

  // ---- 4. ask: streaming, then citations ----
  const asked = await js(`
    const events = [];
    const off = window.flipbook.aiAssist.onStream((e) => events.push({ type: e.type, at: performance.now(), text: e.text }));
    await window.AIAssistant.send('What is this document about?');
    off();
    const chips = [...document.querySelectorAll('.ai-msg--assistant .ai__cite')].map((c) => c.textContent.trim());
    const answer = document.querySelector('.ai-msg--assistant .ai-msg__text');
    return {
      types: [...new Set(events.map((e) => e.type))],
      deltas: events.filter((e) => e.type === 'delta').length,
      text: answer ? answer.textContent : '',
      chips,
      insufficient: !!document.querySelector('.ai-msg__insufficient'),
      status: document.getElementById('aiStatus').textContent
    };
  `);
  check('the answer streams token by token', asked.types.includes('start') && asked.deltas >= 2 && asked.types.includes('done'), `${asked.deltas} delta(s)`);
  check('the answer carries clickable citations with real page numbers', asked.chips.length >= 1 && /p\.\s*\d+/.test(asked.chips[0]), asked.chips.join(' '));
  check('the model indicator shows the active provider', /fixture-model/.test(asked.status), asked.status.trim().slice(0, 60));

  // ---- 5. highlights appear on the page, one colour per source ----
  const highlighted = await js(`
    await new Promise((r) => setTimeout(r, 350));
    const marks = [...document.querySelectorAll('.ai-hl')];
    const badges = [...document.querySelectorAll('.ai-hl-badge')].map((b) => b.textContent);
    return {
      count: marks.length,
      colours: [...new Set(marks.map((m) => m.style.background))].length,
      badges,
      pages: [...new Set(marks.map((m) => m.closest('.page') ? m.closest('.page').dataset.page : null))],
      visible: marks.filter((m) => m.getBoundingClientRect().height > 1).length
    };
  `);
  check('the supporting passage is highlighted on the page',
    highlighted.count >= 1 && highlighted.visible >= 1,
    `${highlighted.count} mark(s) on page ${highlighted.pages.join(',')}`);
  check('each source has its own colour and a numbered marker',
    highlighted.colours >= 1 && highlighted.badges.length >= 1,
    `colours=${highlighted.colours} badges=${highlighted.badges.join(',')}`);

  // ---- 6. citation click navigates and focuses ----
  const citeClick = await js(`
    const chips = [...document.querySelectorAll('.ai__cite')];
    const pageText = chips[0] ? chips[0].textContent : '';
    const page = Number((/p\.\\s*(\\d+)/.exec(pageText) || [])[1] || 0);
    chips[0].click();
    await new Promise((r) => setTimeout(r, 900));
    return {
      page,
      readerPage: window.Reader.page(),
      active: [...document.querySelectorAll('.ai-hl.is-active')].length,
      highlighted: window.AIHighlights.active
    };
  `);
  check('clicking a citation navigates to its page and activates its highlight',
    citeClick.page >= 1 && citeClick.readerPage === citeClick.page && citeClick.active >= 1,
    `chip p.${citeClick.page} → reader p.${citeClick.readerPage}, active marks=${citeClick.active}`);

  // ---- 7. Clear highlights ----
  const cleared = await js(`
    document.getElementById('aiClearHlBtn').click();
    await new Promise((r) => setTimeout(r, 120));
    return { marks: document.querySelectorAll('.ai-hl').length };
  `);
  check('"Clear highlights" removes every mark', cleared.marks === 0);

  // ---- 8. a new answer replaces, never accumulates ----
  const second = await js(`
    await window.AIAssistant.send('Which page repeats the passage?');
    await new Promise((r) => setTimeout(r, 300));
    return {
      marks: document.querySelectorAll('.ai-hl').length,
      layers: document.querySelectorAll('.ai-hl-layer').length,
      messages: document.querySelectorAll('.ai-msg--assistant').length
    };
  `);
  check('a new answer replaces the previous highlights instead of stacking them',
    second.marks >= 1 && second.messages === 2 && second.layers <= 3,
    `marks=${second.marks} layers=${second.layers} answers=${second.messages}`);

  // ---- 9. selecting text offers "Ask Flipbook AI" ----
  const selectionFlow = await js(`
    const page = window.Reader.page();
    const host = window.Reader.pageElement(page);
    const spans = host ? [...host.querySelectorAll('.ai-textlayer span')].filter((s) => s.textContent.trim().length > 4) : [];
    if (spans.length < 2) return { spans: spans.length };
    const range = document.createRange();
    range.setStart(spans[0].firstChild, 0);
    range.setEnd(spans[1].firstChild, Math.min(10, spans[1].textContent.length));
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const rect = spans[0].getBoundingClientRect();
    spans[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: rect.left + 6, clientY: rect.top + 6 }));
    const menu = document.querySelector('.ai-selmenu');
    return {
      spans: spans.length,
      menu: !!menu && !menu.hidden,
      items: menu ? [...menu.querySelectorAll('.ai-selmenu__item')].map((b) => b.textContent) : []
    };
  `);
  check('selecting text offers an "Ask AI" action on right-click',
    selectionFlow.menu && selectionFlow.items.some((label) => /Ask Flipbook AI/.test(label)),
    selectionFlow.items.join(' / '));

  const selectionAsk = await js(`
    const item = [...document.querySelectorAll('.ai-selmenu__item')].find((b) => /Ask Flipbook AI/.test(b.textContent));
    if (!item) return { asked: false };
    const before = document.querySelectorAll('.ai-msg--user').length;
    item.click();
    // The click handler is async (panel open, consent, then the turn), so wait
    // for the user's own message rather than for citations that already exist.
    for (let i = 0; i < 120; i++) {
      if (document.querySelectorAll('.ai-msg--user').length > before) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    for (let i = 0; i < 120; i++) {
      if (!window.AIAssistant.state.streaming && document.querySelectorAll('.ai-msg--assistant .ai__cite').length > 0) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    window.getSelection().removeAllRanges();
    const users = [...document.querySelectorAll('.ai-msg--user')].map((m) => m.textContent.trim());
    const err = document.querySelector('.ai__error');
    return {
      asked: users.length > before,
      users,
      error: err ? err.textContent.trim() : '',
      consent: !!document.querySelector('.ai__consent'),
      streaming: window.AIAssistant.state.streaming,
      mode: window.AIAssistant.state.mode,
      cites: document.querySelectorAll('.ai-msg--assistant .ai__cite').length,
      marks: document.querySelectorAll('.ai-hl').length
    };
  `);
  check('asking about a selection is answered from that selection',
    selectionAsk.asked && selectionAsk.mode === 'selection' && selectionAsk.marks >= 1,
    `mode=${selectionAsk.mode} users=${selectionAsk.users.length} error=${selectionAsk.error} consent=${selectionAsk.consent} cites=${selectionAsk.cites} marks=${selectionAsk.marks}`);

  // ---- 10. an unsupported answer is withheld verbatim ----
  const withheld = await js(`
    await window.AIAssistant.send('What does the document say about the appendix?');
    await new Promise((r) => setTimeout(r, 200));
    const box = document.querySelector('.ai-msg__insufficient');
    return { text: box ? box.textContent.trim() : '', marks: document.querySelectorAll('.ai-hl').length };
  `);
  check('an answer with no retrieved support is withheld with the exact sentence',
    withheld.text === "I couldn't find sufficient evidence for this answer in the current document.",
    JSON.stringify(withheld.text.slice(0, 80)));
  check('a withheld answer leaves no highlights behind', withheld.marks === 0);

  // ---- 11. closing the panel and the book removes every mark ----
  const closing = await js(`
    const before = document.querySelectorAll('.ai-hl').length;
    await window.AIAssistant.close();
    const afterPanel = document.querySelectorAll('.ai-hl').length;
    await window.Reader.openBook(${JSON.stringify(bookId)});
    await window.AIAssistant.open();
    await new Promise((r) => setTimeout(r, 500));
    return { before, afterPanel, reopened: document.querySelectorAll('.ai-hl').length };
  `);
  check('closing the assistant removes every mark', closing.afterPanel === 0, `before=${closing.before}`);
  check('reopening the assistant starts clean', closing.reopened === 0);

  const bookClose = await js(`
    await window.AIAssistant.send('What is this document about?');
    await new Promise((r) => setTimeout(r, 300));
    const before = document.querySelectorAll('.ai-hl').length;
    window.Reader.close();
    await new Promise((r) => setTimeout(r, 200));
    return { before, after: document.querySelectorAll('.ai-hl').length, textLayers: document.querySelectorAll('.ai-textlayer').length };
  `);
  check('closing the book drops highlights and text layers', bookClose.after === 0 && bookClose.textLayers === 0,
    `before=${bookClose.before}`);

  // ---- 12. the PDF is untouched ----
  const hashAfter = crypto.createHash('sha256').update(fs.readFileSync(bookPath)).digest('hex');
  check('the PDF on disk is byte-identical', hashAfter === hashBefore);

  // ---- 13. no renderer errors ----
  const fatal = errors.filter((line) => /Uncaught|is not a function|Cannot read/.test(line));
  check('the renderer logged no errors', fatal.length === 0, fatal.slice(0, 2).join(' | '));

  // ---- 14. conversation isolation between documents ----
  const isolation = await js(`
    const first = window.AIAssistant.state.conversationId;
    await window.Reader.openBook(${JSON.stringify(seededIds.small)});
    for (let i = 0; i < 80; i++) {
      const st = window.AIAssistant.state;
      if (st.conversationId && st.conversationId !== first && st.messages.length === 0) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const st = window.AIAssistant.state;
    return { first, second: st.conversationId, messages: st.messages.length, doc: st.bookId };
  `);
  check('a new document gets its own empty conversation',
    isolation.second && isolation.second !== isolation.first && isolation.messages === 0,
    `doc=${isolation.doc} messages=${isolation.messages}`);

  const failed = results.filter((r) => !r.ok);
  process.stdout.write(`\n${results.length - failed.length}/${results.length} checks passed\n`);
  if (failed.length) {
    process.stdout.write(`failed: ${failed.map((r) => r.name).join('; ')}\n`);
  }
  return failed.length === 0 ? 0 : 1;
}

main()
  .then((code) => {
    try { server.close(); } catch (err) { /* already closed */ }
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (err) { /* best effort */ }
    app.exit(code);
  })
  .catch((err) => {
    process.stdout.write(`ai-check failed: ${err && err.stack ? err.stack : err}\n`);
    try { server.close(); } catch (e) { /* already closed */ }
    app.exit(1);
  });
