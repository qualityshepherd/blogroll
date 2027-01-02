import { runQueue } from './queue.js'
import { limitsFor } from './plan.js'
import { alertToSend, crashAlertToSend } from './alert.js'
import { runLog } from './log.js'
import { recordUsage } from './usage.js'
import { mentionFeed, mentionPage, pageMentions, allMentions, typedDomain } from './read.js'
import { circleOpml, rollOpml, rollJson } from './roll.js'
import { checkDomain } from './check.js'
import { trackHit, fromOurPage } from './hit.js'
import { loadDenied, isDenied } from './denied.js'
import { cached } from './edge.js'
import { tagFeed, tagPage } from './tags.js'
import { pubPage, notesPage } from './marked.js'
import { dailyBackup } from './daily-backup.js'

// cron gets 15 min of wall clock; stop starting work well before that
const RUN_FOR_MS = 10 * 60000

// same as bmail: a send_email binding pointed at the phone's sms gateway.
// imported here so the rest loads under plain node
const sendSms = async (env, text) => {
  const { EmailMessage } = await import('cloudflare:email')
  const from = `alerts@${env.EMAIL_DOMAIN}`
  const mime = [`From: ${from}`, `To: ${env.SMS_GATEWAY_ADDRESS}`, 'Subject: blogroll', 'Content-Type: text/plain; charset=utf-8', '', text].join('\r\n')
  await env.SMS_GATEWAY.send(new EmailMessage(from, env.SMS_GATEWAY_ADDRESS, mime))
}

const check = async (env, raw, site) => {
  const domain = typedDomain(raw)
  if (!domain) return new Response('need a domain', { status: 400 })
  const denied = await loadDenied(env)
  if (isDenied(domain, denied)) return new Response('not found', { status: 404 })
  const { fetches, checks } = limitsFor(env)
  const report = await checkDomain(env.DB, `https://${domain}/`, { budget: fetches, checksPerDay: checks, domain: env.DOMAIN_NAME, site })
  return new Response(JSON.stringify(report), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
}

// a blog's reads, by path: cached per data center
const READS = [
  [/^\/mentions\/(.+)\.xml$/, mentionFeed],
  [/^\/mentions\/(.+)\.json$/, allMentions],
  [/^\/mentions\/([^/]+)$/, mentionPage],
  [/^\/tags\/(.+)\.xml$/, tagFeed],
  [/^\/tags\/([^/]+)$/, tagPage],
  [/^\/pubs\/(.+)$/, pubPage],
  [/^\/notes\/(.+)$/, notesPage],
  [/^\/circle\/(.+)\.opml$/, circleOpml],
  [/^\/roll\/(.+)\.opml$/, rollOpml],
  [/^\/roll\/(.+)\.json$/, rollJson]
]

const route = (req, env, ctx) => {
  const url = new URL(req.url)
  const site = env.DOMAIN_NAME ? `https://${env.DOMAIN_NAME}` : url.origin
  if (req.method !== 'GET') return new Response('not found', { status: 404 })
  if (url.pathname === '/mentions/for') return cached(req, ctx, () => loadDenied(env).then(denied => pageMentions(env.DB, url.searchParams.get('url'), { denied })))
  // the page sends this header; a bot pegging /check directly doesn't know to
  if (url.pathname === '/check' && !fromOurPage(req)) return new Response('the roll goes over', { status: 418 })
  if (url.pathname === '/check') return check(env, url.searchParams.get('domain'), site)
  for (const [path, serve] of READS) {
    const match = url.pathname.match(path)
    if (!match) continue
    // junk percent-encoding is a page that isn't there
    let wanted
    try { wanted = decodeURIComponent(match[1]) } catch { return new Response('not found', { status: 404 }) }
    return cached(req, ctx, () => loadDenied(env).then(denied => serve(env.DB, wanted, { site, denied, ctx, budget: limitsFor(env).fetches, self: env.DOMAIN_NAME })))
  }
  // the homepage runs the worker first (run_worker_first) only to be counted
  if (env.ASSETS) return env.ASSETS.fetch(req)
  return new Response('not found', { status: 404 })
}

export default {
  async fetch (req, env, ctx) {
    // a HEAD (a feed reader checking before it subscribes) gets the GET's answer, minus the body
    const head = req.method === 'HEAD'
    const got = await route(head ? new Request(req, { method: 'GET' }) : req, env, ctx)
    const res = head ? new Response(null, got) : got
    if (!head) ctx?.waitUntil(trackHit(req, env, res.status))
    return res
  },

  async scheduled (event, env) {
    const now = Date.now()
    const { plan, fetches, queries, feedEvery, rollEvery } = limitsFor(env)
    let alert
    try {
      const denied = await loadDenied(env)
      const stats = await runQueue(env.DB, { now, budget: fetches, queries, deadline: now + RUN_FOR_MS, domain: env.DOMAIN_NAME, denied, feedEvery, rollEvery })
      console.log(runLog(plan, stats))
      await recordUsage(env.DB, stats, now)
      alert = await alertToSend(env.DB, { plan, lagMs: stats.lagMs, feedEvery }, now)
    } catch (err) {
      console.error('blogroll cron failed:', err)
      alert = await crashAlertToSend(env.DB, err, now)
    }
    // the day's backup, when there's a bucket for it. never sinks the run
    if (env.BACKUPS) {
      try { await dailyBackup(env.DB, env.BACKUPS, 'blogroll') } catch (err) { console.error('blogroll backup failed:', err) }
    }
    if (!alert) return
    console.log(alert)
    if (!env.SMS_GATEWAY) return
    try { await sendSms(env, alert) } catch (err) { console.error('blogroll sms failed:', err) }
  }
}
