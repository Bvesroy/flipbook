/**
 * main/api/openapi.js
 *
 * OpenAPI 3.1, generated from the same registry the MCP server announces.
 *
 * Nothing here is hand-written twice: every tool becomes `POST /v1/ops/{name}`
 * with the JSON Schema the server actually validates against, and the curated
 * convenience routes are declared once in `rest.js` and referenced here. If a
 * tool is added, the document grows a path; if a tool's schema changes, the
 * document changes with it.
 */

'use strict';

const { schemaOf } = require('../agent/gateway');

const ERROR_SCHEMA = {
  type: 'object',
  required: ['ok', 'error'],
  properties: {
    ok: { const: false },
    error: {
      type: 'object',
      required: ['code', 'message'],
      properties: {
        code: { type: 'string', enum: ['INVALID_ARGUMENT', 'NOT_FOUND', 'CONFLICT', 'PERMISSION_DENIED', 'CONFIRMATION_REQUIRED', 'CONFIRMATION_INVALID', 'PATH_NOT_ALLOWED', 'LIMIT_EXCEEDED', 'UNAVAILABLE', 'UNREADABLE', 'IO_ERROR', 'DB_ERROR', 'TIMEOUT', 'INTERNAL'] },
        message: { type: 'string' },
        hint: { type: ['string', 'null'] },
        retryable: { type: 'boolean' },
        details: { type: ['object', 'null'], additionalProperties: true }
      }
    },
    meta: { type: 'object', additionalProperties: true }
  }
};

const ENVELOPE = {
  type: 'object',
  required: ['ok'],
  properties: {
    ok: { type: 'boolean' },
    data: {},
    error: ERROR_SCHEMA.properties.error,
    meta: { type: 'object', additionalProperties: true }
  }
};

const STATUS_BY_CODE = {
  INVALID_ARGUMENT: '400',
  PERMISSION_DENIED: '403',
  NOT_FOUND: '404',
  CONFLICT: '409',
  CONFIRMATION_REQUIRED: '428',
  CONFIRMATION_INVALID: '428',
  LIMIT_EXCEEDED: '413',
  UNAVAILABLE: '503',
  UNREADABLE: '422',
  PATH_NOT_ALLOWED: '403',
  TIMEOUT: '504'
};

/**
 * @param {object} gateway  the agent gateway
 * @param {object} options
 * @param {string} options.baseUrl
 */
