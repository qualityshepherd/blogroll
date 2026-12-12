// A blog's roll and circle, served: OPML for a feed reader, and the live roll
// as json for a /blogroll page.
import { xmlAttr } from './utils.js'
import { blogsIn } from './db.js'
import { servable, circleOf, headers, json, notFound } from './read.js'

// a set's members, or null for junk, the denied and blogs that aren't set up
const membersOf = async (db, raw, denied) => {
  const domain = servable(raw, denied)
  if (!domain) return null
  const { members } = await circleOf(db, domain, denied)
  return members ? { domain, members } : null
}

const opml = (domain, members, what) => {
  const outlines = members.map(m =>
    `<outline type="rss" text="${xmlAttr(m.title || m.domain)}" xmlUrl="${xmlAttr(m.url)}"${m.home ? ` htmlUrl="${xmlAttr(m.home)}"` : ''}/>`).join('')
  const body = `<?xml version="1.0" encoding="UTF-8"?><opml version="2.0"><head><title>${xmlAttr(domain)}'s ${what}</title></head><body>${outlines}</body></opml>`
  return new Response(body, { headers: { ...headers('text/x-opml; charset=utf-8'), 'Content-Disposition': `attachment; filename="${domain}-${what}.opml"` } })
}

const opmlOf = async (db, raw, denied, what, pick) => {
  const found = await membersOf(db, raw, denied)
  if (!found) return notFound()
  const picked = pick(found.members)
  // a roll that listed a home page gets the feed the cron found there
  const feeds = new Map((await blogsIn(db, 'domain, feed_url, feed_from', picked.map(m => m.domain))).map(r => [r.domain, r]))
  return opml(found.domain, picked.map(m => {
    const f = feeds.get(m.domain)
    return f?.feed_url && f.feed_from === m.url ? { ...m, url: f.feed_url } : m
  }), what)
}

// everyone who can mention you: your roll, then your friends' rolls
export const circleOpml = (db, raw, { denied } = {}) => opmlOf(db, raw, denied, 'circle', m => m)

// your roll alone, whatever form you published it in: a reader that keeps
// opml live reads exactly who you picked
export const rollOpml = (db, raw, { denied } = {}) => opmlOf(db, raw, denied, 'roll', m => m.filter(e => e.hop === 0))

// a blog's color from its name: one of a set that reads on light and dark
// pages. fnv-1a, then scrambled so one letter's difference lands anywhere
const PALETTE = ['#d95f5f', '#e0823d', '#d4a017', '#8fae3a', '#3fa66b', '#2a9d8f', '#3a9bd9', '#5a72d6', '#7d5fd3', '#ad5cc7', '#d45c9c', '#8a8f98']
const colorOf = domain => {
  let h = 0x811c9dc5
  for (const c of domain) h = Math.imul(h ^ c.codePointAt(0), 0x01000193)
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return PALETTE[((h ^ (h >>> 16)) >>> 0) % PALETTE.length]
}

// each blog's own color, unless one earlier on the roll took it: then the
// next free one, round and round once all twelve are used
const colorPicker = () => {
  const used = new Map()
  let given = 0
  return domain => {
    const round = Math.floor(given++ / PALETTE.length)
    let i = PALETTE.indexOf(colorOf(domain))
    while ((used.get(PALETTE[i]) || 0) > round) i = (i + 1) % PALETTE.length
    used.set(PALETTE[i], (used.get(PALETTE[i]) || 0) + 1)
    return PALETTE[i]
  }
}

// your roll with each blog's newest post, freshest first. hop 0 only: who
// you read, not who can mention you
export const rollJson = async (db, raw, { denied } = {}) => {
  const found = await membersOf(db, raw, denied)
  if (!found) return notFound()
  const roll = found.members.filter(m => m.hop === 0)
  const known = new Map((await blogsIn(db, 'domain, feed_title, post_title, post_url, post_date, feed_last_post, feed_image', roll.map(m => m.domain))).map(r => [r.domain, r]))
  const colorFor = colorPicker()
  const entries = roll.map(m => {
    const b = known.get(m.domain) || {}
    return {
      domain: m.domain,
      home: m.home,
      // the roll's own name for them first: it's who you say they are
      title: m.title || b.feed_title || m.domain,
      // an untitled post (a micro-post) gets no line of its own
      post: b.post_url && b.post_title ? { title: b.post_title, url: b.post_url, date: b.post_date } : null,
      // the newest post's date, or the one the cron had before it kept posts
      updated: b.post_date || b.feed_last_post || null,
      image: b.feed_image || null,
      color: colorFor(m.domain)
    }
  })
  // freshest first; nothing read yet goes last, in roll order
  const at = e => e.updated || ''
  return json(entries.sort((a, b) => at(b).localeCompare(at(a))))
}
