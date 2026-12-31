// Fetching other people's blogs: capped, redirect-limited, never throws.

// big enough for any feed, small enough that a bad server can't make us
// buffer forever. counted as bytes stream in; Content-Length can lie
const MAX_BYTES = 5 * 1024 * 1024
// a feed host can take three hops to land; feed readers allow a few
const MAX_REDIRECTS = 4
const TIMEOUT_MS = 10000

// each mirror says who it is; one with no domain set says nothing
export const userAgent = domain => domain ? `blogroll/0.1 (+https://${domain})` : 'blogroll/0.1'

// over the limit: null, or with head, the first maxBytes and cut: true
export const readLimitedText = async (res, maxBytes, { head = false } = {}) => {
  const reader = res.body.getReader()
  const chunks = []
  let total = 0
  let cut = false
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (total + value.length > maxBytes) {
      await reader.cancel()
      if (!head) return null
      chunks.push(value.subarray(0, maxBytes - total))
      total = maxBytes
      cut = true
      break
    }
    total += value.length
    chunks.push(value)
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.length }
  const text = decode(merged, res.headers.get('content-type'))
  return head ? { text, cut } : text
}

// each byte is the character with its number: exact for latin-1, and close
// for windows-1252 if the runtime can't decode that (workers documents utf-8 only)
const SLICE = 8192
export const latin1 = bytes => {
  let text = ''
  for (let i = 0; i < bytes.length; i += SLICE) text += String.fromCharCode(...bytes.subarray(i, i + SLICE))
  return text
}
const LATIN1 = new Set(['iso-8859-1', 'latin1', 'l1', 'windows-1252', 'cp1252', 'us-ascii', 'ascii'])

// what the server says, else what the document says in its first bytes. none: utf-8
const DECLARED = /<\?xml[^>]*encoding=["']([\w.:-]+)|<meta[^>]*charset=["']?([\w.:-]+)/i
const charsetOf = (bytes, contentType) => {
  const header = /charset=["']?([\w.:-]+)/i.exec(contentType || '')
  if (header) return header[1].toLowerCase()
  const said = DECLARED.exec(latin1(bytes.subarray(0, 1024)))
  return (said?.[1] || said?.[2] || '').toLowerCase() || null
}

// latin-1 by hand always: the runtime might ignore the label and decode utf-8
// without a word. anything else gets a try, then latin-1's guess or utf-8
const EXACT = new Set(['iso-8859-1', 'latin1', 'l1', 'us-ascii', 'ascii'])
const decode = (bytes, contentType) => {
  const charset = charsetOf(bytes, contentType)
  if (!charset || /^utf-?8$/.test(charset)) return new TextDecoder().decode(bytes)
  if (EXACT.has(charset)) return latin1(bytes)
  try { return new TextDecoder(charset).decode(bytes) } catch {}
  return LATIN1.has(charset) ? latin1(bytes) : new TextDecoder().decode(bytes)
}

const fail = (url, status, error) => ({ ok: false, status, url, text: null, error })

// redirects by hand: each hop is a subrequest, so they're counted. meter.used
// goes up once per request actually sent. moved is the first permanent
// redirect on the way (301/308): it still works, but the address is old
const PERMANENT = new Set([301, 308])
// head: a body over maxBytes comes back as its first maxBytes, cut: true.
// since: { etag, modified } from last time asks "changed?". a 304 is unchanged:
// true and no text. an answer that says how to ask next time hands it back
export const fetchText = async (url, { domain, maxBytes = MAX_BYTES, meter = { used: 0 }, head = false, since = null } = {}) => {
  let current = url
  let moved = null
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!/^https?:$/.test(new URL(current).protocol)) return fail(current, 0, 'not a web url')
      if (meter.used >= (meter.limit ?? Infinity)) {
        meter.refused = true
        return fail(current, 0, 'over budget')
      }
      meter.used++
      const res = await fetch(current, {
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          'User-Agent': userAgent(domain),
          ...(since?.etag && { 'If-None-Match': since.etag }),
          ...(since?.modified && { 'If-Modified-Since': since.modified })
        }
      })
      if (res.status === 304) return { ok: true, status: 304, url: current, text: null, error: null, moved, unchanged: true }
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location')
        if (!loc) return fail(current, res.status, 'redirect without a location')
        if (!moved && PERMANENT.has(res.status)) moved = res.status
        current = new URL(loc, current).href
        continue
      }
      if (!res.ok) return fail(current, res.status, `http ${res.status}`)
      const read = await readLimitedText(res, maxBytes, { head })
      if (read === null) return fail(current, res.status, 'response too large')
      const { text, cut } = head ? read : { text: read }
      const etag = res.headers.get('etag')
      const modified = res.headers.get('last-modified')
      const validators = etag || modified ? { etag: etag || null, modified: modified || null } : null
      return { ok: true, status: res.status, url: current, text, error: null, moved, ...(validators && { validators }), ...(cut && { cut }) }
    }
    return fail(current, 0, 'too many redirects')
  } catch (err) {
    if (err instanceof TypeError && /Invalid URL/i.test(err.message)) return fail(current, 0, 'not a web url')
    return fail(current, 0, err?.message || String(err))
  }
}
