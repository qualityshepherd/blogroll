// RSS abuse is real! This is about that...
import { isoDate } from './utils.js'

export const extractTag = (xml, tag) => {
  const match = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'))
  return match ? match[1].trim() : ''
}

export const extractCdata = (str) => {
  const match = str.match(/<!\[CDATA\[([\s\S]*?)\]\]>/)
  return match ? match[1].trim() : str.trim()
}

export const decodeEntities = (str) => str
  .replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)))

export const extractAttr = (xml, tag, attr) => {
  const match = xml.match(new RegExp(`<${tag}[^>]*${attr}=["']([^"']*)["'][^>]*>`, 'i'))
  return match ? match[1] : ''
}

// either quote style - blogger writes xmlns='...'
export const isAtom = (xml) =>
  /xmlns=["']http:\/\/www\.w3\.org\/2005\/Atom["']/.test(xml) ||
  xml.trimStart().startsWith('<feed')

export const parseFeedTitle = (xml, url = '') => {
  const title = decodeEntities(extractCdata(extractTag(xml, 'title')))
  if (title) return title
  const tagMatch = url.match(/\/tags\/([^./]+)/)
  return tagMatch ? `#${tagMatch[1]}` : ''
}

// RSS

const splitItems = (xml) => {
  const items = []
  // attributes allowed: <item rdf:about=…>, <entry xml:lang=…>, blogger's <entry gd:etag=…>
  const re = /<item\b[^>]*>([\s\S]*?)<\/item>/gi
  let match
  while ((match = re.exec(xml)) !== null) items.push(match[1])
  return items
}

// just what the cron reads: title, link, date and the post's own html
const parseRssItem = (itemXml, feedMeta) => {
  const content = extractCdata(
    extractTag(itemXml, 'content:encoded') || extractTag(itemXml, 'description')
  )
  const rawTitle = decodeEntities(extractCdata(extractTag(itemXml, 'title')))
  const title = rawTitle || feedMeta.title || ''
  return {
    title,
    url: decodeEntities(extractCdata(extractTag(itemXml, 'link')).replace(/<[^>]+>/g, '').trim()),
    date: isoDate(extractTag(itemXml, 'pubDate') || extractTag(itemXml, 'dc:date')) || '',
    content,
    feed: feedMeta
  }
}

// Atom

// the post is rel="alternate" (or no rel); blogger lists replies, edit, self first
const linkAttr = (tag, name) => tag.match(new RegExp(`\\s${name}=["']([^"']*)["']`, 'i'))?.[1]
const atomPostUrl = (entryXml) => {
  const links = entryXml.match(/<link\b[^>]*>/gi) || []
  const post = links.find(l => (linkAttr(l, 'rel') || 'alternate') === 'alternate')
  return decodeEntities(linkAttr(post || links[0] || '', 'href') || '')
}

const splitEntries = (xml) => {
  const entries = []
  const re = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi
  let match
  while ((match = re.exec(xml)) !== null) entries.push(match[1])
  return entries
}

const parseAtomEntry = (entryXml, feedMeta) => {
  const content = extractCdata(extractTag(entryXml, 'content') || extractTag(entryXml, 'summary'))
  return {
    title: decodeEntities(extractCdata(extractTag(entryXml, 'title'))),
    url: atomPostUrl(entryXml) || extractCdata(extractTag(entryXml, 'link')),
    date: isoDate(extractTag(entryXml, 'published') || extractTag(entryXml, 'updated')) || '',
    content,
    feed: feedMeta
  }
}

// Public API

export const parseFeed = (xml, feedConfig) => {
  const feedMeta = { title: parseFeedTitle(xml, feedConfig.url), url: feedConfig.url }
  return isAtom(xml)
    ? splitEntries(xml).map(e => parseAtomEntry(e, feedMeta))
    : splitItems(xml).map(i => parseRssItem(i, feedMeta))
}
