'use strict';

let contracts = {};
try {
  const loaded = require('../contracts');
  if (loaded && typeof loaded === 'object') contracts = loaded;
} catch (_) {
  contracts = {};
}

function ok(extra) {
  return Object.assign({ ok: true }, extra || {});
}

function fail(code, message) {
  return {
    ok: false,
    code: code || 'error',
    message: message || code || 'error'
  };
}

function boundedList(value, max) {
  const cap = Math.max(1, Number(max) || 200);
  if (Array.isArray(value)) return value.slice(0, cap);
  const n = Number(value);
  if (!Number.isFinite(n)) return 1;
  return Math.max(1, Math.min(Math.floor(n), cap));
}

function safeCall(obj, method) {
  if (!obj || typeof obj[method] !== 'function') return null;
  try {
    return obj[method].apply(obj, Array.prototype.slice.call(arguments, 2));
  } catch (_) {
    return null;
  }
}

function labelOf(item) {
  if (item == null) return '';
  if (typeof item === 'string') return item;
  if (typeof item !== 'object') return String(item);
  const v = item.title || item.text || item.name || item.label || item.prompt || item.content || item.id;
  return v == null ? '' : String(v);
}

function statusOf(item) {
  if (!item || typeof item !== 'object') return '';
  const v = item.status || item.state || item.progress;
  return v == null ? '' : String(v);
}

function refIdOf(ref) {
  if (ref == null) return '';
  if (typeof ref === 'string') return ref;
  return String(ref.ref_id || ref.id || ref.ref || '');
}

function bullets(items, max, empty) {
  const arr = boundedList(items || [], max || 100);
  if (!arr.length) return [(empty || '_none_')];
  return arr.map(function (item) {
    const label = labelOf(item);
    const status = statusOf(item);
    return '- ' + label + (status ? ' — ' + status : '');
  });
}

function renderValue(value) {
  if (value == null) return '_none_';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return bullets(value, 100).join('\n');
  try {
    return JSON.stringify(value, null, 2);
  } catch (_) {
    return String(value);
  }
}

