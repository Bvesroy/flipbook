/**
 * Type definitions for the FlipBook agent SDK and gateway.
 *
 * Apply them to `main/agent/sdk.js` by adding to a `tsconfig.json`:
 *
 *   { "paths": { "flipbook-sdk": ["./main/agent/sdk.d.ts"] } }
 *
 * or by copying this file next to a consumer's own types. Nothing in the SDK
 * is generated: the method list below is the method list in sdk.js, and every
 * one of them is a named wrapper over `call(operationName, args)`.
 */

export type PermissionMode = 'read-only' | 'read-write' | 'full';

export type Capability =
  | 'library:read'
  | 'library:write'
  | 'library:import'
  | 'library:move'
  | 'library:delete'
  | 'course:read'
  | 'course:write'
  | 'pdf:read'
  | 'pdf:write'
  | 'journal:read'
  | 'journal:write'
  | 'discovery:search'
  | 'discovery:download'
  | 'system:read'
  | 'system:export'
  | 'system:admin';

export type ErrorCode =
  | 'INVALID_ARGUMENT'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'PERMISSION_DENIED'
  | 'CONFIRMATION_REQUIRED'
  | 'CONFIRMATION_INVALID'
  | 'PATH_NOT_ALLOWED'
  | 'LIMIT_EXCEEDED'
  | 'UNAVAILABLE'
  | 'UNREADABLE'
  | 'IO_ERROR'
  | 'DB_ERROR'
  | 'TIMEOUT'
  | 'INTERNAL';

export interface Meta {
  operationId?: string | null;
  durationMs?: number;
  tool?: string;
  capability?: string;
  dryRun?: boolean;
  [key: string]: unknown;
}

export interface Page {
  limit: number;
  offset: number;
  count: number;
  total: number;
  hasMore: boolean;
  nextCursor?: string | null;
}

export interface Hit {
  id: number | string;
  kind: 'book' | 'journal' | 'paper' | string;
  title: string;
  author?: string | null;
  snippet?: string | null;
  page?: number | null;
  score?: number | null;
  why?: string[];
  course?: { id: number; title: string } | null;
  folders?: Array<{ id: number; name: string }>;
  tags?: string[];
  fileType?: string | null;
  formattedDate?: string | null;
  [key: string]: unknown;
}

export interface QueryResult {
  items: Hit[];
  page: Page;
  plan: { query: string; ast?: unknown; fts5?: string | null; excluded?: string[]; filters?: Record<string, unknown> };
  semantic: { requested: boolean; available: boolean; used: boolean; reason?: string | null };
  availability: Record<string, { available: boolean; reason?: string | null }>;
}

export interface TaskRecord {
  taskId: string;
  type: string;
  label: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  progress: number;
  step?: string | null;
  result?: unknown;
  error?: { code?: string; message: string } | null;
  createdAt: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  sessionId?: string | null;
}

export interface EventRecord {
  eventId: string;
  seq: number;
  type: string;
  ts: string;
  taskId: string | null;
  sessionId: string | null;
  source: string;
  payload: unknown;
}

export interface Session {
  sessionId: string;
  agentName: string;
  agentVersion?: string | null;
  label?: string | null;
  profile: PermissionMode;
  limits: { maxOpsPerMinute: number; maxConcurrentTasks: number };
  counters: { operations: number; errors: number };
  revision: number;
  createdAt: string;
  lastSeenAt?: string | null;
  revokedAt?: string | null;
}

export interface GatewayStatus {
  service: string;
  version: string;
  userData: string;
  mode: string;
  permissions: { mode: PermissionMode; granted: Capability[] };
  tools: number;
  resources: number;
  library: { books: number; pages: number; bytes: number } | null;
  operations: Record<string, unknown>;
  tasks: Record<string, unknown>;
  events: Record<string, unknown>;
  sessions: Record<string, unknown>;
  services: Record<string, boolean>;
  limits: Record<string, number>;
  index?: { books: number; indexed: number; pending: number; failed: number; unindexed: number; pageRows: number } | null;
}

export interface ToolDescriptor {
  name: string;
  title: string;
  description: string;
  capability: Capability;
  destructive: boolean;
  annotations?: Record<string, unknown>;
  inputSchema: Record<string, unknown>;
}

export interface ResourceDescriptor {
  name: string;
  uri: string;
  title: string;
  description: string;
  mimeType: string;
  capability: Capability;
}

