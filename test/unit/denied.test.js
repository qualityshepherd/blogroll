import { unit as test } from '../testpup.js'
import { parseDenied, isDenied, loadDenied } from '../../worker/denied.js'
import { assetsBinding } from '../helpers/app.js'

test('parseDenied: one domain a line, # comments anywhere, blanks skipped', t => {
  const denied = parseDenied('# legal stuff\nAwful.Example  # notice 2026-12\n\n  www.spam.example\nhttps://worse.example/some/page\n')
  t.deepEqual([...denied].sort(), ['awful.example', 'spam.example', 'worse.example'])
})

test('isDenied: the domain and its subdomains, nothing that merely ends the same', t => {
  const denied = parseDenied('awful.example')
  t.ok(isDenied('awful.example', denied))
  t.ok(isDenied('www.awful.example', denied))
  t.ok(isDenied('blog.awful.example', denied))
  t.falsy(isDenied('notawful.example', denied))
  t.falsy(isDenied('fine.example', denied))
})

test('loadDenied: read from the static file, missing file means nobody', async t => {
  t.deepEqual([...await loadDenied({ ASSETS: assetsBinding({ '/denied.txt': 'awful.example\n' }) })], ['awful.example'])
  t.deepEqual([...await loadDenied({ ASSETS: assetsBinding({ '/denied.txt': null }) })], [])
  t.deepEqual([...await loadDenied({})], [])
})

test('loadDenied: the real file ships with nothing denied', async t => {
  t.deepEqual([...await loadDenied({ ASSETS: assetsBinding() })], [])
})
