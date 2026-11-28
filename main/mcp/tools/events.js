/**
 * main/mcp/tools/events.js
 *
 * The subscription surface.
 *
 * An agent that wants to know when an import finished should not poll the
 * library. It should either stream `/v1/events` over SSE, or call
 * `list_events` with the `seq` it last saw — which is exactly what makes a
 * dropped connection recoverable rather than lossy.
 */

'use strict';

const { z } = require('zod');

const { CAPABILITIES } = require('../permissions');
const { requireService } = require('../tool-kit');

function registerEventTools(registry, ctx) {
  const bus = () => requireService({ events: ctx.agent && ctx.agent.events }, 'events', 'events');

  registry.tool({
    name: 'list_events',
    title: 'List events',
    description:
      'Events emitted by the app, oldest first, from a sequence number. Pass `since` with the last `seq` you processed to replay exactly what you missed. Filter by type or type prefix.',
    capability: CAPABILITIES.SYSTEM_READ,
    idempotent: true,
    inputSchema: {
      since: z.coerce.number().int().min(0).optional(),
      types: z.array(z.string().min(1).max(80)).max(40).optional().describe('Exact types, or prefixes ending in * (e.g. "file.import.*").'),
      task_id: z.string().max(120).optional(),
      session_id: z.string().max(120).optional(),
      limit: z.coerce.number().int().min(1).max(1000).optional()
    },
    handler: async (args) => {
      const events = bus();
      const list = events.history({
        since: args.since || 0,
        limit: args.limit || 200,
        types: args.types || null,
        filter: { taskId: args.task_id || null, sessionId: args.session_id || null }
      });
      return {
        events: list,
        lastSeq: events.lastSeq(),
        retained: events.stats().retained,
        nextSince: list.length ? list[list.length - 1].seq : args.since || 0
      };
    }
  });

  registry.tool({
    name: 'wait_for_event',
    title: 'Wait for an event',
    description:
      'Block until an event of the given type arrives (or the timeout expires) and return it. Use this instead of a polling loop when the next step is impossible until something finishes.',
    capability: CAPABILITIES.SYSTEM_READ,
    idempotent: true,
    inputSchema: {
      type: z.string().min(2).max(80).describe('Exact event type from the catalog, e.g. task.succeeded.'),
      timeout_ms: z.coerce.number().int().min(1).max(120000).optional(),
      task_id: z.string().max(120).optional(),
      session_id: z.string().max(120).optional()
    },
    handler: async (args) => {
      const events = bus();
      const timeoutMs = args.timeout_ms || 30000;
      const predicate = (event) =>
        (args.task_id ? event.taskId === args.task_id : true) && (args.session_id ? event.sessionId === args.session_id : true);
      try {
        const event = await events.waitFor(args.type, { predicate, timeoutMs });
        return { found: true, event };
      } catch (err) {
        return {
          found: false,
          type: args.type,
          timeoutMs,
          lastSeq: events.lastSeq(),
          hint: 'Nothing of that type arrived in time. Call list_events to see what did happen.'
        };
      }
    }
  });

  registry.tool({
    name: 'get_event_stream_info',
    title: 'Describe the event stream',
    description: 'Event catalog, current sequence number, retention depth, live subscriber count and the reconnection rule.',
    capability: CAPABILITIES.SYSTEM_READ,
    idempotent: true,
    inputSchema: {},
    handler: async () => {
      const events = bus();
      return {
        stats: events.stats(),
        catalog: EVENT_CATALOG,
        transport: {
          sse: 'GET /v1/events?since=<seq> (Authorization: Bearer <token>)',
          tool: 'list_events / wait_for_event',
          recovery: 'Send `since` equal to the seq of the last event you handled; the bus replays everything newer that it still retains.'
        }
      };
    }
  });
}

/** Every event type the gateway emits, so an agent can subscribe deliberately. */
const EVENT_CATALOG = {
  file: ['file.import.started', 'file.import.completed', 'file.import.failed', 'file.moved'],
  library: ['library.organized', 'library.exported', 'library.import.completed'],
  pdf: ['pdf.indexing.started', 'pdf.indexing.completed', 'pdf.indexing.failed'],
  course: ['course.created', 'course.updated', 'course.deleted'],
  journal: ['journal.created', 'journal.updated', 'journal.deleted'],
  discovery: ['discovery.search.completed', 'download.started', 'download.completed', 'download.failed'],
  operation: ['operation.completed', 'operation.failed', 'operation.previewed', 'operation.batch.completed', 'operation.batch.failed'],
  task: ['task.created', 'task.started', 'task.progress', 'task.succeeded', 'task.failed', 'task.cancelled'],
  query: ['query.completed'],
  session: ['agent.session.created', 'agent.session.updated', 'agent.session.revoked'],
  sync: ['sync.started', 'sync.completed', 'sync.failed'],
  filesystem: ['filesystem.mkdir', 'filesystem.moved']
};

module.exports = { registerEventTools, EVENT_CATALOG };
