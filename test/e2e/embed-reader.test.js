import { e2e as test } from '../testpup.js'
import { serveApp } from '../helpers/app.js'
import { makeDb } from '../helpers/db.js'
import { readerKeys } from '../../assets/reader-keys.js'

// the reader, on alice's own blogroll page: a lock when her roll has a key,
// her address pasted once, then her roll's posts, words and all
const page = port => '<!doctype html><html><body><main><h1>Blogroll</h1><div data-blogroll-roll></div></main>' +
  `<script src="http://blogroll.localhost:${port}/embed.js" defer></script></body></html>`

const serve = async ({ key = true, content = '<p>bob words</p>' } = {}) => {
  const db = makeDb()
  const app = await serveApp({ DB: db }, { '/blogroll': page })
  const alice = `alice.localhost:${app.port}`
  const bob = `bob.localhost:${app.port}`
  const keys = await readerKeys(alice, 'a phrase only alice knows', { rounds: 1000 })
  db.sqlite.prepare("INSERT INTO blogs (domain, home, registered, roll_link, roll, reader_key, added) VALUES (?, ?, 1, 'x', ?, ?, 0)")
    .run(alice, app.at('alice'), JSON.stringify([{ domain: bob, url: app.at('bob', '/feed.xml'), home: app.at('bob'), title: 'Bob' }]), key ? keys.key : null)
  db.sqlite.prepare('INSERT INTO blogs (domain, home, added, post_title, post_url, post_date) VALUES (?, ?, 0, ?, ?, ?)')
    .run(bob, app.at('bob'), 'Hi', app.at('bob', '/posts/hi'), '2026-12-01T00:00:00.000Z')
  db.sqlite.prepare('INSERT INTO posts (domain, url, title, date, content) VALUES (?, ?, ?, ?, ?)')
    .run(bob, app.at('bob', '/posts/hi'), 'Hi', '2026-12-01T00:00:00.000Z', content)
  const address = `http://blogroll.localhost:${app.port}/reader/${alice}/${keys.signature}.xml`
  return { db, app, alice, address, close: app.close }
}

const settled = t => t.page.waitForNetworkIdle({ idleTime: 300 })

const unlock = async (t, address) => {
  await t.waitFor('.blogroll-reader-lock')
  await t.page.click('.blogroll-reader-lock')
  await t.type('.blogroll-reader-unlock input', address)
  await t.page.click('.blogroll-reader-unlock button')
  await t.waitFor('.blogroll-reader li')
}

test('e2e: reader: no key on the roll, no lock, just the roll', async t => {
  const site = await serve({ key: false })
  try {
    await t.goto(site.app.at('alice', '/blogroll'))
    await t.waitFor('.blogroll-roll li')
    await settled(t)
    t.falsy(await t.exists('.blogroll-reader-lock'))
  } finally { await site.close() }
})

test('e2e: reader: paste your address and the roll turns into your reader, and stays one', async t => {
  const site = await serve()
  try {
    await t.goto(site.app.at('alice', '/blogroll'))
    await unlock(t, site.address)
    t.is(await t.getText('.blogroll-reader-title'), 'Hi')
    t.is(await t.eval(() => document.querySelector('.blogroll-reader-title').href), site.app.at('bob', '/posts/hi'))
    t.is(await t.getText('.blogroll-reader-blog'), 'Bob')
    t.is(await t.eval(() => document.querySelector('.blogroll-reader-content').innerHTML), '<p>bob words</p>')
    t.falsy(await t.exists('.blogroll-roll'))
    await t.refresh()
    await t.waitFor('.blogroll-reader li')
    t.falsy(await t.exists('.blogroll-roll'))
  } finally { await site.close() }
})

test('e2e: reader: another site\'s address is not taken', async t => {
  const site = await serve()
  try {
    await t.goto(site.app.at('alice', '/blogroll'))
    await t.waitFor('.blogroll-reader-lock')
    await t.page.click('.blogroll-reader-lock')
    await t.type('.blogroll-reader-unlock input', 'https://evil.example/reader/x/y.xml')
    await t.page.click('.blogroll-reader-unlock button')
    await settled(t)
    t.falsy(await t.exists('.blogroll-reader li'))
    t.is(await t.eval(() => Object.keys(localStorage).length), 0)
  } finally { await site.close() }
})

// someone else's html on your page: rebuilt from a short list, never pasted in
test('e2e: reader: a post can\'t run script or sneak in anything risky', async t => {
  const site = await serve({
    content: '<p onclick="window.pwned = 1">hi <a href="javascript:window.pwned=1">x</a> <a href="/rel">rel</a></p>' +
      '<img src="x" onerror="window.pwned = 1"><img src="/pic.png" alt="pic"><script>window.pwned = 1</script>' +
      '<iframe src="https://evil.example"></iframe><style>body{display:none}</style><svg onload="window.pwned = 1"></svg>' +
      '<form action="https://evil.example"><input name="pw"></form><span style="position:fixed">kept text</span>'
  })
  try {
    await t.goto(site.app.at('alice', '/blogroll'))
    await unlock(t, site.address)
    await settled(t)
    const found = await t.eval(() => {
      const box = document.querySelector('.blogroll-reader-content')
      return {
        pwned: window.pwned,
        risky: box.querySelectorAll('script, iframe, style, svg, form, input, [style], [onclick], [onerror], [onload]').length,
        hrefs: [...box.querySelectorAll('a')].map(link => link.getAttribute('href')),
        images: [...box.querySelectorAll('img')].map(img => img.getAttribute('src')),
        text: box.textContent
      }
    })
    t.is(found.pwned, undefined)
    t.is(found.risky, 0)
    t.deepEqual(found.hrefs, [null, site.app.at('bob', '/rel')])
    t.deepEqual(found.images, [site.app.at('bob', '/posts/x'), site.app.at('bob', '/pic.png')])
    t.contains(found.text, 'kept text')
  } finally { await site.close() }
})

// a new key on the tag: the old address is refused, so it's forgotten
test('e2e: reader: a refused address is forgotten, and the roll comes back', async t => {
  const site = await serve()
  try {
    await t.goto(site.app.at('alice', '/blogroll'))
    await unlock(t, site.address)
    const other = await readerKeys(site.alice, 'a brand new phrase', { rounds: 1000 })
    site.db.sqlite.prepare('UPDATE blogs SET reader_key = ? WHERE domain = ?').run(other.key, site.alice)
    await t.refresh()
    await t.waitFor('.blogroll-roll li')
    t.falsy(await t.exists('.blogroll-reader li'))
    t.is(await t.eval(() => Object.keys(localStorage).length), 0)
  } finally { await site.close() }
})

test('e2e: reader: lock it again and this browser forgets the address', async t => {
  const site = await serve()
  try {
    await t.goto(site.app.at('alice', '/blogroll'))
    await unlock(t, site.address)
    await t.page.click('.blogroll-reader-forget')
    await t.waitFor('.blogroll-roll li')
    t.is(await t.eval(() => Object.keys(localStorage).length), 0)
  } finally { await site.close() }
})
