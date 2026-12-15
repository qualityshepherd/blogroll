// A feed's text to posts: title, link, date and the post's own html. RSS,
// Atom and RDF, as people actually write them.
import { isoDate } from './utils.js'

const extractTag = (xml, tag) => {
  const match = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'))
  return match ? match[1].trim() : ''
}

const extractCdata = (str) => {
  const match = str.match(/<!\[CDATA\[([\s\S]*?)\]\]>/)
  return match ? match[1].trim() : str.trim()
}

// one pass, so an escaped &amp;lt; stays &lt;
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
export const decodeEntities = (str) => str.replace(/&(amp|lt|gt|quot|apos|#x[0-9a-f]+|#\d+);/gi, (all, e) => {
  if (e[0] !== '#') return NAMED[e.toLowerCase()]
  return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
})

// a post's html: cdata as is, else xml text, escaped
const postHtml = (str) => {
  const match = str.match(/<!\[CDATA\[([\s\S]*?)\]\]>/)
  return match ? match[1].trim() : decodeEntities(str.trim())
}

// either quote style: blogger writes xmlns='...'
const isAtom = (xml) =>
  /xmlns=["']http:\/\/www\.w3\.org\/2005\/Atom["']/.test(xml) ||
  xml.trimStart().startsWith('<feed')

export const parseFeedTitle = xml => decodeEntities(extractCdata(extractTag(xml, 'title')))

// attributes allowed: <item rdf:about=…>, <entry xml:lang=…>, blogger's <entry gd:etag=…>
const blocks = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'gi'))].map(m => m[1])

const parseRssItem = itemXml => ({
  title: decodeEntities(extractCdata(extractTag(itemXml, 'title'))),
  url: decodeEntities(extractCdata(extractTag(itemXml, 'link')).replace(/<[^>]+>/g, '').trim()),
  date: isoDate(extractTag(itemXml, 'pubDate') || extractTag(itemXml, 'dc:date')) || '',
  content: postHtml(extractTag(itemXml, 'content:encoded') || extractTag(itemXml, 'description'))
})

// the post is rel="alternate" (or no rel); blogger lists replies, edit, self first
const linkAttr = (tag, name) => tag.match(new RegExp(`\\s${name}=["']([^"']*)["']`, 'i'))?.[1]
const atomPostUrl = (entryXml) => {
  const links = entryXml.match(/<link\b[^>]*>/gi) || []
  const post = links.find(l => (linkAttr(l, 'rel') || 'alternate') === 'alternate')
  return decodeEntities(linkAttr(post || links[0] || '', 'href') || '')
}

const parseAtomEntry = entryXml => ({
  title: decodeEntities(extractCdata(extractTag(entryXml, 'title'))),
  url: atomPostUrl(entryXml) || extractCdata(extractTag(entryXml, 'link')),
  date: isoDate(extractTag(entryXml, 'published') || extractTag(entryXml, 'updated')) || '',
  content: postHtml(extractTag(entryXml, 'content') || extractTag(entryXml, 'summary'))
})

export const parseFeed = xml => isAtom(xml)
  ? blocks(xml, 'entry').map(parseAtomEntry)
  : blocks(xml, 'item').map(parseRssItem)
