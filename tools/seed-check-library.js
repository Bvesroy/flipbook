// Seed a throwaway Flipbook library for tools/thumbnail-check.js.
//
//   ELECTRON_RUN_AS_NODE=1 <electron> tools/seed-check-library.js <userDataDir>
//
// Creates `<userDataDir>/flipbook.db` with one book per benchmark fixture, each
// copied into `<userDataDir>/library/` so the files are real and stable.

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

async function main() {
  const target = process.argv[2];
  if (!target) {
    process.stderr.write('usage: seed-check-library.js <userDataDir>\n');
    return 1;
  }
  fs.mkdirSync(path.join(target, 'books'), { recursive: true });
  const libraryDir = path.join(target, 'library');
  fs.mkdirSync(libraryDir, { recursive: true });

  const { createStore } = require(path.join(ROOT, 'main', 'store'));
  const { buildFixtures } = require(path.join(ROOT, 'benchmarks', 'thumbnails', 'fixtures'));
  const fx = await buildFixtures();
  const store = createStore(path.join(target, 'flipbook.db'));

  const wanted = ['standard', 'small', 'imageHeavy', 'large', 'landscape', 'tall'];
  const ids = {};
  for (const name of wanted) {
    if (!fx[name]) continue;
    const dest = path.join(libraryDir, `${name}.pdf`);
    fs.copyFileSync(fx[name], dest);
    ids[name] = store.addBook({
      title: `${name[0].toUpperCase()}${name.slice(1)} document`,
      author: 'Benchmark Fixture',
      path: dest,
      sizeBytes: fs.statSync(dest).size,
      source: 'local'
    });
  }
  fs.writeFileSync(path.join(target, 'seeded.json'), JSON.stringify(ids, null, 2));
  process.stdout.write(`seeded ${Object.keys(ids).length} books in ${target}\n`);
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    process.stderr.write(`seed failed: ${err && err.stack ? err.stack : err}\n`);
    process.exit(1);
  });
