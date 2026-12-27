import { e2e as test } from '../testpup.js'
import { serveApp } from '../helpers/app.js'
import { makeWeb } from '../helpers/web.js'
import { makeDb } from '../helpers/db.js'
import { register, runQueue } from '../../worker/queue.js'
import { readerKeys } from '../../assets/reader-keys.js'

// the reader page in a real browser: its webcrypto makes the key, and the
// address it makes opens the feed once that key is on the tag
const PHRASE = 'a phrase only alice knows'

const setup = async blogs => {
  const web = await makeWeb(blogs)
  const db = makeDb()
  const app = await serveApp({ DB: db })
  const page = `http://blogroll.localhost:${app.port}/reader.html`
  const drain = async () => {
    await register(db, web.home('alice'))
    for (let i = 0; i < 100; i++) if ((await runQueue(db, { budget: 1000, queries: 1000 })).idle) return
  }
  return { web, page, drain, close: async () => { await app.close(); await web.close() } }
}

const fill = async (t, domain) => {
  await t.type('#domain', domain)
  await t.type('#phrase', PHRASE)
  await t.waitFor('#key')
}

test('e2e: reader: the browser makes the key the tests make, and the address works', async t => {
  const site = await setup({ alice: { roll: ['bob'] }, bob: { posts: [{ title: 'Hi' }] } })
  try {
    const domain = site.web.domain('alice')
    const { key } = await readerKeys(domain, PHRASE)
    site.web.blogs.alice.key = key
    await site.drain()
    await t.goto(site.page)
    await fill(t, domain)
    t.is(await t.getText('#key'), `data-pubkey="${key}"`)
    await t.page.click('#test')
    await t.page.waitForFunction(() => document.getElementById('verdict')?.textContent)
    t.contains(await t.getText('#verdict'), 'It works')
  } finally { await site.close() }
})

test('e2e: reader: no pubkey on the tag yet says so', async t => {
  const site = await setup({ alice: { roll: ['bob'] }, bob: {} })
  try {
    await site.drain()
    await t.goto(site.page)
    await fill(t, site.web.domain('alice'))
    await t.page.click('#test')
    await t.page.waitForFunction(() => document.getElementById('verdict')?.textContent)
    t.contains(await t.getText('#verdict'), 'No pubkey on your tag yet')
  } finally { await site.close() }
})

test('e2e: reader: a weak phrase gets the meter and no key', async t => {
  const site = await setup({ alice: { roll: ['bob'] }, bob: {} })
  try {
    await t.goto(site.page)
    await t.type('#domain', site.web.domain('alice'))
    await t.type('#phrase', 'password')
    await t.page.waitForFunction(() => document.getElementById('strength-flavor')?.textContent)
    t.is(await t.getText('#strength-flavor'), 'your dog could guess this')
    await t.wait(800)
    t.falsy(await t.exists('#key'))
  } finally { await site.close() }
})
