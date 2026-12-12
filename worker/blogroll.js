// A blogroll is the list a blog points at with <link rel="blogroll">:
// OPML, or plain text with one url per line. Whoever's on it can mention you.
import { bareHost } from './utils.js'
import { tagRe, attrs, linkTags, hasRel, webHref } from './html.js'
import { fetchText } from './fetch.js'

export const MAX_ENTRIES = 42
// 42 blogs of opml is ~10KB. one wrapped in a site's whole layout was 32KB
export const MAX_ROLL_BYTES = 256 * 1024

const OUTLINE_RE = tagRe('outline')

// kept as written; only http(s) makes it in
const webUrl = u => {
  try { return /^https?:$/.test(new URL(u).protocol) ? u : null } catch { return null }
}

const origin = u => `${new URL(u).origin}/`

// folders are outlines too; a blog has a url. home is where its own
// blogroll tag would be
const fromOutline = tag => {
  const a = attrs(tag)
  const url = webUrl(a.xmlurl) || webUrl(a.htmlurl)
  if (!url) return null
  const home = webUrl(a.htmlurl) || origin(url)
  // some put html in a title: &lt;span&gt;Songs&lt;/span&gt; on the Security of Networks
  const title = (a.text || a.title || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim()
  return { url, home, domain: bareHost(home), title }
}

const fromLine = line => {
  const url = webUrl(line.trim())
  return url ? { url, home: origin(url), domain: bareHost(url), title: '' } : null
}

// document order, one per domain, first 42 that are real urls
export const parseBlogroll = (text = '') => {
  const raw = String(text ?? '')
  const entries = raw.includes('<')
    ? [...raw.matchAll(OUTLINE_RE)].map(([tag]) => fromOutline(tag))
    : raw.split('\n').map(fromLine)

  const seen = new Set()
  const roll = []
  for (const e of entries) {
    if (!e || seen.has(e.domain)) continue
    seen.add(e.domain)
    roll.push(e)
    if (roll.length === MAX_ENTRIES) break
  }
  return roll
}

// a text roll's lines that aren't urls (a bare domain, say). blanks and
// # comments are fine
export const skippedLines = (text = '') => {
  const raw = String(text ?? '')
  if (raw.includes('<')) return 0
  return raw.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#') && !webUrl(l)).length
}

// the first <link> with blogroll among its rel words decides. matched on rel
// alone: real sites say type="text/xml", not text/x-opml
export const findBlogrollLink = (html, base) => {
  const tag = linkTags(html).find(a => hasRel(a, 'blogroll'))
  const href = (tag?.href || '').trim()
  return /^data:/i.test(href) ? href : webHref(href, base)
}

const TEXT_TYPE = /^text\/|[/+]xml$|opml/

// a blogroll inside the tag itself, for hosts that won't let you upload a file.
// decoded here, never fetched
export const decodeDataUrl = (url, maxBytes = MAX_ROLL_BYTES) => {
  const m = /^data:([^,]*),([\s\S]*)$/i.exec(url ?? '')
  if (!m) return null
  const meta = m[1].split(';').map(s => s.trim().toLowerCase())
  if (!TEXT_TYPE.test(meta[0] || 'text/plain')) return null
  try {
    const bytes = meta.includes('base64')
      ? Uint8Array.from(atob(m[2]), c => c.charCodeAt(0))
      : new TextEncoder().encode(decodeURIComponent(m[2]))
    if (bytes.length > maxBytes) return null
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch { return null }
}

// homepage -> tag -> roll. no tag is not an error, it just means not on
// blogroll. a homepage we couldn't load is: we can't tell either way.
// home comes back as the one that answered: an https guess at an http-only
// blog falls back once
const NOT_NETWORK = new Set(['over budget', 'not a web url', 'too many redirects'])

const fetchHome = async (home, opts) => {
  const page = await fetchText(home, opts)
  if (page.ok || page.status || NOT_NETWORK.has(page.error) || !/^https:/i.test(home)) return { home, page }
  const plain = home.replace(/^https:/i, 'http:')
  const retry = await fetchText(plain, opts)
  return retry.ok || retry.status ? { home: plain, page: retry } : { home, page }
}

// a roll that reads as nothing from what's plainly a web page is a tag
// pointed at a blogroll page instead of a file. an opml-in-a-layout
// still reads, because it has outlines
const NOT_A_ROLL = 'that link is a web page, not OPML or a list of urls'
const readRoll = text => {
  const roll = parseBlogroll(text)
  const page = !roll.length && /<!doctype html|<html[\s>]/i.test(text)
  return { roll, error: page ? NOT_A_ROLL : null, skipped: skippedLines(text) }
}

// the site's root, when url is somewhere below it
const rootOf = url => {
  try {
    const u = new URL(url)
    return u.pathname === '/' && !u.search ? null : `${u.origin}/`
  } catch { return null }
}

// rolls often put the feed or a post in htmlUrl. if that page has no tag,
// or won't load, the site's root gets one look before giving up
export const loadRoll = async (url, opts = {}) => {
  const first = await rollAt(url, opts)
  const root = !first.link && rootOf(url)
  if (!root || opts.meter?.refused) return first
  const second = await rollAt(root, opts)
  return second.link ? second : first
}

const rollAt = async (url, opts) => {
  const { home, page } = await fetchHome(url, opts)
  if (!page.ok) return { home, link: null, roll: [], error: `homepage: ${page.error}` }

  const link = findBlogrollLink(page.text, page.url)
  if (!link) return { home, link: null, roll: [], error: null }

  if (/^data:/i.test(link)) {
    const text = decodeDataUrl(link)
    if (text === null) return { home, link, roll: [], error: 'unreadable data: url' }
    const { roll, error, skipped } = readRoll(text)
    return { home, link, roll, error: error && `blogroll: ${error}`, skipped }
  }

  const file = await fetchText(link, { ...opts, maxBytes: MAX_ROLL_BYTES })
  if (!file.ok) return { home, link, roll: [], error: `blogroll: ${file.error}` }
  const { roll, error, skipped } = readRoll(file.text)
  return { home, link, roll, error: error && `blogroll: ${error}`, skipped }
}
