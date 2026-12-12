import { runQueue } from './queue.js'
import { limitsFor } from './plan.js'
import { alertToSend, crashAlertToSend } from './alert.js'
import { runLog } from './log.js'
import { recordUsage } from './usage.js'
import { mentionFeed, pageMentions, allMentions, circleOpml, rollOpml, rollJson, cleanDomain } from './read.js'
import { checkDomain } from './check.js'
import { bareHost } from './utils.js'
import { trackHit } from './hit.js'
import { loadDenied, isDenied } from './denied.js'
import { cached } from './edge.js'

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

// a domain however it's typed: brine.dev, https://www.brine.dev/some/post
const check = async (env, raw) => {
  const typed = String(raw || '').trim()
  const domain = cleanDomain(typed.includes('://') ? bareHost(typed) : typed.split('/')[0])
  if (!domain) return new Response('need a domain', { status: 400 })
  const denied = await loadDenied(env)
  if (isDenied(domain, denied)) return new Response('not found', { status: 404 })
  const { fetches, checks } = limitsFor(env)
  const report = await checkDomain(env.DB, `https://${domain}/`, { budget: fetches, checksPerDay: checks, domain: env.DOMAIN_NAME })
  return new Response(JSON.stringify(report), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
}

const route = (req, env, ctx) => {
  const url = new URL(req.url)
  const site = env.DOMAIN_NAME ? `https://${env.DOMAIN_NAME}` : url.origin
  if (req.method !== 'GET') return new Response('not found', { status: 404 })
  if (url.pathname === '/mentions/for') return cached(req, ctx, () => loadDenied(env).then(denied => pageMentions(env.DB, url.searchParams.get('url'), { denied })))
  // the page sends this header; a bot pegging /check directly doesn't know to
  if (url.pathname === '/check' && req.headers.get('x-toilet-paper') !== 'over') return new Response('the roll goes over', { status: 418 })
  if (url.pathname === '/check') return check(env, url.searchParams.get('domain'))
  const all = url.pathname.match(/^\/mentions\/(.+)\.json$/)
  if (all) return cached(req, ctx, () => loadDenied(env).then(denied => allMentions(env.DB, decodeURIComponent(all[1]), { denied })))
  const circle = url.pathname.match(/^\/circle\/(.+)\.opml$/)
  if (circle) return cached(req, ctx, () => loadDenied(env).then(denied => circleOpml(env.DB, decodeURIComponent(circle[1]), { denied })))
  const live = url.pathname.match(/^\/roll\/(.+)\.json$/)
  if (live) return cached(req, ctx, () => loadDenied(env).then(denied => rollJson(env.DB, decodeURIComponent(live[1]), { denied })))
  const roll = url.pathname.match(/^\/roll\/(.+)\.opml$/)
  if (roll) return cached(req, ctx, () => loadDenied(env).then(denied => rollOpml(env.DB, decodeURIComponent(roll[1]), { denied })))
  const feed = url.pathname.match(/^\/mentions\/(.+)\.xml$/)
  if (feed) return cached(req, ctx, () => loadDenied(env).then(denied => mentionFeed(env.DB, decodeURIComponent(feed[1]), { site, denied })))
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
    const { plan, fetches, queries } = limitsFor(env)
    let alert
    try {
      const denied = await loadDenied(env)
      const stats = await runQueue(env.DB, { now, budget: fetches, queries, deadline: now + RUN_FOR_MS, domain: env.DOMAIN_NAME, denied })
      console.log(runLog(plan, stats))
      await recordUsage(env.DB, stats, now)
      alert = await alertToSend(env.DB, { plan, lagMs: stats.lagMs }, now)
    } catch (err) {
      console.error('blogroll cron failed:', err)
      alert = await crashAlertToSend(env.DB, err, now)
    }
    if (!alert) return
    console.log(alert)
    if (!env.SMS_GATEWAY) return
    try { await sendSms(env, alert) } catch (err) { console.error('blogroll sms failed:', err) }
  }
}
