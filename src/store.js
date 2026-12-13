import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const FILE_NAME = 'submissions.sqlite';
/** Rows returned by list() by default; the submissions page shows this many. */
export const LIST_LIMIT = 500;
const COLUMNS = ['project', 'name', 'email', 'message', 'ip', 'user_agent', 'lang', 'created_at', 'mail_status'];

/**
 * Opens (creating if needed) the submissions database in `dataDir`.
 * `created_at` is milliseconds since the epoch.
 */
export function openStore(dataDir) {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, FILE_NAME));
  db.exec(`
    CREATE TABLE IF NOT EXISTS submissions (
      id INTEGER PRIMARY KEY,
      project TEXT NOT NULL,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      message TEXT NOT NULL,
      ip TEXT NOT NULL,
      user_agent TEXT NOT NULL,
      lang TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      mail_status TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS submissions_created_at ON submissions (created_at);
  `);

  const insertStmt = db.prepare(
    `INSERT INTO submissions (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map(() => '?').join(', ')})`,
  );
  const listStmt = db.prepare('SELECT * FROM submissions ORDER BY created_at DESC, id DESC LIMIT ?');
  const listAllStmt = db.prepare('SELECT * FROM submissions ORDER BY created_at DESC, id DESC');
  const countStmt = db.prepare('SELECT COUNT(*) AS n FROM submissions');
  const statusStmt = db.prepare('UPDATE submissions SET mail_status = ? WHERE id = ?');
  const purgeStmt = db.prepare('DELETE FROM submissions WHERE created_at < ?');

  return {
    /** Inserts a row and returns its id. */
    insert(row) {
      const values = COLUMNS.map((c) => (c === 'created_at' ? Math.trunc(Number(row[c])) : String(row[c] ?? '')));
      return Number(insertStmt.run(...values).lastInsertRowid);
    },
    /** Newest first. `limit: Infinity` returns every row. */
    list({ limit = LIST_LIMIT } = {}) {
      const rows = limit === Infinity ? listAllStmt.all() : listStmt.all(limit);
      return rows.map((r) => ({ ...r }));
    },
    /** Number of stored rows. */
    count() {
      return Number(countStmt.get().n);
    },
    setMailStatus(id, status) {
      statusStmt.run(status, id);
    },
    /** Deletes rows older than `ms` milliseconds; returns how many. */
    purgeOlderThan(ms) {
      return Number(purgeStmt.run(Date.now() - ms).changes);
    },
    close() {
      if (db.isOpen) db.close();
    },
  };
}