export interface OperationRecord {
  operationId: string;
  tool: string;
  args: Record<string, unknown>;
  status: 'ok' | 'failed' | 'preview';
  startedAt: string;
  finishedAt?: string | null;
  durationMs: number;
  sessionId?: string | null;
  client?: { name?: string; version?: string } | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  changes?: Array<{ field: string; from: unknown; to: unknown }>;
  rollback?: { operations: Array<{ kind: string; payload: Record<string, unknown> }> } | null;
  rolledBackAt?: string | null;
  error?: { code: string; message: string } | null;
}

export interface BatchStep {
  operation: string;
  args?: Record<string, unknown>;
  idempotency_key?: string;
}

export interface BatchResult {
  batchId: string;
  ok: boolean;
  steps: Array<{
    index: number;
    operation: string;
    ok: boolean;
    operationId?: string | null;
    skipped?: boolean;
    error?: { code: string; message: string } | null;
    data?: unknown;
  }>;
  applied: number;
  failed: number;
  undoHint: string;
}

export class FlipbookError extends Error {
  code: ErrorCode;
  hint: string | null;
  details: unknown;
  retryable: boolean;
}

export interface FlipbookClient {
  readonly FlipbookError: typeof FlipbookError;

  /** Call any operation by name. The escape hatch that proves the rest are aliases. */
  call<T = unknown>(operation: string, args?: Record<string, unknown>): Promise<T>;

  // discovery
  tools(): Promise<ToolDescriptor[]>;
  resources(): Promise<ResourceDescriptor[]>;
  status(): Promise<GatewayStatus>;
  health(): Promise<Partial<GatewayStatus>>;
  can(capability: Capability): Promise<{ capability: Capability; allowed: boolean; mode: PermissionMode }>;

  // search
  search(query: string, options?: {
    fileTypes?: string[];
    folderIds?: number[];
    courseIds?: number[];
    tags?: string[];
    author?: string;
    favorites?: boolean;
    created?: { from?: string; to?: string };
    modified?: { from?: string; to?: string };
    sources?: Array<'library' | 'journals' | 'research'>;
    mode?: 'auto' | 'fulltext' | 'semantic';
    sort?: 'relevance' | 'title' | 'author' | 'created_at' | 'modified_at' | 'last_opened_at' | 'size_bytes' | 'page_count' | 'published_at';
    order?: 'asc' | 'desc';
    limit?: number;
    offset?: number;
    includePageText?: boolean;
  }): Promise<QueryResult>;
  facets(): Promise<{ facets: Record<string, unknown>; semantic: Record<string, unknown> }>;
  explain(query: string, filters?: Record<string, unknown>): Promise<Record<string, unknown>>;
  pageText(bookId: number, page: number): Promise<Record<string, unknown>>;

  // library
  listBooks(options?: { folderId?: number; sort?: string; order?: 'asc' | 'desc'; limit?: number; offset?: number }): Promise<{ books: Array<Record<string, unknown>>; page: Page }>;
  getBook(bookId: number): Promise<Record<string, unknown>>;
  createFolder(name: string, options?: { parentId?: number }): Promise<Record<string, unknown>>;
  moveBook(bookId: number, folderId: number): Promise<Record<string, unknown>>;
  renameBook(bookId: number, title: string): Promise<Record<string, unknown>>;
  deleteBook(bookId: number, confirmationToken?: string): Promise<Record<string, unknown>>;
  organize(options?: Record<string, unknown>): Promise<Record<string, unknown>>;

  // filesystem
  roots(): Promise<{ roots: Array<{ path: string; writable: boolean }> }>;
  listFiles(directory: string, options?: { depth?: number; limit?: number }): Promise<Record<string, unknown>>;
  statFile(path: string): Promise<Record<string, unknown>>;
  hashFile(path: string): Promise<{ sha256: string; bytes: number; cached: boolean }>;
  importFile(path: string, options?: { folderId?: number; title?: string; author?: string }): Promise<{ imported: boolean; bookId: number; index?: unknown }>;
  exportBook(bookId: number, destination: string): Promise<Record<string, unknown>>;
  duplicates(options?: { scope?: 'library' | 'all'; limit?: number }): Promise<Record<string, unknown>>;

  // courses and journals
  listCourses(options?: { limit?: number }): Promise<Record<string, unknown>>;
  getCourse(courseId: number): Promise<Record<string, unknown>>;
  createCourse(options: Record<string, unknown>): Promise<Record<string, unknown>>;
  listJournals(options?: { limit?: number; offset?: number }): Promise<Record<string, unknown>>;
  searchJournals(query: string, options?: { limit?: number }): Promise<Record<string, unknown>>;
  createJournal(options: Record<string, unknown>): Promise<Record<string, unknown>>;

