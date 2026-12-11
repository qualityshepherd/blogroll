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
  ).run(domain, `http://${domain}/`, domain === alice ? 1 : 0, JSON.stringify(roll.map(d => ({ domain: d, url: `http://${d}/feed.xml`, home: `http://${d}/` }))))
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
  const s = await serve({ '/posts/1': post() })
  try {
    s.mention('bob', s.at('bob', '/posts/hi'), 'Hi Alice', '/posts/1')
    s.mention('carol', s.at('carol', '/posts/me-too'), 'Me too', '/posts/1/')
    await t.goto(s.at('alice', '/posts/1'))
    await t.waitFor('.blogroll-mentions li')
    t.is(await t.count('.blogroll-mentions li'), 2)
    t.is(await t.getText('.blogroll-mentions-heading'), 'Mentioned by')
    t.ok(await t.eval(() => document.querySelector('script[src$="embed.js"]').nextElementSibling.classList.contains('blogroll-mentions')))
    const items = await t.eval(() => [...document.querySelectorAll('.blogroll-mentions li')].map(li => ({ text: li.textContent, href: li.querySelector('a').href })))
    const bob = items.find(i => i.text.startsWith('Hi Alice'))
    t.is(bob.href, s.at('bob', '/posts/hi'))
    t.falsy(bob.text.includes('via'))
    const carol = items.find(i => i.text.startsWith('Me too'))
    t.match(carol.text, /carol\.localhost:\d+ via bob\.localhost:\d+$/)
  } finally { await s.close() }
})

test('e2e: embed: no mentions, nothing on the page at all', async t => {
  const s = await serve({ '/posts/1': post() })
  try {
    await t.goto(s.at('alice', '/posts/1'))
    await settled(t)
    t.falsy(await t.exists('.blogroll-mentions'))
  } finally { await s.close() }
})

test('e2e: embed: canonical beats the address bar', async t => {
  const s = await serve({
    '/posts/1': port => post(`<link rel="canonical" href="http://alice.localhost:${port}/posts/the-real-one">`)(port)
  })
  try {
    s.mention('bob', s.at('bob', '/posts/hi'), 'Hi Alice', '/posts/the-real-one')
    await t.goto(s.at('alice', '/posts/1'))
    await t.waitFor('.blogroll-mentions li')
    t.is(await t.count('.blogroll-mentions li'), 1)
  } finally { await s.close() }
})

test('e2e: embed: data-manual waits to be asked, for single page apps', async t => {
  const s = await serve({
    '/app': port => '<!doctype html><html><body><article id="post"></article>' +
      `<script src="http://blogroll.localhost:${port}/embed.js" data-manual defer></script></body></html>`
  })
  try {
    s.mention('bob', s.at('bob', '/posts/hi'), 'Hi Alice', '/posts/1')
    await t.goto(s.at('alice', '/app'))
    await settled(t)
    t.falsy(await t.exists('.blogroll-mentions'))
    await t.eval(url => window.blogrollMentions(document.getElementById('post'), url), s.at('alice', '/posts/1'))
    await t.waitFor('#post .blogroll-mentions li')
    t.is(await t.count('.blogroll-mentions li'), 1)
  } finally { await s.close() }
})

test('e2e: embed: only http links make it onto the page, and text stays text', async t => {
  const s = await serve({ '/posts/1': post() })
  try {
    s.mention('bob', 'javascript:alert(1)', 'evil', '/posts/1')
    s.mention('bob', s.at('bob', '/posts/ok'), '<img src=x onerror=alert(1)>', '/posts/1')
    await t.goto(s.at('alice', '/posts/1'))
    await t.waitFor('.blogroll-mentions li')
    t.is(await t.count('.blogroll-mentions li'), 1)
    t.falsy(await t.exists('.blogroll-mentions img'))
    t.contains(await t.getText('.blogroll-mentions li a'), '<img')
  } finally { await s.close() }
})

test('e2e: embed: two copies of the tag still make one list', async t => {
  const s = await serve({
    '/posts/1': port => post('', `<script src="http://blogroll.localhost:${port}/embed.js" defer></script>`)(port)
  })
  try {
    s.mention('bob', s.at('bob', '/posts/hi'), 'Hi Alice', '/posts/1')
    await t.goto(s.at('alice', '/posts/1'))
    await t.waitFor('.blogroll-mentions li')
    await settled(t)
    t.is(await t.count('.blogroll-mentions'), 1)
  } finally { await s.close() }
})

test('e2e: embed: data-all lists every mention of the site, and which page each one linked', async t => {
  const s = await serve({
    '/mentions': port => '<!doctype html><html><body><main><h1>Mentions</h1>' +
      `<script src="http://blogroll.localhost:${port}/embed.js" data-all defer></script></main></body></html>`
  })
  try {
    s.mention('bob', s.at('bob', '/posts/hi'), 'Hi Alice', '/posts/1')
    s.mention('carol', s.at('carol', '/posts/yo'), 'Yo', '/posts/2')
    await t.goto(s.at('alice', '/mentions'))
    await t.waitFor('.blogroll-mentions li')
    const items = await t.eval(() => [...document.querySelectorAll('.blogroll-mentions li')].map(li => li.textContent))
    t.is(items.length, 2)
    t.ok(items.some(i => i.startsWith('Hi Alice') && i.endsWith('on /posts/1')))
    t.ok(items.some(i => i.startsWith('Yo') && i.includes('via bob') && i.endsWith('on /posts/2')))
  } finally { await s.close() }
})
