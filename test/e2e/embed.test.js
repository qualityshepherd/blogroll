import { e2e as test } from '../testpup.js'
import { serveApp } from '../helpers/app.js'
import { makeDb } from '../helpers/db.js'

// a blog page on alice.localhost with the embed from blogroll.localhost
const serve = async (pages) => {
  const db = makeDb()
  const app = await serveApp({ DB: db }, pages)
  const { port, at } = app
  const alice = `alice.localhost:${port}`

  // alice lists bob, bob lists carol
  const blog = (domain, roll) => db.sqlite.prepare(
    "INSERT INTO blogs (domain, home, registered, roll_link, roll, added) VALUES (?, ?, ?, 'x', ?, 0)"
  ).run(domain, `http://${domain}/`, domain === alice ? 1 : 0, JSON.stringify(roll.map(friend => ({ domain: friend, url: `http://${friend}/feed.xml`, home: `http://${friend}/` }))))
  blog(alice, [`bob.localhost:${port}`])
  blog(`bob.localhost:${port}`, [`carol.localhost:${port}`])

  const mention = (from, post, title, toPath) => db.sqlite.prepare(
    "INSERT INTO mentions (from_domain, from_post, from_title, from_date, to_domain, to_url) VALUES (?, ?, ?, '2026-12-01T00:00:00Z', ?, ?)"
  ).run(`${from}.localhost:${port}`, post, title, alice, at('alice', toPath))

  return { db, at, mention, close: app.close }
}

const post = (extraHead = '', body = '') => port =>
  `<!doctype html><html><head>${extraHead}</head><body><article id="post"><p>words</p>${body}` +
  `<script src="http://blogroll.localhost:${port}/embed.js" defer></script></article></body></html>`

// let every fetch land before asserting something isn't there
const settled = t => t.page.waitForNetworkIdle({ idleTime: 300 })

test('e2e: embed: a post grows a mentioned by list right where the tag sits', async t => {
  const site = await serve({ '/posts/1': post() })
  try {
    site.mention('bob', site.at('bob', '/posts/hi'), 'Hi Alice', '/posts/1')
    site.mention('carol', site.at('carol', '/posts/me-too'), 'Me too', '/posts/1/')
    await t.goto(site.at('alice', '/posts/1'))
    await t.waitFor('.blogroll-mentions li')
    t.is(await t.count('.blogroll-mentions li'), 2)
    t.is(await t.getText('.blogroll-mentions-heading'), 'Mentioned by')
    t.ok(await t.eval(() => document.querySelector('script[src$="embed.js"]').nextElementSibling.classList.contains('blogroll-mentions')))
    const items = await t.eval(() => [...document.querySelectorAll('.blogroll-mentions li')].map(li => ({ text: li.textContent, href: li.querySelector('a').href })))
    const bob = items.find(i => i.text.startsWith('Hi Alice'))
    t.is(bob.href, site.at('bob', '/posts/hi'))
    t.falsy(bob.text.includes('via'))
    const carol = items.find(i => i.text.startsWith('Me too'))
    t.match(carol.text, /carol\.localhost:\d+ via bob\.localhost:\d+$/)
  } finally { await site.close() }
})

test('e2e: embed: no mentions, nothing on the page at all', async t => {
  const site = await serve({ '/posts/1': post() })
  try {
    await t.goto(site.at('alice', '/posts/1'))
    await settled(t)
    t.falsy(await t.exists('.blogroll-mentions'))
  } finally { await site.close() }
})

test('e2e: embed: canonical beats the address bar', async t => {
  const site = await serve({
    '/posts/1': port => post(`<link rel="canonical" href="http://alice.localhost:${port}/posts/the-real-one">`)(port)
  })
  try {
    site.mention('bob', site.at('bob', '/posts/hi'), 'Hi Alice', '/posts/the-real-one')
    await t.goto(site.at('alice', '/posts/1'))
    await t.waitFor('.blogroll-mentions li')
    t.is(await t.count('.blogroll-mentions li'), 1)
  } finally { await site.close() }
})

