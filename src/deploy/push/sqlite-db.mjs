import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const MIGRATIONS = ['0001_init.sql', '0002_history_reminders_schedules.sql', '0003_schedule_tombstones.sql'];
const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../migrations/push');

/** SQLite adapter implementing the Cloudflare D1 statement shape used by the shared push store. */
export function createSqlitePushDb(filename, { migrationsDir = MIGRATIONS_DIR, Database = DatabaseSync } = {}) {
  const sqlite = new Database(filename);
  sqlite.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
  sqlite.exec(`CREATE TABLE IF NOT EXISTS push_schema_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)`);
  const record = sqlite.prepare('SELECT 1 AS applied FROM push_schema_migrations WHERE name = ?');
  for (const name of MIGRATIONS) {
    if (record.get(name)) continue;
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      sqlite.exec(readFileSync(join(migrationsDir, name), 'utf8'));
      sqlite.prepare('INSERT INTO push_schema_migrations (name, applied_at) VALUES (?, ?)').run(name, Date.now());
      sqlite.exec('COMMIT');
    } catch (error) {
      sqlite.exec('ROLLBACK');
      sqlite.close();
      throw error;
    }
  }

  const statement = (sql, args = []) => ({
    bind: (...values) => statement(sql, values),
    async run() {
      const result = sqlite.prepare(sql).run(...args);
      return { success: true, meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid || 0) } };
    },
    async first() { return sqlite.prepare(sql).get(...args) ?? null; },
    async all() { return { results: sqlite.prepare(sql).all(...args), success: true }; },
    _exec() {
      const result = sqlite.prepare(sql).run(...args);
      return { success: true, meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid || 0) } };
    },
  });

  return {
    prepare: sql => statement(sql),
    async batch(statements) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const results = statements.map(item => item._exec());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
    close: () => sqlite.close(),
    raw: sqlite,
  };
}
