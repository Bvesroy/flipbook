// test/changelog-and-redaction.test.js
// Two settings were offered with nothing reading them, which the settings gate
// reported as a lie. This is the behaviour side of the fix: the About page's
// changelog depth really trims the document, and a diagnostic report really
// loses the paths it contains when `privacy.redact.reports` is on.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { changelogSections, parseChangelog } = require(path.join(ROOT, 'main', 'changelog'));
const { redactReport } = require(path.join(ROOT, 'main', 'diagnostics'));

const FIXTURE = [
  '# Changelog',
  '',
  '## [2.0.0]',
  '',
  '### Added',
  '',
  '- **A long one.** It wraps',
  '  across two lines and keeps going.',
  '',
  '- A short one.',
  '- A third one.',
  '- A fourth one.',
  '- A fifth one.',
  '',
  '## [1.4.0]',
  '',
  '- Older work.'
].join('\n');

test('a wrapped bullet is one line, and bold markers do not survive', () => {
  const [release] = parseChangelog(FIXTURE);
  assert.equal(release.title, '[2.0.0]');
  assert.equal(release.lines.length, 5);
  assert.equal(release.lines[0], 'A long one. It wraps across two lines and keeps going.');
  assert.deepEqual(release.groups, ['Added']);
});

test('summary keeps the newest release and says what it hid', () => {
  const view = changelogSections(FIXTURE, { window: 'summary', summaryLines: 4 });
  assert.equal(view.window, 'summary');
  assert.equal(view.sections.length, 1);
  assert.equal(view.sections[0].title, '[2.0.0]');
  assert.equal(view.sections[0].lines.length, 4);
  assert.equal(view.sections[0].truncated, true);
  assert.equal(view.hidden, 1);
});

test('full notes are not trimmed', () => {
  const view = changelogSections(FIXTURE, { window: 'full' });
  assert.equal(view.sections.length, 2);
  assert.equal(view.sections[0].lines.length, 5);
  assert.equal(view.hidden, 0);
  assert.equal(view.truncated, false);
});

test('a release with no bullets is not shown as an empty card', () => {
  const view = changelogSections('## [3.0.0]\n\n### Fixed\n\n## [2.0.0]\n\n- real\n', { window: 'full' });
  assert.deepEqual(view.sections.map((section) => section.title), ['[2.0.0]']);
});

test('the shipped CHANGELOG.md parses into releases with entries', () => {
  const text = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
  const view = changelogSections(text, { window: 'full' });
  assert.ok(view.sections.length >= 1, 'expected at least one release');
  assert.ok(view.sections[0].lines.length > 0, 'expected bullets in the newest release');
  for (const line of view.sections[0].lines) {
    assert.ok(!line.startsWith('- '), 'bullets lose their marker');
    assert.ok(!line.includes('**'), 'bold markers are stripped');
  }
});

test('redaction removes absolute paths but keeps the measurement', () => {
  const sample = {
    measuredAt: '2026-01-01T00:00:00.000Z',
    process: { pid: 42, memory: { rss: 1234 } },
    storage: {
      sections: [
        { label: 'Library database', path: '/Users/someone/Library/Application Support/Flipbook/flipbook.db', bytes: 900 },
        { label: 'Cache', path: '/Users/someone/Library/Caches/flipbook/thumbnails', bytes: 400 }
      ]
    },
    log: { available: true, path: '/Users/someone/Library/Logs/flipbook.log', errors: [] }
  };
  const redacted = redactReport(sample);
  assert.equal(redacted.process.memory.rss, 1234, 'numbers survive');
  assert.equal(redacted.storage.sections[0].bytes, 900);
  assert.equal(redacted.storage.sections[0].path, '[path]/flipbook.db');
  assert.equal(redacted.storage.sections[1].path, '[path]/thumbnails');
  assert.equal(redacted.log.path, '[path]/flipbook.log');
  assert.ok(!JSON.stringify(redacted).includes('someone'), 'no home directory survives');
});

test('redaction drops identifiers and refuses to loop on cycles', () => {
  const cyclic = { name: 'box', owner: 'someone@example.com' };
  cyclic.self = cyclic;
  const out = redactReport(cyclic);
  assert.equal(out.name, 'box');
  assert.equal(out.self, '[redacted]');
  // an identifying key with a string value is removed outright
  const account = redactReport({ email: 'someone@example.com', rss: 1 });
  assert.equal(account.email, '[redacted]');
  assert.equal(account.rss, 1);
});

test('a plain string is left alone and a Windows path is treated as a path', () => {
  const out = redactReport({ note: 'nothing to hide', win: 'C:\\Users\\someone\\Books\\a.pdf' });
  assert.equal(out.note, 'nothing to hide');
  assert.equal(out.win, '[path]/a.pdf');
});
