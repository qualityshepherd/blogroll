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

export const decodeEntities = (str) => str
  .replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)))

// either quote style: blogger writes xmlns='...'
const isAtom = (xml) =>
  /xmlns=["']http:\/\/www\.w3\.org\/2005\/Atom["']/.test(xml) ||
  xml.trimStart().startsWith('<feed')

export const parseFeedTitle = xml => decodeEntities(extractCdata(extractTag(xml, 'title')))

// attributes allowed: <item rdf:about=…>, <entry xml:lang=…>, blogger's <entry gd:etag=…>
const blocks = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'gi'))].map(m => m[1])

const parseRssItem = (itemXml, feedTitle) => ({
  // an untitled post (a micro-post) goes by its blog's name
  title: decodeEntities(extractCdata(extractTag(itemXml, 'title'))) || feedTitle,
  url: decodeEntities(extractCdata(extractTag(itemXml, 'link')).replace(/<[^>]+>/g, '').trim()),
  date: isoDate(extractTag(itemXml, 'pubDate') || extractTag(itemXml, 'dc:date')) || '',
  content: extractCdata(extractTag(itemXml, 'content:encoded') || extractTag(itemXml, 'description'))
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
  content: extractCdata(extractTag(entryXml, 'content') || extractTag(entryXml, 'summary'))
})

export const parseFeed = xml => {
  if (isAtom(xml)) return blocks(xml, 'entry').map(parseAtomEntry)
  const feedTitle = parseFeedTitle(xml)
  return blocks(xml, 'item').map(i => parseRssItem(i, feedTitle))
}
