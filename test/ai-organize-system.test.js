// test/ai-organize-system.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PDFDocument } = require('pdf-lib');

const { createStore } = require('../main/store.js');
const {
  detectAgents,
  verifyAgent,
  saveAgentConfig,
  tokenizeArguments,
  buildTaskPrompt,
  validateProposal,
  startOrganizeSession,
  cancelOrganizeSession,
  applyCategorizationProposal,
  heuristicCategorize
} = require('../main/agent-runner.js');
const {
  sanitizeText,
  extractPdfSample,
  extractLibraryContext
} = require('../main/doc-extractor.js');

/**
 * Helper to generate a genuine PDF file with real text content on page.
 */
async function createTestPdf(filePath, title, textContent) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([500, 700]);
  page.drawText(title, { x: 50, y: 650, size: 16 });
  page.drawText(textContent, { x: 50, y: 600, size: 12 });
  const pdfBytes = await doc.save();
  fs.writeFileSync(filePath, pdfBytes);
}

test('CLI Agent Discovery and Health Verification (TEST 1 & 2)', () => {
  const store = createStore(':memory:');
  const agents = detectAgents(store);

  assert.ok(Array.isArray(agents));
  assert.ok(agents.length >= 4);

  const opencode = agents.find((a) => a.id === 'opencode');
  const pi = agents.find((a) => a.id === 'pi');
  const claude = agents.find((a) => a.id === 'claude');
  const custom = agents.find((a) => a.id === 'custom');

  assert.ok(opencode, 'OpenCode preset must exist');
  assert.ok(pi, 'Pi CLI preset must exist');
  assert.ok(claude, 'Claude Code preset must exist');
  assert.ok(custom, 'Custom CLI adapter preset must exist');

  // Verify health check on non-existent binary
  const fakeCheck = verifyAgent('custom', store, '/nonexistent/bin/fake-agent');
  assert.equal(fakeCheck.isInstalled, false);
  assert.equal(fakeCheck.canLaunch, false);
  assert.ok(fakeCheck.error.includes('Executable not found'));

  // Verify health check on system binary (node / which)
  const nodeCheck = verifyAgent('custom', store, process.execPath);
  assert.equal(nodeCheck.isInstalled, true);
  assert.equal(nodeCheck.canLaunch, true);
  assert.ok(nodeCheck.version.includes('v'));
});

test('Safe Argument Tokenization (no shell interpolation corruption)', () => {
  const vars = {
    taskFile: '/tmp/session-1/categorization_task.md',
    sessionDir: '/tmp/session-1',
    prompt: 'Organize library'
  };

  // Pi style: -p --no-session @{taskFile}
  const piTokens = tokenizeArguments('-p --no-session @{taskFile}', vars);
  assert.deepEqual(piTokens, ['-p', '--no-session', '@/tmp/session-1/categorization_task.md']);

  // OpenCode style: run --auto --archived {taskFile}
  const ocTokens = tokenizeArguments('run --auto --archived {taskFile}', vars);
  assert.deepEqual(ocTokens, ['run', '--auto', '--archived', '/tmp/session-1/categorization_task.md']);

  // Complex tokens with quotes:
  const complex = tokenizeArguments('run -m "gpt-4" --msg "Organize books" @{taskFile}', vars);
  assert.deepEqual(complex, [
    'run',
    '-m',
    'gpt-4',
    '--msg',
    'Organize books',
    '@/tmp/session-1/categorization_task.md'
  ]);
});

