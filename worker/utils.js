export const xmlAttr = (s) => String(s || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// host without www, '' for anything that isn't a url. the port stays: two
// localhost blogs on different ports are two blogs
export const bareHost = u => { try { return new URL(u).host.replace(/^www\./, '').toLowerCase() } catch { return '' } }

// any parseable date as ISO, so dates sort and compare as text
export const isoDate = (d) => {
  const t = Date.parse(d || '')
  return Number.isNaN(t) ? null : new Date(t).toISOString()
}

// fn over items, n at a time, results in order. workers allow 6 open fetches
export const mapPool = async (items, n, fn) => {
  const out = new Array(items.length)
  let next = 0
  const run = async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i], i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, run))
  return out
}
