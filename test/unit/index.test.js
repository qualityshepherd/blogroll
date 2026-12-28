import { unit as test } from '../testpup.js'
import worker from '../../worker/index.js'
import { runLog, LOG_ERRORS } from '../../worker/log.js'
import { register } from '../../worker/queue.js'
import { makeWeb } from '../helpers/web.js'
import { makeDb, rows } from '../helpers/db.js'

test('scheduled: the cron runs the queue on the bound db, within the budget', async t => {
  const web = await makeWeb({
    alice: { roll: ['bob'] },
    bob: { posts: [{ links: ['alice'] }] }
  })
  const db = makeDb()
  try {
    await register(db, web.home('alice'))
    await worker.scheduled({ scheduledTime: Date.now() }, { DB: db, FETCH_BUDGET: '2', DOMAIN_NAME: 'blogroll.example' })
    t.ok(web.hits.length <= 2)
    await worker.scheduled({ scheduledTime: Date.now() }, { DB: db, FETCH_BUDGET: '45', DOMAIN_NAME: 'blogroll.example' })
    t.is(rows(db, 'SELECT count(*) AS n FROM mentions')[0].n, 1)
  } finally { await web.close() }
})

test('scheduled: no budget set means the free plan\'s', async t => {
  const db = makeDb()
  await register(db, 'http://nobody.localhost:1/')
  // nothing listens on port 1; the point is it runs and doesn't throw
  await worker.scheduled({ scheduledTime: Date.now() }, { DB: db })
  t.is(rows(db, 'SELECT roll_error FROM blogs')[0].roll_error !== null, true)
})

// the cron's one log line: the numbers, and each error as domain: reason
test('runLog: errors say which blog and why', t => {
  const stats = { rolls: 1, feeds: 2, used: 5, lagMs: 0, idle: true, errors: [{ domain: 'a.blog', error: 'feed: http 500' }, { domain: 'b.blog', error: 'roll: homepage: fetch failed' }] }
  t.deepEqual(JSON.parse(runLog('free', stats)), {
    queue: { plan: 'free', rolls: 1, feeds: 2, used: 5, lagMs: 0, idle: true, errors: 2, failed: ['a.blog: feed: http 500', 'b.blog: roll: homepage: fetch failed'] }
  })
})

test('runLog: a run with lots of errors logs the first few, and still counts them all', t => {
  const errors = Array.from({ length: 50 }, (_, i) => ({ domain: `b${i}.blog`, error: 'feed: http 404' }))
  const log = JSON.parse(runLog('free', { errors })).queue
  t.is(log.errors, 50)
  t.is(log.failed.length, LOG_ERRORS)
  t.is(log.failed[0], 'b0.blog: feed: http 404')
})

test('runLog: no errors, no failed list', t => {
  t.falsy('failed' in JSON.parse(runLog('paid', { errors: [] })).queue)
})

test('scheduled: a crashing run does not throw, and remembers it alerted', async t => {
  const db = makeDb()
  db.sqlite.exec('DROP TABLE blogs')
  await worker.scheduled({ scheduledTime: Date.now() }, { DB: db })
  t.is(rows(db, "SELECT count(*) AS n FROM state WHERE key = 'last_crash_alert'")[0].n, 1)
})

// junk percent-encoding (bots probe with it) is a page that isn't there, not
// a crash
test('reads: a malformed address is a 404, not a server error', async t => {
  const env = { DB: makeDb(), DOMAIN_NAME: 'blogroll.example' }
  for (const path of ['/tags/%E0.xml', '/mentions/%E0%A4%A.xml', '/pubs/%ZZ', '/notes/%ZZ', '/roll/%E0.json']) {
    t.is((await worker.fetch(new Request(`https://blogroll.example${path}`), env)).status, 404, path)
  }
})