function buildOpenApi(gateway, { baseUrl = 'http://127.0.0.1:7333', version = '1.0.0' } = {}) {
  const tools = gateway.listTools();
  const resources = gateway.listResources();
  const paths = {};

  // ---------------------------------------------------------- core routes --

  paths['/v1/health'] = {
    get: {
      summary: 'Liveness and capability probe',
      description: 'Unauthenticated. Proves the process is alive and reports the permission mode and tool count without revealing a single document.',
      operationId: 'getHealth',
      security: [],
      responses: { '200': jsonResponse('Service status', gatewayStatusSchema()) }
    }
  };

  paths['/v1/status'] = {
    get: {
      summary: 'Full gateway status',
      description: 'Permission mode and granted capabilities, library totals, task counts, event position, session counts and which optional services started.',
      operationId: 'getStatus',
      responses: {
        '200': jsonResponse('Gateway status', gatewayStatusSchema()),
        '401': errorResponse('A bearer token is required')
      }
    }
  };

  paths['/v1/tools'] = {
    get: {
      summary: 'Tool catalog',
      description: 'Every operation an agent can call, with its capability, whether it needs confirmation, and its JSON Schema input.',
      operationId: 'listTools',
      responses: { '200': jsonResponse('Tool catalog', { type: 'object', properties: { tools: { type: 'array', items: toolSchema() }, count: { type: 'integer' } } }) }
    }
  };

  for (const tool of tools) {
    paths[`/v1/ops/${tool.name}`] = {
      post: {
        summary: tool.title || tool.name,
        description: `${tool.description}\n\n**Capability:** \`${tool.capability}\`${tool.destructive ? ' · **destructive:** needs a confirmation token' : ''}`,
        operationId: `op_${tool.name}`,
        tags: [tool.name.split('_').pop()].filter(Boolean),
        'x-flipbook': { capability: tool.capability, destructive: Boolean(tool.destructive), annotations: tool.annotations || null },
        requestBody: {
          required: false,
          content: { 'application/json': { schema: tool.inputSchema || { type: 'object' } } }
        },
        responses: {
          '200': jsonResponse(`${tool.title || tool.name}`, ENVELOPE),
          ...Object.fromEntries(Object.entries(STATUS_BY_CODE).map(([code, status]) => [status, errorResponse(code)])),
          '401': errorResponse('UNAUTHORIZED')
        }
      }
    };
  }

  paths['/v1/resources'] = {
    get: {
      summary: 'Resource catalog',
      description: 'Read-only documents an agent can fetch by name.',
      operationId: 'listResources',
      responses: { '200': jsonResponse('Resource catalog', { type: 'object', properties: { resources: { type: 'array', items: { type: 'object' } } } }) }
    }
  };

  for (const resource of resources) {
    paths[`/v1/resources/${resource.name}`] = {
      get: {
        summary: resource.title || resource.name,
        description: `${resource.description || ''}\n\n**URI:** \`${resource.uri}\` · **Capability:** \`${resource.capability}\``,
        operationId: `resource_${resource.name}`,
        responses: { '200': jsonResponse(resource.title || resource.name, ENVELOPE), '404': errorResponse('NOT_FOUND') }
      }
    };
  }

  paths['/v1/search'] = {
    get: {
      summary: 'Search the library',
      description: 'Shorthand for `query_library` with query-string arguments. Supports boolean operators in `q`.',
      operationId: 'search',
      parameters: [
        { name: 'q', in: 'query', schema: { type: 'string' }, description: 'Search text. Boolean operators and phrases are supported.' },
        { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200 } },
        { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0 } },
        { name: 'types', in: 'query', schema: { type: 'string' }, description: 'Comma-separated file types, e.g. pdf,epub' },
        { name: 'folder_id', in: 'query', schema: { type: 'integer' } },
        { name: 'course_id', in: 'query', schema: { type: 'integer' } },
        { name: 'tags', in: 'query', schema: { type: 'string' }, description: 'Comma-separated tag names' },
        { name: 'sort', in: 'query', schema: { type: 'string', enum: ['relevance', 'title', 'author', 'created_at', 'modified_at', 'last_opened_at', 'size_bytes', 'page_count', 'published_at'] } }
      ],
      responses: { '200': jsonResponse('Ranked hits with provenance', ENVELOPE), '401': errorResponse('UNAUTHORIZED') }
    }
  };

  paths['/v1/library/books'] = {
    get: {
      summary: 'List books',
      description: 'Shorthand for `list_books`.',
      operationId: 'listBooks',
      parameters: [
        { name: 'folder_id', in: 'query', schema: { type: 'integer' } },
        { name: 'sort', in: 'query', schema: { type: 'string' } },
        { name: 'order', in: 'query', schema: { type: 'string', enum: ['asc', 'desc'] } },
        { name: 'limit', in: 'query', schema: { type: 'integer' } },
        { name: 'offset', in: 'query', schema: { type: 'integer' } }
      ],
      responses: { '200': jsonResponse('Books', ENVELOPE) }
    }
  };

  paths['/v1/library/books/{bookId}'] = {
    get: {
      summary: 'One book in full',
      description: 'Shorthand for `get_book_details`.',
      operationId: 'getBook',
      parameters: [{ name: 'bookId', in: 'path', required: true, schema: { type: 'integer' } }],
      responses: { '200': jsonResponse('Book details', ENVELOPE), '404': errorResponse('NOT_FOUND') }
    }
  };

  paths['/v1/pdf/{bookId}/pages/{page}/text'] = {
    get: {
      summary: 'Extract one page of text',
      description: 'Shorthand for `extract_pdf_text` with a single page.',
      operationId: 'getPageText',
      parameters: [
        { name: 'bookId', in: 'path', required: true, schema: { type: 'integer' } },
        { name: 'page', in: 'path', required: true, schema: { type: 'integer' } }
      ],
      responses: { '200': jsonResponse('Page text', ENVELOPE), '404': errorResponse('NOT_FOUND') }
    }
  };

  paths['/v1/tasks'] = {
    get: {
      summary: 'List background tasks',
      operationId: 'listTasks',
      parameters: [
        { name: 'status', in: 'query', schema: { type: 'string', enum: ['queued', 'running', 'succeeded', 'failed', 'cancelled'] } },
        { name: 'limit', in: 'query', schema: { type: 'integer' } }
      ],
      responses: { '200': jsonResponse('Tasks', ENVELOPE) }
    }
  };

  paths['/v1/tasks/{taskId}'] = {
    get: {
      summary: 'One background task',
      operationId: 'getTask',
      parameters: [{ name: 'taskId', in: 'path', required: true, schema: { type: 'string' } }],
      responses: { '200': jsonResponse('Task', ENVELOPE), '404': errorResponse('NOT_FOUND') }
    }
  };

  paths['/v1/tasks/{taskId}/cancel'] = {
    post: {
      summary: 'Cancel a background task',
      operationId: 'cancelTask',
      parameters: [{ name: 'taskId', in: 'path', required: true, schema: { type: 'string' } }],
      requestBody: { required: false, content: { 'application/json': { schema: { type: 'object', properties: { reason: { type: 'string' }, confirm_token: { type: 'string' } } } } } },
      responses: { '200': jsonResponse('Cancellation result', ENVELOPE) }
    }
  };

  paths['/v1/events'] = {
    get: {
      summary: 'Read the event stream',
      description: 'Without `stream=1`, returns past events after `since`. With `stream=1`, returns an SSE stream that resumes from `Last-Event-ID`.',
      operationId: 'getEvents',
      parameters: [
        { name: 'since', in: 'query', schema: { type: 'integer', minimum: 0 }, description: 'Sequence number to resume after.' },
        { name: 'types', in: 'query', schema: { type: 'string' }, description: 'Comma-separated exact types or prefixes ending in *' },
        { name: 'limit', in: 'query', schema: { type: 'integer' } },
        { name: 'stream', in: 'query', schema: { type: 'boolean' }, description: '1 for server-sent events.' }
      ],
      responses: {
        '200': {
          description: 'Events, or an SSE stream',
          content: {
            'application/json': { schema: ENVELOPE },
            'text/event-stream': { schema: { type: 'string' } }
          }
        }
      }
    }
  };

  paths['/v1/sessions'] = {
    get: { summary: 'List agent sessions', operationId: 'listSessions', responses: { '200': jsonResponse('Sessions', ENVELOPE) } },
    post: {
      summary: 'Create an agent session',
      description: 'Returns a session scoped to a permission ceiling that can only narrow the app mode.',
      operationId: 'createSession',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['agent_name'],
              properties: {
                agent_name: { type: 'string' },
                agent_version: { type: 'string' },
                label: { type: 'string' },
                profile: { type: 'string', enum: ['read-only', 'read-write', 'full'] },
                ttl_ms: { type: 'integer' }
              }
            }
          }
        }
      },
      responses: { '200': jsonResponse('Created session and token', ENVELOPE) }
    }
  };

  paths['/v1/sessions/{sessionId}'] = {
    get: { summary: 'One session', operationId: 'getSession', parameters: [pathParam('sessionId')], responses: { '200': jsonResponse('Session', ENVELOPE), '404': errorResponse('NOT_FOUND') } },
    patch: {
      summary: 'Update a session',
      operationId: 'updateSession',
      parameters: [pathParam('sessionId')],
      requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { label: { type: 'string' }, profile: { type: 'string', enum: ['read-only', 'read-write', 'full'] }, expected_revision: { type: 'integer' } } } } } },
      responses: { '200': jsonResponse('Updated session', ENVELOPE), '409': errorResponse('CONFLICT') }
    },
    delete: { summary: 'Revoke a session', operationId: 'revokeSession', parameters: [pathParam('sessionId')], responses: { '200': jsonResponse('Revoked', ENVELOPE) } }
  };

  paths['/v1/operations'] = {
    get: {
      summary: 'Operation history',
      operationId: 'listOperations',
      parameters: [
        { name: 'tool', in: 'query', schema: { type: 'string' } },
        { name: 'status', in: 'query', schema: { type: 'string' } },
        { name: 'limit', in: 'query', schema: { type: 'integer' } },
        { name: 'offset', in: 'query', schema: { type: 'integer' } }
      ],
      responses: { '200': jsonResponse('Operations', ENVELOPE) }
    }
  };

  paths['/v1/operations/{operationId}'] = {
    get: { summary: 'One operation', operationId: 'getOperation', parameters: [pathParam('operationId')], responses: { '200': jsonResponse('Operation', ENVELOPE), '404': errorResponse('NOT_FOUND') } }
  };

  paths['/v1/openapi.json'] = {
    get: { summary: 'This document', operationId: 'getOpenApi', security: [], responses: { '200': { description: 'OpenAPI 3.1 document', content: { 'application/json': { schema: { type: 'object' } } } } } }
  };

  return {
    openapi: '3.1.0',
    info: {
      title: 'FlipBook Agent API',
      version,
      summary: 'Programmatic control of a FlipBook library for AI agents.',
      description:
        'Every route is a thin alias over one FlipBook application operation. Mutations are audited, previewable (`dry_run`), idempotent (`idempotency_key`) and reversible (`/v1/operations/{id}`). ' +
        'No route requires a screenshot, a mouse position or OCR: documents are addressed by id and page number.',
      license: { name: 'MIT' }
    },
    servers: [{ url: baseUrl, description: 'The running FlipBook application (loopback only)' }],
    security: [{ bearerAuth: [] }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description: 'The installation token from <userData>/mcp/token, or a session token from POST /v1/sessions.'
        }
      },
      schemas: {
        Envelope: ENVELOPE,
        Error: ERROR_SCHEMA,
        Tool: toolSchema(),
        GatewayStatus: gatewayStatusSchema()
      }
    },
    paths,
    'x-flipbook-tools': tools.map((tool) => ({ name: tool.name, capability: tool.capability, destructive: tool.destructive }))
  };
}

