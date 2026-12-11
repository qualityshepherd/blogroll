import { unit as test } from '../testpup.js'
import { recordUsage, FREE_FETCHES_PER_DAY } from '../../worker/usage.js'
import { makeDb, rows } from '../helpers/db.js'

const NOW = Date.parse('2026-12-11T12:00:00Z')
const HOUR = 3600000
const day = (db, d) => JSON.parse(rows(db, 'SELECT value FROM state WHERE key = ?', `usage:${d}`)[0]?.value || 'null')

test('recordUsage: each run adds to its day, worst lag kept', async t => {
  const db = makeDb()
  await recordUsage(db, { used: 40, queries: 30, lagMs: 2 * HOUR }, NOW)
  await recordUsage(db, { used: 5, queries: 4, lagMs: HOUR }, NOW + HOUR)
  t.deepEqual(day(db, '2026-12-11'), { runs: 2, fetches: 45, queries: 34, maxLagMs: 2 * HOUR })
})

test('recordUsage: one query a run, whatever the day', async t => {
  const db = makeDb()
  await recordUsage(db, { used: 1, queries: 1, lagMs: 0 }, NOW)
  const before = db.queries
  await recordUsage(db, { used: 1, queries: 1, lagMs: 0 }, NOW + HOUR)
  t.is(db.queries - before, 1)
})

test('recordUsage: a new utc day starts fresh', async t => {
  const db = makeDb()
  await recordUsage(db, { used: 10, queries: 3, lagMs: 0 }, NOW)
  await recordUsage(db, { used: 7, queries: 2, lagMs: 0 }, Date.parse('2026-12-12T00:05:00Z'))
  t.is(day(db, '2026-12-11').fetches, 10)
  t.is(day(db, '2026-12-12').fetches, 7)
})

test('FREE_FETCHES_PER_DAY: 45 a run, every 15 minutes', t => {
  t.is(FREE_FETCHES_PER_DAY, 45 * 96)
})
