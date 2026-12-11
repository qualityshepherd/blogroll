import { unit as test } from '../testpup.js'
import { feedStatus, DORMANT_DAYS } from '../../worker/feed-status.js'

const NOW = Date.parse('2026-12-10T12:00:00Z')
const DAY = 86400000
const ago = days => new Date(NOW - days * DAY).toISOString()

test('feedStatus: nothing published in a year is dormant, and says when', t => {
  t.is(DORMANT_DAYS, 365)
  t.deepEqual(feedStatus({ posts: [{}], code: 200, lastPost: ago(400) }, NOW), { status: 'dormant', error: null, code: 200, lastPost: ago(400) })
  t.is(feedStatus({ posts: [{}], code: 200, lastPost: ago(300) }, NOW).status, 'ok')
})

test('feedStatus: no dates at all is not dormant, just unknown', t => {
  t.is(feedStatus({ posts: [{}], code: 200, lastPost: null }, NOW).status, 'ok')
})

test('feedStatus: broken beats moved beats empty beats dormant', t => {
  const old = ago(800)
  t.is(feedStatus({ posts: [], error: 'http 500', code: 500, lastPost: old }, NOW).status, 'error')
  t.is(feedStatus({ posts: [{}], moved: 301, code: 200, lastPost: old }, NOW).status, 'moved')
  t.is(feedStatus({ posts: [], code: 200, lastPost: null }, NOW).status, 'empty')
})

test('feedStatus: the check page counts posts instead of parsing them', t => {
  t.is(feedStatus({ count: 3, code: 200, lastPost: ago(400) }, NOW).status, 'dormant')
  t.is(feedStatus({ count: 0, code: 200, lastPost: null }, NOW).status, 'empty')
})
