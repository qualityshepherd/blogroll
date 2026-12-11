import { e2e as test } from '../testpup.js'
import { serveApp } from '../helpers/app.js'
import { makeWeb } from '../helpers/web.js'
import { makeDb, rows } from '../helpers/db.js'
import { decodeDataUrl, parseBlogroll } from '../../worker/blogroll.js'

const full = '<p>' + 'word '.repeat(160) + '</p>'

// the app on blogroll.localhost, the blogs in a fake web of their own
const setup = async blogs => {
  const web = await makeWeb(blogs)
  const db = makeDb()
  const app = await serveApp({ DB: db })
  const home = `http://blogroll.localhost:${app.port}/`
  return { web, db, home, close: async () => { await app.close(); await web.close() } }
}

const submit = async (t, domain) => {
  await t.type('#domain', domain)
  await t.page.keyboard.press('Enter')
}

test('e2e: submit: no tag yet, here is the tag to add, and the embed and feed', async t => {
  const s = await setup({ alice: {} })
  try {
    await t.goto(s.home)
    await submit(t, s.web.domain('alice'))
    await t.waitFor('#result .no-tag')
    const text = await t.getText('#result')
    t.contains(text, '<link rel="blogroll" type="text/x-opml" href="/blogroll.opml">')
    t.contains(text, `<script src="http://blogroll.localhost:${new URL(s.home).port}/embed.js" defer></script>`)
    t.contains(text, `http://blogroll.localhost:${new URL(s.home).port}/mentions/${s.web.domain('alice')}.xml`)
    t.deepEqual(rows(s.db, 'SELECT * FROM blogs'), [])
  } finally { await s.close() }
})

test('e2e: submit: no file to host? the list goes inside the tag', async t => {
  const s = await setup({ alice: {} })
  try {
    await t.goto(s.home)
    await submit(t, s.web.domain('alice'))
    await t.waitFor('#roll-list')
    await t.type('#roll-list', 'https://a.blog/feed.xml\nhttps://b.blog\n')
    const tag = await t.getText('#data-tag')
    const href = tag.match(/href="([^"]+)"/)[1]
    t.deepEqual(parseBlogroll(decodeDataUrl(href)).map(e => e.domain), ['a.blog', 'b.blog'])
  } finally { await s.close() }
})

test('e2e: submit: tag found, every blog on the roll with a status dot', async t => {
  const s = await setup({
    alice: { roll: ['good', 'broken', 'excerpts'] },
    good: { posts: [{ text: full }] },
    broken: { status: { '/feed.xml': 500 } },
    excerpts: { posts: [{ text: '<p>A teaser.</p>' }] }
  })
  try {
    await t.goto(s.home)
    await submit(t, s.web.domain('alice'))
    await t.waitFor('#result .roll li')
    const items = await t.eval(() => [...document.querySelectorAll('#result .roll li')].map(li => ({
      dot: [...li.querySelector('.status-dot').classList].find(c => c.startsWith('status-') && c !== 'status-dot'),
      text: li.textContent
    })))
    t.deepEqual(items.map(i => i.dot), ['status-ok', 'status-error', 'status-ok'])
    // just the domain, linked to the blog; the dot's hover is the http code
    t.deepEqual(items.map(i => i.text.trim()), [s.web.domain('good'), s.web.domain('broken'), s.web.domain('excerpts')])
    t.deepEqual(await t.eval(() => [...document.querySelectorAll('#result .roll li a')].map(a => a.getAttribute('href'))),
      [s.web.home('good'), s.web.home('broken'), s.web.home('excerpts')])
    t.deepEqual(await t.eval(() => [...document.querySelectorAll('#result .roll .status-dot')].map(d => d.title)), ['200', '500', '200'])
    t.ok(await t.exists('#result .roll-found .mark-ok'))
    t.falsy(await t.exists('#result .roll-found .mark-bad'))
    t.is(rows(s.db, 'SELECT registered FROM blogs WHERE domain = ?', s.web.domain('alice'))[0].registered, 1)
  } finally { await s.close() }
})

test('e2e: submit: a homepage we cannot load says so', async t => {
  const s = await setup({ alice: { status: { '/': 503 } } })
  try {
    await t.goto(s.home)
    await submit(t, s.web.domain('alice'))
    await t.waitFor('#result .error')
    t.contains(await t.getText('#result .error'), 'http 503')
  } finally { await s.close() }
})

test('e2e: submit: a pasted post url works, and the check is a link you can share', async t => {
  const s = await setup({ alice: { roll: [] } })
  try {
    await t.goto(s.home)
    await submit(t, `${s.web.home('alice')}posts/whatever`)
    await t.waitFor('#result .roll-found')
    t.contains(t.url(), `?domain=${encodeURIComponent(s.web.domain('alice'))}`)
    await t.goto(t.url())
    await t.waitFor('#result .roll-found')
    t.is(await t.eval(() => document.getElementById('domain').value), s.web.domain('alice'))
  } finally { await s.close() }
})

test('e2e: submit: junk in the box is a nudge, not a request', async t => {
  const s = await setup({})
  try {
    await t.goto(s.home)
    await submit(t, 'not a domain')
    await t.waitFor('#result .error')
    t.is(t.url(), s.home)
  } finally { await s.close() }
})

