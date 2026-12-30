// Forwards raw hits to chalk, which does the classifying. An allowlist of
// this site's own pages and feeds. The embed and its data run on other
// people's blogs and promise no tracking, so they never leave here.
const MENTION_FEED = /^\/mentions\/([^/]+)\.xml$/
const TAG_FEED = /^\/tags\/([^/]+)\.xml$/
const TAG_PAGE = /^\/tags\/[^/]+$/
const PUB_PAGE = /^\/(pubs|notes)\/[^/]+$/

// the check's header: only our page's script sends it, so a browser ran it
export const fromOurPage = req => new URL(req.url).pathname === '/check' && req.headers.get('x-toilet-paper') === 'over'

export const tracked = path => {
  const pathname = path.split('?')[0]
  const feed = pathname.match(MENTION_FEED)
  if (feed) return { rssFeed: `mentions:${feed[1]}` }
  const tags = pathname.match(TAG_FEED)
  if (tags) return { rssFeed: `tags:${tags[1]}` }
  if (TAG_PAGE.test(pathname) || PUB_PAGE.test(pathname)) return { rssFeed: null }
  if (pathname === '/' || pathname === '/check') return { rssFeed: null }
  return null
}

// a mirror with no CHALK_URL sends nothing anywhere
export const trackHit = async (req, env, status) => {
  if (!env.CHALK_URL || !env.CHALK_HIT_SECRET) return
  const url = new URL(req.url)
  const path = url.pathname + url.search
  if (path.length > 500) return
  const what = tracked(path)
  if (!what) return

  const ip = req.cf?.clientIp ||
    req.headers.get('cf-connecting-ip') ||
    req.headers.get('x-forwarded-for')?.split(',')[0].trim() ||
    null
  if (!ip) return

  const referer = req.headers.get('referer') || ''
  let referrer = ''
  try { if (referer && new URL(referer).hostname !== url.hostname) referrer = referer } catch {}

  const cf = req.cf || {}
  await fetch(env.CHALK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-hit-secret': env.CHALK_HIT_SECRET },
    body: JSON.stringify({
      domain: env.DOMAIN_NAME,
      path,
      referrer,
      ua: req.headers.get('user-agent') || '',
      ip,
      country: cf.country,
      city: cf.city,
      region: cf.region,
      asn: cf.asn,
      as_organization: cf.asOrganization,
      http_protocol: cf.httpProtocol,
      rss_feed: what.rssFeed,
      status,
      ts: Date.now(),
      signals: hitSignals(req),
      ...(fromOurPage(req) ? { page_script: true } : {})
    })
  }).catch(() => {})
}

// what a browser sends opening a page and a script often doesn't, for chalk
// to weigh. all of it is already on the request: no extra fetch, no write
const hitSignals = (req) => {
  const header = name => req.headers.get(name) || undefined
  const cf = req.cf || {}
  return {
    fetchMode: header('sec-fetch-mode'),
    fetchDest: header('sec-fetch-dest'),
    fetchSite: header('sec-fetch-site'),
    fetchUser: header('sec-fetch-user'),
    lang: header('accept-language'),
    accept: header('accept'),
    encoding: cf.clientAcceptEncoding || header('accept-encoding'),
    clientHints: header('sec-ch-ua'),
    platform: header('sec-ch-ua-platform'),
    upgrade: header('upgrade-insecure-requests'),
    priority: cf.requestPriority || header('priority'),
    tlsVersion: cf.tlsVersion,
    tlsGroup: cf.tlsClientKeyExchangeGroup,
    tlsCiphers: cf.tlsClientCiphersSha1,
    tlsExtensions: cf.tlsClientExtensionsSha1,
    tlsHelloLength: cf.tlsClientHelloLength,
    rtt: cf.clientTcpRtt ?? cf.clientQuicRtt
  }
}
