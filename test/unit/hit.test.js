import { unit as test } from '../testpup.js'
import { createServer } from 'node:http'
import { tracked, trackHit } from '../../worker/hit.js'
import worker from '../../worker/index.js'
import { makeDb } from '../helpers/db.js'
import { assetsBinding } from '../helpers/app.js'

// what goes to chalk: the homepage, its checks, the mention feeds and tags, nothing else.
// the embed runs on other people's blogs and promises no tracking

test('tracked: the homepage, shared check links too', t => {
  t.deepEqual(tracked('/'), { rssFeed: null })
  t.deepEqual(tracked('/?domain=brine.dev'), { rssFeed: null })
})

// a check typed into the form, so a try shows up with what was tried
test('tracked: the check api', t => {
  t.deepEqual(tracked('/check?domain=brine.dev'), { rssFeed: null })
})

test('tracked: mention feeds, labeled by whose they are', t => {
  t.deepEqual(tracked('/mentions/brine.dev.xml'), { rssFeed: 'mentions:brine.dev' })
})

// tags are this site's own pages: which tag links get opened, and which tag
// feeds get subscribed to, labeled by their tags
test('tracked: tag pages, and tag feeds by their tags', t => {
  t.deepEqual(tracked('/tags/indieweb,rss'), { rssFeed: null })
  t.deepEqual(tracked('/tags/indieweb,rss.xml'), { rssFeed: 'tags:indieweb,rss' })
})

test('tracked: never the embed, its data, or files', t => {
  for (const path of ['/embed.js', '/mentions/for?url=https%3A%2F%2Fbrine.dev%2F', '/app.js', '/style.css', '/fonts/Inter.var.woff2', '/tag.png', '/tag-card.png', '/og.png', '/nope']) {
    t.is(tracked(path), null, path)
  }
})

// a real server standing in for chalk, keeping what it was sent
const chalk = async () => {
  const hits = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      hits.push({ secret: req.headers['x-hit-secret'], ...JSON.parse(body) })
      res.end('ok')
    })
  })
  await new Promise(resolve => server.listen(0, resolve))
  return { hits, url: `http://127.0.0.1:${server.address().port}/hit`, close: () => new Promise(resolve => server.close(resolve)) }
}

const visit = (path, headers = {}) => new Request(`https://blogroll.example${path}`, {
  headers: { 'cf-connecting-ip': '203.0.113.9', 'user-agent': 'Feedbin', ...headers }
})

test('trackHit: sends chalk the raw signal, chalk does the classifying', async t => {
  const chalkServer = await chalk()
  try {
    const env = { CHALK_URL: chalkServer.url, CHALK_HIT_SECRET: 's3cret', DOMAIN_NAME: 'blogroll.example' }
    await trackHit(visit('/mentions/brine.dev.xml', { referer: 'https://elsewhere.example/x' }), env, 200)
    const [hit] = chalkServer.hits
    t.is(hit.secret, 's3cret')
    t.is(hit.domain, 'blogroll.example')
    t.is(hit.path, '/mentions/brine.dev.xml')
    t.is(hit.rss_feed, 'mentions:brine.dev')
    t.is(hit.ip, '203.0.113.9')
    t.is(hit.ua, 'Feedbin')
    t.is(hit.referrer, 'https://elsewhere.example/x')
    t.is(hit.status, 200)
  } finally { await chalkServer.close() }
})

test('trackHit: our own pages are not a referrer', async t => {
  const chalkServer = await chalk()
  try {
    await trackHit(visit('/', { referer: 'https://blogroll.example/?domain=x' }), { CHALK_URL: chalkServer.url, CHALK_HIT_SECRET: 's' }, 200)
    t.is(chalkServer.hits[0].referrer, '')
  } finally { await chalkServer.close() }
})

test('trackHit: the embed\'s data is never sent', async t => {
  const chalkServer = await chalk()
  try {
    await trackHit(visit('/mentions/for?url=https%3A%2F%2Fbrine.dev%2F'), { CHALK_URL: chalkServer.url, CHALK_HIT_SECRET: 's' }, 200)
    t.deepEqual(chalkServer.hits, [])
  } finally { await chalkServer.close() }
})

test('trackHit: a mirror with no chalk set, or no secret, sends nothing', async t => {
  const chalkServer = await chalk()
  try {
    await trackHit(visit('/'), { CHALK_HIT_SECRET: 's' }, 200)
    await trackHit(visit('/'), { CHALK_URL: chalkServer.url }, 200)
    t.deepEqual(chalkServer.hits, [])
  } finally { await chalkServer.close() }
})

test('trackHit: chalk being down never breaks a page', async t => {
  await trackHit(visit('/'), { CHALK_URL: 'http://127.0.0.1:1/hit', CHALK_HIT_SECRET: 's' }, 200)
  t.pass()
})