test('Real Document Extraction & Content Analysis on Astronomy, Biology, Mechanics, Math (TEST 3 & 4)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-ai-test-'));
  const store = createStore(':memory:');

  // 1. Astronomy PDF
  const astroPath = path.join(tmpDir, 'astronomy.pdf');
  await createTestPdf(
    astroPath,
    'Astrophysics & Galactic Cosmology',
    'Deep universe observations of galaxies, stars, celestial bodies and spacetime.'
  );
  const bAstro = store.addBook({
    title: 'Astrophysics & Galactic Cosmology',
    author: 'Carl Sagan',
    path: astroPath,
    genre: 'Astronomy'
  });

  // 2. Biology PDF
  const bioPath = path.join(tmpDir, 'biology.pdf');
  await createTestPdf(
    bioPath,
    'Molecular Genetics & Cellular Biology',
    'Comprehensive study of DNA sequencing, RNA heredity, genetics, and cellular organisms.'
  );
  const bBio = store.addBook({
    title: 'Molecular Genetics & Cellular Biology',
    author: 'Bruce Alberts',
    path: bioPath,
    genre: 'Biology'
  });

  // 3. Mechanics PDF
  const mechPath = path.join(tmpDir, 'mechanics.pdf');
  await createTestPdf(
    mechPath,
    'Principles of Classical Mechanics',
    'Newtonian dynamics, kinematics, momentum, force systems, and rotational motion.'
  );
  const bMech = store.addBook({
    title: 'Principles of Classical Mechanics',
    author: 'H. Goldstein',
    path: mechPath,
    genre: 'Physics'
  });

  // 4. Mathematics PDF
  const mathPath = path.join(tmpDir, 'calculus.pdf');
  await createTestPdf(
    mathPath,
    'Multivariable Differential Calculus',
    'Integrals, derivatives, differential equations, and continuous mathematical analysis.'
  );
  const bMath = store.addBook({
    title: 'Multivariable Differential Calculus',
    author: 'James Stewart',
    path: mathPath,
    genre: 'Mathematics'
  });

  // Extract library context
  const docContext = await extractLibraryContext(store, { scope: 'all' });
  assert.equal(docContext.totalBooks, 4);
  assert.equal(docContext.extractedBooks, 4);
  assert.equal(docContext.failed.length, 0);

  // Verify text samples were extracted
  const astroDoc = docContext.documents.find((d) => d.id === bAstro);
  assert.ok(astroDoc.hasText);
  assert.ok(astroDoc.textSample.includes('Deep universe'));

  const mechDoc = docContext.documents.find((d) => d.id === bMech);
  assert.ok(mechDoc.hasText);
  assert.ok(mechDoc.textSample.includes('Newtonian dynamics'));

  // Run taxonomy categorization
  const result = heuristicCategorize(docContext.documents, docContext.existingCategories);
  const val = validateProposal(result, docContext);
  assert.equal(val.isValid, true);
  assert.equal(val.proposal.assignments.length, 4);

  // Check Astronomy categorization: Science > Physics > Astrophysics & Cosmology
  const astroAssign = val.proposal.assignments.find((a) => a.bookId === bAstro);
  assert.ok(astroAssign);
  assert.equal(astroAssign.subject, 'Science');
  assert.ok(astroAssign.categoryPaths.some((p) => p.includes('Astrophysics & Cosmology')));
  assert.ok(astroAssign.tags.includes('astronomy') || astroAssign.tags.includes('astrophysics'));
  assert.ok(astroAssign.confidence >= 0.9);

  // Check Biology categorization: Science > Biology > Genetics & Genomics
  const bioAssign = val.proposal.assignments.find((a) => a.bookId === bBio);
  assert.ok(bioAssign);
  assert.equal(bioAssign.subject, 'Science');
  assert.ok(bioAssign.categoryPaths.some((p) => p.includes('Biology')));
  assert.ok(bioAssign.tags.includes('biology') || bioAssign.tags.includes('genetics'));

  // Check Mechanics categorization: Science > Physics > Classical Mechanics
  const mechAssign = val.proposal.assignments.find((a) => a.bookId === bMech);
  assert.ok(mechAssign);
  assert.equal(mechAssign.subject, 'Science');
  assert.ok(mechAssign.categoryPaths.some((p) => p.includes('Classical Mechanics')));
  assert.ok(mechAssign.tags.includes('classical-mechanics') || mechAssign.tags.includes('physics'));

  // Check Mathematics categorization: Mathematics > Calculus & Analysis
  const mathAssign = val.proposal.assignments.find((a) => a.bookId === bMath);
  assert.ok(mathAssign);
  assert.equal(mathAssign.subject, 'Mathematics');
  assert.ok(mathAssign.categoryPaths.some((p) => p.includes('Calculus & Analysis')));
  assert.ok(mathAssign.tags.includes('calculus') || mathAssign.tags.includes('mathematics'));

  // Clean up
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Database Persistence, Search Indexing, and Restart Survival (TEST 5, 6, 7 & 8)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-persist-test-'));
  const dbFile = path.join(tmpDir, 'library.db');

  // Step 1: Open store and insert books
  let store = createStore(dbFile);
  const b1 = store.addBook({ title: 'Quantum Field Theory', author: 'Weinberg', path: '/qft.pdf' });
  const b2 = store.addBook({ title: 'Molecular Biology of the Cell', author: 'Alberts', path: '/cell.pdf' });
  const b3 = store.addBook({ title: 'Classical Mechanics', author: 'Goldstein', path: '/mech.pdf' });

  // Proposal with full hierarchical structure
  const proposal = {
    categories: [
      { path: ['Science'] },
      { path: ['Science', 'Physics'] },
      { path: ['Science', 'Physics', 'Mechanics'] },
      { path: ['Science', 'Physics', 'Mechanics', 'Classical Mechanics'] },
      { path: ['Science', 'Physics', 'Quantum Physics'] },
      { path: ['Science', 'Biology'] },
      { path: ['Science', 'Biology', 'Molecular Biology'] }
    ],
    assignments: [
      {
        bookId: b1,
        subject: 'Science',
        topic: 'Physics',
        subtopic: 'Quantum Physics',
        categoryPaths: [['Science', 'Physics', 'Quantum Physics']],
        tags: ['physics', 'quantum', 'field-theory'],
        confidence: 0.98,
        explanation: 'Advanced quantum physics text'
      },
      {
        bookId: b2,
        subject: 'Science',
        topic: 'Biology',
        subtopic: 'Molecular Biology',
        categoryPaths: [['Science', 'Biology', 'Molecular Biology']],
        tags: ['biology', 'cellular', 'dna'],
        confidence: 0.96,
        explanation: 'Cellular genetics and biology'
      },
      {
        bookId: b3,
        subject: 'Science',
        topic: 'Physics',
        subtopic: 'Mechanics',
        categoryPaths: [['Science', 'Physics', 'Mechanics', 'Classical Mechanics']],
        tags: ['physics', 'mechanics', 'newtonian'],
        confidence: 0.95,
        explanation: 'Newtonian classical mechanics'
      }
    ]
  };

  // Apply proposal
  const outcome = applyCategorizationProposal(store, proposal, { preserveExisting: true, reindexSearch: true });
  assert.equal(outcome.success, true);
  assert.equal(outcome.assignedDocumentsCount, 3);
  assert.ok(outcome.createdCategoriesCount >= 6);

  // Verify tree structure
  const tree1 = store.listCategoryTree({ includeCounts: true });
  const science1 = tree1.find((t) => t.name === 'Science');
  assert.ok(science1);
  assert.equal(science1.documentCount, 3); // 3 books under Science descendants

  const physicsNode = science1.children.find((c) => c.name === 'Physics');
  assert.ok(physicsNode);
  assert.equal(physicsNode.documentCount, 2); // b1 and b3

  // TEST 7: Click/query a category and verify correct associated documents appear
  const physicsBooks = store.listCategoryBooks(physicsNode.id, { recursive: true });
  assert.equal(physicsBooks.length, 2);
  const physicsBookIds = physicsBooks.map((b) => b.id).sort();
  assert.deepEqual(physicsBookIds, [b1, b3].sort());

  // TEST 8: Universal Search using generated tags and categories
  const tagSearchResults = store.searchUniversal('newtonian');
  assert.ok(tagSearchResults.results.length >= 1);
  assert.equal(tagSearchResults.results[0].id, b3);

  const catSearchResults = store.searchUniversal('Quantum Physics');
  assert.ok(catSearchResults.results.some((b) => b.id === b1));

  // TEST 6: Application restart survival
  store._db.close();

  // Re-open fresh store from disk (simulating app relaunch)
  const reloadedStore = createStore(dbFile);
  const tree2 = reloadedStore.listCategoryTree({ includeCounts: true });
  const science2 = tree2.find((t) => t.name === 'Science');
  assert.ok(science2, 'Category hierarchy must survive restart');
  assert.equal(science2.documentCount, 3, 'Document counts must survive restart');

  const reloadedPhysics = science2.children.find((c) => c.name === 'Physics');
  assert.ok(reloadedPhysics);
  const reloadedPhysicsBooks = reloadedStore.listCategoryBooks(reloadedPhysics.id, { recursive: true });
  assert.equal(reloadedPhysicsBooks.length, 2);

  const b3Tags = reloadedStore.listBookTags(b3);
  assert.ok(b3Tags.includes('newtonian'));
  assert.ok(b3Tags.includes('mechanics'));

  reloadedStore._db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Real Agent Process Execution & Output Capture (TEST 2 & 9)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-real-proc-'));
  const store = createStore(':memory:');
  const b1 = store.addBook({ title: 'Quantum Electrodynamics', author: 'Feynman', path: '/qed.pdf' });

  // 1. Create a real executable script that acts as an autonomous CLI agent
  // It reads documents.json and writes categorization_result.json
  const agentScriptPath = path.join(tmpDir, 'mock-cli.js');
  const scriptContent = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const docs = JSON.parse(fs.readFileSync('documents.json', 'utf8'));
