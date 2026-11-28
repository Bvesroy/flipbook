'use strict';

const contracts = require('./contracts');
const schema = require('./schema');
const grounding = require('./grounding');
const { createBatch3Store } = require('./store');
const { createLearn3Service } = require('./service');
const { registerLearn3Ipc } = require('./ipc');

module.exports = {
  contracts,
  schema,
  grounding,
  createBatch3Store,
  createLearn3Service,
  registerLearn3Ipc
};
