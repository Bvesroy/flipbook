/**
 * main/mcp/tools/tasks.js
 *
 * Background work, as objects an agent can watch, list, cancel and wait on.
 *
 * The rule these tools enforce: anything that can take longer than a request
 * returns a task id immediately. An agent then either subscribes to the event
 * stream or calls `wait_for_task`, and never holds a connection open hoping.
 * Cancellation is real — it aborts the signal the work checks between pages.
 */

'use strict';

const { z } = require('zod');

const { CAPABILITIES } = require('../permissions');
const { requireService } = require('../tool-kit');
const { notFound } = require('../errors');

function registerTaskTools(registry, ctx) {
  const tasksOf = () => requireService({ tasks: ctx.agent && ctx.agent.tasks }, 'tasks', 'tasks');
  const indexerOf = () => requireService({ indexer: ctx.agent && ctx.agent.indexer }, 'indexer', 'indexer');

  registry.tool({
    name: 'list_tasks',
    title: 'List tasks',
    description: 'Every background task this process knows about, newest first, with status, progress percentage, the current step and any error.',
    capability: CAPABILITIES.SYSTEM_READ,
    idempotent: true,
    inputSchema: {
      status: z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled']).optional(),
      type: z.string().max(120).optional(),
      session_id: z.string().max(120).optional(),
      limit: z.coerce.number().int().min(1).max(200).optional(),
      offset: z.coerce.number().int().min(0).optional()
    },
    handler: async (args) => {
      const tasks = tasksOf();
      return tasks.list({
        status: args.status || null,
        type: args.type || null,
        sessionId: args.session_id || null,
        limit: args.limit || 50,
        offset: args.offset || 0
      });
    }
  });

  registry.tool({
    name: 'get_task',
    title: 'Get a task',
    description: 'One task: status, progress, current step, result, error and its step log.',
    capability: CAPABILITIES.SYSTEM_READ,
    idempotent: true,
    inputSchema: { task_id: z.string().min(3).max(120) },
    handler: async (args) => {
      const tasks = tasksOf();
      const task = tasks.get(args.task_id);
      if (!task) throw notFound(`No task with id ${args.task_id}.`, { taskId: args.task_id }, 'Call list_tasks to see current task ids.');
      return task;
    }
  });

  registry.tool({
    name: 'cancel_task',
    title: 'Cancel a task',
    description: 'Ask a running or queued task to stop. The task resolves as cancelled; work already committed by an earlier step is not undone.',
    capability: CAPABILITIES.LIBRARY_WRITE,
    destructive: true,
    inputSchema: {
      task_id: z.string().min(3).max(120),
      reason: z.string().max(300).optional(),
      confirm_token: z.string().optional().describe('Token returned by the unconfirmed first call.')
    },
    handler: async (args) => {
      const tasks = tasksOf();
      const task = tasks.get(args.task_id);
      if (!task) throw notFound(`No task with id ${args.task_id}.`, { taskId: args.task_id });
      return tasks.cancel(args.task_id, args.reason || 'requested by client');
    }
  });

  registry.tool({
    name: 'wait_for_task',
    title: 'Wait for a task',
    description:
      'Block until a task reaches a terminal state (or the timeout expires) and return its final record. This is the one allowed long request: everything else returns a task id instead.',
    capability: CAPABILITIES.SYSTEM_READ,
    idempotent: true,
    inputSchema: {
      task_id: z.string().min(3).max(120),
      timeout_ms: z.coerce.number().int().min(1).max(120000).optional()
    },
    handler: async (args, scoped) => {
      const tasks = tasksOf();
      const task = tasks.get(args.task_id);
      if (!task) throw notFound(`No task with id ${args.task_id}.`, { taskId: args.task_id });
      const timeoutMs = args.timeout_ms || 30000;
      const timer = setInterval(() => {
        const current = tasks.get(args.task_id);
        if (current && typeof scoped.reportProgress === 'function') scoped.reportProgress(current.progress || 0, 100, current.step);
      }, 400);
      if (timer.unref) timer.unref();
      try {
        const final = await tasks.wait(args.task_id, { timeoutMs });
        if (!final) throw notFound(`No task with id ${args.task_id}.`, { taskId: args.task_id });
        return final;
      } finally {
        clearInterval(timer);
      }
    }
  });

  registry.tool({
    name: 'index_library',
    title: 'Index the library',
    description:
      'Rebuild the search index for books that are pending or were never indexed: metadata rows and extracted page text. Runs as a background task and returns its id immediately.',
    capability: CAPABILITIES.LIBRARY_WRITE,
    inputSchema: {
      limit: z.coerce.number().int().min(1).max(5000).optional().describe('Index at most this many books in this run.'),
      max_pages_per_book: z.coerce.number().int().min(1).max(5000).optional().describe('Page budget per book (default 5000).'),
      metadata_only: z.boolean().optional().describe('Only rebuild the metadata index.')
    },
    handler: async (args, scoped) => {
      const tasks = tasksOf();
      const indexer = indexerOf();
      const store = ctx.services.store;

      if (args.metadata_only === true) {
        store.indexAllMetadata();
        return { indexed: 'metadata only', queued: 0, tasks: [], hint: 'Page text was not touched.' };
      }

      const queue = indexer.pending(args.limit || 200);
      const task = tasks.start({
        type: 'library.index',
        resourceKey: 'library:index',
        label: `Index ${queue.length} book${queue.length === 1 ? '' : 's'}`,
        run: async (progressCtx) => {
          progressCtx.progress({ progress: 0, done: 0, total: queue.length, step: 'starting' });
          const outcome = await indexer.indexPending({
            limit: args.limit || 200,
            maxPages: args.max_pages_per_book || 5000,
            signal: progressCtx.signal,
            progress: (update) => progressCtx.progress(update)
          });
          return { ...outcome, coverage: indexer.coverage() };
        }
      });

      return {
        taskId: task.taskId,
        status: task.status,
        queued: queue.length,
        coverage: indexer.coverage(),
        subscribe: 'Subscribe to task.progress / task.succeeded, or call wait_for_task.',
        events: ['task.created', 'task.started', 'task.progress', 'task.succeeded', 'task.failed', 'task.cancelled', 'pdf.indexing.completed']
      };
    }
  });

  registry.tool({
    name: 'get_index_status',
    title: 'Index coverage',
    description:
      'How much of the library is actually searchable: books total, indexed, pending and failed, plus the page-text row count. Check this before assuming an empty search means an empty library.',
    capability: CAPABILITIES.SYSTEM_READ,
    idempotent: true,
    inputSchema: {
      book_id: z.coerce.number().int().positive().optional().describe('Include this book’s per-page index state.')
    },
    handler: async (args) => {
      const indexer = indexerOf();
      return {
        coverage: indexer.coverage(),
        pending: indexer.pending(50),
        ...(args.book_id ? { book: indexer.state(args.book_id) } : {})
      };
    }
  });
}

module.exports = { registerTaskTools };
