import { unit as test } from '../testpup.js'
import worker from '../../worker/index.js'
import { register, runQueue, ROLL_EVERY } from '../../worker/queue.js'
import { parseFeed } from '../../worker/feedParser.js'
import { makeWeb } from '../helpers/web.js'
import { makeDb } from '../helpers/db.js'
import { assetsBinding } from '../helpers/app.js'
import { signedBy } from '../../worker/reader.js'
import { readerKeys, readerDomain, scorePassphrase, STRONG_ENOUGH } from '../../assets/reader-keys.js'

// reader: your roll's newest posts, words and all, at an address only your
// phrase can make. the key on your tag checks it; nothing is stored

const NOW = Date.parse('2026-12-10T12:00:00Z')
const base64url = bytes => Buffer.from(bytes).toString('base64url')

// what the browser does with a phrase: a key pair, the public half on the tag,
// and a signature of reader:<domain> as the feed's address
const keyPair = async () => {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])
  const key = `ed25519:${base64url(await crypto.subtle.exportKey('raw', pair.publicKey))}`
  const sign = async domain => base64url(await crypto.subtle.sign({ name: 'Ed25519' }, pair.privateKey, new TextEncoder().encode(`reader:${domain}`)))
  return { key, sign }
}

const drain = async (db, now = NOW) => {
  for (let i = 0; i < 100; i++) if ((await runQueue(db, { now, budget: 1000, queries: 1000 })).idle) return
}

const postsOf = (name, count) => Array.from({ length: count }, (unused, i) => ({ slug: `p${i}`, title: `${name} ${i}`, text: `<p>${name} words ${i}</p>` }))

const setup = async (blogs, { denied = () => '' } = {}) => {
  const web = await makeWeb(blogs)
  const db = makeDb()
  await register(db, web.home('alice'), NOW)
  await drain(db)
  const env = { DB: db, DOMAIN_NAME: 'blogroll.example', ASSETS: assetsBinding({ '/denied.txt': denied(web) }) }
  const get = path => worker.fetch(new Request(`https://blogroll.example${path}`), env)
  return { web, db, get }
}

const readerFeed = (web, signature) => `/reader/${web.domain('alice')}/${signature}.xml`

test('reader: the right signature gets the roll\'s newest posts, words and all', async t => {
  const { key, sign } = await keyPair()
  const { web, get } = await setup({ alice: { roll: ['bob'], key }, bob: { posts: postsOf('bob', 2) } })
  try {
    const res = await get(readerFeed(web, await sign(web.domain('alice'))))
    t.is(res.status, 200)
    t.match(res.headers.get('content-type'), /rss\+xml/)
    const items = parseFeed(await res.text())
    t.deepEqual(items.map(item => [item.title, item.url, item.content]), [
      ['bob 0', web.post('bob', 'p0'), '<p>bob words 0</p>'],
      ['bob 1', web.post('bob', 'p1'), '<p>bob words 1</p>']
    ])
  } finally { await web.close() }
})

test('reader: the overflow is in the feed too, newest 42 of everyone', async t => {
  const { key, sign } = await keyPair()
  const fill = Array.from({ length: 42 }, (unused, i) => `fill${i}`)
  const blogs = { alice: { roll: [...fill, 'olive'], key }, olive: { posts: postsOf('olive', 1) } }
  for (const name of fill) blogs[name] = { posts: postsOf(name, 1).map(post => ({ ...post, date: new Date(Date.parse('2026-01-01') + fill.indexOf(name) * 86400000).toUTCString() })) }
  const { web, get } = await setup(blogs)
  try {
    const items = parseFeed(await (await get(readerFeed(web, await sign(web.domain('alice'))))).text())
    t.is(items.length, 42)
    t.is(items[0].title, 'olive 0')
    t.falsy(items.some(item => item.title === 'fill0 0'))
  } finally { await web.close() }
})

