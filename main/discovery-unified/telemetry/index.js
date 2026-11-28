'use strict';

// Barrel for the FDE telemetry layer. Additive only; no side effects at import.

const events = require('./events');
const metrics = require('./metrics');

module.exports = {
  createTelemetry: events.createTelemetry,
  redact: events.redact,
  redactString: events.redactString,
  redactError: events.redactError,
  isSensitiveKey: events.isSensitiveKey,
  createMetrics: metrics.createMetrics,
};
