'use strict';

/**
 * Barrel for the federated-search workflow primitives.
 *
 *   const { createSearchWorkflow, createGraphExpansion } =
 *     require('./main/discovery-unified/workflow');
 *
 * Namespaces (`stateMachine`, `graphExpansion`) are also exported so callers can
 * reach the frozen state/event vocabularies without a deep require.
 */

const stateMachine = require('./state-machine');
const graphExpansion = require('./graph-expansion');

module.exports = Object.assign({}, stateMachine, graphExpansion, {
  stateMachine: stateMachine,
  graphExpansion: graphExpansion
});
