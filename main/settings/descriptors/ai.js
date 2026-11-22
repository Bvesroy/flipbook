/* ============================================================================
   Settings descriptors: Flipbook AI.

   The AI service (`main/ai/*`) keeps its own settings table for provider
   credentials and model choices; these descriptors are the *preferences* that
   service already honours, promoted so they appear in the settings programme
   instead of only in the AI panel. API keys are never a setting: they live in
   the credentials store and are excluded from every export.
   ========================================================================== */

const aiDescriptors = [
  {
    id: 'ai.provider',
    category: 'ai',
    group: 'Model',
    name: 'Provider',
    description: 'Which local or hosted model answers questions about a document.',
    type: 'enum',
    options: [
      { value: 'ollama', label: 'Ollama, on this Mac' },
      { value: 'openai', label: 'OpenAI' },
      { value: 'opencode', label: 'OpenCode gateway' }
    ],
    default: 'ollama',
    keywords: ['provider', 'model', 'ollama', 'openai', 'local', 'llm'],
    apply: 'apply-ai',
    owner: 'agent4',
    unavailable: { reason: "Nothing in this build reads this value: the AI features use the configured local model, and their index policy and retrieval sizes are fixed in code." }
  },
  {
    id: 'ai.streaming',
    category: 'ai',
    group: 'Model',
    name: 'Stream the answer',
    description: 'Show words as they arrive instead of waiting for the whole reply.',
    type: 'boolean',
    default: true,
    keywords: ['streaming', 'typewriter', 'tokens', 'latency'],
    apply: 'apply-ai',
    owner: 'agent4',
    unavailable: { reason: "Nothing in this build reads this value: the AI features use the configured local model, and their index policy and retrieval sizes are fixed in code." }
  },
  {
    id: 'ai.retrieval.topK',
    category: 'ai',
    group: 'Retrieval',
    name: 'Passages per answer',
    description: 'How many passages from the book may be given to the model.',
    type: 'number',
    range: { min: 1, max: 20, step: 1, integer: true },
    default: 6,
    keywords: ['top k', 'passages', 'retrieval', 'context', 'chunks'],
    apply: 'apply-ai',
    owner: 'agent4',
    unavailable: { reason: "Nothing in this build reads this value: the AI features use the configured local model, and their index policy and retrieval sizes are fixed in code." }
  },
  {
    id: 'ai.retrieval.maxContextChars',
    category: 'ai',
    group: 'Retrieval',
    name: 'Context budget',
    description: 'Largest amount of book text a single question may send.',
    type: 'number',
    range: { min: 2000, max: 120000, step: 1000, integer: true, unit: ' chars' },
    default: 24000,
    keywords: ['context', 'budget', 'tokens', 'cost', 'limit'],
    apply: 'apply-ai',
    owner: 'agent4',
    unavailable: { reason: "Nothing in this build reads this value: the AI features use the configured local model, and their index policy and retrieval sizes are fixed in code." }
  },
  {
    id: 'ai.retrieval.citations',
    category: 'ai',
    group: 'Retrieval',
    name: 'Always cite pages',
    description: 'Require every answer to name the pages it came from.',
    type: 'boolean',
    default: true,
    keywords: ['citations', 'pages', 'references', 'sources', 'proof'],
    apply: 'apply-ai',
    owner: 'agent4',
    unavailable: { reason: "Nothing in this build reads this value: the AI features use the configured local model, and their index policy and retrieval sizes are fixed in code." }
  },
  {
    id: 'ai.knowledge.external',
    category: 'ai',
    group: 'Sources',
    name: 'Allow sources outside the book',
    description: 'Let an answer use research sources as well as the open document.',
    type: 'boolean',
    default: false,
    keywords: ['external', 'web', 'research', 'knowledge', 'grounding'],
    apply: 'apply-ai',
    owner: 'agent4',
    unavailable: { reason: "Nothing in this build reads this value: the AI features use the configured local model, and their index policy and retrieval sizes are fixed in code." }
  },
  {
    id: 'ai.index.autoBuild',
    category: 'ai',
    group: 'Indexing',
    name: 'Index books when opened',
    description: 'Build the searchable index for a book the first time you open it.',
    type: 'boolean',
    default: true,
    keywords: ['index', 'embed', 'chunks', 'background', 'auto'],
    apply: 'apply-ai',
    owner: 'agent4',
    unavailable: { reason: "Nothing in this build reads this value: the AI features use the configured local model, and their index policy and retrieval sizes are fixed in code." }
  },
  {
    id: 'ai.index.ocr',
    category: 'ai',
    group: 'Indexing',
    name: 'Read scanned pages',
    description: 'Use OCR on pages that have no text layer, so scans are searchable.',
    type: 'boolean',
    default: true,
    keywords: ['ocr', 'scanned', 'image', 'text layer', 'searchable'],
    apply: 'apply-ai',
    owner: 'agent4',
    unavailable: { reason: "Nothing in this build reads this value: the AI features use the configured local model, and their index policy and retrieval sizes are fixed in code." }
  },
  {
    id: 'ai.index.retentionDays',
    category: 'ai',
    group: 'Indexing',
    name: 'Discard unused indexes after',
    description: 'How long an index for a book you have not opened is kept.',
    type: 'number',
    range: { min: 1, max: 365, step: 1, integer: true, unit: ' days' },
    default: 90,
    keywords: ['retention', 'cleanup', 'storage', 'index age'],
    apply: 'apply-ai',
    owner: 'agent4',
    unavailable: { reason: "Nothing in this build reads this value: the AI features use the configured local model, and their index policy and retrieval sizes are fixed in code." }
  },
  {
    id: 'ai.credentials.key',
    category: 'ai',
    group: 'Credentials',
    name: 'API key',
    description: 'The key for the hosted provider. Stored in the system keychain, never in a backup.',
    type: 'string',
    default: '',
    keywords: ['api key', 'token', 'secret', 'credential', 'openai'],
    exportable: false,
    secure: true,
    apply: 'apply-ai',
    owner: 'agent4',
    unavailable: { reason: "Flipbook keeps no AI credential in settings; the main process reads the credential store, and a key written here would be exported by mistake." }
  },
  {
    id: 'ai.credentials.storage',
    category: 'ai',
    group: 'Credentials',
    name: 'Key storage',
    description: 'Where a provider key is kept. Only the system keychain survives an app reset.',
    type: 'enum',
    options: [
      { value: 'keychain', label: 'System keychain' },
      { value: 'session', label: 'This session only' }
    ],
    default: 'keychain',
    keywords: ['keychain', 'storage', 'credential', 'security'],
    apply: 'apply-ai',
    owner: 'agent4',
    unavailable: { reason: "Flipbook keeps no AI credential in settings; the main process reads the credential store, and a key written here would be exported by mistake." }
  },
  {
    id: 'ai.panel.shortcut',
    category: 'ai',
    group: 'Panel',
    name: 'Open AI panel with',
    description: 'The key combination that opens Flipbook AI from anywhere in the app.',
    type: 'string',
    default: 'CmdOrCtrl+Shift+A',
    keywords: ['shortcut', 'keyboard', 'panel', 'open'],
    apply: 'apply-shortcuts',
    owner: 'agent4',
    unavailable: { reason: "Nothing in this build reads this value: the AI features use the configured local model, and their index policy and retrieval sizes are fixed in code." }
  }
];

module.exports = { aiDescriptors };
