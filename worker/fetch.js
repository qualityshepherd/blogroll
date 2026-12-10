// Fetching other people's blogs: capped, redirect-limited, never throws.

// big enough for any feed, small enough that a bad server can't make us
// buffer forever. counted as bytes stream in; Content-Length can lie
export const MAX_BYTES = 5 * 1024 * 1024
// feedpress.me/coryd takes three hops to land; feed readers allow a few
const MAX_REDIRECTS = 4
const TIMEOUT_MS = 10000

// each mirror says who it is; one with no domain set says nothing
export const userAgent = domain => domain ? `blogroll/0.1 (+https://${domain})` : 'blogroll/0.1'

export const readLimitedText = async (res, maxBytes) => {
  const reader = res.body.getReader()
  const chunks = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > maxBytes) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.length }
  return new TextDecoder().decode(merged)
}

const fail = (url, status, error) => ({ ok: false, status, url, text: null, error })

// redirects by hand: each hop is a subrequest, so they're counted. meter.used
// goes up once per request actually sent. moved is the first permanent
// redirect on the way (301/308): it still works, but the address is old
const PERMANENT = new Set([301, 308])
export const fetchText = async (url, { domain, maxBytes = MAX_BYTES, meter = { used: 0 } } = {}) => {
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
      const text = await readLimitedText(res, maxBytes)
      if (text === null) return fail(current, res.status, 'response too large')
      return { ok: true, status: res.status, url: current, text, error: null, moved }
    }
    return fail(current, 0, 'too many redirects')
  } catch (err) {
    if (err instanceof TypeError && /Invalid URL/i.test(err.message)) return fail(current, 0, 'not a web url')
    return fail(current, 0, err?.message || String(err))
  }
}
