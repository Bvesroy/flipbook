'use strict';

// Progressive-search runtime primitives for the unified discovery layer.
// All factories are dependency-injected and safe to require in plain Node.

const { createPool } = require('./pool');
const { createCache } = require('./cache');
const { createBus } = require('./bus');
const { createHttp, HttpError } = require('./http');
const {
  createRateLimiter,
  createLimiter,
  createTokenBucket,
  wait,
  acquire
} = require('./ratelimit');

module.exports = {
  createPool,
  createCache,
  createBus,
  createHttp,
  HttpError,
  createRateLimiter,
  createLimiter,
  createTokenBucket,
  wait,
  acquire
};