test('e2e: embed: data-manual waits to be asked, for single page apps', async t => {
  const site = await serve({
    '/app': port => '<!doctype html><html><body><article id="post"></article>' +
      `<script src="http://blogroll.localhost:${port}/embed.js" data-manual defer></script></body></html>`
  })
  try {
    site.mention('bob', site.at('bob', '/posts/hi'), 'Hi Alice', '/posts/1')
    await t.goto(site.at('alice', '/app'))
    await settled(t)
    t.falsy(await t.exists('.blogroll-mentions'))
    await t.eval(url => window.blogrollMentions(document.getElementById('post'), url), site.at('alice', '/posts/1'))
    await t.waitFor('#post .blogroll-mentions li')
    t.is(await t.count('.blogroll-mentions li'), 1)
  } finally { await site.close() }
})

test('e2e: embed: only http links make it onto the page, and text stays text', async t => {
  const site = await serve({ '/posts/1': post() })
  try {
    site.mention('bob', 'javascript:alert(1)', 'evil', '/posts/1')
    site.mention('bob', site.at('bob', '/posts/ok'), '<img src=x onerror=alert(1)>', '/posts/1')
    await t.goto(site.at('alice', '/posts/1'))
    await t.waitFor('.blogroll-mentions li')
    t.is(await t.count('.blogroll-mentions li'), 1)
    t.falsy(await t.exists('.blogroll-mentions img'))
    t.contains(await t.getText('.blogroll-mentions li a'), '<img')
  } finally { await site.close() }
})

test('e2e: embed: two copies of the tag still make one list', async t => {
  const site = await serve({
    '/posts/1': port => post('', `<script src="http://blogroll.localhost:${port}/embed.js" defer></script>`)(port)
  })
  try {
    site.mention('bob', site.at('bob', '/posts/hi'), 'Hi Alice', '/posts/1')
    await t.goto(site.at('alice', '/posts/1'))
    await t.waitFor('.blogroll-mentions li')
    await settled(t)
    t.is(await t.count('.blogroll-mentions'), 1)
  } finally { await site.close() }
})

test('e2e: embed: data-all lists every mention of the site, and which page each one linked', async t => {
  const site = await serve({
    '/mentions': port => '<!doctype html><html><body><main><h1>Mentions</h1>' +
      `<script src="http://blogroll.localhost:${port}/embed.js" data-all defer></script></main></body></html>`
  })
  try {
    site.mention('bob', site.at('bob', '/posts/hi'), 'Hi Alice', '/posts/1')
    site.mention('carol', site.at('carol', '/posts/yo'), 'Yo', '/posts/2')
    await t.goto(site.at('alice', '/mentions'))
    await t.waitFor('.blogroll-mentions li')
    const items = await t.eval(() => [...document.querySelectorAll('.blogroll-mentions li')].map(li => li.textContent))
    t.is(items.length, 2)
    t.ok(items.some(i => i.startsWith('Hi Alice') && i.endsWith('on /posts/1')))
    t.ok(items.some(i => i.startsWith('Yo') && i.includes('via bob') && i.endsWith('on /posts/2')))
  } finally { await site.close() }
})

