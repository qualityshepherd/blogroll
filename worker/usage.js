// What the cron used, added up per UTC day, so `npm run usage` can say
// whether free would have held. One query a run: the adding happens in SQL.
import { PLANS } from './plan.js'
import { today } from './db.js'

const RUNS_PER_DAY = 96
export const FREE_FETCHES_PER_DAY = PLANS.free.fetches * RUNS_PER_DAY

export const recordUsage = (db, stats, now = Date.now()) => db.prepare(
  `INSERT INTO state (key, value) VALUES (?, json_object('runs', 1, 'fetches', ?, 'queries', ?, 'maxLagMs', ?))
   ON CONFLICT(key) DO UPDATE SET value = json_object(
     'runs', json_extract(value, '$.runs') + 1,
     'fetches', json_extract(value, '$.fetches') + json_extract(excluded.value, '$.fetches'),
     'queries', json_extract(value, '$.queries') + json_extract(excluded.value, '$.queries'),
     'maxLagMs', max(json_extract(value, '$.maxLagMs'), json_extract(excluded.value, '$.maxLagMs')))`
).bind(`usage:${today(now)}`, stats.used || 0, stats.queries || 0, stats.lagMs || 0).run()
