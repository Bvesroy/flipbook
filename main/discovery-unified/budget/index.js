'use strict';

/** Barrel for the discovery budget subsystem. CommonJS, zero dependencies. */

const quotas = require('./quotas');
const presets = require('./presets');

module.exports = Object.assign({}, quotas, presets, {
  presets: presets.PRESETS,
  createDesktopBudget(extra) {
    return quotas.createBudget({
      limits: presets.withOverrides(presets.DEFAULT_PRESET, extra && extra.limits),
      signal: extra && extra.signal
    });
  }
});
