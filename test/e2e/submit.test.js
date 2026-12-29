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

test('e2e: submit: no tag yet, here is the tag to add, and the feed', async t => {
  const site = await setup({ alice: {} })
  try {
    await t.goto(site.home)
    await submit(t, site.web.domain('alice'))
    await t.waitFor('#result .no-tag')
    const text = await t.getText('#result')
    t.contains(text, '<link rel="blogroll" href="/blogroll">')
    t.contains(text, `http://blogroll.localhost:${new URL(site.home).port}/mentions/${site.web.domain('alice')}.xml`)
    t.deepEqual(rows(site.db, 'SELECT * FROM blogs'), [])
  } finally { await site.close() }
})

test('e2e: submit: no file to host? the list goes inside the tag', async t => {
  const site = await setup({ alice: {} })
  try {
    await t.goto(site.home)
    await submit(t, site.web.domain('alice'))
    await t.waitFor('#roll-list')
    await t.type('#roll-list', 'https://a.blog/feed.xml\nhttps://b.blog\n')
    const tag = await t.getText('#data-tag')
    const href = tag.match(/href="([^"]+)"/)[1]
    t.deepEqual(parseBlogroll(decodeDataUrl(href)).map(blog => blog.domain), ['a.blog', 'b.blog'])
  } finally { await site.close() }
})

test('e2e: submit: tag found, every blog on the roll with a status dot', async t => {
  const site = await setup({
    alice: { roll: ['good', 'broken', 'excerpts'] },
    good: { posts: [{ text: full }] },
    broken: { status: { '/feed.xml': 500 } },
    excerpts: { posts: [{ text: '<p>A teaser.</p>' }] }
  })
  try {
    await t.goto(site.home)
    await submit(t, site.web.domain('alice'))
    await t.waitFor('#result .roll li')
    const items = await t.eval(() => [...document.querySelectorAll('#result .roll li')].map(li => ({
      dot: [...li.querySelector('.status-dot').classList].find(className => className.startsWith('status-') && className !== 'status-dot'),
      text: li.querySelector('.roll-blog').textContent
    })))
    t.deepEqual(items.map(i => i.dot), ['status-ok', 'status-error', 'status-ok'])
    // just the domain, linked to the blog; the dot's hover is the http code,
    // or for a broken feed, what broke
    t.deepEqual(items.map(i => i.text.trim()), [site.web.domain('good'), site.web.domain('broken'), site.web.domain('excerpts')])
    t.deepEqual(await t.eval(() => [...document.querySelectorAll('#result .roll .roll-blog')].map(link => link.getAttribute('href'))),
      [site.web.home('good'), site.web.home('broken'), site.web.home('excerpts')])
    t.deepEqual(await t.eval(() => [...document.querySelectorAll('#result .roll .status-dot')].map(dot => dot.title)), ['200', 'http 500', '200'])
    t.ok(await t.exists('#result .roll-found .mark-ok'))
    t.falsy(await t.exists('#result .roll-found .mark-bad'))
    // how many it found, what the dots on this roll mean, and the live roll to take home
    t.contains(await t.getText('#result .roll-found p'), 'with 3 entries')
    t.deepEqual(await t.eval(() => [...document.querySelectorAll('#result .roll-legend .status-dot')].map(dot => dot.className)),
      ['status-dot status-ok', 'status-dot status-error'])
    t.contains(await t.getText('#result .live-roll code'), `<script src="${site.home}embed.js" data-roll defer></script>`)
    // the mentions feed comes first: mentions land under posts without a word to the blogger
    t.deepEqual(await t.eval(() => [...document.querySelectorAll('#result section')].map(section => section.className)), ['mentions-feed', 'live-roll'])
    // the rest is in the docs
    t.ok(await t.exists('#result a[href="/docs"]'))
    t.is(await t.getText('#result .mentions-feed code'), `${site.home}mentions/${site.web.domain('alice')}.xml`)
    t.is(rows(site.db, 'SELECT registered FROM blogs WHERE domain = ?', site.web.domain('alice'))[0].registered, 1)
  } finally { await site.close() }
})

