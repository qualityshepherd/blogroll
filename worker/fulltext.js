// Is a feed the whole post, or excerpts? Excerpts hide their links, so their
// posts get read from the post pages instead. A feed is excerpts when most
// posts end in "read more", most are one run of text with no paragraphs, or
// the typical post is too short to be the whole thing (Substack's paid posts
// land here as teasers, which is right).

// median post length below this reads as excerpts
const FULL_TEXT_MIN_CHARS = 500

const postText = p => (p.content || '')
  .replace(/<[^>]*>/g, ' ')
  .replace(/&hellip;|&#8230;|&#x2026;/gi, '…')
  .replace(/&raquo;|&rarr;|&#187;|&#8594;/gi, '»')
  .replace(/&nbsp;|&#160;/gi, ' ')
  .replace(/\s+/g, ' ')
  .trim()

// the tail of an excerpt: "Continue reading →", "[…]", a trailing ellipsis
const READ_MORE = /(read more|continue reading|keep reading|read the (full|rest)|\[(…|\.\.\.)\]|…|\.\.\.)\W{0,4}$/i

const median = nums => {
  const s = [...nums].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

// a whole post has paragraphs, raw or entity-escaped; a summary is one run of
// text, inline links at most
const BLOCK = /<(p|br|div|h[1-6]|li|blockquote|pre|img|figure|table|hr)\b|&lt;(p|br|div|h[1-6]|li|blockquote|pre|img|figure|table|hr)\b/i
const isFlat = p => !BLOCK.test(p.content || '')

export const isFullText = (posts) => {
  const withText = (posts || []).filter(p => postText(p))
  if (!withText.length) return false
  const texts = withText.map(postText)
  const teasers = texts.filter(t => READ_MORE.test(t)).length
  if (teasers / texts.length >= 0.5) return false
  if (withText.filter(isFlat).length / withText.length >= 0.5) return false
  return median(texts.map(t => t.length)) >= FULL_TEXT_MIN_CHARS
}
