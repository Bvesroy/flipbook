const AdmZip = require('adm-zip');

const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function buildEpubFixture(filePath, opts = {}) {
  const zip = new AdmZip();
  zip.addFile('mimetype', Buffer.from('application/epub+zip'));
  zip.addFile('META-INF/container.xml', Buffer.from(`<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`));
  zip.addFile('OEBPS/content.opf', Buffer.from(`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${opts.title || 'Test Book'}</dc:title><meta name="cover" content="cover-img"/></metadata><manifest><item id="cover-img" href="cover.png" media-type="image/png"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`));
  zip.addFile('OEBPS/c1.xhtml', Buffer.from('<html><head><link rel="stylesheet" href="style.css"/></head><body><p>Chapter one</p></body></html>'));
  zip.addFile('OEBPS/c2.xhtml', Buffer.from('<html><body><p>Chapter two</p><img src="cover.png"/></body></html>'));
  zip.addFile('OEBPS/style.css', Buffer.from('p { color: red; }'));
  zip.addFile('OEBPS/cover.png', PNG_1PX);
  zip.writeZip(filePath);
}

module.exports = { buildEpubFixture, PNG_1PX };