test('e2e: submit: a homepage we cannot load says so', async t => {
  const site = await setup({ alice: { status: { '/': 503 } } })
  try {
    await t.goto(site.home)
    await submit(t, site.web.domain('alice'))
    await t.waitFor('#result .error')
    t.contains(await t.getText('#result .error'), 'http 503')
  } finally { await site.close() }
})

test('e2e: submit: a pasted post url works, and the check is a link you can share', async t => {
  const site = await setup({ alice: { roll: [] } })
  try {
    await t.goto(site.home)
    await submit(t, `${site.web.home('alice')}posts/whatever`)
    await t.waitFor('#result .roll-found')
    t.contains(t.url(), `?domain=${encodeURIComponent(site.web.domain('alice'))}`)
    await t.goto(t.url())
    await t.waitFor('#result .roll-found')
    t.is(await t.eval(() => document.getElementById('domain').value), site.web.domain('alice'))
  } finally { await site.close() }
})

test('e2e: submit: junk in the box is a nudge, not a request', async t => {
  const site = await setup({})
  try {
    await t.goto(site.home)
    await submit(t, 'not a domain')
    await t.waitFor('#result .error')
    t.is(t.url(), site.home)
  } finally { await site.close() }
})

test('e2e: submit: a tag pointing at a web page says so, and offers the list-in-the-tag box', async t => {
  const site = await setup({ alice: { rollLink: '/' } })
  try {
    await t.goto(site.home)
    await submit(t, site.web.domain('alice'))
    await t.waitFor('#result .roll-found .error')
    t.ok(await t.exists('#result .roll-found .mark-bad'))
    t.falsy(await t.exists('#result .roll-found .mark-ok'))
    t.ok(await t.exists('#roll-list'))
  } finally { await site.close() }
})

