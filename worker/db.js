export const getState = async (db, key) => (await db.prepare('SELECT value FROM state WHERE key = ?').bind(key).first())?.value

export const setState = (db, key, value) => db.prepare('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
  .bind(key, String(value)).run()

// add one and read it back in a single step, so requests landing together
// each see the others. for daily caps
export const bump = async (db, key) => Number((await db.prepare(
  "INSERT INTO state (key, value) VALUES (?, '1') ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1 RETURNING value"
).bind(key).first()).value)

// D1 takes at most 100 values a query, and a circle can be bigger
const IN_BATCH = 90
export const blogsIn = async (db, columns, domains) => {
  const rows = []
  for (let i = 0; i < domains.length; i += IN_BATCH) {
    const batch = domains.slice(i, i + IN_BATCH)
    const { results } = await db.prepare(`SELECT ${columns} FROM blogs WHERE domain IN (${batch.map(() => '?').join(',')})`).bind(...batch).all()
    rows.push(...results)
  }
  return rows
}

// a kept newest post (blogs and pubs both keep one), or null: a post with no
// title and no words (a photo) gets no line of its own
export const keptPost = row => row?.post_url && row.post_title ? { title: row.post_title, url: row.post_url, date: row.post_date } : null

export const today = now => new Date(now).toISOString().slice(0, 10)
