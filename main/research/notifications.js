/* ============================================================================
   Research Discovery: discovery notifications.

   The constraint from the brief: notifications exist **inside Flipbook only**,
   and only after the operator opts in. This file is where both rules live, and
   the service holds the settings that gate them — if `notifications.enabled` is
   not true, `announce` returns early and nothing is written.

   What a notification says is also constrained: a run that found papers announces
   concrete titles with a reason, never a bare "here are some papers". `kind`
   distinguishes *what happened* (news: newer work on a watched topic; gap: a gap
   candidate; queue: something the operator saved) so the UI can render and
   dismiss them differently.
   ========================================================================== */

const NOTIFICATION_KINDS = ['news', 'gap', 'queue', 'system'];

/**
 * @param {object} options
 * @param {object} options.store
 * @param {Function} options.isEnabled - () => boolean; the consent gate
 * @param {Function} [options.log]
 */
function createNotificationManager(options = {}) {
  const store = options.store;
  const isEnabled = typeof options.isEnabled === 'function' ? options.isEnabled : () => true;
  const log = typeof options.log === 'function' ? options.log : () => {};

  /**
   * Record one notification, if the operator consented and the kind is known.
   *
   * @param {object} entry
   * @param {string} entry.canonicalKey
   * @param {string} entry.kind
   * @param {string} entry.title
   * @param {string} [entry.reason]
   * @param {string} [entry.domain]
   * @returns {{ ok: boolean, new: boolean|undefined, reason?: string }}
   */
  function announce(entry) {
    if (!isEnabled()) return { ok: false, reason: 'consent-disabled' };
    if (!entry || !entry.canonicalKey || !NOTIFICATION_KINDS.includes(entry.kind)) {
      return { ok: false, reason: 'invalid' };
    }
    const created = store.addResearchNotification({
      canonicalKey: entry.canonicalKey,
      kind: entry.kind,
      title: entry.title || null,
      reason: entry.reason || null,
      domain: entry.domain || null
    });
    return { ok: true, new: Boolean(created) };
  }

  /** The operator's inbox, newest first. */
  function list(status = null, limit = 100) {
    return store.researchNotifications(status, limit);
  }

  function unreadCount() {
    return store.researchNotifications('new', 200).length;
  }

  /** Mark a single notification or all of them as seen. */
  function mark(id, status = 'seen') {
    const changed = store.researchNotificationMark(id, status);
    return { ok: true, changed };
  }

  function markAll(status = 'seen') {
    const changed = store.researchNotificationMarkAll(status);
    return { ok: true, changed };
  }

  function clear() {
    const changed = store.researchNotificationsClear();
    return { ok: true, changed };
  }

  /** Whatever is new, as a compact payload for a badge in the sidebar. */
  function badge() {
    return { unread: unreadCount(), recent: store.researchNotifications('new', 5) };
  }

  return { announce, list, unreadCount, mark, markAll, clear, badge, NOTIFICATION_KINDS };
}

module.exports = { createNotificationManager, NOTIFICATION_KINDS };