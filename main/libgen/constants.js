const DEFAULT_MIRRORS = [
  'https://libgen.li',
  'https://libgen.vg',
  'https://libgen.bz',
  'https://libgen.gl'
];

const TOPICS = {
  all: ['l', 'f', 'c', 'a', 'm', 'r', 's'],
  libgen: ['l'],
  fiction: ['f'],
  comics: ['c'],
  articles: ['a'],
  magazines: ['m'],
  standards: ['s']
};

const SEARCH_COLUMNS = {
  all: ['t', 'a', 's', 'y', 'p', 'i'],
  title: ['t'],
  author: ['a'],
  isbn: ['i'],
  publisher: ['p'],
  year: ['y']
};

const SEARCH_OBJECTS = ['f', 'e', 's', 'a', 'p', 'w'];

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SEARCH_TIMEOUT_MS = 15_000;
const ADS_TIMEOUT_MS = 15_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const PROBE_TIMEOUT_MS = 8_000;
const MAX_CONCURRENT_DOWNLOADS = 2;

module.exports = {
  DEFAULT_MIRRORS,
  TOPICS,
  SEARCH_COLUMNS,
  SEARCH_OBJECTS,
  USER_AGENT,
  SEARCH_TIMEOUT_MS,
  ADS_TIMEOUT_MS,
  DOWNLOAD_TIMEOUT_MS,
  PROBE_TIMEOUT_MS,
  MAX_CONCURRENT_DOWNLOADS
};
