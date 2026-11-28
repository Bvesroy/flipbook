/* ============================================================================
   Batch 5 / Feature 49 — handwriting font catalog (main-process mirror).

   Every entry is an open-source licensed family already shipped with Flipbook
   in renderer/assets/fonts/handwriting/ (verified OFL-1.1 or Apache-2.0), or
   an OS-provided system stack. No binary is downloaded or bundled here; the
   renderer registers the existing local binaries through the Font Loading API.
   ========================================================================== */
'use strict';

const FONT_CATALOG = Object.freeze([
  { id: 'clear-natural', family: 'Caveat', style: 'clear', license: 'OFL-1.1', licenseFile: 'renderer/assets/fonts/handwriting/caveat/OFL.txt', systemStack: false },
  { id: 'clear-rounded', family: 'Patrick Hand', style: 'clear', license: 'OFL-1.1', licenseFile: 'renderer/assets/fonts/handwriting/patrick-hand/OFL.txt', systemStack: false },
  { id: 'clear-italic', family: 'Dancing Script', style: 'clear', license: 'OFL-1.1', licenseFile: 'renderer/assets/fonts/handwriting/dancing-script/OFL.txt', systemStack: false },
  { id: 'messy-ink', family: 'Permanent Marker', style: 'messy', license: 'Apache-2.0', licenseFile: 'renderer/assets/fonts/handwriting/permanent-marker/LICENSE.txt', systemStack: false },
  { id: 'messy-marker', family: 'Indie Flower', style: 'messy', license: 'OFL-1.1', licenseFile: 'renderer/assets/fonts/handwriting/indie-flower/OFL.txt', systemStack: false },
  { id: 'chalk', family: 'Architects Daughter', style: 'messy', license: 'OFL-1.1', licenseFile: 'renderer/assets/fonts/handwriting/architects-daughter/OFL.txt', systemStack: false },
  { id: 'brush', family: 'Gloria Hallelujah', style: 'messy', license: 'OFL-1.1', licenseFile: 'renderer/assets/fonts/handwriting/gloria-hallelujah/OFL.txt', systemStack: false },
  { id: 'technical', family: 'Reenie Beanie', style: 'clear', license: 'OFL-1.1', licenseFile: 'renderer/assets/fonts/handwriting/reenie-beanie/OFL.txt', systemStack: false },
  { id: 'system-cursive', family: 'System Cursive', style: 'clear', license: 'System-provided font stack', licenseFile: null, systemStack: true },
  { id: 'system-comic', family: 'System Comic', style: 'messy', license: 'System-provided font stack', licenseFile: null, systemStack: true }
]);

module.exports = { FONT_CATALOG, FONTS: FONT_CATALOG };
