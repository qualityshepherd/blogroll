// A blogroll is the list a blog points at with <link rel="blogroll">:
// OPML, plain text with one url per line, a markdown list of links, or a
// web page with a list of links.
// Whoever's on it can mention you.
import { bareHost } from './utils.js'
import { tagRe, attrs, linkTags, hasRel, webHref } from './html.js'
import { decodeEntities, tagList } from './feedParser.js'
import { fetchText } from './fetch.js'

export const MAX_ENTRIES = 42
// a reader reads past the 42, for its owner alone. more is an archive
export const MAX_OVERFLOW = 200
// 42 blogs of opml is ~10KB. one wrapped in a site's whole layout was 32KB
const MAX_ROLL_BYTES = 256 * 1024

const OUTLINE_RE = tagRe('outline')

// kept as written; only http(s) makes it in
const webUrl = url => {
  try { return /^https?:$/.test(new URL(url).protocol) ? url : null } catch { return null }
}

const origin = url => `${new URL(url).origin}/`

// folders are outlines too; a blog has a url. home is where its own
// blogroll tag would be
const fromOutline = tag => {
  const outline = attrs(tag)
  const url = webUrl(outline.xmlurl) || webUrl(outline.htmlurl)
  if (!url) return null
  const home = webUrl(outline.htmlurl) || origin(url)
  // some put html in a title: &lt;span&gt;Songs&lt;/span&gt; on the Security of Networks
  const title = (outline.text || outline.title || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim()
  return { url, home, domain: bareHost(home), title }
}

const entry = (url, title = '') => ({ url, home: origin(url), domain: bareHost(url), title })

// markdown: - [name](url), * url, 1. <url>. a link in a paragraph isn't an entry
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/
const MD_LINK = /\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/
const ONLY_LINK = new RegExp(`^\\s*${MD_LINK.source}\\s*$`)
const bareUrl = text => webUrl((text || '').trim().replace(/^<(.*)>$/, '$1'))
const nameOf = text => text.replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim()

const fromLine = line => {
  const item = LIST_ITEM.exec(line)
  const body = item ? item[1] : line
  const link = MD_LINK.exec(body)
  if (link && (item || ONLY_LINK.test(line))) {
    const url = webUrl(link[2])
    return url ? entry(url, nameOf(link[1])) : null
  }
  const url = item ? bareUrl(body.split(/\s+/)[0]) : bareUrl(line)
  return url ? entry(url) : null
}

const isOpml = raw => /<(opml|outline)\b/i.test(raw)
const isPage = raw => /<!doctype html|<html[\s>]/i.test(raw)

// a blogroll page: the first link in each list item, when it goes to another
// site. menus, headers and footers are the site, not the roll. a weird page
// gets a text file, never a special case here
const CHROME_RE = /<(nav|header|footer)\b[\s\S]*?<\/\1>/gi
const ITEM_RE = /<li\b[^>]*>([\s\S]*?)(?=<li\b|<\/[ou]l>|$)/gi
const A_RE = /<a\b(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)<\/a>/i
// Bear writes some bare urls as <a href=''>url</a>: then the text is the link
const fromItem = (item, base, self) => {
  const anchor = A_RE.exec(item)
  if (!anchor) return null
  const text = decodeEntities(anchor[1].replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim()
  const url = webHref(attrs(anchor[0]).href || webUrl(text), base)
  if (!url || self.has(bareHost(url))) return null
  return entry(url, text)
}
// no list? markdown with a link per line renders as paragraphs of nothing but
// links, one per paragraph or split by <br>: the same rule a text roll has.
// prose with a link in it isn't one
const PARAGRAPH_RE = /<p\b[^>]*>([\s\S]*?)<\/p>/gi
const ANCHORS_RE = new RegExp(A_RE.source, 'gi')
const onlyLinks = paragraph => A_RE.test(paragraph) && !paragraph.replace(ANCHORS_RE, '').replace(/<br\s*\/?>/gi, '').trim()
const pageEntries = (raw, base, self) => {
  const body = raw.replace(/<!--[\s\S]*?-->/g, '').replace(CHROME_RE, '')
  const items = [...body.matchAll(ITEM_RE)].map(([, item]) => fromItem(item, base, self))
  if (items.some(Boolean)) return items
  return [...body.matchAll(PARAGRAPH_RE)]
    .filter(([, paragraph]) => onlyLinks(paragraph))
    .flatMap(([, paragraph]) => [...paragraph.matchAll(ANCHORS_RE)].map(([anchor]) => fromItem(anchor, base, self)))
}
// a markdown roll: prose and headings are fine there, only list items count
const isMarkdown = raw => raw.split('\n').some(line => LIST_ITEM.test(line) || MD_LINK.test(line))

// a profile is not a blog. a domain is a blog's identity, so a path rented on
// a domain anyone can sign up for (mastodon.social/@you, world.hey.com/you)
// can't be one: the next signup gets the same domain. subdomains are fine
const SHARED_HOSTS = new Set(['bsky.app', 'github.com', 'x.com', 'twitter.com', 'facebook.com', 'instagram.com', 'linkedin.com', 'world.hey.com', 'buttondown.com'])
const pathOf = url => { try { return new URL(url).pathname } catch { return '' } }
const isProfile = blog => SHARED_HOSTS.has(blog.domain) ||
  [blog.home, blog.url].some(url => bareHost(url) === blog.domain && pathOf(url).startsWith('/@'))

// this blogroll's own feeds on a roll: your mentions, or a tag. guests, not
// blogs: each is its own entry, known by its address, and never fetched. the
// page works as well as the feed; either way the feed is what's kept
const GUEST_PATH = /^\/(mentions|tags)\/([^/]+?)(\.xml)?$/
const guestOf = (url, site) => {
  try {
    const parsed = new URL(url)
    const path = parsed.host === site && GUEST_PATH.exec(parsed.pathname)
    if (!path) return null
    const name = decodeURIComponent(path[2]).toLowerCase()
    if (path[1] === 'mentions') return { kind: 'mentions', of: name }
    const tag = tagList(name)
    return tag ? { kind: 'tag', tag } : null
  } catch { return null }
}
const asGuest = (blog, site) => {
  const guest = blog && guestOf(blog.url, site)
  if (!guest) return blog
  const page = `https://${site}/${guest.kind === 'tag' ? 'tags' : 'mentions'}/${guest.tag || guest.of}`
  return { ...blog, url: `${page}.xml`, home: page, guest }
}
export const blogsOn = roll => roll.filter(entry => !entry.guest)

// every blog listed, in document order, one per domain (a guest, one per address). base resolves a
// page's relative links; self is the blog's own hosts, never its own roll,
// whatever the format (reader exports often list your own feed first). a
// page's own host is self too: its links home are the site, not friends
const allEntries = (text = '', base, self = new Set(), site) => {
  const raw = String(text ?? '')
  const entries = isOpml(raw)
    ? [...raw.matchAll(OUTLINE_RE)].map(([tag]) => fromOutline(tag))
    : isPage(raw)
      ? pageEntries(raw, base, new Set([...self, base && bareHost(base)].filter(Boolean)))
      : raw.split('\n').map(fromLine)
  const seen = new Set(self)
  const key = blog => blog.guest ? blog.url : blog.domain
  return entries.map(blog => asGuest(blog, site)).filter(blog => blog && !seen.has(key(blog)) && seen.add(key(blog)))
}

// listed blogs, profiles split off before the 42 are counted
const splitProfiles = (text, base, self, site) => {
  const all = allEntries(text, base, self, site)
  const blogs = all.filter(blog => !isProfile(blog))
  return { blogs, profiles: all.length - blogs.length }
}

export const parseBlogroll = (text, base, self, site) => splitProfiles(text, base, self, site).blogs.slice(0, MAX_ENTRIES)

// lines that were meant as blogs but aren't urls (a bare domain, say). in a
// text roll that's any line but blanks and # comments; in markdown, list items
export const skippedLines = (text = '') => {
  const raw = String(text ?? '')
  if (isOpml(raw) || isPage(raw)) return 0
  const lines = raw.split('\n')
  if (isMarkdown(raw)) return lines.filter(line => LIST_ITEM.test(line) && !fromLine(line)).length
  return lines.map(line => line.trim()).filter(line => line && !line.startsWith('#') && !webUrl(line)).length
}

// the first <link> with blogroll among its rel words decides. matched on rel
// alone: real sites say type="text/xml", not text/x-opml
const rollTag = html => linkTags(html).find(link => hasRel(link, 'blogroll'))
export const findBlogrollLink = (html, base) => {
  const href = (rollTag(html)?.href || '').trim()
  return /^data:/i.test(href) ? href : webHref(href, base)
}

// reader: an ed25519 pubkey on the same tag, data-pubkey, base64url. anything else is no key
const KEY_RE = /^ed25519:[A-Za-z0-9_-]{43}$/
export const findReaderKey = html => {
  const key = (rollTag(html)?.['data-pubkey'] || '').trim()
  return KEY_RE.test(key) ? key : null
}

const TEXT_TYPE = /^text\/|[/+]xml$|opml/

// a blogroll inside the tag itself, for hosts that won't let you upload a file.
// decoded here, never fetched
export const decodeDataUrl = (url, maxBytes = MAX_ROLL_BYTES) => {
  const parts = /^data:([^,]*),([\s\S]*)$/i.exec(url ?? '')
  if (!parts) return null
  const [, header, data] = parts
  const meta = header.split(';').map(part => part.trim().toLowerCase())
  if (!TEXT_TYPE.test(meta[0] || 'text/plain')) return null
  try {
    const bytes = meta.includes('base64')
      ? Uint8Array.from(atob(data), char => char.charCodeAt(0))
      : new TextEncoder().encode(decodeURIComponent(data))
    if (bytes.length > maxBytes) return null
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch { return null }
}

// home comes back as the one that answered: an https guess at an
// http-only blog falls back once
const NOT_NETWORK = new Set(['over budget', 'not a web url', 'too many redirects'])

const fetchHome = async (home, opts) => {
  const page = await fetchText(home, opts)
  if (page.ok || page.status || NOT_NETWORK.has(page.error) || !/^https:/i.test(home)) return { home, page }
  const plain = home.replace(/^https:/i, 'http:')
  const retry = await fetchText(plain, opts)
  return retry.ok || retry.status ? { home: plain, page: retry } : { home, page }
}

// a page with no list of links to other sites reads as nothing: say so,
// rather than show an empty roll. an opml-in-a-layout still reads, because
// it has outlines
const NOT_A_ROLL = 'that page has no list of links to other blogs'
const readRoll = (text, base, self, site) => {
  const { blogs, profiles } = splitProfiles(text, base, self, site)
  const roll = blogs.slice(0, MAX_ENTRIES)
  const overflow = blogs.slice(MAX_ENTRIES, MAX_ENTRIES + MAX_OVERFLOW)
  const page = !roll.length && !profiles && isPage(text)
  return { roll, overflow, error: page ? NOT_A_ROLL : null, skipped: skippedLines(text), over: blogs.length - roll.length, profiles }
}

// the site's root, when url is somewhere below it
const rootOf = url => {
  try {
    const parsed = new URL(url)
    return parsed.pathname === '/' && !parsed.search ? null : `${parsed.origin}/`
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

// homepage -> tag -> roll. no tag isn't an error, just not on blogroll; a
// homepage that won't load is, since we can't tell either way
const rollAt = async (url, opts) => {
  const { home, page } = await fetchHome(url, opts)
  if (!page.ok) return { home, link: null, roll: [], error: `homepage: ${page.error}` }

  const link = findBlogrollLink(page.text, page.url)
  if (!link) return { home, link: null, roll: [], error: null }
  const key = findReaderKey(page.text)

  let text
  let base = page.url
  if (/^data:/i.test(link)) {
    text = decodeDataUrl(link)
    if (text === null) return { home, link, key, roll: [], overflow: [], error: 'unreadable data: url' }
  } else {
    const file = await fetchText(link, { ...opts, maxBytes: MAX_ROLL_BYTES })
    if (!file.ok) return { home, link, key, roll: [], overflow: [], error: `blogroll: ${file.error}` }
    text = file.text
    base = file.url
  }
  const { roll, overflow, error, skipped, over, profiles } = readRoll(text, base, new Set([bareHost(page.url)]), opts.domain)
  return { home, link, key, roll, overflow, error: error && `blogroll: ${error}`, skipped, over, profiles }
}
