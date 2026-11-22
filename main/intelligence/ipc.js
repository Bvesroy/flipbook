// main/intelligence/ipc.js
//
// IPC surface for the analytics dashboard. Every handler is read-only except the
// quiz handlers, which write intelligence_* rows, and the export handler, which
// writes a file the user picked in a save dialog.
//
// Channels are registered literally rather than through a loop: the integration
// seam test (test/integration-seams.test.js) reads the main process statically to
// prove that every channel preload exposes has a handler, and a channel named by
// a variable is invisible to that check.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, dialog, BrowserWindow } = require('electron');

function registerIntelligenceIpc({ ipcMain, service, log = () => {} }) {
  if (!ipcMain || !service) throw new Error('registerIntelligenceIpc needs ipcMain and a service');

  function wrap(channel, fn) {
    return async (event, ...args) => {
      try {
        return await fn(event, ...args);
      } catch (err) {
        log(`${channel} failed: ${err && err.message}`);
        const error = new Error(err && err.message ? err.message : 'Analytics could not complete that request.');
        error.code = (err && err.code) || 'E_ANALYTICS';
        throw error;
      }
    };
  }

  ipcMain.handle('intelligence:snapshot', wrap('intelligence:snapshot', (e, options) => service.snapshot(options || {})));
  ipcMain.handle('intelligence:timeline', wrap('intelligence:timeline', (e, options) => service.timeline(options || {})));
  ipcMain.handle('intelligence:topics', wrap('intelligence:topics', (e, options) => service.topics(options || {})));
  ipcMain.handle('intelligence:insights', wrap('intelligence:insights', (e, options) => service.insights(options || {})));
  ipcMain.handle('intelligence:recommendations', wrap('intelligence:recommendations', (e, options) => service.recommendations(options || {})));
  ipcMain.handle('intelligence:day', wrap('intelligence:day', (e, day) => service.day(day)));
  ipcMain.handle('intelligence:graphSummary', wrap('intelligence:graphSummary', (e, options) => service.graphSummary(options || {})));
  ipcMain.handle('intelligence:invalidate', wrap('intelligence:invalidate', () => {
    service.invalidate();
    return { ok: true };
  }));
  ipcMain.handle('intelligence:stats', wrap('intelligence:stats', () => service.stats()));

  // Quiz pickers need the same document/subject list the dashboard already
  // computed, so the renderer does not have to merge two sources.
  ipcMain.handle('intelligence:quiz:options', wrap('intelligence:quiz:options', async () => {
    const snap = service.snapshot({ range: '1y' });
    return {
      subjects: snap.subjectOptions,
      documents: snap.interests.bookWeights.map((entry) => ({
        bookId: entry.bookId,
        title: entry.title,
        minutes: entry.minutes,
        highlights: entry.highlights || 0,
        disciplines: entry.disciplines
      })),
      history: service.quizHistory({ limit: 10 }),
      difficulties: ['easy', 'medium', 'hard'],
      kinds: [
        { id: 'mcq', label: 'Multiple choice' },
        { id: 'short', label: 'Short answer' },
        { id: 'explain', label: 'Concept explanation' }
      ]
    };
  }));

  ipcMain.handle('intelligence:quiz:create', wrap('intelligence:quiz:create', (e, options) => service.createQuiz(options || {})));
  ipcMain.handle('intelligence:quiz:next', wrap('intelligence:quiz:next', (e, sessionId) => service.quizNext(sessionId)));
  ipcMain.handle('intelligence:quiz:answer', wrap('intelligence:quiz:answer', (e, payload) => service.quizAnswer(payload || {})));
  ipcMain.handle('intelligence:quiz:session', wrap('intelligence:quiz:session', (e, sessionId) => {
    const session = service.quizSession(sessionId);
    if (!session) throw new Error('That quiz session no longer exists.');
    return session;
  }));
  ipcMain.handle('intelligence:quiz:history', wrap('intelligence:quiz:history', (e, options) => service.quizHistory(options || {})));

  ipcMain.handle('intelligence:export', wrap('intelligence:export', async (e, options = {}) => {
    const report = service.exportReport(options);
    const owner = BrowserWindow.fromWebContents(e.sender) || BrowserWindow.getFocusedWindow();
    const result = await dialog.showSaveDialog(owner, {
      title: 'Export analytics',
      defaultPath: path.join(app.getPath('downloads'), report.filename),
      filters: report.mime === 'application/json'
        ? [{ name: 'JSON', extensions: ['json'] }]
        : report.mime === 'text/csv'
          ? [{ name: 'CSV', extensions: ['csv'] }]
          : [{ name: 'Markdown', extensions: ['md'] }]
    });
    if (result.canceled || !result.filePath) return { ok: false, canceled: true };
    await fs.promises.writeFile(result.filePath, report.content, 'utf8');
    return { ok: true, path: result.filePath, bytes: Buffer.byteLength(report.content, 'utf8') };
  }));

  return {
    channels: [
      'intelligence:snapshot',
      'intelligence:timeline',
      'intelligence:topics',
      'intelligence:insights',
      'intelligence:recommendations',
      'intelligence:day',
      'intelligence:graphSummary',
      'intelligence:invalidate',
      'intelligence:stats',
      'intelligence:quiz:options',
      'intelligence:quiz:create',
      'intelligence:quiz:next',
      'intelligence:quiz:answer',
      'intelligence:quiz:session',
      'intelligence:quiz:history',
      'intelligence:export'
    ]
  };
}

module.exports = { registerIntelligenceIpc };
