/* Down migration 002 — rollback of the unified discovery layer.
 *
 * Every object named here is ud_-prefixed. No legacy object is touched.
 * The ledger is removed last so a later up run starts from a clean state.
 */

DROP TABLE IF EXISTS ud_feedback;
DROP TABLE IF EXISTS ud_history;
DROP TABLE IF EXISTS ud_views;
DROP TABLE IF EXISTS ud_notes;
DROP TABLE IF EXISTS ud_edges;
DROP TABLE IF EXISTS ud_entities;
DROP TABLE IF EXISTS ud_documents;
DROP TABLE IF EXISTS ud_migrations;
