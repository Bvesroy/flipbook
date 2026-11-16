const fs = require('node:fs');
const path = require('node:path');
const AdmZip = require('adm-zip');

function parseEpub(epubPath) {
  let entries;
  try {
    const zip = new AdmZip(epubPath);
    entries = {};
    for (const entry of zip.getEntries()) {
      if (!entry.isDirectory) entries[entry.entryName] = entry.getData();
    }
  } catch (err) {
    throw new Error('Not an EPUB: cannot read zip: ' + err.message);
  }
  const container = entries['META-INF/container.xml'];
  if (!container) throw new Error('Not an EPUB: missing META-INF/container.xml');
  const rootfile = /<rootfile[^>]*full-path="([^"]+)"/i.exec(container.toString('utf8'));
  if (!rootfile) throw new Error('Not an EPUB: container.xml has no OPF rootfile');
  const opfPath = rootfile[1];
  const opfXml = entries[opfPath].toString('utf8');
  const dir = opfPath.replace(/[^/]*$/, '');
  const resolve = (href) => path.posix.normalize(dir + href).replace(/^\.?\//, '');

  const titleMatch = /<dc:title[^>]*>([^<]*)<\/dc:title>/i.exec(opfXml);
  const title = titleMatch ? titleMatch[1].trim() : null;

  const coverMeta = /<meta\s+name="cover"\s+content="([^"]+)"/i.exec(opfXml)
    || /<meta\s+content="([^"]+)"\s+name="cover"/i.exec(opfXml);

  const manifest = {};
  const manifestRe = /<item\s+([^>]*)\/>/gi;
  let m;
  while ((m = manifestRe.exec(opfXml))) {
    const attrs = m[1];
    const id = /id="([^"]+)"/i.exec(attrs);
    const href = /href="([^"]+)"/i.exec(attrs);
    const mediaType = /media-type="([^"]+)"/i.exec(attrs);
    if (id && href) manifest[id[1]] = { href: href[1], mediaType: mediaType ? mediaType[1] : '' };
  }

  const spine = [];
  const spineRe = /<itemref[^>]*idref="([^"]+)"/gi;
  let s;
  while ((s = spineRe.exec(opfXml))) {
    const item = manifest[s[1]];
    if (!item || item.mediaType !== 'application/xhtml+xml') continue;
    const key = resolve(item.href);
    const html = entries[key];
    if (html) spine.push({ href: key, html: html.toString('utf8') });
  }

  let coverKey = null;
  if (coverMeta && manifest[coverMeta[1]]) coverKey = resolve(manifest[coverMeta[1]].href);

  return { title, spine, coverKey, entries, resolve };
}

function buildPaginationFiles(epubPath, outDir) {
  const parsed = parseEpub(epubPath);
  const root = path.resolve(outDir);
  for (const [key, data] of Object.entries(parsed.entries)) {
    const dest = path.resolve(root, key);
    // Archive entry names are attacker-controlled. Refuse anything that resolves
    // outside the pagination directory rather than trusting a lexical normalise.
    if (dest !== root && !dest.startsWith(root + path.sep)) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
  }
  const styles = new Set();
  const styleRe = /<link[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/gi;
  for (const chapter of parsed.spine) {
    let l;
    while ((l = styleRe.exec(chapter.html))) {
      const key = parsed.resolve(l[1]);
      if (parsed.entries[key]) styles.add(parsed.entries[key].toString('utf8'));
    }
  }
  const parts = [];
  for (const chapter of parsed.spine) {
    const body = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(chapter.html);
    parts.push(`<section class="chapter">${body ? body[1] : chapter.html}</section>`);
  }
  const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
html, body { margin: 0; padding: 0; }
.chapter { page-break-after: always; }
.chapter:last-child { page-break-after: auto; }
img { max-width: 100%; }
${[...styles].join('\n')}
</style>
</head>
<body>
${parts.join('\n')}
</body>
</html>`;
  fs.writeFileSync(path.join(outDir, 'index.html'), html);
  return path.join(outDir, 'index.html');
}

module.exports = { parseEpub, buildPaginationFiles };