test('reader: a wrong signature, or one made for another blog, is refused', async t => {
  const { key, sign } = await keyPair()
  const other = await keyPair()
  const { web, get } = await setup({ alice: { roll: ['bob'], key }, bob: { posts: postsOf('bob', 1) } })
  try {
    for (const signature of [await sign('bob.example'), await other.sign(web.domain('alice')), 'junk', 'A'.repeat(86)]) {
      t.is((await get(readerFeed(web, signature))).status, 403)
    }
  } finally { await web.close() }
})

test('reader: no key on the tag, no reader feed', async t => {
  const { sign } = await keyPair()
  const { web, get } = await setup({ alice: { roll: ['bob'] }, bob: { posts: postsOf('bob', 1) } })
  try {
    t.is((await get(readerFeed(web, await sign(web.domain('alice'))))).status, 404)
  } finally { await web.close() }
})

// a leaked address dies when the tag gets a new key
test('reader: a new key on the tag kills the old address', async t => {
  const first = await keyPair()
  const second = await keyPair()
  const { web, db, get } = await setup({ alice: { roll: ['bob'], key: first.key }, bob: { posts: postsOf('bob', 1) } })
  try {
    const old = await first.sign(web.domain('alice'))
    t.is((await get(readerFeed(web, old))).status, 200)
    web.blogs.alice.key = second.key
    await drain(db, NOW + ROLL_EVERY)
    t.is((await get(readerFeed(web, old))).status, 403)
    t.is((await get(readerFeed(web, await second.sign(web.domain('alice'))))).status, 200)
  } finally { await web.close() }
})

test('reader: a post\'s html and title come through whole, escaped and back', async t => {
  const { key, sign } = await keyPair()
  const text = '<p>a &amp; <b>c</b> "d" &lt;e&gt;</p>'
  const { web, get } = await setup({ alice: { roll: ['bob'], key }, bob: { posts: [{ slug: 'odd', title: 'Odd <one> & "two"', text }] } })
  try {
    const [item] = parseFeed(await (await get(readerFeed(web, await sign(web.domain('alice'))))).text())
    t.deepEqual([item.title, item.content], ['Odd <one> & "two"', text])
  } finally { await web.close() }
})

test('reader: a denied blog drops out of the feed', async t => {
  const { key, sign } = await keyPair()
  const blogs = { alice: { roll: ['bob', 'carol'], key }, bob: { posts: postsOf('bob', 1) }, carol: { posts: postsOf('carol', 1) } }
  const { web, get } = await setup(blogs, { denied: web => web.domain('carol') })
  try {
    const items = parseFeed(await (await get(readerFeed(web, await sign(web.domain('alice'))))).text())
    t.deepEqual(items.map(item => item.title), ['bob 0'])
  } finally { await web.close() }
})

// the /reader page's own code, run here as the browser runs it
const keysFor = (domain, phrase) => readerKeys(domain, phrase, { rounds: 1000 })

test('readerKeys: one phrase makes one key and one address, on any device', async t => {
  const first = await keysFor('brine.dev', 'correct horse battery staple')
  const again = await keysFor('brine.dev', 'correct horse battery staple')
  t.deepEqual(again, first)
  t.match(first.key, /^ed25519:[A-Za-z0-9_-]{43}$/)
  t.ok(await signedBy(first.key, 'brine.dev', first.signature))
})

test('readerKeys: the same phrase on another blog is another key', async t => {
  const mine = await keysFor('brine.dev', 'correct horse battery staple')
  const theirs = await keysFor('other.blog', 'correct horse battery staple')
  t.not(theirs.key, mine.key)
  t.falsy(await signedBy(mine.key, 'other.blog', theirs.signature))
})

test('readerKeys: spaces around the phrase don\'t count, everything else does', async t => {
  const phrase = await keysFor('brine.dev', 'correct horse battery staple')
  t.deepEqual(await keysFor('brine.dev', '  correct horse battery staple\n'), phrase)
  t.not((await keysFor('brine.dev', 'Correct horse battery staple')).key, phrase.key)
})