// through the worker: the homepage runs the worker first so it can be counted

test('fetch: the homepage is served from assets and counted', async t => {
  const chalkServer = await chalk()
  const waits = []
  try {
    const env = { DB: makeDb(), ASSETS: assetsBinding(), CHALK_URL: chalkServer.url, CHALK_HIT_SECRET: 's' }
    const res = await worker.fetch(visit('/'), env, { waitUntil: promise => waits.push(promise) })
    t.is(res.status, 200)
    t.contains(await res.text(), '<title>blogroll</title>')
    await Promise.all(waits)
    t.deepEqual(chalkServer.hits.map(hit => hit.path), ['/'])
  } finally { await chalkServer.close() }
})

test('fetch: the embed\'s json is served and not counted', async t => {
  const chalkServer = await chalk()
  const waits = []
  try {
    const env = { DB: makeDb(), ASSETS: assetsBinding(), CHALK_URL: chalkServer.url, CHALK_HIT_SECRET: 's' }
    await worker.fetch(visit('/mentions/for?url=https%3A%2F%2Fnew.blog%2F'), env, { waitUntil: promise => waits.push(promise) })
    await Promise.all(waits)
    t.deepEqual(chalkServer.hits, [])
  } finally { await chalkServer.close() }
})

// a reader knocking before it fetches isn't a second read
test('fetch: a HEAD is answered but not counted', async t => {
  const chalkServer = await chalk()
  const waits = []
  try {
    const env = { DB: makeDb(), ASSETS: assetsBinding(), CHALK_URL: chalkServer.url, CHALK_HIT_SECRET: 's' }
    const res = await worker.fetch(new Request('https://blogroll.example/', { method: 'HEAD', headers: { 'cf-connecting-ip': '203.0.113.9' } }), env, { waitUntil: promise => waits.push(promise) })
    t.is(res.status, 200)
    await Promise.all(waits)
    t.deepEqual(chalkServer.hits, [])
  } finally { await chalkServer.close() }
})

// chrome opening a page: the headers and connection chalk weighs
const browserVisit = (url) => {
  const req = new Request(url, {
    headers: { 'cf-connecting-ip': '203.0.113.9', 'user-agent': 'Mozilla/5.0', 'sec-fetch-mode': 'navigate', 'accept-language': 'en-US,en;q=0.9', 'sec-ch-ua': '"Chromium";v="131"' }
  })
  Object.defineProperty(req, 'cf', { value: { tlsClientKeyExchangeGroup: 'X25519MLKEM768', clientTcpRtt: 22 } })
  return req
}

// what a browser sends and a script often doesn't, for chalk to weigh
test('trackHit: sends what the browser sent', async t => {
  const chalkServer = await chalk()
  try {
    await trackHit(browserVisit('https://blogroll.example/'), { CHALK_URL: chalkServer.url, CHALK_HIT_SECRET: 's', DOMAIN_NAME: 'blogroll.example' }, 200)
    const [hit] = chalkServer.hits
    t.is(hit.signals.fetchMode, 'navigate')
    t.is(hit.signals.lang, 'en-US,en;q=0.9')
    t.is(hit.signals.clientHints, '"Chromium";v="131"')
    t.is(hit.signals.tlsGroup, 'X25519MLKEM768')
    t.is(hit.signals.rtt, 22)
  } finally { await chalkServer.close() }
})

// a pub's page is this site's own page, like a tag's: counted the same way
test('tracked: a pub\'s page, like a tag page', t => {
  t.deepEqual(tracked('/pubs/https%3A%2F%2Flemmy.example%2Ffeeds%2Fc%2Fnews.xml'), { rssFeed: null })
})

test('tracked: a notes page, like a pub\'s', t => {
  t.deepEqual(tracked('/notes/https%3A%2F%2Fdice.example%2F%40w.rss'), { rssFeed: null })
})

// only our page's script sends the check its header: chalk can trust that a
// browser ran the page, even from a datacenter. anything else says nothing
test('trackHit: a check from our page says so, nothing else does', async t => {
  const chalkServer = await chalk()
  try {
    const env = { CHALK_URL: chalkServer.url, CHALK_HIT_SECRET: 's', DOMAIN_NAME: 'blogroll.example' }
    await trackHit(visit('/check?domain=brine.dev', { 'x-toilet-paper': 'over' }), env, 200)
    await trackHit(visit('/check?domain=brine.dev'), env, 418)
    await trackHit(visit('/', { 'x-toilet-paper': 'over' }), env, 200)
    t.deepEqual(chalkServer.hits.map(hit => hit.page_script), [true, undefined, undefined])
  } finally { await chalkServer.close() }
})
