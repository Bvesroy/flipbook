/**
 * main/mcp/ipc.js
 *
 * The renderer's view of the MCP surface: status, the connection details it
 * should show, permission changes and token rotation. This is the only place a
 * window can change the policy — an agent cannot grant itself anything.
 */

'use strict';

const fs = require('node:fs');

function registerMcpIpc({ ipcMain, service, log = () => {} } = {}) {
  if (!ipcMain) throw new Error('registerMcpIpc needs an ipcMain');
  if (!service) throw new Error('registerMcpIpc needs an MCP service');

  const guard = (fn) => async (...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (err) {
      log(`[mcp] ipc failed: ${err && err.message}`);
      return { ok: false, error: { message: (err && err.message) || 'The MCP request failed.', code: (err && err.code) || 'INTERNAL' } };
    }
  };

  ipcMain.handle('mcp:status', guard(() => service.status()));

  ipcMain.handle('mcp:connection', guard(() => service.connectionInfo()));

  ipcMain.handle('mcp:config', guard(() => {
      const config = service.config.get();
      return {
        ...config,
        file: service.config.file,
        runtime: service.status()
      };
  }));

  ipcMain.handle('mcp:setConfig', guard(async (patch) => {
      if (!patch || typeof patch !== 'object') throw new Error('A configuration patch object is required.');
      const next = service.updateConfig(patch);
      // A transport change is not retroactive: restart so the new host or port
      // is actually in force instead of merely stored.
      const transportKeys = patch.transport || patch.enabled !== undefined;
      if (transportKeys) {
        await service.stop();
        await service.start();
      }
      return { config: service.config.get(), runtime: service.status(), restarted: Boolean(transportKeys), previous: next };
  }));

  // One channel per call, on one line per registration: the integration audit
  // resolves channels by reading the source, and a name on its own line is a
  // name it cannot see.
  ipcMain.handle('mcp:setPermissions', guard(async (permissions) => {
      const patch = {};
      if (permissions && typeof permissions.mode === 'string') patch.permissions = { mode: permissions.mode };
      if (permissions && permissions.grants && typeof permissions.grants === 'object') {
        patch.permissions = { ...(patch.permissions || {}), grants: permissions.grants };
      }
      if (!Object.keys(patch).length) throw new Error('Supply permissions.mode and/or permissions.grants.');
      service.updateConfig(patch);
      return service.status();
  }));

  ipcMain.handle('mcp:rotateToken', guard(async () => {
    const status = service.rotateToken();
    await service.stop();
    await service.start();
    return { status, connection: service.connectionInfo() };
  }));

  ipcMain.handle('mcp:operations', guard((options = {}) =>
      service.oplog.list({
        limit: Math.min(500, Math.max(1, Number(options.limit) || 50)),
        offset: Math.max(0, Number(options.offset) || 0),
        tool: options.tool || null,
        status: options.status || null,
        ok: options.onlyFailed ? false : null
      })
  ));

  ipcMain.handle('mcp:operationLogFile', guard(() => ({ file: service.oplog.file, exists: fs.existsSync(service.oplog.file) })));

  ipcMain.handle('mcp:connectionFile', guard(() => {
    const file = service.connectionFile();
    return { file, home: service.homeConnectionFile(), exists: fs.existsSync(file) };
  }));

  ipcMain.handle('mcp:start', guard(async () => {
    await service.start();
    return service.status();
  }));

  ipcMain.handle('mcp:stop', guard(async () => {
    await service.stop();
    return service.status();
  }));

  return { channels: ['mcp:status', 'mcp:connection', 'mcp:config', 'mcp:setConfig', 'mcp:setPermissions', 'mcp:rotateToken', 'mcp:operations', 'mcp:operationLogFile', 'mcp:connectionFile', 'mcp:start', 'mcp:stop'] };
}

module.exports = { registerMcpIpc };
