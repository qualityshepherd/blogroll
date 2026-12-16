import { unit as test } from '../testpup.js'
import { bareHost, mapPool } from '../../worker/utils.js'

// dupes

test('bareHost: no www, lowercase, empty for junk', t => {
  t.is(bareHost('https://WWW.Example.com/x'), 'example.com')
  t.is(bareHost('mailto:me@x.com'), '')
  t.is(bareHost(undefined), '')
})

test('bareHost: keeps a port, localhost blogs are different blogs', t => {
  t.is(bareHost('http://alice.localhost:8787/feed.xml'), 'alice.localhost:8787')
  t.is(bareHost('https://example.com:443/x'), 'example.com')
})

test('mapPool: keeps order, never runs more than n at once', async t => {
  let running = 0
  let most = 0
  const out = await mapPool([5, 1, 4, 2, 3], 2, async num => {
    running++
    most = Math.max(most, running)
    await new Promise(resolve => setTimeout(resolve, num * 3))
    running--
    return num * 10
  })
  t.deepEqual(out, [50, 10, 40, 20, 30])
  t.is(most, 2)
  t.deepEqual(await mapPool([], 6, async num => num), [])
})
