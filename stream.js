// Shim, not a copy.
//
// The application lives in `main/`. This file used to be a full duplicate of
// `main/stream.js` and drifted out of date (it was missing the body-stream
// transport entirely), so anything that required it got the old, slow path.
// Keeping one implementation is the only way that stays true; this forwards.
module.exports = require('./main/stream.js');