  // discovery
  searchPapers(query: string, options?: { limit?: number; source?: string }): Promise<Record<string, unknown>>;
  getPaper(paperId: string): Promise<Record<string, unknown>>;
  downloadPaper(paperId: string): Promise<Record<string, unknown>>;

  // pdf
  pdfMetadata(bookId: number): Promise<Record<string, unknown>>;
  pdfPages(bookId: number, options?: { from?: number; to?: number; limit?: number }): Promise<Record<string, unknown>>;
  pdfText(bookId: number, pages: number[]): Promise<Record<string, unknown>>;
  searchPdf(bookId: number, query: string, options?: { limit?: number }): Promise<Record<string, unknown>>;
  annotate(bookId: number, annotation: Record<string, unknown>): Promise<Record<string, unknown>>;

  // work
  tasks(options?: { status?: TaskRecord['status']; type?: string; limit?: number; offset?: number }): Promise<{ tasks: TaskRecord[] }>;
  task(taskId: string): Promise<TaskRecord>;
  waitForTask(taskId: string, timeoutMs?: number): Promise<TaskRecord>;
  cancelTask(taskId: string, confirmationToken?: string): Promise<TaskRecord>;
  indexLibrary(options?: { limit?: number; maxPagesPerBook?: number; metadataOnly?: boolean }): Promise<{ taskId?: string; queued: number; coverage: Record<string, number> }>;
  indexStatus(bookId?: number): Promise<Record<string, unknown>>;

  // events
  events(options?: { since?: number; limit?: number; types?: string[] }): Promise<{ events: EventRecord[]; lastSeq: number; nextSince: number }>;
  streamInfo(): Promise<Record<string, unknown>>;
  waitForEvent(type: string, options?: { timeoutMs?: number; taskId?: string; sessionId?: string }): Promise<EventRecord | null>;
  followEvents(options?: { since?: number; types?: string[] }, onEvent?: (event: EventRecord) => void): Promise<{ stop: () => void; pump: () => Promise<void> }>;

  // sessions
  createSession(options: { agent_name: string; agent_version?: string; label?: string; profile?: PermissionMode; ttl_ms?: number }): Promise<{ session: Session; sessionToken: string; profile: PermissionMode; narrowed: boolean }>;
  getSession(sessionId: string): Promise<{ session: Session; effectiveProfile: PermissionMode }>;
  listSessions(): Promise<{ sessions: Session[]; stats: Record<string, unknown> }>;
  updateSession(sessionId: string, patch: { label?: string; profile?: PermissionMode; expected_revision?: number }): Promise<{ session: Session }>;
  revokeSession(sessionId: string, confirmationToken?: string): Promise<Record<string, unknown>>;

  // operations
  operations(options?: { limit?: number; offset?: number; tool?: string; status?: string }): Promise<{ operations: OperationRecord[] }>;
  operation(operationId: string): Promise<{ operation: OperationRecord; reversible: boolean }>;
  undo(operationId: string, confirmationToken?: string): Promise<Record<string, unknown>>;
  preview(operation: string, args?: Record<string, unknown>): Promise<Record<string, unknown>>;
  batch(steps: BatchStep[], options?: { stopOnError?: boolean; dryRun?: boolean }): Promise<BatchResult>;
  log(options?: Record<string, unknown>): Promise<Record<string, unknown>>;
}

export function createFlipbookClient(options: { url: string; token: string; timeoutMs?: number }): FlipbookClient;

export function createLocalFlipbookClient(options?: { userData?: string | null; mode?: PermissionMode; log?: (message: string) => void }): {
  kind: 'local';
  userData: string;
  close: () => void;
  call<T = unknown>(operation: string, args?: Record<string, unknown>): Promise<T>;
  tools(): Promise<ToolDescriptor[]>;
  resources(): Promise<ResourceDescriptor[]>;
  status(): Promise<GatewayStatus>;
  health(): Promise<Partial<GatewayStatus>>;
  search(query: string, options?: Record<string, unknown>): Promise<QueryResult>;
  getBook(bookId: number): Promise<Record<string, unknown>>;
  importFile(path: string, options?: { folderId?: number }): Promise<Record<string, unknown>>;
  indexLibrary(options?: Record<string, unknown>): Promise<Record<string, unknown>>;
  operations(options?: Record<string, unknown>): Promise<{ operations: OperationRecord[] }>;
};