test('e2e: submit: a tag pointing at a web page says so, and offers the list-in-the-tag box', async t => {
  const s = await setup({ alice: { rollLink: '/' } })
  try {
    await t.goto(s.home)
    await submit(t, s.web.domain('alice'))
    await t.waitFor('#result .roll-found .error')
    t.ok(await t.exists('#result .roll-found .mark-bad'))
    t.falsy(await t.exists('#result .roll-found .mark-ok'))
    t.ok(await t.exists('#roll-list'))
  } finally { await s.close() }
})

test('e2e: submit: blogs on the roll open in a new tab', async t => {
  const s = await setup({ alice: { roll: ['good'] }, good: { posts: [{ text: '<p>' + 'word '.repeat(160) + '</p>' }] } })
  try {
    await t.goto(s.home)
    await submit(t, s.web.domain('alice'))
    await t.waitFor('#result .roll li a')
    const a = await t.eval(() => { const a = document.querySelector('#result .roll li a'); return { target: a.target, rel: a.rel } })
    t.is(a.target, '_blank')
    t.contains(a.rel, 'noopener')
  } finally { await s.close() }
})

test('e2e: submit: every snippet has a copy button that copies exactly the snippet', async t => {
  const s = await setup({ alice: {} })
  try {
    await t.browser.defaultBrowserContext().overridePermissions(new URL(s.home).origin, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write'])
    await t.goto(s.home)
    await submit(t, s.web.domain('alice'))
    await t.waitFor('#result .no-tag')
    const boxes = await t.count('#result pre')
    t.is(await t.count('#result pre .copy'), boxes)
    const feed = `http://blogroll.localhost:${new URL(s.home).port}/mentions/${s.web.domain('alice')}.xml`
    const pre = await t.eval(feed => [...document.querySelectorAll('#result pre')].findIndex(p => p.querySelector('code').textContent === feed), feed)
    t.ok(pre >= 0)
    const buttons = await t.page.$$('#result pre .copy')
    await buttons[pre].click()
    await t.page.waitForFunction(i => document.querySelectorAll('#result pre .copy')[i].classList.contains('copied'), {}, pre)
    t.is(await t.eval(() => navigator.clipboard.readText()), feed)
  } finally { await s.close() }
})

test('e2e: submit: the self-host tag points back at this site', async t => {
  const s = await setup({ alice: {} })
  const origin = `http://blogroll.localhost:${new URL(s.home).port}`
  try {
    await t.goto(s.home)
    await submit(t, s.web.domain('alice'))
    await t.waitFor('#result .use')
    t.contains(await t.getText('#result .use'), `<script src="/embed.js" data-api="${origin}" defer></script>`)
    t.ok(await t.exists('#result .use a[href="/embed.js"][download]'))
  } finally { await s.close() }
})

test('e2e: submit: every dot says something on hover, even with no http answer', async t => {
  const s = await setup({ alice: { roll: ['good'] }, good: { posts: [{ text: full }] } })
  try {
    // a roll entry nobody answers for: a closed port
    s.web.blogs.alice.rollLink = `data:,${encodeURIComponent(`${s.web.home('good')}\nhttp://127.0.0.1:1/feed.xml`)}`
    await t.goto(s.home)
    await submit(t, s.web.domain('alice'))
    await t.waitFor('#result .roll li')
    t.deepEqual(await t.eval(() => [...document.querySelectorAll('#result .roll .status-dot')].map(d => d.title)), ['200', 'no answer'])
  } finally { await s.close() }
})

test('e2e: submit: while a check runs there is a spinner and the button waits', async t => {
  const s = await setup({ alice: { roll: [] } })
  try {
    await t.goto(s.home)
    let release
    const held = new Promise(resolve => { release = resolve })
    await t.page.setRequestInterception(true)
    t.page.on('request', async r => {
      if (r.url().includes('/check?')) await held
      r.continue()
    })
    await submit(t, s.web.domain('alice'))
    await t.waitFor('#result .spinner')
    t.is(await t.eval(() => document.querySelector('#check button').disabled), true)
    release()
    await t.waitFor('#result .roll-found')
    t.falsy(await t.exists('#result .spinner'))
    t.is(await t.eval(() => document.querySelector('#check button').disabled), false)
  } finally { await s.close() }
})

test('e2e: submit: a dormant blog says when it last posted on hover', async t => {
  const s = await setup({ alice: { roll: ['quiet'] }, quiet: { posts: [{ text: full, date: new Date(Date.UTC(2024, 2, 5)).toUTCString() }] } })
  try {
    await t.goto(s.home)
    await submit(t, s.web.domain('alice'))
    await t.waitFor('#result .roll li')
    t.ok(await t.exists('#result .status-dormant'))
    t.is(await t.eval(() => document.querySelector('#result .status-dot').title), 'last post Mar 2024')
  } finally { await s.close() }
})

test('e2e: submit: the circle as opml is one link away', async t => {
  const s = await setup({ alice: { roll: [] } })
  try {
    await t.goto(s.home)
    await submit(t, s.web.domain('alice'))
    await t.waitFor('#result .roll-found')
    t.is(await t.eval(() => document.querySelector('#result a.circle-opml').getAttribute('href')), `/circle/${s.web.domain('alice')}.opml`)
    t.falsy(await t.exists('#result .friends'))
  } finally { await s.close() }
})
