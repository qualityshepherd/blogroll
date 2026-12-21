import { unit as test } from '../testpup.js'
import { formatUsage, formatRolls, tagsQuery, QUERIES } from '../../scripts/report.js'
import { makeDb } from '../helpers/db.js'

test('formatUsage: each day against what free could do', t => {
  const out = formatUsage([
    { day: '2026-12-12', value: JSON.stringify({ runs: 96, fetches: 1210, queries: 900, maxLagMs: 0 }) },
    { day: '2026-12-11', value: JSON.stringify({ runs: 96, fetches: 6000, queries: 5000, maxLagMs: 3 * 3600000 }) }
  ])
  t.is(out, [
    '2026-12-12  1,210 fetches of 4,320 on free  96 runs  worst lag 0h  free would hold',
    '2026-12-11  6,000 fetches of 4,320 on free  96 runs  worst lag 3h  free falls behind'
  ].join('\n'))
  t.is(formatUsage([]), 'none yet')
})

test('tagsQuery: only a real domain goes into the sql', t => {
  t.match(tagsQuery('ethanmarcotte.com'), /WHERE o\.domain = 'ethanmarcotte\.com'/)
  t.match(tagsQuery('https://www.EthanMarcotte.com/x'), /WHERE o\.domain = 'ethanmarcotte\.com'/)
  t.is(tagsQuery("x.com'; DROP TABLE blogs; --"), null)
  t.is(tagsQuery(''), null)
})

// on free a day can't go past 4,320 fetches: there, falling behind shows as lag
test('formatUsage: a day that ran late is falling behind, whatever the fetches', t => {
  t.match(formatUsage([{ day: '2026-12-12', value: JSON.stringify({ runs: 96, fetches: 4320, queries: 3000, maxLagMs: 9 * 3600000 }) }]), /worst lag 9h {2}free falls behind$/)
  t.match(formatUsage([{ day: '2026-12-12', value: JSON.stringify({ runs: 96, fetches: 4320, queries: 3000, maxLagMs: 2 * 3600000 }) }]), /free would hold$/)
})

// the real query on the real schema: a row a week, newest first, then the totals
test('mentions query: per week, newest first, then all time', async t => {
  const db = makeDb()
  const add = (from, to, post, found) => db.sqlite.prepare('INSERT INTO mentions (from_domain, from_post, to_domain, to_url, found_at) VALUES (?, ?, ?, ?, ?)')
    .run(from, `https://${from}/${post}`, to, `https://${to}/`, found)
  add('a.example', 'x.example', 'p1', '2026-12-01 10:00:00')
  add('b.example', 'x.example', 'p2', '2026-12-02 10:00:00')
  add('a.example', 'y.example', 'p3', '2026-12-09 10:00:00')
  const rows = (await db.prepare(QUERIES.mentions).all()).results.map(row => ({ ...row }))
  t.deepEqual(rows, [
    { week: '2026-12-07', mentions: 1, linking: 1, mentioned: 1 },
    { week: '2026-11-30', mentions: 2, linking: 2, mentioned: 1 },
    { week: 'total', mentions: 3, linking: 2, mentioned: 2 }
  ])
})

// every roll listed has the tag, so a line is just who, how many, and since
// when. then how rare the tag is among every blog we've read
test('formatRolls: domain, entries, first seen, then the count', t => {
  t.is(formatRolls([
    { domain: 'melaniekat.com', entries: 35, first_seen: '2026-12-17 09:12:00', checked: 40 },
    { domain: 'danq.me', entries: 42, first_seen: '2026-12-10 18:00:00', checked: 40 }
  ]), [
    'melaniekat.com  35 entries  since 2026-12-17',
    'danq.me         42 entries  since 2026-12-10',
    '',
    '2 rolls of 40 blogs checked (5%)'
  ].join('\n'))
})

// the real query on the real schema: every row knows how many blogs were read
test('rolls query: the tagged, and how many blogs were checked', async t => {
  const db = makeDb()
  const blog = (domain, rollLink, checked) => db.sqlite.prepare('INSERT INTO blogs (domain, home, added, roll_link, roll, roll_checked) VALUES (?, ?, ?, ?, ?, ?)')
    .run(domain, `https://${domain}/`, Date.now(), rollLink, '[]', checked)
  blog('tagged.example', 'https://tagged.example/roll.opml', Date.now())
  blog('bare.example', null, Date.now())
  blog('unread.example', null, null)
  const rows = (await db.prepare(QUERIES.rolls).all()).results
  t.deepEqual(rows.map(row => [row.domain, row.checked]), [['tagged.example', 2]])
})

// checks pile up a row per domain forever; the report shows the last week
test('checks query: only checks from the last seven days', async t => {
  const db = makeDb()
  const DAY = 86400000
  const check = (domain, daysAgo) => db.sqlite.prepare('INSERT INTO state (key, value) VALUES (?, ?)')
    .run(`check:${domain}`, JSON.stringify({ at: Date.now() - daysAgo * DAY }))
  check('fresh.example', 1)
  check('stale.example', 8)
  const rows = (await db.prepare(QUERIES.checks).all()).results
  t.deepEqual(rows.map(row => row.domain), ['fresh.example'])
})
