export const xmlAttr = text => String(text || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// the card mastodon and friends show when a page is shared. a wide image gets
// the big card, the square # gets the small one
export const cardTags = ({ title, description, url, image, wide }) =>
  [['og:type', 'website'], ['og:site_name', 'blogroll'], ['og:title', title], ['og:description', description], ['og:url', url], ['og:image', image]]
    .map(([property, content]) => `<meta property="${property}" content="${xmlAttr(content)}">`).join('') +
  `<meta name="twitter:card" content="${wide ? 'summary_large_image' : 'summary'}">`

// host without www, '' for anything that isn't a url. the port stays: two
// localhost blogs on different ports are two blogs
export const bareHost = url => { try { return new URL(url).host.replace(/^www\./, '').toLowerCase() } catch { return '' } }

// any parseable date as ISO, so dates sort and compare as text
export const isoDate = date => {
  const ms = Date.parse(date || '')
  return Number.isNaN(ms) ? null : new Date(ms).toISOString()
}

// fn over items, size at a time, results in order. workers allow 6 open fetches
export const mapPool = async (items, size, fn) => {
  const out = new Array(items.length)
  let next = 0
  const run = async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i], i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, run))
  return out
}
