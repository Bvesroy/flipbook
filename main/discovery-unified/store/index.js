'use strict';

/**
 * Barrel for the additive unified-discovery storage layer.
 * Pure CommonJS, zero dependencies, no Electron APIs, no file paths.
 *
 *   const { createUnifiedStore, UD_SCHEMA_SQL } = require('./store');
 *   const store = createUnifiedStore({ db });   // db is injected
 *   store.applySchema();
 *   store.cache.set('search', 'k1', { hits: 2 });
 *
 * Migrations are owned by migration-specialist in ./migrations and are
 * deliberately not re-exported here.
 */

const schema = require('./schema');
const unifiedStore = require('./unified-store');

module.exports = {
  // schema
  UD_SCHEMA_SQL: schema.UD_SCHEMA_SQL,
  UD_TABLES: schema.UD_TABLES,
  describeSchema: schema.describeSchema,

  // store
  createUnifiedStore: unifiedStore.createUnifiedStore,
  assertAdditiveSql: unifiedStore.assertAdditiveSql,
  TABLE_DEFS: unifiedStore.TABLE_DEFS
};
