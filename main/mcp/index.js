/**
 * main/mcp/index.js
 *
 * Public entry point for the MCP surface.
 */

'use strict';

const { createMcpService } = require('./service');
const { registerMcpIpc } = require('./ipc');
const { CAPABILITIES, MODES } = require('./permissions');

module.exports = { createMcpService, registerMcpIpc, CAPABILITIES, MODES };
