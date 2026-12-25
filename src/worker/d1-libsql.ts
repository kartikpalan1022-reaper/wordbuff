// A D1Database-shaped wrapper over a libSQL (Turso) client, so the Worker code and its raw
// SQLite queries run on Vercel Functions with a hosted database instead of Cloudflare D1.

import { createClient, type Client, type InStatement, type Value } from '@libsql/client'

type Args = unknown[]

const toValue = (value: unknown): Value =>
  value === undefined ? null : typeof value === 'boolean' ? (value ? 1 : 0) : (value as Value)

const toArgs = (args: Args) => args.map(toValue)

interface Prepared {
  stmt: InStatement
}

const prepared = new WeakMap<object, Prepared>()

function makeStatement(client: Client, sql: string, args: Args): D1PreparedStatement {
  const stmt: InStatement = { sql, args: toArgs(args) }
  const object = {
    bind: (...next: Args) => makeStatement(client, sql, next),
    async first<T = unknown>(): Promise<T | null> {
      const result = await client.execute(stmt)
      const row = result.rows[0]
      return row ? (row as unknown as T) : null
    },
    async all<T = unknown>(): Promise<{ success: boolean; results: T[] }> {
      const result = await client.execute(stmt)
      return { success: true, results: result.rows as unknown as T[] }
    },
    async run(): Promise<{ success: boolean; meta: { changes: number } }> {
      const result = await client.execute(stmt)
      return { success: true, meta: { changes: result.rowsAffected } }
    },
    raw: async () => {
      const result = await client.execute(stmt)
      return result.rows
    },
  }
  prepared.set(object, { stmt })
  return object as unknown as D1PreparedStatement
}

export interface LibsqlD1Options {
  url: string
  authToken?: string
}

export function createLibsqlD1(options: LibsqlD1Options): D1Database {
  const client = createClient({ url: options.url, authToken: options.authToken })
  return {
    prepare: (sql: string) => makeStatement(client, sql, []),
    async batch(statements: D1PreparedStatement[]) {
      const list = statements.map((statement) => {
        const entry = prepared.get(statement as unknown as object)
        if (!entry) throw new Error('Statement was not made by this database.')
        return entry.stmt
      })
      const results = await client.batch(list, 'write')
      return results.map((result) => ({
        success: true,
        results: result.rows as unknown[],
        meta: { changes: result.rowsAffected },
      })) as unknown as D1Result[]
    },
    // Not used by Wordbuff, but part of the D1Database shape.
    exec: async (sql: string) => {
      await client.executeMultiple(sql)
      return { count: 0, duration: 0 }
    },
    dump: async () => new ArrayBuffer(0),
  } as unknown as D1Database
}
