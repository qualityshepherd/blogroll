import { unit as test } from '../testpup.js'
import { createServer } from 'node:http'
import { readLimitedText, fetchText, userAgent, latin1 } from '../../worker/fetch.js'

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
  const server = await serve({ '/': { body: 'hi' } })
  try {
    t.deepEqual(await fetchText(`${server.base}/`), { ok: true, status: 200, url: `${server.base}/`, text: 'hi', error: null, moved: null })
  } finally { await server.close() }
})

// a feed host to the blog, the blog to www, www to the real file: three hops
// is a real feed
test('fetchText: follows three redirects, relative ones too, and reports where it landed', async t => {
  const server = await serve({
    '/a': { status: 301, headers: { location: '/b' } },
    '/b': { status: 302, headers: { location: '/c' } },
    '/c': { status: 301, headers: { location: '/d' } },
    '/d': { body: 'landed' }
  })
  try {
    const result = await fetchText(`${server.base}/a`)
    t.is(result.text, 'landed')
    t.is(result.url, `${server.base}/d`)
  } finally { await server.close() }
})

test('fetchText: five redirects is too many', async t => {
  const hops = Object.fromEntries([1, 2, 3, 4, 5].map(hop => [`/${hop}`, { status: 301, headers: { location: `/${hop + 1}` } }]))
  const server = await serve({ ...hops, '/6': { body: 'never' } })
  try {
    const result = await fetchText(`${server.base}/1`)
    t.falsy(result.ok)
    t.is(result.error, 'too many redirects')
    t.is(server.seen.length, 5)
  } finally { await server.close() }
})

test('fetchText: http errors come back as not ok with their status', async t => {
  const server = await serve({ '/gone': { status: 410 } })
  try {
    const result = await fetchText(`${server.base}/gone`)
    t.falsy(result.ok)
    t.is(result.status, 410)
    t.is(result.text, null)
  } finally { await server.close() }
})

test('fetchText: too big is an error, not a truncated body', async t => {
  const server = await serve({ '/big': { body: 'x'.repeat(100) } })
  try {
    const result = await fetchText(`${server.base}/big`, { maxBytes: 10 })
    t.falsy(result.ok)
    t.is(result.error, 'response too large')
  } finally { await server.close() }
})

test('fetchText: only http and https get fetched', async t => {
  for (const url of ['file:///etc/passwd', 'data:,hi', 'javascript:alert(1)', 'nope']) {
    const result = await fetchText(url)
    t.falsy(result.ok, url)
    t.is(result.error, 'not a web url', url)
  }
})

test('fetchText: a dead host is an error, not a throw', async t => {
  const server = await serve({})
  const base = server.base
  await server.close()
  const result = await fetchText(`${base}/`)
  t.falsy(result.ok)
  t.ok(result.error)
})

test('fetchText: says who it is', async t => {
  const server = await serve({ '/': { body: 'hi' } })
  try {
    await fetchText(`${server.base}/`, { domain: 'blogroll.example' })
    t.is(server.seen[0].headers['user-agent'], userAgent('blogroll.example'))
    t.match(userAgent('blogroll.example'), /^blogroll\/[\d.]+ \(\+https:\/\/blogroll\.example\)$/)
  } finally { await server.close() }
})

test('fetchText: a meter counts every request, redirects too', async t => {
  const server = await serve({
    '/a': { status: 301, headers: { location: '/b' } },
    '/b': { body: 'hi' }
  })
  try {
    const meter = { used: 0 }
    await fetchText(`${server.base}/a`, { meter })
    await fetchText('nope', { meter })
    t.is(meter.used, 2)
  } finally { await server.close() }
})

test('fetchText: a meter with a limit refuses past it, and says so', async t => {
  const server = await serve({ '/': { body: 'hi' } })
  try {
    const meter = { used: 0, limit: 1 }
    t.ok((await fetchText(`${server.base}/`, { meter })).ok)
    const result = await fetchText(`${server.base}/`, { meter })
    t.is(result.error, 'over budget')
    t.is(meter.used, 1)
    t.is(meter.refused, true)
    t.is(server.seen.length, 1)
  } finally { await server.close() }
})

test('fetchText: a mirror with no domain set names no one', async t => {
  const server = await serve({ '/': { body: 'hi' } })
  try {
    await fetchText(`${server.base}/`)
    t.is(server.seen[0].headers['user-agent'], 'blogroll/0.1')
    t.is(userAgent(), 'blogroll/0.1')
  } finally { await server.close() }
})

test('fetchText: a permanent redirect on the way is noted, a temporary one is not', async t => {
  const server = await serve({
    '/old': { status: 301, headers: { location: '/new' } },
    '/also-old': { status: 308, headers: { location: '/new' } },
    '/for-now': { status: 302, headers: { location: '/new' } },
    '/new': { body: 'here' }
  })
  try {
    t.is((await fetchText(`${server.base}/old`)).moved, 301)
    t.is((await fetchText(`${server.base}/also-old`)).moved, 308)
    t.is((await fetchText(`${server.base}/for-now`)).moved, null)
    t.is((await fetchText(`${server.base}/new`)).moved, null)
  } finally { await server.close() }
})

// an old blog's feed in latin-1: café, not cafÃ©. the header says so, or the
// xml declaration does. no charset at all is utf-8, as always
test('fetchText: a feed in another charset reads as that charset', async t => {
  const latin1 = Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><rss><channel><title>caf\xe9</title></channel></rss>', 'latin1')
  const server = await serve({
    '/header': { headers: { 'content-type': 'application/rss+xml; charset=iso-8859-1' }, body: latin1 },
    '/prolog': { headers: { 'content-type': 'application/rss+xml' }, body: latin1 },
    '/utf8': { headers: { 'content-type': 'application/rss+xml' }, body: Buffer.from('<rss><title>café</title></rss>', 'utf8') }
  })
  try {
    for (const path of ['/header', '/prolog', '/utf8']) t.ok((await fetchText(`${server.base}${path}`)).text.includes('café'), path)
  } finally { await server.close() }
})

test('latin1: each byte is its own character, for a runtime that only decodes utf-8', t => {
  t.is(latin1(Uint8Array.from([0x63, 0x61, 0x66, 0xe9, 0xff])), 'caf\xe9\xff')
})
