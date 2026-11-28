/* PK i18n - classic script, no dependencies, no network. */
(function (root) {
  'use strict';

  var has = function (obj, key) {
    return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
  };

  var catalog = root && root.PK_LOCALES && typeof root.PK_LOCALES === 'object'
    ? root.PK_LOCALES
    : undefined;

  var language = '';
  if (typeof navigator !== 'undefined' && navigator && navigator.language) {
    language = String(navigator.language);
  }

  var currentLocale = 'en';
  if (catalog && language) {
    if (has(catalog, language)) {
      currentLocale = language;
    } else {
      var base = language.split(/[-_]/)[0];
      if (base && has(catalog, base)) {
        currentLocale = base;
      }
    }
  }

  var bundle = catalog && has(catalog, currentLocale) ? catalog[currentLocale] : undefined;

  function setLocale(locale) {
    if (locale === null || locale === undefined || locale === '') return currentLocale;
    if (!catalog || !has(catalog, locale)) return currentLocale;
    var next = catalog[locale];
    if (!next) return currentLocale;
    currentLocale = String(locale);
    bundle = next;
    return currentLocale;
  }

  function lookup(key) {
    if (!key || typeof key !== 'string') return null;
    if (bundle && has(bundle, key)) return bundle[key];
    if (bundle && key.indexOf('.') !== -1) {
      var parts = key.split('.');
      var node = bundle;
      for (var i = 0; i < parts.length; i++) {
        if (!node || typeof node !== 'object' || !has(node, parts[i])) return null;
        node = node[parts[i]];
      }
      if (node !== null && typeof node !== 'object') return node;
    }
    return null;
  }

  function t(key, vars) {
    var value = lookup(key);
    if (value === null || value === undefined) return key;
    var text = String(value);
    if (vars && typeof vars === 'object') {
      text = text.replace(/\{([A-Za-z0-9_]+)\}/g, function (match, name) {
        return has(vars, name) ? String(vars[name]) : match;
      });
    }
    return text;
  }

  var GRANULARITY = {
    day: { year: 'numeric', month: 'short', day: 'numeric' },
    week: { month: 'short', day: 'numeric' },
    month: { year: 'numeric', month: 'long' },
    longTerm: { year: 'numeric' },
    year: { year: 'numeric' },
    time: { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }
  };

  function formatDate(iso, granularity) {
    if (iso === null || iso === undefined || iso === '') return '';
    if (!(iso instanceof Date) && typeof iso !== 'string' && typeof iso !== 'number') return '';
    var date = iso instanceof Date ? iso : new Date(iso);
    if (!isFinite(date.getTime())) return '';
    var options = has(GRANULARITY, granularity)
      ? GRANULARITY[granularity]
      : { year: 'numeric', month: 'short', day: 'numeric' };
    try {
      return new Intl.DateTimeFormat(currentLocale, options).format(date);
    } catch (e) {
      return '';
    }
  }

  function formatNumber(n) {
    var value = typeof n === 'number' ? n : Number(n);
    if (!Number.isFinite(value)) return '-';
    try {
      return new Intl.NumberFormat(currentLocale, { maximumFractionDigits: 2 }).format(value);
    } catch (e) {
      return String(value);
    }
  }

  root.PK_I18N = {
    t: t,
    setLocale: setLocale,
    get locale() { return currentLocale; },
    formatDate: formatDate,
    formatNumber: formatNumber
  };
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
