// Is a feed the whole post, or excerpts? Taken from discover's curation rules.
// Excerpts hide their links, so mentions from them never show up.

export const FULL_TEXT_MIN_CHARS = 500 // median post length below this reads as excerpts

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

// Full text is discover's rule, not a guess: most posts end in "read more",
// or the typical post is too short to be the whole thing. Substack's paid
// posts show up here as teasers, which is the point.
// a summary is one run of text, inline links at most. a whole post has
// paragraphs - raw or entity-escaped. the img/audio discover appends to a
// post isn't the author's markup, so it doesn't count
const BLOCK = /<(p|br|div|h[1-6]|li|blockquote|pre|img|figure|table|hr)\b|&lt;(p|br|div|h[1-6]|li|blockquote|pre|img|figure|table|hr)\b/i
const OURS = /<(img|audio) [^>]*style="[^"]*margin-top:[^"]*"[^>]*>(<\/audio>)?$/
const isFlat = p => !BLOCK.test((p.content || '').replace(OURS, ''))

export const isFullText = (posts) => {
  const withText = (posts || []).filter(p => postText(p))
  if (!withText.length) return false
  const texts = withText.map(postText)
  const teasers = texts.filter(t => READ_MORE.test(t)).length
  if (teasers / texts.length >= 0.5) return false
  if (withText.filter(isFlat).length / withText.length >= 0.5) return false
  return median(texts.map(t => t.length)) >= FULL_TEXT_MIN_CHARS
}
