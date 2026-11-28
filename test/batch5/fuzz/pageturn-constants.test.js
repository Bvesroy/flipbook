/* Sacred page-turn invariant (CONTRACT §0.2 / AGENTS.md §4).
   Read document-pane.js as text. No module may alter these literals. */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness');

const EXPECTED_SPEEDS = Object.freeze({ slow: 900, normal: 500, quick: 360, instant: 160 });

test('page-turn constants are untouched', (t) => {
  const snap = H.pageTurnSnapshot();
  t.diagnostic(`file=${snap.file}`);
  t.diagnostic(`seed=0x${H.SEED_MANIFEST.pageTurn.toString(16)}`);
  assert.equal(snap.available, true, `cannot read ${H.PANE_FILE}: ${snap.error}`);
  assert.deepStrictEqual(
    snap.showCover, ['false'],
    `showCover must occur exactly once and be false; got ${H.describe(snap.showCover)}`
  );
  assert.deepStrictEqual(snap.speeds, EXPECTED_SPEEDS,
    `four flip speeds changed: ${H.describe(snap.speeds)}`);
  assert.equal(snap.speedWhitelist, true, "setFlipSpeed whitelist ['slow','normal','quick','instant'] changed");
  assert.equal(snap.swipeDistance, 20, 'swipeDistance changed');
  assert.equal(snap.maxShadowOpacity, 0.7, 'maxShadowOpacity changed');
  assert.equal(snap.minFlipWidth, 40, 'minFlipWidth changed');
  t.diagnostic(`showCover=${H.describe(snap.showCover)} speeds=${H.describe(snap.speeds)} swipeDistance=${snap.swipeDistance} maxShadowOpacity=${snap.maxShadowOpacity} minFlipWidth=${snap.minFlipWidth}`);
});