test('e2e: embed: data-roll lists the roll, freshest post first, with links to blog and post', async t => {
  const site = await serve({
    '/blogroll': port => '<!doctype html><html><body><main><h1>Blogroll</h1>' +
      `<script src="http://blogroll.localhost:${port}/embed.js" data-roll defer></script></main></body></html>`
  })
  try {
    const port = new URL(site.at('alice', '/')).port
    const latest = (name, title, date, image = null) => site.db.sqlite.prepare('INSERT INTO blogs (domain, home, added, post_title, post_url, post_date, feed_image) VALUES (?, ?, 0, ?, ?, ?, ?) ON CONFLICT(domain) DO UPDATE SET post_title = excluded.post_title, post_url = excluded.post_url, post_date = excluded.post_date, feed_image = excluded.feed_image')
      .run(`${name}.localhost:${port}`, site.at(name, '/'), title, site.at(name, `/posts/${name}`), date, image)
    // alice lists bob; carol joins her roll for this one
    const alice = `alice.localhost:${port}`
    site.db.sqlite.prepare('UPDATE blogs SET roll = ? WHERE domain = ?').run(JSON.stringify(['bob', 'carol'].map(name => ({ domain: `${name}.localhost:${port}`, url: site.at(name, '/feed.xml'), home: site.at(name, '/') }))), alice)
    // a real image, so it loads: a missing one turns into the letter
    const avatar = site.at('blogroll', '/favicon.svg')
    latest('bob', 'Older <b>post</b>', '2026-11-01T00:00:00.000Z', avatar)
    latest('carol', 'Newer post', '2026-12-01T00:00:00.000Z')
    await t.goto(site.at('alice', '/blogroll'))
    await t.waitFor('.blogroll-roll li')
    const items = await t.eval(() => [...document.querySelectorAll('.blogroll-roll li')].map(li => ({
      blog: li.querySelector('.blogroll-roll-blog').href,
      post: li.querySelector('.blogroll-roll-post').href,
      title: li.querySelector('.blogroll-roll-post').textContent,
      when: li.querySelector('time').getAttribute('datetime'),
      image: li.querySelector('img.blogroll-roll-image')?.src || null,
      referrer: li.querySelector('img.blogroll-roll-image')?.referrerPolicy || null,
      letter: li.querySelector('.blogroll-roll-mark text')?.textContent || null
    })))
    t.deepEqual(items.map(i => i.blog), [site.at('carol', '/'), site.at('bob', '/')])
    t.is(items[0].post, site.at('carol', '/posts/carol'))
    t.is(items[1].title, 'Older <b>post</b>')
    t.is(items[0].when, '2026-12-01T00:00:00.000Z')
    // bob has an avatar, loaded without saying where from; carol gets her letter
    t.deepEqual([items[1].image, items[1].referrer, items[1].letter], [avatar, 'no-referrer', null])
    t.deepEqual([items[0].image, items[0].letter], [null, 'C'])
    t.ok(await t.eval(() => document.querySelector('script[src$="embed.js"]').nextElementSibling.classList.contains('blogroll-roll')))
  } finally { await site.close() }
})

// a roll on a theme that never heard of it: no bullets, picture beside the words
const rollPage = (extraHead = '', attrs = '') => port => `<!doctype html><html><head>${extraHead}</head><body><main>` +
  `<script src="http://blogroll.localhost:${port}/embed.js" data-roll ${attrs} defer></script></main></body></html>`
const rollLooks = t => t.eval(() => ({
  bullets: getComputedStyle(document.querySelector('.blogroll-roll')).listStyleType,
  row: getComputedStyle(document.querySelector('.blogroll-roll li')).display
}))

test('e2e: embed: a roll is styled on a page with no css for it', async t => {
  const site = await serve({ '/blogroll': rollPage() })
  try {
    await t.goto(site.at('alice', '/blogroll'))
    await t.waitFor('.blogroll-roll li')
    t.deepEqual(await rollLooks(t), { bullets: 'none', row: 'flex' })
    t.is(await t.count('style[data-blogroll]'), 1)
  } finally { await site.close() }
})

test('e2e: embed: a long post title keeps its row one line high', async t => {
  const site = await serve({ '/blogroll': rollPage('<style>main { width: 320px }</style>') })
  try {
    const port = new URL(site.at('alice', '/')).port
    const latest = (name, title) => site.db.sqlite.prepare('INSERT INTO blogs (domain, home, added, post_title, post_url, post_date) VALUES (?, ?, 0, ?, ?, ?) ON CONFLICT(domain) DO UPDATE SET post_title = excluded.post_title, post_url = excluded.post_url, post_date = excluded.post_date')
      .run(`${name}.localhost:${port}`, site.at(name, '/'), title, site.at(name, `/posts/${name}`), '2026-12-01T00:00:00.000Z')
    site.db.sqlite.prepare('UPDATE blogs SET roll = ? WHERE domain = ?').run(JSON.stringify(['bob', 'carol'].map(name => ({ domain: `${name}.localhost:${port}`, url: site.at(name, '/feed.xml'), home: site.at(name, '/') }))), `alice.localhost:${port}`)
    latest('bob', 'I Rode RedCoach in Texas. Here Is My Honest Review of the Whole Long Trip')
    latest('carol', 'Short')
    await t.goto(site.at('alice', '/blogroll'))
    await t.waitFor('.blogroll-roll li + li')
    const heights = await t.eval(() => [...document.querySelectorAll('.blogroll-roll li')].map(li => li.offsetHeight))
    t.is(heights[0], heights[1])
  } finally { await site.close() }
})

