/**
 * main/mcp/tools/operations.js
 *
 * Transactions, previews and batches.
 *
 *   preview_operation   what would this do, without doing it
 *   run_batch           many operations, one audit trail, per-step results
 *   get_operation       one audit record, with its inverse
 *   undo_operation      replay that inverse (the friendly name for rollback)
 *
 * A batch is not a transaction in the SQL sense unless every step is: some
 * steps copy files. What it guarantees is that every step is individually
 * recorded with its own operationId, so a partial batch is always recoverable by
 * undoing the steps that applied.
 */

'use strict';

const { z } = require('zod');

const { CAPABILITIES } = require('../permissions');
const { requireService } = require('../tool-kit');
const { notFound, invalid, McpError, CODES } = require('../errors');

function registerOperationTools(registry, ctx) {
  const agentOf = () => requireService({ agent: ctx.agent }, 'agent', 'operations');

  registry.tool({
    name: 'preview_operation',
    title: 'Preview an operation',
    description:
      'Dry-run any operation by name: returns what it would change and changes nothing. Useful before a destructive or wide-reaching call, and cheap enough to do every time.',
    capability: CAPABILITIES.LIBRARY_READ,
    idempotent: true,
    inputSchema: {
      operation: z.string().min(2).max(120).describe('The tool name to preview, e.g. move_book.'),
      arguments: z.record(z.any()).optional().describe('The arguments you would pass to it.')
    },
    handler: async (args) => {
      const agent = agentOf();
      const entry = agent.registry().get(args.operation);
      if (!entry || typeof entry.invoke !== 'function') {
        throw notFound(`No operation named ${args.operation}.`, {
          operation: args.operation,
          hint: 'Call preview on a tool name from the tool catalog (GET /v1/tools).'
        });
      }
      const outcome = await entry.invoke({ ...(args.arguments || {}), dry_run: true }, { clientName: 'preview' });
      return { operation: args.operation, preview: outcome.structuredContent || outcome };
    }
  });

  registry.tool({
    name: 'run_batch',
    title: 'Run a batch of operations',
    description:
      'Run up to 500 operations in order from one call. Returns a batch id, per-step results and the operationId of every step that applied, so a partial failure is recoverable by undoing those ids in reverse.',
    capability: CAPABILITIES.LIBRARY_WRITE,
    inputSchema: {
      steps: z
        .array(
          z.object({
            operation: z.string().min(2).max(120),
            args: z.record(z.any()).optional(),
            idempotency_key: z.string().max(200).optional()
          })
        )
        .min(1)
        .max(500),
      stop_on_error: z.boolean().optional().describe('Default true: stop at the first failing step.'),
      dry_run: z.boolean().optional().describe('Preview every step instead of running it.')
    },
    handler: async (args, scoped) => {
      const agent = agentOf();
      const steps = (args.steps || []).map((step) => ({
        operation: step.operation,
        args: args.dry_run ? { ...(step.args || {}), dry_run: true } : step.args || {},
        idempotency_key: step.idempotency_key
      }));
      const invoke = async (operation, stepArgs, extra) => {
        if (!agent.registry().get(operation)) {
          return { ok: false, error: { code: 'NOT_FOUND', message: `No operation named ${operation}.` }, meta: {} };
        }
        // Through the gateway envelope, so a step's answer is the same shape the
        // caller would get by calling it directly — and a step's error survives
        // into the batch report instead of becoming a bare `ok: undefined`.
        return agent.invoke(operation, stepArgs, {
          sessionId: extra.sessionId,
          clientName: extra.client ? extra.client.name : 'batch'
        });
      };
      const outcome = await agent.operations.batch({
        steps,
        sessionId: scoped.sessionId,
        client: scoped.call ? scoped.call.client : null,
        stopOnError: args.stop_on_error !== false,
        atomic: false,
        invoke
      });
      if (!outcome.ok) {
        // A batch that stopped early is still a result, not an error: return it
        // with ok:false so the caller can see exactly which step failed, and put
        // that step's own code and message in the message line so the failure is
        // legible without unpacking the details.
        const failedStep = outcome.value.failed || {};
        const summary = failedStep.index == null
          ? 'The batch stopped at a failing step.'
          : `Batch stopped at step ${failedStep.index + 1} of ${outcome.value.total} (${outcome.value.results[failedStep.index] ? outcome.value.results[failedStep.index].operation : 'unknown'}): ${failedStep.code || 'ERROR'} ${failedStep.message || ''}`.trim();
        const error = new McpError(CODES.INTERNAL, summary, { details: outcome.value });
        error.partial = outcome.value;
        throw error;
      }
      return outcome.value;
    }
  });

  registry.tool({
    name: 'get_operation',
    title: 'Get an operation',
    description: 'One audit record: arguments, status, before/after snapshot, duration, and the inverse that undo_operation would replay.',
    capability: CAPABILITIES.SYSTEM_READ,
    idempotent: true,
    inputSchema: { operation_id: z.string().min(3).max(120) },
    handler: async (args) => {
      const record = ctx.oplog.get(args.operation_id);
      if (!record) throw notFound(`No operation with id ${args.operation_id}.`, { operationId: args.operation_id });
      return { operation: record, reversible: Boolean(record.rollback && record.rollback.operations && record.rollback.operations.length) };
    }
  });

  registry.tool({
    name: 'undo_operation',
    title: 'Undo an operation',
    description:
      'Undo a reversible operation by replaying the inverse it recorded when it ran: a rename, a move, an import, an added course book, an annotation write, or a created folder or course.',
    capability: CAPABILITIES.LIBRARY_DELETE,
    destructive: true,
    inputSchema: {
      operation_id: z.string().min(3).max(120),
      confirm_token: z.string().optional()
    },
    handler: async (args) => {
      const record = ctx.oplog.get(args.operation_id);
      if (!record) throw notFound(`No operation with id ${args.operation_id}.`, { operationId: args.operation_id });
      if (record.rolledBackAt) {
        throw new McpError(CODES.CONFLICT, 'That operation has already been undone.', { details: { operationId: args.operation_id } });
      }
      const inverse = record.rollback;
      if (!inverse || !Array.isArray(inverse.operations) || !inverse.operations.length) {
        throw invalid('That operation recorded no inverse, so it cannot be undone automatically.', { operationId: args.operation_id, tool: record.tool });
      }
      const applied = [];
      const failed = [];
      for (const operation of [...inverse.operations].reverse()) {
        const handler = ctx.rollbackHandlers.get(operation.kind);
        if (!handler) {
          failed.push({ kind: operation.kind, reason: 'no handler registered' });
          continue;
        }
        try {
          applied.push({ kind: operation.kind, result: await handler(operation.payload) });
        } catch (err) {
          failed.push({ kind: operation.kind, reason: err.message });
        }
      }
      if (applied.length) ctx.oplog.markRolledBack(args.operation_id, { by: 'agent' });
      if (ctx.agent && ctx.agent.events) {
        ctx.agent.events.emit('operation.undone', { operationId: args.operation_id, applied: applied.length, failed: failed.length }, { source: 'operations' });
      }
      return { operationId: args.operation_id, tool: record.tool, undone: applied, failed, complete: failed.length === 0 };
    }
  });
}

module.exports = { registerOperationTools };
