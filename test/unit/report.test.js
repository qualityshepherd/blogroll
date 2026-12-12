import { unit as test } from '../testpup.js'
import { formatUsage, tagsQuery } from '../../scripts/report.js'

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
