# Extract all (folder PDFs into the library)

The **Extract all** button in the Folders section turns the PDFs behind your
registered folders into real library books. It sits in the Folders navgroup
header, next to the add-folder control, and is labelled *Extract all*.

## What it does

Clicking it imports every readable PDF from every registered folder as a real
book row — not just a derived preview. This covers:

- Local folders, walked recursively, so PDFs in nested subfolders are included.
- Cloud folders, listed through the folder link; only files the app can read are
  imported, and their subfolders are walked too.
- Dotfiles are skipped, and the same file is imported only once. Books already in
  the library are recognised and counted as already present rather than added
  again.

When the run finishes, a summary is shown: how many books were imported, how many
were already in the library, how many could not be imported, and whether any
folder was truncated.

## Nothing is removed

Extraction is additive and idempotent:

- Folder links stay in place. Links are never removed or unregistered.
- Source PDFs are never deleted or moved. Local files and cloud documents are left
  exactly where they are.
- Re-running **Extract all** is safe. PDFs already in the library are reported as
  *already in library* and are reused rather than duplicated.

## Where the books appear

Imported books are ordinary library rows, so they show up everywhere a normal
book does:

- **All Books** — and the sidebar's All Books count updates after the run.
- **Explorer / Finder** — the books appear in the library file view.
- **Categories** — each book is filed under a category named after the folder it
  came from. The category is reused if it already exists, or created if not. This
  is additive: any categories a book already had are preserved.

## Auto-organize

If auto-organize is enabled, it still runs after an extraction that imported new
books. Auto-organize is opt-in and only affects rows that have no category, so it
does not rearrange books that extraction already filed under a folder category.

## Limits, stated plainly

These ceilings are safety bounds for a single run, not a target — an ordinary
folder tree never comes close to them. They are overridable via `limits`:

| Limit | Ceiling |
| --- | --- |
| Depth of folder nesting (`maxDepth`) | 24 levels |
| Folders per level (`maxFoldersPerLevel`) | 1,000 |
| Files per folder (`maxFilesPerFolder`) | 10,000 |
| Books per run (`maxBooks`) | 50,000 |
| Time budget (`budgetMs`) | 3,600,000 ms (1 hour) |

A run that hits one of these reports `truncated` and names the specific ceiling
in the toast through `limitsHit` (for example `maxDepth` or
`maxFoldersPerLevel:1000`), so you know which limit to raise. The ceiling stops
discovery only — every file already collected is still imported, and undiscovered
files are left for a later run. Output is ordered deterministically by title.

Re-running **Extract all** is idempotent and resumes by skipping PDFs already
imported: those are reported as *already in library* and reused, never duplicated.
The next run picks up what a ceiling left out.

## Troubleshooting

- **A file could not be imported.** It is counted in the *could not be imported*
  total with its folder, name, path and the reason it failed. Unreadable cloud
  files are skipped rather than imported. Re-running after access is restored
  picks them up; books already present are not duplicated.
- **Some folders were truncated.** A limit above was reached. Narrow the folder
  set or move some PDFs out of the deep or oversized folders, then run **Extract
  all** again — later runs pick up what was left out, and existing books are
  reused.
