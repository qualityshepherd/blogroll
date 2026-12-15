// Busy reads, kept per data center so a page view with the embed doesn't hit
// D1 every time. The worker still runs (and still counts as a request); a hit
// just skips the database. Only a 200 is kept.
const CACHE_SECONDS = 1800

export const cached = async (req, ctx, make) => {
  const cache = globalThis.caches?.default
  if (!cache) return make()
  const key = new Request(req.url)
  const hit = await cache.match(key)
  if (hit) return hit
  const res = await make()
  if (res.status !== 200) return res
  // a read that asks for a shorter stay gets it
  const asked = Number(/max-age=(\d+)/.exec(res.headers.get('Cache-Control') || '')?.[1])
  const keep = new Response(res.clone().body, { status: res.status, headers: new Headers(res.headers) })
  keep.headers.set('Cache-Control', `public, max-age=${asked > 0 ? Math.min(asked, CACHE_SECONDS) : CACHE_SECONDS}`)
  const put = cache.put(key, keep)
  if (ctx?.waitUntil) ctx.waitUntil(put)
  else await put
  return res
}
