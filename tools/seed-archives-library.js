// Seed a throwaway Flipbook library for tools/archives-verify.js.
//
//   ELECTRON_RUN_AS_NODE=1 <electron> tools/seed-archives-library.js <userDataDir>
//
// Creates `<userDataDir>/flipbook.db` with five genuinely readable PDFs whose
// text falls into five different subjects, so the built-in analyzer has
// something real to classify and Archives has more than one category to group.

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { PDFDocument } = require(path.join(ROOT, 'node_modules', 'pdf-lib'));

const DOCUMENTS = [
  ['genetics', 'Molecular Genetics and Genomics', 'DNA, RNA, heredity, genes, chromosomes, cells and organisms.'],
  ['rome', 'Ancient History of Rome', 'Historical civilization, republic, empire, revolution and antiquity.'],
  ['linear', 'Linear Algebra and Geometry', 'Matrices, vector spaces, eigenvalues, topology, proofs and theorems.'],
  ['thermo', 'Thermodynamics and Entropy', 'Heat, work, statistical mechanics, energy, entropy and equilibrium.'],
  ['astro', 'Astrophysics and Cosmology', 'Stars, galaxies, redshift, gravity and the expansion of the universe.']
];

async function main() {
  const target = process.argv[2];
  if (!target) {
    process.stderr.write('usage: seed-archives-library.js <userDataDir>\n');
    return 1;
  }
  const libraryDir = path.join(target, 'library');
  fs.mkdirSync(libraryDir, { recursive: true });

  const { createStore } = require(path.join(ROOT, 'main', 'store'));
  const store = createStore(path.join(target, 'flipbook.db'));

  const ids = {};
  for (const [name, title, body] of DOCUMENTS) {
    const doc = await PDFDocument.create();
    const page = doc.addPage([420, 560]);
    page.drawText(title, { x: 32, y: 500, size: 15 });
    page.drawText(body, { x: 32, y: 470, size: 10 });
    page.drawText(body, { x: 32, y: 450, size: 10 });
    const dest = path.join(libraryDir, name + '.pdf');
    fs.writeFileSync(dest, await doc.save());
    ids[name] = store.addBook({
      title,
      author: 'Archive Fixture',
      path: dest,
      sizeBytes: fs.statSync(dest).size,
      source: 'local'
    });
  }

  fs.writeFileSync(path.join(target, 'seeded-archives.json'), JSON.stringify(ids, null, 2));
  process.stdout.write(`seeded ${Object.keys(ids).length} books in ${target}\n`);
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    process.stderr.write(`seed failed: ${err && err.stack ? err.stack : err}\n`);
    process.exit(1);
  });