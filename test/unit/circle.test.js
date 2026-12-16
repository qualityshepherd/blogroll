import { unit as test } from '../testpup.js'
import { circleFor } from '../../worker/circle.js'

// a roll as parseBlogroll hands it back
const roll = (...domains) => domains.map(domain => ({ url: `https://${domain}/feed.xml`, domain, title: domain }))
const rolls = obj => new Map(Object.entries(obj).map(([d, list]) => [d, roll(...list)]))
const domains = circle => circle.map(member => member.domain)

test('circleFor: not on blogroll, no circle', t => {
  t.deepEqual(circleFor('a.com', rolls({ 'b.com': ['a.com'] })), [])
})

test('circleFor: hop 0 counts whether or not your friends are on blogroll', t => {
  const circle = circleFor('a.com', rolls({ 'a.com': ['b.com', 'c.com'] }))
  t.deepEqual(circle, [
    { domain: 'b.com', url: 'https://b.com/feed.xml', hop: 0, via: [] },
    { domain: 'c.com', url: 'https://c.com/feed.xml', hop: 0, via: [] }
  ])
})

test('circleFor: a friend on blogroll brings their roll as hop 1', t => {
  const circle = circleFor('a.com', rolls({ 'a.com': ['b.com'], 'b.com': ['c.com'] }))
  t.deepEqual(circle[1], { domain: 'c.com', url: 'https://c.com/feed.xml', hop: 1, via: ['b.com'] })
})

test('circleFor: never hop 2', t => {
  const circle = circleFor('a.com', rolls({
    'a.com': ['b.com'],
    'b.com': ['c.com'],
    'c.com': ['d.com']
  }))
  t.deepEqual(domains(circle), ['b.com', 'c.com'])
})

test('circleFor: listing you is not a way in', t => {
  const circle = circleFor('a.com', rolls({ 'a.com': ['b.com'], 'x.com': ['a.com'] }))
  t.deepEqual(domains(circle), ['b.com'])
})

test('circleFor: you are never in your own circle', t => {
  const circle = circleFor('a.com', rolls({ 'a.com': ['a.com', 'b.com'], 'b.com': ['a.com'] }))
  t.deepEqual(domains(circle), ['b.com'])
})

test('circleFor: a direct friend stays hop 0 when a friend also lists them', t => {
  const circle = circleFor('a.com', rolls({ 'a.com': ['b.com', 'c.com'], 'b.com': ['c.com'] }))
  t.deepEqual(circle.map(member => [member.domain, member.hop]), [['b.com', 0], ['c.com', 0]])
})

test('circleFor: hop 1 lists every friend who vouched, in your roll order', t => {
  const circle = circleFor('a.com', rolls({
    'a.com': ['b.com', 'c.com'],
    'b.com': ['d.com'],
    'c.com': ['d.com']
  }))
  t.deepEqual(circle[2], { domain: 'd.com', url: 'https://d.com/feed.xml', hop: 1, via: ['b.com', 'c.com'] })
})

test('circleFor: hop 1 keeps the first feed url it saw', t => {
  const rollsByDomain = rolls({ 'a.com': ['b.com', 'c.com'] })
  rollsByDomain.set('b.com', [{ url: 'https://feedpress.me/d', domain: 'd.com', title: '' }])
  rollsByDomain.set('c.com', [{ url: 'https://d.com/rss', domain: 'd.com', title: '' }])
  t.is(circleFor('a.com', rollsByDomain)[2].url, 'https://feedpress.me/d')
})

test('circleFor: order is your roll, then hop 1 in the order friends brought them', t => {
  const circle = circleFor('a.com', rolls({
    'a.com': ['c.com', 'b.com'],
    'b.com': ['y.com'],
    'c.com': ['z.com', 'x.com']
  }))
  t.deepEqual(domains(circle), ['c.com', 'b.com', 'z.com', 'x.com', 'y.com'])
})
