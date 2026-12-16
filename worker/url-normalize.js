// The key mentions match on: a feed's href and a browser's URL for the same
// page differ in scheme, www, trailing slash, #fragment and utm junk. Stored
// URLs stay as written; only matching goes through here.
const TRACKING_PARAMS = new Set(['fbclid', 'gclid', 'ref'])

export const urlMatchKey = (raw) => {
  let url
  try { url = new URL(raw) } catch { return null }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null

  // host, not hostname: the port stays, localhost blogs differ by it
  const host = url.host.toLowerCase().replace(/^www\./, '')
  const path = url.pathname.replace(/\/+$/, '')

  // real params (wordpress /?p=123) survive, tracking junk doesn't
  const params = [...url.searchParams]
    .filter(([name]) => !name.startsWith('utm_') && !TRACKING_PARAMS.has(name))
    .sort(([nameA], [nameB]) => nameA < nameB ? -1 : nameA > nameB ? 1 : 0)
  const query = params.length ? `?${new URLSearchParams(params)}` : ''

  return `${host}${path}${query}`
}
