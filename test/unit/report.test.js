import { unit as test } from '../testpup.js'
import { formatRolls, formatChecks, formatUsage } from '../../scripts/report.js'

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