// a mentions feed on a roll is a guest: a dashed ring in blogroll's color, so it
// doesn't read as one more blog. the class is there for your css either way
test('e2e: embed: a mentions feed on the roll gets a ring', async t => {
  const site = await serve({ '/blogroll': rollPage() })
  try {
    const port = new URL(site.at('alice', '/')).port
    const entry = (name, url) => ({ domain: `${name}.localhost:${port}`, url, home: site.at(name, '/') })
    site.db.sqlite.prepare('UPDATE blogs SET roll = ? WHERE domain = ?')
      .run(JSON.stringify([entry('bob', site.at('bob', '/feed.xml')), entry('blogroll', site.at('blogroll', `/mentions/alice.localhost:${port}.xml`))]), `alice.localhost:${port}`)
    await t.goto(site.at('alice', '/blogroll'))
    await t.waitFor('.blogroll-roll li + li')
    const rings = await t.eval(() => [...document.querySelectorAll('.blogroll-roll li')].map(li => ({
      blog: li.querySelector('.blogroll-roll-blog').textContent,
      guest: li.classList.contains('blogroll-roll-mentions'),
      ring: (style => `${style.outlineStyle} ${style.outlineColor} ${style.filter}`)(getComputedStyle(li.querySelector('.blogroll-roll-image, .blogroll-roll-mark')))
    })))
    const guest = rings.find(ring => ring.guest)
    t.is(guest?.blog, `blogroll.localhost:${port}`)
    t.is(guest.ring, 'dashed rgb(149, 122, 101) brightness(0.8)')
    t.match(rings.find(ring => !ring.guest).ring, /^none /)
  } finally { await site.close() }
})

// under the roll: how full it is, where it comes from, and the roll to take
// away. the count is the owner's own picks against the cap; the link is
// blogroll itself
test('e2e: embed: the roll says how full it is, where it\'s from, and offers its opml', async t => {
  const site = await serve({ '/blogroll': rollPage() })
  try {
    const port = new URL(site.at('alice', '/')).port
    const entry = (name, url) => ({ domain: `${name}.localhost:${port}`, url, home: site.at(name, '/') })
    site.db.sqlite.prepare('UPDATE blogs SET roll = ? WHERE domain = ?')
      .run(JSON.stringify([entry('bob', site.at('bob', '/feed.xml')), entry('blogroll', site.at('blogroll', `/mentions/alice.localhost:${port}.xml`))]), `alice.localhost:${port}`)
    await t.goto(site.at('alice', '/blogroll'))
    await t.waitFor('.blogroll-roll-count a')
    const count = await t.eval(() => {
      const line = document.querySelector('.blogroll-roll-count')
      const opml = line.querySelector('.blogroll-roll-opml')
      return { text: line.textContent.replace(/\s+/g, ' '), href: line.querySelector('a').href, after: line.previousElementSibling.className, opml: opml?.href, icon: Boolean(opml?.querySelector('svg')) }
    })
    t.is(count.text, '2 of 42 \u00b7 blogroll \u00b7 OPML \u00b7 random')
    // the whole roll, for a reader: the same download the check page has
    t.is(count.opml, `http://blogroll.localhost:${port}/roll/alice.localhost:${port}.opml`)
    t.ok(count.icon)
    t.is(count.href, `http://blogroll.localhost:${port}/`)
    t.is(count.after, 'blogroll-roll')
  } finally { await site.close() }
})