const result = {
  categories: [
    { path: ['Science', 'Physics', 'Quantum Electrodynamics'], description: 'Quantum field theory of electromagnetism' }
  ],
  assignments: [
    {
      bookId: docs[0].id,
      subject: 'Science',
      topic: 'Physics',
      subtopic: 'Quantum Electrodynamics',
      categoryPaths: [['Science', 'Physics', 'Quantum Electrodynamics']],
      tags: ['physics', 'quantum', 'qed', 'feynman'],
      confidence: 0.99,
      explanation: 'Advanced quantum electrodynamics treatment by Feynman.'
    }
  ],
  unclassifiable: []
};

fs.writeFileSync('categorization_result.json', JSON.stringify(result, null, 2));
process.stdout.write('[Agent CLI] Successfully analyzed 1 document and generated categorization_result.json\\n');
process.exit(0);
`;
  fs.writeFileSync(agentScriptPath, scriptContent, { mode: 0o755 });

  const logs = [];
  const progress = [];

  const sessionResult = await startOrganizeSession({
    store,
    userDataPath: tmpDir,
    customExecutable: agentScriptPath,
    customArgs: '{taskFile}',
    allowFallback: false,
    onLog: (l) => logs.push(l),
    onProgress: (p) => progress.push(p)
  });

  assert.equal(sessionResult.success, true);
  assert.equal(sessionResult.fallbackUsed, false);
  assert.equal(sessionResult.proposal.assignments.length, 1);
  assert.equal(sessionResult.proposal.assignments[0].subject, 'Science');
  assert.ok(sessionResult.proposal.assignments[0].tags.includes('qed'));
  assert.ok(logs.some((l) => l.text.includes('Successfully analyzed')));
  assert.ok(progress.length >= 2);

  // 2. Test Real Process Failure (exit 1) with allowFallback: false
  const failingScriptPath = path.join(tmpDir, 'failing-cli.js');
  fs.writeFileSync(failingScriptPath, `#!/usr/bin/env node
