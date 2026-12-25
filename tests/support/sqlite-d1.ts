// A real SQLite database behind the subset of the D1 API the worker uses, so worker tests run
// the worker's actual SQL (upserts, MAX, ranks) instead of string-matched mocks.
import { Database, type SQLQueryBindings } from 'bun:sqlite'

export function createSqliteD1(): D1Database {
  const db = new Database(':memory:')

  const statement = (sql: string, params: SQLQueryBindings[] = []) => {
    const runSync = () => {
      const result = db.query(sql).run(...params)
      return { success: true, meta: { changes: result.changes } }
    }
    return {
      bind: (...args: unknown[]) => statement(sql, args as SQLQueryBindings[]),
      runSync,
      run: async () => runSync(),
      first: async <T>() => (db.query(sql).get(...params) ?? null) as T | null,
      all: async <T>() => ({ success: true, results: db.query(sql).all(...params) as T[] }),
    }
  }

  return {
    prepare: (sql: string) => statement(sql),
    batch: async (stmts: Array<ReturnType<typeof statement>>) =>
      db.transaction(() => stmts.map((s) => s.runSync()))(),
  } as unknown as D1Database
}
