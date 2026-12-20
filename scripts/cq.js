// npm run cq <url or domain>...: calling any station. every site the pages,
// feeds, opml files or blogs' rolls (a bare domain) link to, and which of them
// publish a roll they built: micro.blog's recommendations are a setting, so
// they're skipped unless --all. prints just the domains, deduped, so the list
// pastes back in for the next ring. read off the live web; nothing touches the
// database
import { pathToFileURL } from 'node:url'
import { fetchText } from '../worker/fetch.js'
import { findBlogrollLink, loadRoll } from '../worker/blogroll.js'
import { decodeEntities } from '../worker/feedParser.js'
import { hrefs, webHref } from '../worker/html.js'
import { typedDomain } from '../worker/read.js'
import { bareHost, mapPool } from '../worker/utils.js'

const AGENT_DOMAIN = 'blogroll.brine.dev'
const AT_ONCE = 8

// <a href> anywhere (feed bodies included), a feed's <link>, an opml's urls
const FEED_LINK = /<link>\s*([^<\s]+)\s*<\/link>/gi
const OPML_URL = /\b(?:htmlUrl|xmlUrl)\s*=\s*["']([^"']+)["']/gi
const linksIn = (text, base) => {
  const decoded = decodeEntities(text)
  return [
    ...hrefs(decoded, base),
    ...[...decoded.matchAll(FEED_LINK), ...decoded.matchAll(OPML_URL)].map(([, href]) => webHref(href, base))
  ].filter(Boolean)
}

// what a source links to: a url is that page, feed or opml; a bare domain is
// the blogs on its roll
const readSource = async (source, domain) => {
  if (!source.includes('://')) {
    const loaded = await loadRoll(`https://${source}/`, { domain })
    if (!loaded.link) return { error: loaded.error || 'no blogroll tag', self: source, links: [] }
    return { self: source, links: loaded.roll.map(blog => blog.home || blog.url) }
  }
  const page = await fetchText(source, { domain })
  if (!page.ok) return { error: page.error, self: bareHost(source), links: [] }
  return { self: bareHost(page.url), links: linksIn(page.text, page.url) }
}

const MICRO_BLOG = /\/\.well-known\/recommendations\.opml|well_known_recommendations/

export const cq = async (sources, { domain = AGENT_DOMAIN, all = false, onSite = () => {} } = {}) => {
  const read = await mapPool(sources, AT_ONCE, async source => ({ source, ...await readSource(source, domain) }))
  const given = new Set(read.map(source => source.self))
  const homes = new Map()
  for (const { links } of read) {
    for (const url of links) {
      const site = bareHost(url)
      if (site && !given.has(site) && !homes.has(site)) homes.set(site, `${new URL(url).origin}/`)
    }
  }
  const sites = [...homes]
  const heard = await mapPool(sites, AT_ONCE, async ([site, home]) => {
    onSite(site, sites.length)
    const homepage = await fetchText(home, { domain })
    const roll = homepage.ok && findBlogrollLink(homepage.text, homepage.url)
    return roll && (all || !MICRO_BLOG.test(roll)) ? { domain: site, roll } : null
  })
  const errors = read.filter(source => source.error).map(({ source, error }) => ({ source, error }))
  return { sites: sites.length, rolls: heard.filter(Boolean), errors }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const args = process.argv.slice(2)
  const all = args.includes('--all')
  // a url stays a url; anything else should be a blog's domain
  const sources = args.filter(arg => arg !== '--all').map(arg => arg.includes('://') ? webHref(arg) : typedDomain(arg))
  if (!sources.length || sources.some(source => !source)) {
    console.error('usage: npm run cq <url or domain>... [--all]')
    process.exit(1)
  }
  // one line, rewritten in place: what it's on right now
  let checked = 0
  const live = process.stderr.isTTY
  const onSite = (site, total) => {
    checked++
    if (live) process.stderr.write(`\r\x1b[K${checked}/${total} ${site}`)
  }
  const { sites, rolls, errors } = await cq(sources, { all, onSite })
  if (live) process.stderr.write('\r\x1b[K')
  for (const { source, error } of errors) console.error(`${source}: ${error}`)
  for (const found of rolls.map(found => found.domain).sort()) console.log(found)
  console.error(`\n${rolls.length} of ${sites} sites have a roll${all ? '' : ' (micro.blog skipped; --all keeps them)'}`)
}