function createProjectsEngine(ctx) {
  const context = ctx || {};

  function storeProjects() {
    const store = context.store || {};
    return store.projects || {};
  }

  function projectId(p) {
    const params = p || {};
    return params.id || params.projectId || params.project || null;
  }

  function notesForProject(id) {
    const db = context.db;
    if (!db || typeof db.prepare !== 'function') return [];
    try {
      const rows = db.prepare('SELECT id, title FROM lab_notes WHERE project_id = ?').all(id);
      return Array.isArray(rows) ? rows : [];
    } catch (_) {
      return [];
    }
  }

  const engine = {
    list: function (p) {
      try {
        const params = p || {};
        const limit = Math.min(Number(params.limit) || 100, 200);
        const result = safeCall(storeProjects(), 'list', { limit: limit });
        const items = (result && Array.isArray(result.items)) ? result.items : (Array.isArray(result) ? result : []);
        const total = (result && typeof result.total === 'number')
          ? result.total
          : items.length;
        return ok({ items: items, total: total });
      } catch (err) {
        return fail('list-failed', err && err.message ? err.message : String(err));
      }
    },

    get: function (p) {
      try {
        const id = projectId(p);
        const project = safeCall(storeProjects(), 'get', id);
        const refs = safeCall(storeProjects(), 'refsFor', id) || [];
        const src = project || {};
        return ok({
          project: project,
          refs: refs,
          questions: Array.isArray(src.questions) ? src.questions : [],
          tasks: Array.isArray(src.tasks) ? src.tasks : [],
          milestones: Array.isArray(src.milestones) ? src.milestones : []
        });
      } catch (err) {
        return fail('get-failed', err && err.message ? err.message : String(err));
      }
    },

    save: function (p) {
      try {
        const params = p || {};
        const allowed = ['title', 'description', 'status', 'questions', 'tasks', 'milestones', 'progress', 'references'];
        const input = {};
        allowed.forEach(function (key) {
          if (Object.prototype.hasOwnProperty.call(params, key)) input[key] = params[key];
        });
        if (typeof input.title !== 'string' || !input.title.trim()) {
          return fail('invalid-title', 'A non-empty title is required');
        }
        const saved = safeCall(storeProjects(), 'save', input);
        if (saved && saved.ok === false) return fail(saved.code || 'save-failed', saved.message || 'save failed');
        const record = saved && saved.project ? saved.project : saved;
        const id = (saved && saved.id) || (record && record.id) || params.id || null;
        const result = ok({ id: id, project: record });
        if (params.withNote) {
          const services = context.services || {};
          const lab = services.researchLab || {};
          if (typeof lab.noteCreate === 'function') {
            result.delegation = { status: 'pending' };
            try {
              Promise.resolve()
                .then(function () { return lab.noteCreate({ project_id: id, title: input.title }); })
                .catch(function () {});
            } catch (_) {}
          }
        }
        return result;
      } catch (err) {
        return fail('save-failed', err && err.message ? err.message : String(err));
      }
    },

    remove: function (p) {
      try {
        safeCall(storeProjects(), 'remove', projectId(p));
        return ok({ removed: true });
      } catch (err) {
        return fail('remove-failed', err && err.message ? err.message : String(err));
      }
    },

    link: function (p) {
      try {
        const params = p || {};
        const ref = params.refId || params.ref;
        const refString = String(ref == null ? '' : ref);
        const prefixes = ['book:', 'paper:', 'concept:', 'author:', 'topic:', 'subtopic:', 'subject:', 'collection:', 'note:', 'highlight:', 'venue:', 'pk:idea:'];
        const valid = prefixes.some(function (prefix) { return refString.indexOf(prefix) === 0; });
        if (!valid) return fail('invalid-ref', 'Reference id has an unsupported prefix');
        const payload = {
          project_id: params.projectId || params.project,
          ref_id: ref,
          ref_kind: params.refKind || refString.split(':')[0]
        };
        const link = safeCall(storeProjects(), 'link', payload);
        return ok({ link: link });
      } catch (err) {
        return fail('link-failed', err && err.message ? err.message : String(err));
      }
    },

    unlink: function (p) {
      try {
        const params = p || {};
        const db = context.db;
        if (!db || typeof db.prepare !== 'function') return fail('no-db', 'No database handle available');
        let result;
        if (params.id) {
          result = db.prepare('DELETE FROM pk_project_refs WHERE id = ?').run(params.id);
        } else {
          result = db.prepare('DELETE FROM pk_project_refs WHERE project_id = ? AND ref_id = ?')
            .run(params.projectId || params.project, params.refId || params.ref);
        }
        const removed = result && result.changes != null ? result.changes > 0 : true;
        return ok({ removed: removed });
      } catch (err) {
        return fail('unlink-failed', err && err.message ? err.message : String(err));
      }
    },

    report: function (p) {
      try {
        const id = projectId(p);
        const project = safeCall(storeProjects(), 'get', id) || {};
        const refs = safeCall(storeProjects(), 'refsFor', id) || [];
        const questions = Array.isArray(project.questions) ? project.questions : [];
        const tasks = Array.isArray(project.tasks) ? project.tasks : [];
        const milestones = Array.isArray(project.milestones) ? project.milestones : [];

        const reading = refs.filter(function (ref) {
          const rid = refIdOf(ref);
          return rid.indexOf('book:') === 0 || rid.indexOf('paper:') === 0;
        });
        const concepts = refs.filter(function (ref) {
          const rid = refIdOf(ref);
          return rid.indexOf('concept:') === 0 || rid.indexOf('subject:') === 0 || rid.indexOf('topic:') === 0;
        });

        const services = context.services || {};
        const knowledge = services.knowledge || {};
        const timeline = safeCall(knowledge, 'timeline', id, project);
        const notes = notesForProject(id);

        const lines = [];
        lines.push('# ' + (project.title || 'Untitled project'));
        lines.push('');
        if (project.description) {
          lines.push(String(project.description));
          lines.push('');
        }
        lines.push('## Objectives');
        lines.push(bullets(questions, 100, '_No objectives recorded._').join('\n'));
        lines.push('');
        lines.push('## Reading list');
        lines.push(bullets(reading.map(refIdOf), 100, '_No books or papers linked._').join('\n'));
        lines.push('');
        lines.push('## Related concepts');
        lines.push(bullets(concepts.map(refIdOf), 100, '_No concepts linked._').join('\n'));
        lines.push('');
        lines.push('## Tasks');
        lines.push(bullets(tasks, 100, '_No tasks recorded._').join('\n'));
        lines.push('');
        lines.push('## Milestones');
        lines.push(bullets(milestones, 100, '_No milestones recorded._').join('\n'));
        lines.push('');
        lines.push('## Timeline');
        lines.push(renderValue(timeline));
        lines.push('');
        lines.push('## Linked notes');
        lines.push(bullets(notes, 100, '_No linked notes._').join('\n'));
        lines.push('');
        lines.push('## Generated progress summary');
        lines.push('generated:true, provider:\'unknown\', model:\'unknown\'');
        lines.push('');
        lines.push('Task count: ' + tasks.length + '; milestone count: ' + milestones.length +
          '; objective count: ' + questions.length + '.');
        lines.push('');
        lines.push('_AI-generated summaries are not verified; treat this section as an unchecked draft._');

        const caveats = contracts.CAVEATS || {};
        const caveat = caveats.recommendation || '';
        return ok({
          format: 'markdown',
          content: lines.join('\n'),
          caveat: caveat
        });
      } catch (err) {
        return fail('report-failed', err && err.message ? err.message : String(err));
      }
    }
  };

  return engine;
}

module.exports = { createProjectsEngine: createProjectsEngine };
