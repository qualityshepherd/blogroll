import { unit as test } from '../testpup.js'
import { dailyBackup } from '../../worker/daily-backup.js'
import { makeDb, rows } from '../helpers/db.js'

// an r2 stand-in: head, put and get over a Map
const bucket = () => {
  const objects = new Map()
  return {
    objects,
    head: async key => (objects.has(key) ? { key } : null),
    put: async (key, body) => { objects.set(key, body) },
    get: async key => (objects.has(key) ? { arrayBuffer: async () => objects.get(key) } : null)
  }
}

const gunzip = async bytes => new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text()

const EIGHT_AM = new Date('2027-01-02T08:00:00Z')

const seed = db => {
  db.sqlite.prepare("INSERT INTO blogs (domain, home, added, roll) VALUES ('alice.example', 'https://alice.example/', 1, '[\"it''s\"]')").run()
  db.sqlite.prepare("INSERT INTO blogs (domain, home, added, feed_title) VALUES ('bob.example', 'https://bob.example/', 2, NULL)").run()
  db.sqlite.prepare("INSERT INTO mentions (from_domain, from_post, from_title, from_date, to_domain, to_url) VALUES ('bob.example', 'https://bob.example/p', 'Hi', '2027-01-01', 'alice.example', 'https://alice.example/')").run()
}

// the test that counts: restore the dump into a fresh database and it's the same
test('backup: the dump restores into a fresh database, row for row', async t => {
  const db = makeDb()
  seed(db)
  const r2 = bucket()
  const key = await dailyBackup(db, r2, 'blogroll', EIGHT_AM)
  t.is(key, 'backups/blogroll-2027-01-02.sql.gz')

  const restored = makeDb()
  restored.sqlite.exec(await gunzip(r2.objects.get(key)))
  for (const table of ['blogs', 'mentions']) {
    t.deepEqual(rows(restored, `SELECT * FROM ${table} ORDER BY rowid`), rows(db, `SELECT * FROM ${table} ORDER BY rowid`), table)
  }
})

test('backup: once a day, after 07:00 utc', async t => {
  const db = makeDb()
  const r2 = bucket()
  t.is(await dailyBackup(db, r2, 'blogroll', new Date('2027-01-02T06:59:00Z')), null, 'too early')
  t.truthy(await dailyBackup(db, r2, 'blogroll', EIGHT_AM))
  t.is(await dailyBackup(db, r2, 'blogroll', new Date('2027-01-02T09:00:00Z')), null, 'already done today')
  t.is(r2.objects.size, 1)
})
