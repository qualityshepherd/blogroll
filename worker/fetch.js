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
  const text = new TextDecoder().decode(merged)
  return head ? { text, cut } : text
}

const fail = (url, status, error) => ({ ok: false, status, url, text: null, error })

// redirects by hand: each hop is a subrequest, so they're counted. meter.used
// goes up once per request actually sent. moved is the first permanent
// redirect on the way (301/308): it still works, but the address is old
const PERMANENT = new Set([301, 308])
// head: a body over maxBytes comes back as its first maxBytes, cut: true
export const fetchText = async (url, { domain, maxBytes = MAX_BYTES, meter = { used: 0 }, head = false } = {}) => {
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
        headers: { 'User-Agent': userAgent(domain) }
      })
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
      return { ok: true, status: res.status, url: current, text, error: null, moved, ...(cut && { cut }) }
    }
    return fail(current, 0, 'too many redirects')
  } catch (err) {
    if (err instanceof TypeError && /Invalid URL/i.test(err.message)) return fail(current, 0, 'not a web url')
    return fail(current, 0, err?.message || String(err))
  }
}
