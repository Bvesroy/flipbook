/* ============================================================================
   Batch 3 IPC — 72 channels in the `learn3:*` namespace.

   Purely declarative: handlers resolve a dotted path on the service façade,
   await the result and broadcast `learn3:changed` for mutations. No handler
   touches SQLite directly, so an engine can be swapped without changing IPC.
   The existing 41 `learn:*` channels are never registered here.
   ========================================================================== */
'use strict';

const CHANNELS = [
  ['learn3:dashboard', 'dashboard', null, false],
  ['learn3:settings:get', 'settings.get', null, false],
  ['learn3:settings:update', 'settings.update', [[0, {}]], true],

  ['learn3:courses:generate', 'courses.generate', [[0, {}]], true],
  ['learn3:courses:get', 'courses.get', null, false],
  ['learn3:courses:list', 'courses.list', [[0, {}]], false],
  ['learn3:courses:update', 'courses.update', [[0, null], [1, {}]], true],
  ['learn3:courses:delete', 'courses.delete', null, true],
  ['learn3:courses:version', 'courses.version', null, false],
  ['learn3:courses:restore', 'courses.restore', null, true],
  ['learn3:courses:addModule', 'courses.addModule', [[0, null], [1, {}]], true],
  ['learn3:courses:updateModule', 'courses.updateModule', [[0, null], [1, null], [2, {}]], true],
  ['learn3:courses:reorderModules', 'courses.reorderModules', [[0, null], [1, []]], true],
  ['learn3:courses:addChapter', 'courses.addChapter', [[0, null], [1, null], [2, {}]], true],
  ['learn3:courses:updateChapter', 'courses.updateChapter', [[0, null], [1, null], [2, {}]], true],
  ['learn3:courses:reorderChapters', 'courses.reorderChapters', [[0, null], [1, null], [2, []]], true],

  ['learn3:concepts:list', 'concepts.list', [[0, {}]], false],
  ['learn3:concepts:get', 'concepts.get', null, false],
  ['learn3:concepts:update', 'concepts.update', [[0, null], [1, {}]], true],
  ['learn3:concepts:state', 'concepts.state', null, false],
  ['learn3:concepts:prereqs', 'concepts.prereqs', null, false],
  ['learn3:concepts:next', 'concepts.next', [[0, null], [1, {}]], false],
  ['learn3:concepts:mastery', 'concepts.mastery', null, false],
  ['learn3:concepts:setMastery', 'concepts.setMastery', [[0, null], [1, {}]], true],
  ['learn3:concepts:graph', 'concepts.graph', [[0, {}]], false],

  ['learn3:grounding:search', 'grounding.search', [[0, ''], [1, {}]], false],
  ['learn3:grounding:sources', 'grounding.sources', [[0, {}]], false],
  ['learn3:grounding:passage', 'grounding.passage', [[0, null], [1, {}]], false],

  ['learn3:recall:generate', 'recall.generate', [[0, {}]], true],
  ['learn3:recall:list', 'recall.list', [[0, {}]], false],
  ['learn3:recall:update', 'recall.update', [[0, null], [1, {}]], true],
  ['learn3:recall:delete', 'recall.delete', null, true],
  ['learn3:recall:create', 'recall.create', [[0, {}]], true],
  ['learn3:recall:deck:create', 'recall.deckCreate', [[0, {}]], true],
  ['learn3:recall:deck:list', 'recall.deckList', [[0, {}]], false],
  ['learn3:recall:deck:export', 'recall.deckExport', [[0, null], [1, {}]], false],

  ['learn3:review:queue', 'review.queue', [[0, {}]], false],
  ['learn3:review:due', 'review.due', [[0, {}]], false],
  ['learn3:review:submit', 'review.submit', [[0, {}]], true],
  ['learn3:review:calendar', 'review.calendar', [[0, {}]], false],
  ['learn3:review:overdue', 'review.overdue', [[0, {}]], false],
  ['learn3:review:stats', 'review.stats', [[0, {}]], false],
  ['learn3:review:configure', 'review.configure', [[0, {}]], true],

  ['learn3:exam:generate', 'exam.generate', [[0, {}]], true],
  ['learn3:exam:start', 'exam.start', [[0, null], [1, {}]], true],
  ['learn3:exam:submit', 'exam.submit', [[0, null], [1, {}]], true],
  ['learn3:exam:result', 'exam.result', null, false],
  ['learn3:exam:history', 'exam.history', [[0, {}]], false],

  ['learn3:tutor:message', 'tutor.message', [[0, null], [1, ''], [2, {}]], true],
  ['learn3:tutor:mode', 'tutor.mode', [[0, null], [1, 'socratic']], true],
  ['learn3:tutor:reset', 'tutor.reset', null, true],
  ['learn3:tutor:history', 'tutor.history', [[0, null], [1, {}]], false],

  ['learn3:visualize:list', 'visualize.list', [[0, {}]], false],
  ['learn3:visualize:create', 'visualize.create', [[0, {}]], true],
  ['learn3:visualize:update', 'visualize.update', [[0, null], [1, {}]], true],
  ['learn3:visualize:render', 'visualize.render', [[0, null], [1, {}]], false],

  ['learn3:formula:list', 'formula.list', [[0, {}]], false],
  ['learn3:formula:get', 'formula.get', null, false],
  ['learn3:formula:search', 'formula.search', [[0, ''], [1, {}]], false],
  ['learn3:formula:evaluate', 'formula.evaluate', [[0, null], [1, {}]], false],
  ['learn3:formula:create', 'formula.create', [[0, {}]], true],
  ['learn3:formula:save', 'formula.save', [[0, null], [1, {}]], true],

  ['learn3:roadmap:get', 'roadmap.get', null, false],
  ['learn3:roadmap:update', 'roadmap.update', [[0, null], [1, {}]], true],
  ['learn3:roadmap:addNode', 'roadmap.addNode', [[0, null], [1, {}]], true],
  ['learn3:roadmap:addEdge', 'roadmap.addEdge', [[0, null], [1, {}]], true],
  ['learn3:roadmap:move', 'roadmap.move', [[0, null], [1, null], [2, {}]], true],
  ['learn3:roadmap:reorder', 'roadmap.reorder', [[0, null], [1, []]], true],
  ['learn3:roadmap:milestone', 'roadmap.milestone', [[0, null], [1, {}]], true],
  ['learn3:roadmap:progress', 'roadmap.progress', null, false],

  ['learn3:analytics:summary', 'analytics.summary', [[0, {}]], false],
  ['learn3:analytics:events', 'analytics.events', [[0, {}]], false]
];