test('readerDomain: a domain however it\'s typed', t => {
  for (const typed of ['brine.dev', 'Brine.dev', 'https://www.brine.dev/about', 'www.brine.dev/', ' brine.dev ']) t.is(readerDomain(typed), 'brine.dev')
  t.is(readerDomain('localhost:8080'), 'localhost:8080')
  t.is(readerDomain(''), null)
})

// the whole trip: the page's key on the tag, the page's address in a reader
test('readerKeys: the page\'s key on the tag opens the page\'s address', async t => {
  const { web, db, get } = await setup({ alice: { roll: ['bob'] }, bob: { posts: postsOf('bob', 1) } })
  try {
    const domain = web.domain('alice')
    const { key, signature } = await keysFor(domain, 'a phrase only alice knows')
    web.blogs.alice.key = key
    await drain(db, NOW + ROLL_EVERY)
    t.is((await get(`/reader/${domain}/${signature}.xml`)).status, 200)
  } finally { await web.close() }
})

// the same posts as json, for the embed's reader on your own site
const readerJson = (web, signature) => `/reader/${web.domain('alice')}/${signature}.json`

test('reader json: the right signature gets the posts, who wrote each, words and all', async t => {
  const { key, sign } = await keyPair()
  const { web, get } = await setup({ alice: { roll: ['bob'], key }, bob: { posts: postsOf('bob', 1) } })
  try {
    const res = await get(readerJson(web, await sign(web.domain('alice'))))
    t.is(res.status, 200)
    t.is(res.headers.get('access-control-allow-origin'), '*')
    const [post] = await res.json()
    t.deepEqual({ ...post, date: Boolean(post.date) }, { domain: web.domain('bob'), name: 'bob', url: web.post('bob', 'p0'), title: 'bob 0', date: true, content: '<p>bob words 0</p>' })
  } finally { await web.close() }
})

test('reader json: wrong signature 403, no key 404, same as the feed', async t => {
  const { key, sign } = await keyPair()
  const { web, get } = await setup({ alice: { roll: ['bob'], key }, bob: { posts: postsOf('bob', 1) } })
  try {
    t.is((await get(readerJson(web, await sign('elsewhere.blog')))).status, 403)
  } finally { await web.close() }
  const plain = await setup({ alice: { roll: ['bob'] }, bob: { posts: postsOf('bob', 1) } })
  try {
    t.is((await plain.get(readerJson(plain.web, await sign(plain.web.domain('alice'))))).status, 404)
  } finally { await plain.web.close() }
})

// the embed shows a lock only when there's a reader to unlock
test('roll json: says when the roll has a reader, and lets the embed see it', async t => {
  const { key } = await keyPair()
  const keyed = await setup({ alice: { roll: ['bob'], key }, bob: {} })
  try {
    const res = await keyed.get(`/roll/${keyed.web.domain('alice')}.json`)
    t.is(res.headers.get('x-blogroll-reader'), 'on')
    t.match(res.headers.get('access-control-expose-headers'), /x-blogroll-reader/i)
  } finally { await keyed.web.close() }
  const plain = await setup({ alice: { roll: ['bob'] }, bob: {} })
  try {
    t.is((await plain.get(`/roll/${plain.web.domain('alice')}.json`)).headers.get('x-blogroll-reader'), null)
  } finally { await plain.web.close() }
})

// the meter brine and bmail use, and the bar brine sets: not bad or better
test('scorePassphrase: a short weak phrase scores 0, a long one of many words is strong enough', t => {
  t.is(scorePassphrase('abc').score, 0)
  t.ok(scorePassphrase('correct horse battery staple').score >= STRONG_ENOUGH)
  t.ok(scorePassphrase('a phrase only alice knows').score >= STRONG_ENOUGH)
  t.ok(scorePassphrase('hunter2').score < STRONG_ENOUGH)
  t.is(typeof scorePassphrase('test').flavor, 'string')
})
