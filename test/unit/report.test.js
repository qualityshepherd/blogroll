import { unit as test } from '../testpup.js'
import { formatRolls, formatChecks, formatUsage, formatTags, formatQueue, tagsQuery } from '../../scripts/report.js'

test('formatRolls: one line a blog, columns lined up', t => {
  const out = formatRolls([
    { domain: 'brine.dev', registered: 1, entries: 6, first_seen: '2026-12-10 19:40:25' },
    { domain: 'marisabel.nl', registered: 0, entries: 42, first_seen: '2026-12-10 19:15:56' }
  ])
  t.is(out, [
    'brine.dev     registered   6 entries  since 2026-12-10',
    'marisabel.nl              42 entries  since 2026-12-10'
  ].join('\n'))
})

test('formatChecks: domain and when it was last checked', t => {
  const out = formatChecks([
    { domain: 'seangoedecke.com', last_checked: '2026-12-11 12:10:54' },
    { domain: 'brine.dev', last_checked: '2026-12-11 05:40:17' }
  ])
  t.is(out, [
    'seangoedecke.com  2026-12-11 12:10',
    'brine.dev         2026-12-11 05:40'
  ].join('\n'))
})

test('format: nothing yet says so', t => {
  t.is(formatRolls([]), 'none yet')
  t.is(formatChecks([]), 'none yet')
})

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

test('formatUsage: one run is a run', t => {
  t.contains(formatUsage([{ day: '2026-12-11', value: JSON.stringify({ runs: 1, fetches: 45, queries: 30, maxLagMs: 0 }) }]), ' 1 run ')
})

test('formatTags: the roll in order, tagged blogs marked with their roll size', t => {
  const out = formatTags([
    { domain: 'adactio.com', read: 1, tagged: 1, entries: 12 },
    { domain: 'robinrendle.com', read: 1, tagged: 0, entries: null },
    { domain: 'daverupert.com', read: 1, tagged: 1, entries: 30 },
    { domain: 'anildash.com', read: 0, tagged: 0, entries: null }
  ])
  t.is(out, [
    'adactio.com      ○ tag  12 entries',
    'robinrendle.com',
    'daverupert.com   ○ tag  30 entries',
    'anildash.com     not read yet'
  ].join('\n'))
  t.is(formatTags([]), 'no roll stored for that blog yet: check it first')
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

test('formatQueue: what is waiting, and for how long', t => {
  t.is(formatQueue({ rollsDue: 3, rolls: 50, feedsDue: 120, feeds: 310, oldestRollMs: 0, oldestFeedMs: 2.5 * 3600000 }), [
    'feeds  120 of 310 due  oldest waiting 2h',
    'rolls    3 of 50 due   oldest waiting 0h'
  ].join('\n'))
})
