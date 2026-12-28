// A feed's text to posts: title, link, date and the post's own html. RSS,
// Atom and RDF, as people actually write them.
import { isoDate } from './utils.js'

const extractTag = (xml, tag) => {
  const match = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'))
  return match ? match[1].trim() : ''
}

const CDATA = /<!\[CDATA\[([\s\S]*?)\]\]>/
const extractCdata = str => CDATA.exec(str)?.[1].trim() ?? str.trim()

// one pass, so an escaped &amp;lt; stays &lt;
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
export const decodeEntities = (str) => str.replace(/&(amp|lt|gt|quot|apos|#x[0-9a-f]+|#\d+);/gi, (whole, entity) => {
  if (entity[0] !== '#') return NAMED[entity.toLowerCase()]
  const hex = entity[1].toLowerCase() === 'x'
  const code = hex ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10)
  // past unicode is a typo: the replacement character, as browsers show it
  return code <= 0x10ffff ? String.fromCodePoint(code) : '\uFFFD'
})

// a post's html: cdata as is, else xml text, escaped
const postHtml = str => CDATA.exec(str)?.[1].trim() ?? decodeEntities(str.trim())

// either quote style: blogger writes xmlns='...'
const isAtom = (xml) =>
  /xmlns=["']http:\/\/www\.w3\.org\/2005\/Atom["']/.test(xml) ||
  xml.trimStart().startsWith('<feed')

export const parseFeedTitle = xml => decodeEntities(extractCdata(extractTag(xml, 'title')))

// attributes allowed: <item rdf:about=…>, <entry xml:lang=…>, blogger's <entry gd:etag=…>
const blocks = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'gi'))].map(match => match[1])

// "Small Web", small-web and #smallweb are one tag. wordpress's default
// category says nothing about the post, in any language either
export const tagName = raw => raw.toLowerCase().replace(/[^\p{L}\p{N}_]/gu, '')
const NOT_TAGS = new Set(['', 'uncategorized', 'uncategorised', 'allgemein', 'nonclassé', 'sincategoría'])

// a typed list of tags, comma separated, as one canonical string: sorted, no
// repeats, so rss,IndieWeb and indieweb,rss are one feed. null if any is junk
export const tagList = raw => {
  const tags = String(raw || '').toLowerCase().split(',')
  if (tags.length > 42 || tags.some(tag => !tag || tag.length > 64 || tag !== tagName(tag))) return null
  return [...new Set(tags)].sort().join(',')
}

