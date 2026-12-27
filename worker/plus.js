// Plus: a key on the roll tag turns on a reader for its owner. The blogs on
// the roll and past it (the overflow) keep their newest posts, words and all.
import { webHref } from './html.js'
import { bareHost, isoDate } from './utils.js'

export const POSTS_KEPT = 4
// a post bigger than this is kept as a title and a link: click through
const MAX_CONTENT = 200000

// a feed's newest posts on its own site, newest first, as rows
export const postRows = (domain, posts, feedUrl, now) => posts.flatMap(post => {
  const url = webHref(post.url, feedUrl)
  if (!url || bareHost(url) !== domain) return []
  const content = post.content && post.content.length <= MAX_CONTENT ? post.content : null
  return [{ domain, url, title: post.title || null, date: isoDate(post.date) || new Date(now).toISOString(), content }]
}).slice(0, POSTS_KEPT)

// the kept posts become these: older ones go, and one already kept is only
// written again if it changed, so a feed read again costs no writes
export const savePosts = (db, domain, rows) => {
  if (!rows.length) return null
  return db.batch([
    db.prepare(`DELETE FROM posts WHERE domain = ? AND url NOT IN (${rows.map(() => '?').join(',')})`).bind(domain, ...rows.map(row => row.url)),
    ...rows.map(row => db.prepare('INSERT INTO posts (domain, url, title, date, content) VALUES (?, ?, ?, ?, ?) ' +
      'ON CONFLICT (domain, url) DO UPDATE SET title = excluded.title, date = excluded.date, content = excluded.content ' +
      'WHERE posts.title IS NOT excluded.title OR posts.date != excluded.date OR posts.content IS NOT excluded.content')
      .bind(row.domain, row.url, row.title, row.date, row.content))
  ])
}