function resolve(service, dotted) {
  let node = service;
  for (const part of dotted.split('.')) {
    if (node == null) break;
    node = node[part];
  }
  return node;
}

function errorFrom(err, channel) {
  if (err && err.code) return err;
  const out = new Error(err && err.message ? err.message : `learn3 handler failed: ${channel}`);
  out.code = 'INTERNAL';
  if (err && err.stack) out.stack = err.stack;
  return out;
}

function registerLearn3Ipc({ ipcMain, service3, broadcast = null } = {}) {
  if (!ipcMain || typeof ipcMain.handle !== 'function') throw new Error('registerLearn3Ipc needs ipcMain');
  if (!service3) throw new Error('registerLearn3Ipc needs a service');

  const notify = (channel, result) => {
    if (typeof broadcast !== 'function') return;
    try {
      const payload = result && typeof result === 'object'
        ? { id: result.id ?? result.courseId ?? result.examId ?? null, conceptKey: result.conceptKey ?? null }
        : {};
      broadcast('learn3:changed', { reason: channel, ...payload });
    } catch (_) {
      /* a closed window must never fail a write */
    }
  };

  for (const [channel, dotted, defaults, mutation] of CHANNELS) {
    ipcMain.handle(channel, async (_event, ...args) => {
      const callArgs = args.slice();
      if (defaults) {
        for (const [index, fallback] of defaults) {
          if (callArgs[index] === undefined || callArgs[index] === null) callArgs[index] = fallback;
        }
      }
      try {
        const fn = resolve(service3, dotted);
        if (typeof fn !== 'function') {
          const err = new Error(`learn3: ${dotted} is unavailable in this build`);
          err.code = 'ENGINE_UNAVAILABLE';
          throw err;
        }
        const result = await fn.apply(service3, callArgs);
        if (mutation) notify(channel, result);
        return result;
      } catch (err) {
        throw errorFrom(err, channel);
      }
    });
  }

  return { registered: CHANNELS.length, channels: CHANNELS.map(([channel]) => channel) };
}

module.exports = { registerLearn3Ipc, CHANNELS };
