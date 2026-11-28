/**
 * main/mcp/tools/sessions.js
 *
 * Agent workspaces: who is talking, under which permission ceiling, and with
 * what budget.
 *
 * A session's profile can only narrow the operator's global mode. Creating a
 * `full` session while the app is read-only yields a read-only session and says
 * so in `requestedProfile` vs `profile`, which is the honest answer rather than
 * a silent elevation.
 */

'use strict';

const { z } = require('zod');

const { CAPABILITIES } = require('../permissions');
const { requireService } = require('../tool-kit');
const { notFound } = require('../errors');

function registerSessionTools(registry, ctx) {
  const sessionsOf = () => requireService({ sessions: ctx.agent && ctx.agent.sessions }, 'sessions', 'sessions');

  registry.tool({
    name: 'create_session',
    title: 'Create an agent session',
    description:
      'Open a named workspace with its own permission ceiling, rate limit and audit trail. Returns the session and a token that identifies it on later calls (as `session_id` or as an HTTP session token).',
    capability: CAPABILITIES.SYSTEM_READ,
    inputSchema: {
      agent_name: z.string().min(1).max(120).describe('Who is connecting, e.g. "claude-code".'),
      agent_version: z.string().max(40).optional(),
      label: z.string().max(200).optional().describe('What this session is for, e.g. "reorganise the physics shelf".'),
      profile: z.enum(['read-only', 'read-write', 'full']).optional().describe('Requested ceiling. Never wider than the app mode.'),
      max_ops_per_minute: z.coerce.number().int().min(1).max(100000).optional(),
      max_concurrent_tasks: z.coerce.number().int().min(1).max(64).optional(),
      ttl_ms: z.coerce.number().int().min(60000).max(2592000000).optional()
    },
    handler: async (args) => {
      const sessions = sessionsOf();
      const created = sessions.create({
        agentName: args.agent_name,
        agentVersion: args.agent_version || null,
        label: args.label || null,
        profile: args.profile || null,
        limits: {
          maxOpsPerMinute: args.max_ops_per_minute,
          maxConcurrentTasks: args.max_concurrent_tasks
        },
        ttlMs: args.ttl_ms || null
      });
      const mode = ctx.config.get().permissions.mode;
      return {
        session: created.session,
        sessionToken: created.token,
        requestedProfile: args.profile || mode,
        profile: created.session.profile,
        narrowed: Boolean(args.profile && args.profile !== created.session.profile),
        usage: 'Send this token as "Authorization: Bearer <sessionToken>" for REST, or pass session_id with each tool call.'
      };
    }
  });

  registry.tool({
    name: 'get_session',
    title: 'Get a session',
    description: 'One session: profile, limits, counters, revision and whether it is revoked.',
    capability: CAPABILITIES.SYSTEM_READ,
    idempotent: true,
    inputSchema: { session_id: z.string().min(3).max(120) },
    handler: async (args) => {
      const sessions = sessionsOf();
      const session = sessions.get(args.session_id);
      if (!session) throw notFound(`No session with id ${args.session_id}.`, { sessionId: args.session_id });
      return { session, effectiveProfile: sessions.effectiveProfile(args.session_id) };
    }
  });

  registry.tool({
    name: 'list_sessions',
    title: 'List sessions',
    description: 'Every agent session, with counts and the global permission mode they are measured against.',
    capability: CAPABILITIES.SYSTEM_READ,
    idempotent: true,
    inputSchema: { include_revoked: z.boolean().optional() },
    handler: async (args) => {
      const sessions = sessionsOf();
      return { sessions: sessions.list({ includeRevoked: args.include_revoked !== false }), stats: sessions.stats() };
    }
  });

  registry.tool({
    name: 'update_session',
    title: 'Update a session',
    description:
      'Change a session label, profile or limits. Pass `expected_revision` for optimistic concurrency: if another client changed the session first, the call fails with CONFLICT and returns the current state.',
    capability: CAPABILITIES.SYSTEM_READ,
    inputSchema: {
      session_id: z.string().min(3).max(120),
      label: z.string().max(200).optional(),
      agent_name: z.string().max(120).optional(),
      profile: z.enum(['read-only', 'read-write', 'full']).optional(),
      max_ops_per_minute: z.coerce.number().int().min(1).max(100000).optional(),
      max_concurrent_tasks: z.coerce.number().int().min(1).max(64).optional(),
      expected_revision: z.coerce.number().int().min(1).optional()
    },
    handler: async (args) => {
      const sessions = sessionsOf();
      const result = sessions.update(
        args.session_id,
        {
          label: args.label,
          agentName: args.agent_name,
          profile: args.profile,
          limits: { maxOpsPerMinute: args.max_ops_per_minute, maxConcurrentTasks: args.max_concurrent_tasks }
        },
        { expectedRevision: args.expected_revision ?? null }
      );
      if (!result.ok && result.reason === 'not-found') throw notFound(`No session with id ${args.session_id}.`, { sessionId: args.session_id });
      if (!result.ok && result.reason === 'conflict') {
        const error = new Error('That session changed since it was read; the update was refused.');
        error.code = 'CONFLICT';
        error.details = { sessionId: args.session_id, current: result.current };
        throw error;
      }
      return { session: result.session, effectiveProfile: sessions.effectiveProfile(args.session_id) };
    }
  });

  registry.tool({
    name: 'revoke_session',
    title: 'Revoke a session',
    description: 'Disable a session permanently. Its token stops resolving and its effective profile collapses to read-only.',
    capability: CAPABILITIES.SYSTEM_ADMIN,
    destructive: true,
    inputSchema: {
      session_id: z.string().min(3).max(120),
      confirm_token: z.string().optional().describe('Token returned by the unconfirmed first call.')
    },
    handler: async (args) => {
      const sessions = sessionsOf();
      const result = sessions.revoke(args.session_id);
      if (!result.ok) throw notFound(`No session with id ${args.session_id}.`, { sessionId: args.session_id });
      return { revoked: true, session: result.session };
    }
  });
}

module.exports = { registerSessionTools };
