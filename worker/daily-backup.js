// once a day, the whole database as gzipped sql in r2:
// backups/<name>-<date>.sql.gz. npm run backup:r2 (in brine) copies it home
// with everything else. r2 deletes them after 30 days.
// restore: gunzip it, run the migrations so the tables exist, then
//   wrangler d1 execute <name> --remote --file=<that file>
// copied between apps, not shared: change one, copy it to the others
export const BACKUP_HOUR = 7 // utc, after midnight in denver

export const sqlValue = value => {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'number' || typeof value === 'bigint') return String(value)
  return `'${String(value).replace(/'/g, "''")}'`
}

// every table of ours, in the order they were made. d1's and sqlite's own
// bookkeeping isn't ours, and a virtual table (fts) and its shadow tables
// rebuild from the real ones
const tablesOf = async db => {
  const { results } = await db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY rowid").all()
  const virtual = results.filter(table => /^CREATE VIRTUAL/i.test(table.sql || '')).map(table => table.name)
  return results.map(table => table.name)
    .filter(name => !/^(sqlite_|_cf_|d1_migrations$)/.test(name))
    .filter(name => !virtual.some(parent => name === parent || name.startsWith(`${parent}_`)))
}

export const dumpSql = async (db, name, now) => {
  const lines = [`-- ${name} backup ${now.toISOString()}`, 'PRAGMA foreign_keys = OFF;']
  for (const table of await tablesOf(db)) {
    const { results } = await db.prepare(`SELECT * FROM "${table}"`).all()
    if (!results.length) continue
    const columns = Object.keys(results[0])
    const columnList = columns.map(column => `"${column}"`).join(', ')
    lines.push(`-- ${table}`)
    // or replace: the migrations may have seeded a row already
    for (const row of results) lines.push(`INSERT OR REPLACE INTO "${table}" (${columnList}) VALUES (${columns.map(column => sqlValue(row[column])).join(', ')});`)
  }
  lines.push('PRAGMA foreign_keys = ON;')
  return lines.join('\n') + '\n'
}

const gzip = text => new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()

// the first cron run after BACKUP_HOUR writes today's; every later one sees
// it's there. the key, or null when there was nothing to do
export const dailyBackup = async (db, bucket, name, now = new Date()) => {
  if (now.getUTCHours() < BACKUP_HOUR) return null
  const key = `backups/${name}-${now.toISOString().slice(0, 10)}.sql.gz`
  if (await bucket.head(key)) return null
  await bucket.put(key, await gzip(await dumpSql(db, name, now)), { httpMetadata: { contentType: 'application/gzip' } })
  return key
}