// the webring button: somewhere in your circle, your roll or theirs, never
// your own blog. from the circle opml blogroll already serves
test('e2e: embed: random goes to a blog in the circle, a friend\'s friend included', async t => {
  // every blog has a homepage to land on
  const site = await serve({ '/blogroll': rollPage(), '/': () => '<!doctype html><p>home</p>' })
  try {
    const port = new URL(site.at('alice', '/')).port
    const circle = [site.at('bob', '/'), site.at('carol', '/')]
    const landed = new Set()
    for (let i = 0; i < 12 && landed.size < 2; i++) {
      await t.goto(site.at('alice', '/blogroll'))
      await t.waitAndClick('.blogroll-roll-random')
      await t.page.waitForFunction(at => location.host !== at, {}, `alice.localhost:${port}`)
      landed.add(await t.eval(() => location.href))
    }
    t.deepEqual([...landed].sort(), circle.sort())
  } finally { await site.close() }
})

test('e2e: embed: data-bare leaves the roll to your css', async t => {
  const site = await serve({ '/blogroll': rollPage('', 'data-bare') })
  try {
    await t.goto(site.at('alice', '/blogroll'))
    await t.waitFor('.blogroll-roll li')
    t.deepEqual(await rollLooks(t), { bullets: 'disc', row: 'list-item' })
    t.is(await t.count('style[data-blogroll]'), 0)
  } finally { await site.close() }
})

test('e2e: embed: any rule your theme writes beats the built-in style', async t => {
  const site = await serve({ '/blogroll': rollPage('<style>.blogroll-roll li { display: block }</style>') })
  try {
    await t.goto(site.at('alice', '/blogroll'))
    await t.waitFor('.blogroll-roll li')
    t.deepEqual(await rollLooks(t), { bullets: 'none', row: 'block' })
  } finally { await site.close() }
})

test('e2e: embed: a single page app fills a placeholder with blogrollRoll(el)', async t => {
  const site = await serve({
    '/blogroll': port => '<!doctype html><html><body><main id="page"></main>' +
      `<script src="http://blogroll.localhost:${port}/embed.js" data-manual defer></script>` +
      // what a spa does: render markdown with innerHTML, then hand over the placeholder
      '<script>addEventListener("DOMContentLoaded", () => { document.getElementById("page").innerHTML = "<h1>Blogroll</h1><div data-blogroll-roll></div>"; window.blogrollRoll(document.querySelector("[data-blogroll-roll]")) })</script>' +
      '</body></html>'
  })
  try {
    await t.goto(site.at('alice', '/blogroll'))
    await t.waitFor('[data-blogroll-roll] .blogroll-roll li')
    t.is(await t.count('.blogroll-roll li'), 1)
    t.is(await t.eval(() => document.querySelector('.blogroll-roll-blog').href), site.at('bob', '/'))
  } finally { await site.close() }
})

test('e2e: embed: a div drawn later by a single page app fills itself, no call needed', async t => {
  const site = await serve({
    '/about': port => '<!doctype html><html><body><main id="page"></main>' +
      `<script src="http://blogroll.localhost:${port}/embed.js" data-manual defer></script>` +
      '<script>setTimeout(() => { document.getElementById("page").innerHTML = "<h1>About</h1><div data-blogroll-roll></div>" }, 300)</script>' +
      '</body></html>'
  })
  try {
    await t.goto(site.at('alice', '/about'))
    await t.waitFor('[data-blogroll-roll] .blogroll-roll li')
    await settled(t)
    t.is(await t.count('.blogroll-roll'), 1)
    t.is(await t.eval(() => document.querySelector('.blogroll-roll-blog').href), site.at('bob', '/'))
  } finally { await site.close() }
})

