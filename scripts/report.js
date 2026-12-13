// npm run rolls / npm run checks: what's in the live database, as a plain
// table instead of wrangler's json. Read-only. Uses your own wrangler login.
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { FREE_FETCHES_PER_DAY } from '../worker/usage.js'
import { FEED_EVERY, queueState, toBlogs } from '../worker/queue.js'
import { cleanDomain } from '../worker/read.js'
import { bareHost } from '../worker/utils.js'

export const QUERIES = {
  rolls: "SELECT domain, registered, json_array_length(roll) AS entries, datetime(added/1000, 'unixepoch') AS first_seen FROM blogs WHERE roll_link IS NOT NULL ORDER BY added DESC",
  checks: "SELECT substr(key, 7) AS domain, datetime(json_extract(value, '$.at') / 1000, 'unixepoch') AS last_checked FROM state WHERE key LIKE 'check:%' ORDER BY last_checked DESC",
  usage: "SELECT substr(key, 7) AS day, value FROM state WHERE key LIKE 'usage:%' ORDER BY key DESC LIMIT 30",
  queue: 'SELECT domain, registered, roll_link, roll, roll_due, feed_due FROM blogs',
  // weeks start monday. linking: blogs that linked; mentioned: blogs they linked
  mentions: "SELECT week, mentions, linking, mentioned FROM (SELECT date(found_at, '-6 days', 'weekday 1') AS week, count(*) AS mentions, " +
    'count(DISTINCT from_domain) AS linking, count(DISTINCT to_domain) AS mentioned, 0 AS last FROM mentions GROUP BY week ' +
    "UNION ALL SELECT 'total', count(*), count(DISTINCT from_domain), count(DISTINCT to_domain), 1 FROM mentions) ORDER BY last, week DESC"
}

const width = (rows, key) => Math.max(...rows.map(r => String(r[key]).length))

export const formatRolls = rows => {
  if (!rows.length) return 'none yet'
  const w = width(rows, 'domain')
  return rows.map(r =>
    `${r.domain.padEnd(w)}  ${(r.registered ? 'registered' : '').padEnd(10)} ${String(r.entries).padStart(3)} entries  since ${r.first_seen.slice(0, 10)}`
  ).join('\n')
}

export const formatChecks = rows => {
  if (!rows.length) return 'none yet'
  const w = width(rows, 'domain')
  return rows.map(r => `${r.domain.padEnd(w)}  ${r.last_checked.slice(0, 16)}`).join('\n')
}

const n = x => x.toLocaleString('en-US')

// each day's cron fetches against what free can do in a day, and the worst lag
export const formatUsage = rows => {
  if (!rows.length) return 'none yet'
  return rows.map(r => {
    const u = JSON.parse(r.value)
    // over free's daily fetches (on paid), or a feed more than a cycle late
    // (on free, where fetches can't go over): either way free can't keep up
    const behind = u.fetches > FREE_FETCHES_PER_DAY || u.maxLagMs > FEED_EVERY
    const verdict = behind ? 'free falls behind' : 'free would hold'
    return `${r.day}  ${n(u.fetches)} fetches of ${n(FREE_FETCHES_PER_DAY)} on free  ${u.runs} run${u.runs === 1 ? '' : 's'}  worst lag ${Math.floor(u.maxLagMs / 3600000)}h  ${verdict}`
  }).join('\n')
}

// one blog's roll, in order, with the blogs the cron has seen a tag on. the
// domain is checked before it goes into the sql: nothing else can
export const tagsQuery = raw => {
  const typed = String(raw || '').trim()
  const domain = cleanDomain(typed.includes('://') ? bareHost(typed) : typed.split('/')[0])
  if (!domain) return null
  return 'SELECT json_extract(j.value, \'$.domain\') AS domain, b.roll_checked IS NOT NULL AS read, b.roll_link IS NOT NULL AS tagged, json_array_length(b.roll) AS entries ' +
    'FROM blogs o, json_each(o.roll) j LEFT JOIN blogs b ON b.domain = json_extract(j.value, \'$.domain\') ' +
    `WHERE o.domain = '${domain}' ORDER BY CAST(j.key AS INTEGER)`
}

export const formatTags = rows => {
  if (!rows.length) return 'no roll stored for that blog yet: check it first'
  const w = width(rows, 'domain')
  // blank: read, no tag. "not read yet": the cron hasn't got to their roll
  return rows.map(r => r.tagged
    ? `${r.domain.padEnd(w)}  ○ tag  ${String(r.entries).padStart(2)} entries`
    : r.read ? r.domain : `${r.domain.padEnd(w)}  not read yet`).join('\n')
}

// what's waiting for the cron right now, and the longest wait
export const formatQueue = s => {
  const rows = [['feeds', s.feedsDue, s.feeds, s.oldestFeedMs], ['rolls', s.rollsDue, s.rolls, s.oldestRollMs]]
  const dueW = Math.max(...rows.map(r => String(r[1]).length))
  const totalW = Math.max(...rows.map(r => `${r[2]} due`.length))
  return rows.map(([label, due, total, oldest]) =>
    `${label}  ${String(due).padStart(dueW)} of ${`${total} due`.padEnd(totalW)}  oldest waiting ${Math.floor(oldest / 3600000)}h`).join('\n')
}

// a week a line, newest first, then all time
export const formatMentions = rows => {
  if (rows.length < 2) return 'none yet'
  const n2 = x => n(x).padStart(Math.max(...rows.map(r => n(r.mentions).length)))
  return rows.map(r => `${r.week === 'total' ? 'all time  ' : r.week}  ${n2(r.mentions)} mentions  ${r.linking} blogs linking  ${r.mentioned} mentioned`).join('\n')
}

const FORMAT = {
  rolls: formatRolls,
  checks: formatChecks,
  usage: formatUsage,
  tags: formatTags,
  queue: rows => formatQueue(queueState(toBlogs(rows), Date.now())),
  mentions: formatMentions
}

const run = (what, sql) => {
  const env = { ...process.env }
  // the token in this shell can't read d1; your own login can
  delete env.CLOUDFLARE_API_TOKEN
  const out = spawnSync('npx', ['wrangler', 'd1', 'execute', 'blogroll', '--remote', '--json', '--command', sql], { env, encoding: 'utf8' })
  let parsed
  try { parsed = JSON.parse(out.stdout) } catch {
    console.error(out.stderr || out.stdout)
    process.exit(1)
  }
  if (parsed.error) {
    console.error(parsed.error.text || parsed.error)
    process.exit(1)
  }
  const rows = parsed[0].results
  console.log(FORMAT[what](rows))
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const what = process.argv[2]
  const sql = what === 'tags' ? tagsQuery(process.argv[3]) : QUERIES[what]
  if (!sql) {
    console.error('usage: node scripts/report.js rolls|checks|usage|queue|mentions, or tags <domain>')
    process.exit(1)
  }
  run(what, sql)
}
