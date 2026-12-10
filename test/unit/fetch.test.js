import { unit as test } from '../testpup.js'
import { createServer } from 'node:http'
import { readLimitedText, fetchText, userAgent } from '../../worker/fetch.js'

// readLimitedText: the size cap counts streamed bytes, not Content-Length
const streamOf = (chunks) => new Response(new ReadableStream({
  start (controller) {
    for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk))
    controller.close()
  }
}))

test('readLimitedText: returns full text under the limit', async t => {
  t.is(await readLimitedText(streamOf(['hello ', 'world']), 1000), 'hello world')
})

test('readLimitedText: exact boundary is not rejected', async t => {
  t.is(await readLimitedText(streamOf(['abcde']), 5), 'abcde')
})

test('readLimitedText: returns null when the stream exceeds the byte limit', async t => {
  t.is(await readLimitedText(streamOf(['a'.repeat(50)]), 10), null)
})

// fetchText, against a real server
const serve = async (routes) => {
  const seen = []
  const server = createServer((req, res) => {
    seen.push(req)
    const route = routes[req.url]
    if (!route) { res.writeHead(404); return res.end() }
    res.writeHead(route.status || 200, route.headers || {})
    res.end(route.body || '')
  })
  await new Promise(resolve => server.listen(0, resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  return { base, seen, close: () => new Promise(resolve => server.close(resolve)) }
}

test('fetchText: the body, status and final url', async t => {
  const s = await serve({ '/': { body: 'hi' } })
  try {
    t.deepEqual(await fetchText(`${s.base}/`), { ok: true, status: 200, url: `${s.base}/`, text: 'hi', error: null, moved: null })
  } finally { await s.close() }
})

test('fetchText: follows two redirects, relative ones too, and reports where it landed', async t => {
  const s = await serve({
    '/a': { status: 301, headers: { location: '/b' } },
    '/b': { status: 302, headers: { location: '/c' } },
    '/c': { body: 'landed' }
  })
  try {
    const r = await fetchText(`${s.base}/a`)
    t.is(r.text, 'landed')
    t.is(r.url, `${s.base}/c`)
  } finally { await s.close() }
})

// feedpress.me/coryd -> coryd.dev/feeds/posts -> www.coryd.dev/feeds/posts
// -> /feeds/posts.xml: three hops is a real feed
test('fetchText: follows coryd.dev\'s three redirects', async t => {
  const s = await serve({
    '/a': { status: 301, headers: { location: '/b' } },
    '/b': { status: 301, headers: { location: '/c' } },
    '/c': { status: 301, headers: { location: '/d' } },
    '/d': { body: 'landed' }
  })
  try {
    t.is((await fetchText(`${s.base}/a`)).text, 'landed')
  } finally { await s.close() }
})

test('fetchText: five redirects is too many', async t => {
  const hops = Object.fromEntries([1, 2, 3, 4, 5].map(n => [`/${n}`, { status: 301, headers: { location: `/${n + 1}` } }]))
  const s = await serve({ ...hops, '/6': { body: 'never' } })
  try {
    const r = await fetchText(`${s.base}/1`)
    t.falsy(r.ok)
    t.is(r.error, 'too many redirects')
    t.is(s.seen.length, 5)
  } finally { await s.close() }
})

test('fetchText: http errors come back as not ok with their status', async t => {
  const s = await serve({ '/gone': { status: 410 } })
  try {
    const r = await fetchText(`${s.base}/gone`)
    t.falsy(r.ok)
    t.is(r.status, 410)
    t.is(r.text, null)
  } finally { await s.close() }
})

test('fetchText: too big is an error, not a truncated body', async t => {
  const s = await serve({ '/big': { body: 'x'.repeat(100) } })
  try {
    const r = await fetchText(`${s.base}/big`, { maxBytes: 10 })
    t.falsy(r.ok)
    t.is(r.error, 'response too large')
  } finally { await s.close() }
})

test('fetchText: only http and https get fetched', async t => {
  for (const url of ['file:///etc/passwd', 'data:,hi', 'javascript:alert(1)', 'nope']) {
    const r = await fetchText(url)
    t.falsy(r.ok, url)
    t.is(r.error, 'not a web url', url)
  }
})

test('fetchText: a dead host is an error, not a throw', async t => {
  const s = await serve({})
  const base = s.base
  await s.close()
  const r = await fetchText(`${base}/`)
  t.falsy(r.ok)
  t.ok(r.error)
})

test('fetchText: says who it is', async t => {
  const s = await serve({ '/': { body: 'hi' } })
  try {
    await fetchText(`${s.base}/`, { domain: 'blogroll.example' })
    t.is(s.seen[0].headers['user-agent'], userAgent('blogroll.example'))
    t.match(userAgent('blogroll.example'), /^blogroll\/[\d.]+ \(\+https:\/\/blogroll\.example\)$/)
  } finally { await s.close() }
})

test('fetchText: a meter counts every request, redirects too', async t => {
  const s = await serve({
    '/a': { status: 301, headers: { location: '/b' } },
    '/b': { body: 'hi' }
  })
  try {
    const meter = { used: 0 }
    await fetchText(`${s.base}/a`, { meter })
    await fetchText('nope', { meter })
    t.is(meter.used, 2)
  } finally { await s.close() }
})

test('fetchText: a meter with a limit refuses past it, and says so', async t => {
  const s = await serve({ '/': { body: 'hi' } })
  try {
    const meter = { used: 0, limit: 1 }
    t.ok((await fetchText(`${s.base}/`, { meter })).ok)
    const r = await fetchText(`${s.base}/`, { meter })
    t.is(r.error, 'over budget')
    t.is(meter.used, 1)
    t.is(meter.refused, true)
    t.is(s.seen.length, 1)
  } finally { await s.close() }
})

test('fetchText: a mirror with no domain set names no one', async t => {
  const s = await serve({ '/': { body: 'hi' } })
  try {
    await fetchText(`${s.base}/`)
    t.is(s.seen[0].headers['user-agent'], 'blogroll/0.1')
    t.is(userAgent(), 'blogroll/0.1')
  } finally { await s.close() }
})

test('fetchText: a permanent redirect on the way is noted, a temporary one is not', async t => {
  const s = await serve({
    '/old': { status: 301, headers: { location: '/new' } },
    '/also-old': { status: 308, headers: { location: '/new' } },
    '/for-now': { status: 302, headers: { location: '/new' } },
    '/new': { body: 'here' }
  })
  try {
    t.is((await fetchText(`${s.base}/old`)).moved, 301)
    t.is((await fetchText(`${s.base}/also-old`)).moved, 308)
    t.is((await fetchText(`${s.base}/for-now`)).moved, null)
    t.is((await fetchText(`${s.base}/new`)).moved, null)
  } finally { await s.close() }
})