test('e2e: submit: every snippet has a copy button that copies exactly the snippet', async t => {
  const site = await setup({ alice: {} })
  try {
    await t.context.overridePermissions(new URL(site.home).origin, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write'])
    await t.goto(site.home)
    await submit(t, site.web.domain('alice'))
    await t.waitFor('#result .no-tag')
    const boxes = await t.count('#result pre')
    t.is(await t.count('#result pre .copy'), boxes)
    const feed = `http://blogroll.localhost:${new URL(site.home).port}/mentions/${site.web.domain('alice')}.xml`
    const pre = await t.eval(feed => [...document.querySelectorAll('#result pre')].findIndex(block => block.querySelector('code').textContent === feed), feed)
    t.ok(pre >= 0)
    const buttons = await t.page.$$('#result pre .copy')
    await buttons[pre].click()
    await t.page.waitForFunction(i => document.querySelectorAll('#result pre .copy')[i].classList.contains('copied'), {}, pre)
    t.is(await t.eval(() => navigator.clipboard.readText()), feed)
  } finally { await site.close() }
})

// the rest of setup lives on its own page: /docs, as cloudflare serves docs.html
test('e2e: docs: the home page links them, and the self-host script downloads', async t => {
  const site = await setup({})
  try {
    await t.goto(site.home)
    await t.page.click('a[href="/docs"]')
    await t.waitFor('a[href="/embed.js"][download]')
    t.is(new URL(t.page.url()).pathname, '/docs')
  } finally { await site.close() }
})

// every section of the docs can be linked, and every link to one lands
test('e2e: docs: each heading links itself, and the home page links land', async t => {
  const site = await setup({})
  try {
    await t.goto(site.home)
    const wanted = await t.eval(() => [...document.querySelectorAll('a[href^="/docs#"]')].map(link => link.getAttribute('href').split('#')[1]))
    t.ok(wanted.length)
    await t.goto(`${site.home}docs`)
    const headings = await t.eval(() => [...document.querySelectorAll('h2')].map(heading => [heading.id, heading.querySelector('a')?.getAttribute('href')]))
    t.ok(headings.every(([id, href]) => id && href === `#${id}`))
    t.deepEqual(await t.eval(ids => ids.filter(id => !document.getElementById(id)), wanted), [])
  } finally { await site.close() }
})

// a ringed picture is a door: their roll is your hop 1, one click away
test('e2e: submit: a blog with its own roll is ringed and opens its roll', async t => {
  const site = await setup({ alice: { roll: ['bob', 'carol'] }, bob: { roll: ['dave'] }, carol: { posts: [{ text: full }] }, dave: { posts: [{ text: full }] } })
  try {
    await t.goto(`${site.home}?domain=${site.web.domain('bob')}`)
    await t.waitFor('#result .roll')
    await t.goto(`${site.home}?domain=${site.web.domain('alice')}`)
    await t.waitFor('#result .roll')
    const doors = await t.page.$$eval('#result .roll li', items => items.map(item => item.querySelector('a.roll-door')?.getAttribute('href') || null))
    t.deepEqual(doors, [`/?domain=${encodeURIComponent(site.web.domain('bob'))}`, null])
    t.ok(await t.exists('#result .roll-legend .roll-door-key'))
    await t.page.click('#result a.roll-door')
    await t.page.waitForFunction(dave => [...document.querySelectorAll('#result .roll-blog')].some(link => link.textContent === dave), {}, site.web.domain('dave'))
    t.is(await t.page.$eval('#domain', input => input.value), site.web.domain('bob'))
  } finally { await site.close() }
})

test('e2e: submit: each blog on the roll shows what it last wrote', async t => {
  const site = await setup({ alice: { roll: ['good', 'quiet'] }, good: { posts: [{ text: full }] }, quiet: { posts: [] } })
  try {
    const post = `${site.web.home('good')}posts/fences`
    // a real image that loads: the app's own icon
    const image = `${site.home}favicon.svg`
    site.db.sqlite.prepare('INSERT INTO blogs (domain, home, post_title, post_url, post_date, feed_image, added) VALUES (?, ?, ?, ?, ?, ?, 0)')
      .run(site.web.domain('good'), site.web.home('good'), 'Fences', post, new Date(Date.now() - 2 * 86400000).toISOString(), image)
    await t.goto(site.home)
    await submit(t, site.web.domain('alice'))
    await t.waitFor('#result .roll')
    const lines = await t.page.$$eval('#result .roll li', items => items.map(item => ({
      text: item.textContent,
      post: item.querySelector('.roll-post')?.href || null,
      // the picture first, the dot last
      first: item.firstElementChild.getAttribute('class'),
      last: item.lastElementChild.getAttribute('class'),
      image: item.querySelector('img')?.getAttribute('src') || null
    })))
    t.is(lines[0].post, post)
    t.contains(lines[0].text, 'Fences')
    t.contains(lines[0].text, '2 days ago')
    t.is(lines[1].post, null)
    // the live roll's picture: its image, or its letter in its color
    t.is(lines[0].image, image)
    t.contains(lines[1].first, 'roll-mark')
    t.contains(lines[0].last, 'status-dot')
    t.contains(lines[1].last, 'status-dot')
  } finally { await site.close() }
})

// a mentions feed on the roll is a guest, not a blog: a dashed ring, where
// a solid one means the blog has a roll of its own
test('e2e: submit: a mentions feed on the roll gets a dashed ring', async t => {
  const site = await setup({ bob: { posts: [] } })
  try {
    const mentions = `${site.home}mentions/${site.web.domain('alice')}.xml`
    site.web.blogs.alice = { rollLink: `data:text/plain,${encodeURIComponent([site.web.home('bob'), mentions].join('\n'))}` }
    await t.goto(site.home)
    await submit(t, site.web.domain('alice'))
    await t.waitFor('#result .roll li + li')
    const rings = await t.page.$$eval('#result .roll li', items => items.map(item => ({
      blog: item.querySelector('.roll-blog').textContent,
      href: item.querySelector('.roll-blog').href,
      ring: (style => `${style.outlineStyle} ${style.outlineColor} ${style.filter}`)(getComputedStyle(item.firstElementChild))
    })))
    // named for what it is, and it opens the mentions you can read
    const guest = rings.find(ring => ring.blog === 'mentions')
    t.is(guest?.ring, 'dashed rgb(149, 122, 101) brightness(0.8)')
    t.is(guest.href, mentions.replace(/\.xml$/, ''))
    t.match(rings.find(ring => ring.blog === site.web.domain('bob')).ring, /^none /)
    t.ok(await t.exists('#result .roll-legend .roll-guest-key'))
  } finally { await site.close() }
})