test('e2e: embed: a markdown page with the div fills it, the script sitting in the theme', async t => {
  const site = await serve({
    '/about': port => '<!doctype html><html><head>' +
      `<script src="http://blogroll.localhost:${port}/embed.js" defer></script></head>` +
      '<body><article><h1>About</h1><p>words</p><div data-blogroll-roll></div></article></body></html>'
  })
  try {
    await t.goto(site.at('alice', '/about'))
    await t.waitFor('[data-blogroll-roll] .blogroll-roll li')
    await settled(t)
    t.is(await t.count('.blogroll-roll'), 1)
  } finally { await site.close() }
})

test('e2e: embed: an avatar that won\'t load falls back to the letter', async t => {
  const site = await serve({
    '/blogroll': port => '<!doctype html><html><body>' +
      `<script src="http://blogroll.localhost:${port}/embed.js" data-roll defer></script></body></html>`
  })
  try {
    const port = new URL(site.at('alice', '/')).port
    site.db.sqlite.prepare('UPDATE blogs SET feed_image = ? WHERE domain = ?').run(site.at('bob', '/gone.png'), `bob.localhost:${port}`)
    await t.goto(site.at('alice', '/blogroll'))
    await t.waitFor('.blogroll-roll li .blogroll-roll-mark')
    t.falsy(await t.exists('.blogroll-roll-image'))
    t.is(await t.eval(() => document.querySelector('.blogroll-roll-mark text').textContent), 'B')
  } finally { await site.close() }
})

// testing somewhere that isn't the blog (jsbin, localhost): say why nothing showed
test('e2e: embed: a roll that isn\'t there leaves a hint in the console, nothing on the page', async t => {
  const site = await serve({
    '/blogroll': port => '<!doctype html><html><body>' +
      `<script src="http://blogroll.localhost:${port}/embed.js" data-roll data-domain="nobody.example" defer></script></body></html>`
  })
  try {
    const logged = []
    t.page.on('console', message => logged.push(message.text()))
    await t.goto(site.at('alice', '/blogroll'))
    await settled(t)
    t.falsy(await t.exists('.blogroll-roll'))
    t.ok(logged.some(line => line.includes('nobody.example') && line.includes('data-domain')), logged.join(' | '))
  } finally { await site.close() }
})

// a tag guest: a # for a picture, the same dashed ring, and whose post it is
// on the post's own line, so any layout with room for a post has room for it
test('e2e: embed: a tag on the roll is a # with a ring, its post saying whose', async t => {
  const site = await serve({ '/blogroll': rollPage() })
  try {
    const port = new URL(site.at('alice', '/')).port
    const bob = `bob.localhost:${port}`
    const tag = { domain: `blogroll.localhost:${port}`, url: site.at('blogroll', '/tags/rss.xml'), home: site.at('blogroll', '/tags/rss'), title: '', guest: { kind: 'tag', tag: 'rss' } }
    site.db.sqlite.prepare('UPDATE blogs SET roll = ? WHERE domain = ?')
      .run(JSON.stringify([{ domain: bob, url: site.at('bob', '/feed.xml'), home: site.at('bob', '/') }, tag]), `alice.localhost:${port}`)
    site.db.sqlite.prepare("INSERT INTO tags (tag, domain, post, title, date) VALUES ('rss', ?, ?, 'Feeds rule', '2026-12-01T00:00:00Z')").run(bob, site.at('bob', '/posts/feeds'))
    await t.goto(site.at('alice', '/blogroll'))
    await t.waitFor('.blogroll-roll-tag')
    const shown = await t.eval(() => {
      const li = document.querySelector('.blogroll-roll-tag')
      const mark = li.querySelector('.blogroll-roll-mark')
      const style = getComputedStyle(mark)
      return { name: li.querySelector('.blogroll-roll-blog').textContent, mark: mark.textContent, ring: style.outlineStyle, post: li.querySelector('.blogroll-roll-post').textContent, items: li.children.length }
    })
    t.deepEqual(shown, { name: '#rss', mark: '#', ring: 'dashed', post: `Feeds rule · ${bob}`, items: shown.items })
    t.ok(!(await t.exists('.blogroll-roll-via')))
  } finally { await site.close() }
})