process.stderr.write('Fatal: Model authentication key invalid or expired\\n');
process.exit(1);
`, { mode: 0o755 });

  await assert.rejects(async () => {
    await startOrganizeSession({
      store,
      userDataPath: tmpDir,
      customExecutable: failingScriptPath,
      customArgs: '{taskFile}',
      allowFallback: false
    });
  }, /Agent exited with code 1/);

  // 3. Test Real Process Cancellation
  const hangingScriptPath = path.join(tmpDir, 'hanging-cli.js');
  fs.writeFileSync(hangingScriptPath, `#!/usr/bin/env node
process.stdout.write('Agent started, waiting...\\n');
setInterval(() => {}, 1000);
`, { mode: 0o755 });

  let capturedSessionId = null;
  const hangPromise = startOrganizeSession({
    store,
    userDataPath: tmpDir,
    customExecutable: hangingScriptPath,
    customArgs: '{taskFile}',
    allowFallback: false,
    onProgress: (p) => {
      capturedSessionId = p.sessionId;
    }
  });

  // Wait 100ms for process to spawn then cancel
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(capturedSessionId);
  const cancelOk = cancelOrganizeSession(capturedSessionId);
  assert.equal(cancelOk, true);

  await assert.rejects(async () => {
    await hangPromise;
  }, /cancelled by the user/);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Resilience: Non-zero Exit Code, Malformed JSON, and Cancellation (TEST 9)', async () => {
  const store = createStore(':memory:');
  const b1 = store.addBook({ title: 'Resilience Test Doc', path: '/test.pdf' });

  // 1. Validation rejects malformed JSON
  const invalid1 = validateProposal(null, { documents: [{ id: b1, title: 'Doc' }] });
  assert.equal(invalid1.isValid, false);

  const invalid2 = validateProposal({ categories: 'not-an-array' }, { documents: [{ id: b1, title: 'Doc' }] });
  assert.equal(invalid2.isValid, false);

  // 2. Cancellation of active organize session
  const fakeSessionId = 'test-cancel-session';
  const cancelled = cancelOrganizeSession(fakeSessionId);
  assert.equal(cancelled, false); // non-existent session safely returns false without crash

  // 3. Document extraction failure resilience
  const badBook = store.addBook({ title: 'Missing File Book', path: '/nonexistent/file.pdf' });
  const docContext = await extractLibraryContext(store, { bookIds: [badBook] });
  assert.equal(docContext.documents.length, 1);
  assert.equal(docContext.documents[0].hasText, false);
  assert.ok(docContext.failed.length >= 1);
  assert.equal(docContext.failed[0].bookId, badBook);
  assert.ok(docContext.failed[0].reason.includes('not found'));
});
