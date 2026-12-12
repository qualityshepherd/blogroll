// A real D1 stand-in: node:sqlite running the project's own migrations, so
// tests hit the actual schema and SQL instead of a mock guessing at it.
// db.changes counts rows written, which is what D1 bills. db.queries counts
// D1 queries (a batch is one), which the per-invocation cap counts.
import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

export const D1_MAX_PARAMS = 100
export const D1_MAX_VALUE_BYTES = 2000000

export const makeDb = () => {
  const sqlite = new DatabaseSync(':memory:')
  for (const f of readdirSync('migrations').filter(n => n.endsWith('.sql')).sort()) {
    sqlite.exec(readFileSync(`migrations/${f}`, 'utf8'))
  }
  const db = { sqlite, changes: 0, queries: 0 }
  const wrap = (stmt, params) => ({
    bind: (...p) => {
      // D1's limit, not sqlite's: developers.cloudflare.com/d1/platform/limits
      if (p.length > D1_MAX_PARAMS) throw new Error(`too many SQL variables: ${p.length}, D1 allows ${D1_MAX_PARAMS}`)
      if (p.some(v => typeof v === 'string' && Buffer.byteLength(v) > D1_MAX_VALUE_BYTES)) throw new Error('string or blob too big')
      return wrap(stmt, p)
    },
    _run: () => { const r = stmt.run(...params); db.changes += Number(r.changes); return r },
    run: async function () { db.queries++; return { meta: { changes: this._run().changes } } },
    all: async () => { db.queries++; return { results: stmt.all(...params) } },
    first: async () => { db.queries++; return stmt.get(...params) ?? null }
  })
  db.prepare = (sql) => wrap(sqlite.prepare(sql), [])
  db.batch = async (stmts) => {
    db.queries++
    sqlite.exec('BEGIN')
    // like D1: one result per statement
    try {
      const results = stmts.map(s => ({ meta: { changes: Number(s._run().changes) } }))
      sqlite.exec('COMMIT')
      return results
    } catch (e) { sqlite.exec('ROLLBACK'); throw e }
  }
  return db
}

export const rows = (db, sql, ...p) => db.sqlite.prepare(sql).all(...p)
