// Minimal Cloudflare D1 look-alike over node:sqlite (real SQLite engine, so the production SQL and its atomicity are exercised).
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

// Cloudflare D1 rejects a statement with more than 100 bound parameters; the double reproduces that so oversized IN lists fail here too.
export const D1_MAX_BOUND_PARAMETERS = 100;

export function createD1(path = ':memory:', { upTo = Infinity, maxParameters = D1_MAX_BOUND_PARAMETERS } = {}) {
  const stats = { statements: 0, maxBound: 0 };
  const guard = args => {
    stats.statements++; stats.maxBound = Math.max(stats.maxBound, args.length);
    if (args.length > maxParameters) throw new Error(`D1_ERROR: too many SQL variables (${args.length} > ${maxParameters})`);
  };
  const sqlite = new DatabaseSync(path);
  for (const file of ['0001_init.sql', '0002_history_reminders_schedules.sql', '0003_schedule_tombstones.sql'].slice(0, upTo)) sqlite.exec(readFileSync(new URL('../../migrations/push/' + file, import.meta.url), 'utf8'));
  const statement = (sql, args = []) => ({
    sql,
    bind: (...next) => statement(sql, next),
    async run() { guard(args); const r = sqlite.prepare(sql).run(...args); return { success: true, meta: { changes: Number(r.changes) } }; },
    async first() { guard(args); return sqlite.prepare(sql).get(...args) ?? null; },
    async all() { guard(args); return { results: sqlite.prepare(sql).all(...args), success: true }; },
    _exec() { guard(args); const r = sqlite.prepare(sql).run(...args); return { success: true, meta: { changes: Number(r.changes) } }; },
  });
  return {
    prepare: sql => statement(sql),
    async batch(statements) {
      sqlite.exec('BEGIN');
      try { const out = statements.map(item => item._exec()); sqlite.exec('COMMIT'); return out; } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
    raw: sqlite, stats,
  };
}
