import { unit as test } from '../testpup.js'
import { outgrown, alertToSend, crashAlertToSend } from '../../worker/alert.js'
import { FEED_EVERY } from '../../worker/queue.js'
import { makeDb } from '../helpers/db.js'

const HOUR = 3600000
const NOW = Date.parse('2026-12-10T12:00:00Z')

test('outgrown: keeping up is no news', t => {
  t.is(outgrown({ plan: 'free', lagMs: 0 }), null)
  t.is(outgrown({ plan: 'free', lagMs: FEED_EVERY }), null)
})

test('outgrown: feeds more than a cycle behind on free, time to pay', t => {
  t.is(outgrown({ plan: 'free', lagMs: FEED_EVERY + HOUR }), 'blogroll: feeds 7h behind on the free plan. time for paid')
})

test('outgrown: behind on paid, turn it up', t => {
  t.is(outgrown({ plan: 'paid', lagMs: 30 * HOUR }), 'blogroll: feeds 30h behind. raise FETCH_BUDGET or run the cron more often')
})

// paid reads every hour: two hours late is two cycles behind
test('outgrown: measured against the plan\'s own pace', t => {
  t.is(outgrown({ plan: 'paid', lagMs: 30 * 60000, feedEvery: HOUR }), null)
  t.is(outgrown({ plan: 'paid', lagMs: 2 * HOUR, feedEvery: HOUR }), 'blogroll: feeds 2h behind. raise FETCH_BUDGET or run the cron more often')
})

test('alertToSend: once a day at most', async t => {
  const db = makeDb()
  const behind = { plan: 'free', lagMs: 10 * HOUR }
  t.ok(await alertToSend(db, behind, NOW))
  t.is(await alertToSend(db, behind, NOW + HOUR), null)
  t.is(await alertToSend(db, behind, NOW + 23 * HOUR), null)
  t.ok(await alertToSend(db, behind, NOW + 24 * HOUR))
})

test('alertToSend: nothing to say does not use up the day', async t => {
  const db = makeDb()
  t.is(await alertToSend(db, { plan: 'free', lagMs: 0 }, NOW), null)
  t.ok(await alertToSend(db, { plan: 'free', lagMs: 10 * HOUR }, NOW + HOUR))
})

// the cron crashing never reaches the lag alert, so it gets its own

test('crashAlert: says the cron is failing, and why', async t => {
  const msg = await crashAlertToSend(makeDb(), new Error('D1_ERROR: no such table: blogs'), NOW)
  t.is(msg, 'blogroll: cron failing: D1_ERROR: no such table: blogs')
})

test('crashAlert: urls come out, carriers flag them, and it stays short', async t => {
  const msg = await crashAlertToSend(makeDb(), new Error(`fetch https://evil.example/x?y=1 failed ${'x'.repeat(300)}`), NOW)
  t.falsy(/https?:/.test(msg))
  t.ok(msg.length <= 160)
})

test('crashAlert: once a day, and separate from the lag alert', async t => {
  const db = makeDb()
  t.ok(await alertToSend(db, { plan: 'free', lagMs: 10 * HOUR }, NOW))
  t.ok(await crashAlertToSend(db, new Error('boom'), NOW))
  t.is(await crashAlertToSend(db, new Error('boom'), NOW + HOUR), null)
  t.ok(await crashAlertToSend(db, new Error('boom'), NOW + 24 * HOUR))
})

test('crashAlert: when even the db is down it stays quiet instead of texting every run', async t => {
  const db = makeDb()
  db.sqlite.exec('DROP TABLE state')
  t.is(await crashAlertToSend(db, new Error('boom'), NOW), null)
})
