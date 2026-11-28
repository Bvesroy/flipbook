/**
 * main/mcp/tools/files.js
 *
 * The filesystem surface, narrowed to what an agent actually needs: look at the
 * allowed directories, hash a candidate before importing it, hand a PDF over,
 * export one, and find duplicates.
 *
 * There is no delete verb here on purpose. A file leaves Flipbook through
 * `delete_book`, which is confirmed, logged and reversible; nothing in this
 * module can remove anything from disk.
 */

'use strict';

const { z } = require('zod');

const { CAPABILITIES } = require('../permissions');
const { requireService } = require('../tool-kit');
const { notFound } = require('../errors');

const pathArg = (description) => z.string().min(1).max(4000).describe(description);

function registerFileTools(registry, ctx) {
  const filesOf = () => requireService({ files: ctx.agent && ctx.agent.files }, 'files', 'files');

  registry.tool({
    name: 'list_allowed_roots',
    title: 'List allowed directories',
    description: 'The exact directories an agent may read from and write to, and whether each is writable. Anything outside these is refused.',
    capability: CAPABILITIES.SYSTEM_READ,
    idempotent: true,
    inputSchema: {},
    handler: async () => ({ roots: filesOf().describeRoots(), insideRoot: 'Every path argument is realpath-resolved and must sit inside one of these directories.' })
  });

  registry.tool({
    name: 'list_files',
    title: 'List a directory',
    description:
      'List one allowed directory, optionally one or two levels deep. Symlinks are reported but never followed. Hidden files are skipped unless asked for.',
    capability: CAPABILITIES.LIBRARY_READ,
    idempotent: true,
    inputSchema: {
      directory: pathArg('Absolute path inside an allowed directory.'),
      depth: z.coerce.number().int().min(1).max(4).optional(),
      limit: z.coerce.number().int().min(1).max(2000).optional(),
      include_hidden: z.boolean().optional()
    },
    handler: async (args) =>
      filesOf().list(args.directory, { depth: args.depth || 1, limit: args.limit || 500, includeHidden: args.include_hidden === true })
  });

  registry.tool({
    name: 'stat_file',
    title: 'Inspect a file',
    description: 'Size, timestamps, extension, whether it is a readable text format and whether it can be imported as a book.',
    capability: CAPABILITIES.LIBRARY_READ,
    idempotent: true,
    inputSchema: { path: pathArg('Absolute path inside an allowed directory.') },
    handler: async (args) => filesOf().stat(args.path)
  });

  registry.tool({
    name: 'hash_file',
    title: 'Hash a file',
    description: 'SHA-256 of a file with a size/mtime cache. Use it to decide whether a download is already in the library before importing it.',
    capability: CAPABILITIES.LIBRARY_READ,
    idempotent: true,
    inputSchema: { path: pathArg('Absolute path inside an allowed directory.') },
    handler: async (args) => filesOf().hash(args.path)
  });

  registry.tool({
    name: 'read_text_file',
    title: 'Read a text file',
    description: 'Read a text file (txt, md, json, csv, yaml, source code…) up to a byte budget. Refuses binaries; use the PDF tools for documents.',
    capability: CAPABILITIES.LIBRARY_READ,
    idempotent: true,
    inputSchema: {
      path: pathArg('Absolute path inside an allowed directory.'),
      max_bytes: z.coerce.number().int().min(1).max(4194304).optional()
    },
    handler: async (args) => filesOf().readText(args.path, { maxBytes: args.max_bytes || 262144 })
  });

  registry.tool({
    name: 'import_file',
    title: 'Import a file into the library',
    description:
      'Copy a PDF (or epub, cbz, djvu) from an allowed directory into the Flipbook library and index its metadata. The original file is never moved or modified.',
    capability: CAPABILITIES.LIBRARY_IMPORT,
    inputSchema: {
      path: pathArg('Absolute path to the file to import.'),
      folder_id: z.coerce.number().int().positive().optional(),
      title: z.string().max(400).optional(),
      author: z.string().max(400).optional()
    },
    handler: async (args, scoped) => {
      const files = filesOf();
      const info = files.stat(args.path);
      scoped.capture({ kind: 'book.delete-row', payload: { path: info.path } });
      return files.importFile(args.path, { folderId: args.folder_id || null, title: args.title || null, author: args.author || null });
    }
  });

  registry.tool({
    name: 'export_book_file',
    title: 'Export a book file',
    description: 'Copy one book’s file out of the library into an allowed export directory. A copy: the library keeps its file.',
    capability: CAPABILITIES.SYSTEM_EXPORT,
    inputSchema: {
      book_id: z.coerce.number().int().positive(),
      destination: pathArg('Absolute destination path inside an allowed directory.')
    },
    handler: async (args) => {
      const row = ctx.services.store.getBook(args.book_id);
      if (!row) throw notFound(`No book with id ${args.book_id}.`, { bookId: args.book_id });
      return filesOf().exportBook(args.book_id, args.destination);
    }
  });

  registry.tool({
    name: 'create_directory',
    title: 'Create a directory',
    description: 'Create a directory inside an allowed root. Refuses anything that resolves outside one.',
    capability: CAPABILITIES.LIBRARY_MOVE,
    inputSchema: {
      path: pathArg('Absolute directory path inside an allowed directory.'),
      recursive: z.boolean().optional()
    },
    handler: async (args) => filesOf().mkdir(args.path, { recursive: args.recursive !== false })
  });

  registry.tool({
    name: 'move_file',
    title: 'Move or rename a file',
    description: 'Move a file between two allowed locations. The destination must also be inside an allowed root, and an existing file is never silently replaced.',
    capability: CAPABILITIES.LIBRARY_MOVE,
    inputSchema: {
      from: pathArg('Source path.'),
      to: pathArg('Destination path.'),
      overwrite: z.boolean().optional()
    },
    handler: async (args, scoped) => {
      const files = filesOf();
      scoped.capture({ kind: 'filesystem.move-back', payload: { from: args.to, to: args.from } });
      return files.move(args.from, args.to, { overwrite: args.overwrite === true });
    }
  });

  registry.tool({
    name: 'find_duplicates',
    title: 'Find duplicate files',
    description:
      'Group library books by content hash and report every group with more than one member. This is the reliable way to answer "is this already in the library" for files that were renamed.',
    capability: CAPABILITIES.LIBRARY_READ,
    idempotent: true,
    inputSchema: {
      scope: z.enum(['library', 'all']).optional(),
      limit: z.coerce.number().int().min(1).max(20000).optional()
    },
    handler: async (args) => filesOf().duplicates({ scope: args.scope || 'library', limit: args.limit || 2000 })
  });
}

module.exports = { registerFileTools };
