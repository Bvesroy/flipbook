/**
 * main/mcp/server.js
 *
 * Builds one MCP server instance bound to a set of Flipbook services.
 *
 * A build is cheap and side-effect free: the HTTP transport builds one per
 * request so concurrent agents cannot share transport state, while tests build
 * one and link it in memory. The services, permission policy and operation log
 * are shared — they are the app's state, not the connection's.
 */

'use strict';

const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');

const { createToolRegistry } = require('./tool-kit');
const { registerLibraryTools } = require('./tools/library');
const { registerCourseTools } = require('./tools/courses');
const { registerPdfTools } = require('./tools/pdf');
const { registerJournalTools } = require('./tools/journal');
const { registerDiscoveryTools } = require('./tools/discovery');
const { registerSystemTools } = require('./tools/system');
const { registerQueryTools } = require('./tools/query');
const { registerTaskTools } = require('./tools/tasks');
const { registerEventTools } = require('./tools/events');
const { registerSessionTools } = require('./tools/sessions');
const { registerFileTools } = require('./tools/files');
const { registerOperationTools } = require('./tools/operations');
const { registerResources } = require('./resources');

const SERVER_INFO = Object.freeze({
  name: 'flipbook',
  version: '1.0.0',
  title: 'FlipBook'
});

const INSTRUCTIONS = [
  'FlipBook exposes its library, courses, PDF text, journals, discovery, filesystem access, background tasks, events and session management over MCP.',
  'Access is read-only unless the operator granted more: call get_app_status first to see which capabilities are in force.',
  'Destructive tools (delete_book, undo_operation, revoke_session) require a confirmation token: call once without one, then re-run with the returned token and identical arguments.',
  'Prefer query_library over paging list_books, preview_operation over guessing, and run_batch over N sequential calls.',
  'Anything that can take longer than a request returns a task id; use wait_for_task or list_events instead of polling.',
  'Every response is JSON: { ok, data, meta } on success and { ok, error: { code, message, hint }, meta } on failure.',
  'No tool needs a screenshot, a mouse position or OCR: pages are addressed by page number and text is returned as text.'
].join(' ');

/**
 * Register every tool module on a registry. Shared by the per-request MCP
 * server and the transport-neutral gateway, so both surfaces expose exactly the
 * same operations.
 *
 * @param {object} registry  from createToolRegistry
 * @param {object} context   shared tool context
 */
function registerAllTools(registry, context) {
  registerLibraryTools(registry, context);
  registerCourseTools(registry, context);
  registerPdfTools(registry, context);
  registerJournalTools(registry, context);
  registerDiscoveryTools(registry, context);
  registerSystemTools(registry, context);
  registerQueryTools(registry, context);
  registerTaskTools(registry, context);
  registerEventTools(registry, context);
  registerSessionTools(registry, context);
  registerFileTools(registry, context);
  registerOperationTools(registry, context);
  registerResources(registry, context);
  return registry;
}

/**
 * @param {object} options
 * @param {object} options.context  shared context (see createContext in service.js)
 * @returns {{ server: McpServer, registry: object }}
 */
function buildMcpServer({ context }) {
  const server = new McpServer(
    { name: SERVER_INFO.name, version: SERVER_INFO.version, title: SERVER_INFO.title },
    { instructions: INSTRUCTIONS }
  );

  const registry = createToolRegistry({ server, context });
  context.registry = registry;

  registerAllTools(registry, context);

  const entries = registry.list();
  context.toolCount = entries.filter((entry) => !String(entry.name).startsWith('resource:')).length;
  context.resourceCount = entries.filter((entry) => String(entry.name).startsWith('resource:')).length;

  return { server, registry };
}

module.exports = { buildMcpServer, registerAllTools, SERVER_INFO, INSTRUCTIONS };