function pathParam(name) {
  return { name, in: 'path', required: true, schema: { type: 'string' } };
}

function jsonResponse(description, schema) {
  return { description, content: { 'application/json': { schema } } };
}

function errorResponse(code) {
  return jsonResponse(code, { allOf: [{ $ref: '#/components/schemas/Error' }] });
}

function toolSchema() {
  return {
    type: 'object',
    properties: {
      name: { type: 'string' },
      title: { type: 'string' },
      description: { type: 'string' },
      capability: { type: 'string' },
      destructive: { type: 'boolean' },
      inputSchema: { type: 'object' }
    }
  };
}

function gatewayStatusSchema() {
  return {
    type: 'object',
    properties: {
      ok: { type: 'boolean' },
      service: { type: 'string' },
      version: { type: 'string' },
      permissions: { type: 'object', properties: { mode: { type: 'string' }, granted: { type: 'array', items: { type: 'string' } } } },
      tools: { type: 'integer' },
      resources: { type: 'integer' },
      library: { type: ['object', 'null'] },
      tasks: { type: 'object' },
      events: { type: 'object' },
      sessions: { type: 'object' }
    }
  };
}

module.exports = { buildOpenApi, ENVELOPE, ERROR_SCHEMA, STATUS_BY_CODE, schemaOf };