// #words in the post's text: not in code, not anchors, colors or numbers
const HASHTAG = /(?:^|[\s(])#(\p{L}[\p{L}\p{N}_]*)/gu
const tagsIn = text => [...text.matchAll(HASHTAG)].map(match => match[1])
// #aa6600, #ebebeb: hex with a digit in it, or six or eight long. #dad stays
const isColor = word => /^[0-9a-f]+$/i.test(word) && (/\d/.test(word) || word.length === 6 || word.length === 8)
const BLOCK_END = /<\/(?:p|div|li|h\d|blockquote)>|<br\s*\/?>/i
const hashtags = html => {
  const blocks = html.replace(/<(pre|code|style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .split(BLOCK_END).map(block => block.replace(/<[^>]+>/g, ' ').trim()).filter(Boolean)
  // the writer's tag line: the last blocks that are nothing but hashtags
  let end = blocks.length
  while (end > 0 && tagsIn(blocks[end - 1]).length && !blocks[end - 1].replace(HASHTAG, ' ').replace(/[\s,.·|]/g, '')) end--
  const words = list => list.flatMap(tagsIn).filter(word => !isColor(word))
  return { trailing: words(blocks.slice(end)), inline: words(blocks.slice(0, end)) }
}

// the writer's tag line says the most, then the blog's categories, then a
// #word in a sentence, as often an accident as a tag. only the first six count
const MAX_TAGS = 6
const postTags = (categories, html) => {
  const { trailing, inline } = hashtags(html)
  return [...new Set([...trailing, ...categories, ...inline].map(tagName))].filter(tag => !NOT_TAGS.has(tag)).slice(0, MAX_TAGS)
}

// a link post's article: an enclosure that's a web page. audio isn't one
const articleOf = itemXml => {
  const enclosure = (itemXml.match(/<enclosure\b[^>]*>/gi) || []).find(tag => /^text\/html\b/i.test(linkAttr(tag, 'type') || ''))
  return enclosure ? decodeEntities(linkAttr(enclosure, 'url') || '') || null : null
}

// a post's own picture: media:content or media:thumbnail, or an image enclosure
const pictureOf = itemXml => {
  const tags = itemXml.match(/<(?:media:content|media:thumbnail|enclosure)\b[^>]*>/gi) || []
  const found = tags.find(tag => /^<media:thumbnail/i.test(tag) || /^image$/i.test(linkAttr(tag, 'medium') || '') || /^image\//i.test(linkAttr(tag, 'type') || ''))
  return found ? decodeEntities(linkAttr(found, 'url') || '') || null : null
}

const parseRssItem = itemXml => {
  const content = postHtml(extractTag(itemXml, 'content:encoded') || extractTag(itemXml, 'description'))
  const categories = blocks(itemXml, 'category').map(category => decodeEntities(extractCdata(category)))
  return {
    title: decodeEntities(extractCdata(extractTag(itemXml, 'title'))),
    url: decodeEntities(extractCdata(extractTag(itemXml, 'link')).replace(/<[^>]+>/g, '').trim()),
    date: isoDate(extractTag(itemXml, 'pubDate') || extractTag(itemXml, 'dc:date')) || '',
    content,
    tags: postTags(categories, content),
    article: articleOf(itemXml),
    picture: pictureOf(itemXml)
  }
}

// the post is rel="alternate" (or no rel); blogger lists replies, edit, self first
const linkAttr = (tag, name) => tag.match(new RegExp(`\\s${name}=["']([^"']*)["']`, 'i'))?.[1]
const atomPostUrl = (entryXml) => {
  const links = entryXml.match(/<link\b[^>]*>/gi) || []
  const post = links.find(link => (linkAttr(link, 'rel') || 'alternate') === 'alternate')
  return decodeEntities(linkAttr(post || links[0] || '', 'href') || '')
}

const parseAtomEntry = entryXml => {
  const content = postHtml(extractTag(entryXml, 'content') || extractTag(entryXml, 'summary'))
  const categories = (entryXml.match(/<category\b[^>]*>/gi) || []).map(category => decodeEntities(linkAttr(category, 'term') || ''))
  return {
    title: decodeEntities(extractCdata(extractTag(entryXml, 'title'))),
    url: atomPostUrl(entryXml) || extractCdata(extractTag(entryXml, 'link')),
    date: isoDate(extractTag(entryXml, 'published') || extractTag(entryXml, 'updated')) || '',
    content,
    tags: postTags(categories, content),
    picture: pictureOf(entryXml)
  }
}

// a post's words as plain lines, for a short post shown whole: a paragraph or
// a break is a line, tags go. a link becomes its address, its words could
// hide where it goes; a #tag or an @person stays words
const ANCHOR = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi
const unlinked = (whole, tagAttrs, inner) => {
  const href = tagAttrs.match(/\shref=["']([^"']*)["']/i)?.[1] || ''
  const words = inner.replace(/<[^>]+>/g, '').trim()
  return /^https?:/i.test(href) && !/^[#@]/.test(words) ? href : inner
}
export const textOf = html => decodeEntities(String(html || '')
  .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
  .replace(ANCHOR, unlinked)
  .replace(new RegExp(BLOCK_END.source, 'gi'), '\n')
  .replace(/<[^>]+>/g, ''))
  .split('\n').map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n')

export const parseFeed = xml => isAtom(xml)
  ? blocks(xml, 'entry').map(parseAtomEntry)
  : blocks(xml, 'item').map(parseRssItem)
