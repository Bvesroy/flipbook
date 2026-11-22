/* ============================================================================
   Settings: value coercion and validation.

   Two jobs, and they are different:

     - `coerceValue` turns whatever arrived over IPC (a string from a form, a
       number from a slider, a boolean from a toggle) into the type the
       descriptor declares, or refuses it with a message a person can read.
     - `validateDescriptor` checks that a descriptor is well formed *before* it
       is registered. A descriptor whose own default fails its own validator is
       how a settings system starts life with a broken default, so the registry
       refuses it at boot rather than discovering it in the field.

   No setting may be stored in a shape its descriptor does not declare. That is
   the whole reason this file exists: the rest of the app treats the settings
   value as already correct.
   ========================================================================== */

// Lowercase segments, camelCase inside a segment, at least two segments:
// `reader.pageTurn.speed`. The first character of every segment is a letter, so
// ids never collide with a numeric range or a bare version string.
const ID_PATTERN = /^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*){1,4}$/;

const TYPES = ['boolean', 'string', 'number', 'enum', 'array', 'object'];

/** Settings ids are permanent identifiers, so they are checked strictly. */
function isValidId(id) {
  return typeof id === 'string' && ID_PATTERN.test(id);
}

function isPlainObject(value) {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function describe(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'a list';
  switch (typeof value) {
    case 'boolean':
      return 'true or false';
    case 'number':
      return 'a number';
    case 'string':
      return `"${value.length > 40 ? value.slice(0, 40) + '…' : value}"`;
    case 'object':
      return 'an object';
    default:
      return typeof value;
  }
}

/** Turn a raw value into the declared type, or return a user-facing reason. */
function coerceValue(descriptor, raw) {
  const type = descriptor.type;
  if (raw === undefined) return { ok: true, value: descriptor.default };

  switch (type) {
    case 'boolean': {
      if (typeof raw === 'boolean') return { ok: true, value: raw };
      if (raw === 'true' || raw === 1 || raw === '1') return { ok: true, value: true };
      if (raw === 'false' || raw === 0 || raw === '0') return { ok: true, value: false };
      return { ok: false, message: `${descriptor.name} must be on or off, not ${describe(raw)}.` };
    }

    case 'number': {
      const number = typeof raw === 'number' ? raw : Number(String(raw).trim());
      if (!Number.isFinite(number)) {
        return { ok: false, message: `${descriptor.name} must be a number, not ${describe(raw)}.` };
      }
      const range = descriptor.range || {};
      if (range.integer && !Number.isInteger(number)) {
        return { ok: false, message: `${descriptor.name} must be a whole number.` };
      }
      if (typeof range.min === 'number' && number < range.min) {
        return { ok: false, message: `${descriptor.name} cannot be below ${range.min}${range.unit || ''}.` };
      }
      if (typeof range.max === 'number' && number > range.max) {
        return { ok: false, message: `${descriptor.name} cannot be above ${range.max}${range.unit || ''}.` };
      }
      const step = range.step;
      const value = range.integer || step === 1 ? Math.round(number) : number;
      return { ok: true, value };
    }

    case 'enum': {
      const options = descriptor.options || [];
      const match = options.find((option) => option.value === raw || String(option.value) === String(raw));
      if (!match) {
        const allowed = options.map((option) => option.label || String(option.value)).join(', ');
        return { ok: false, message: `${descriptor.name} must be one of: ${allowed}.` };
      }
      return { ok: true, value: match.value };
    }

    case 'string': {
      if (typeof raw === 'string') return { ok: true, value: raw };
      if (raw == null) return { ok: true, value: '' };
      return { ok: false, message: `${descriptor.name} must be text, not ${describe(raw)}.` };
    }

    case 'array': {
      if (!Array.isArray(raw)) {
        return { ok: false, message: `${descriptor.name} must be a list, not ${describe(raw)}.` };
      }
      return { ok: true, value: raw.slice() };
    }

    case 'object': {
      if (!isPlainObject(raw)) {
        return { ok: false, message: `${descriptor.name} must be an object, not ${describe(raw)}.` };
      }
      return { ok: true, value: { ...raw } };
    }

    default:
      return { ok: false, message: `${descriptor.name} has unknown type "${type}".` };
  }
}

/** Coerce, then run the descriptor's own rule. Returns `{ ok, value }` or `{ ok:false, message }`. */
function validateValue(descriptor, raw) {
  const coerced = coerceValue(descriptor, raw);
  if (!coerced.ok) return coerced;

  if (typeof descriptor.validate === 'function') {
    let verdict;
    try {
      verdict = descriptor.validate(coerced.value, { descriptor });
    } catch (err) {
      return { ok: false, message: `${descriptor.name} could not be checked: ${err.message}` };
    }
    if (verdict === true || verdict === undefined) return coerced;
    return { ok: false, message: typeof verdict === 'string' ? verdict : `${descriptor.name} is not valid.` };
  }

  return coerced;
}

/**
 * A descriptor is the contract between a feature module and everything else:
 * the row Agent 1 draws, the key the value is stored under, the validator the
 * service runs. A malformed one is a programming error, so this throws with the
 * id in the message instead of skipping silently.
 */
function validateDescriptor(descriptor) {
  if (!isPlainObject(descriptor)) throw new Error('settings descriptor must be an object');
  const id = descriptor.id;
  if (!isValidId(id)) {
    throw new Error(`settings descriptor has an invalid id: ${JSON.stringify(id)}`);
  }

  const fail = (message) => {
    throw new Error(`settings descriptor "${id}": ${message}`);
  };

  if (typeof descriptor.category !== 'string' || !descriptor.category) fail('missing category');
  if (typeof descriptor.name !== 'string' || !descriptor.name) fail('missing name');
  if (typeof descriptor.description !== 'string') fail('missing description');
  if (!TYPES.includes(descriptor.type)) fail(`unknown type "${descriptor.type}"`);
  if (!('default' in descriptor)) fail('missing default');

  if (descriptor.type === 'enum') {
    const options = descriptor.options;
    if (!Array.isArray(options) || options.length === 0) fail('enum needs a non-empty options list');
    const values = options.map((option) => option && option.value);
    if (values.some((value) => value === undefined)) fail('every enum option needs a value');
    if (new Set(values.map(String)).size !== values.length) fail('enum option values must be unique');
    const hasDefault = options.some((option) => option.value === descriptor.default);
    if (!hasDefault) fail('enum default is not one of its options');
  }

  if (descriptor.type === 'number') {
    const range = descriptor.range;
    if (range) {
      if (range.min != null && range.max != null && range.min > range.max) fail('range min is above max');
      if (typeof descriptor.default !== 'number') fail('numeric default must be a number');
      if (range.min != null && descriptor.default < range.min) fail('numeric default is below range min');
      if (range.max != null && descriptor.default > range.max) fail('numeric default is above range max');
    }
  }

  if (descriptor.keywords != null && !Array.isArray(descriptor.keywords)) fail('keywords must be a list');
  if (descriptor.unavailable != null) {
    if (!isPlainObject(descriptor.unavailable) || typeof descriptor.unavailable.reason !== 'string') {
      fail('unavailable needs a reason string');
    }
  }

  // The default must survive the descriptor's own rules.
  const checked = validateValue(descriptor, descriptor.default);
  if (!checked.ok) fail(`default is invalid: ${checked.message}`);

  return true;
}

module.exports = {
  ID_PATTERN,
  TYPES,
  isValidId,
  isPlainObject,
  coerceValue,
  validateValue,
  validateDescriptor
};
