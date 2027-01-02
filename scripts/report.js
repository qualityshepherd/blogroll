// npm run rolls / npm run checks: what's in the live database, as a plain
// table instead of wrangler's json. Read-only. Uses your own wrangler login.
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { FREE_FETCHES_PER_DAY } from '../worker/usage.js'
import { queueState, toBlogs } from '../worker/queue.js'
import { typedDomain } from '../worker/read.js'

export const QUERIES = {
  rolls: "SELECT domain, json_array_length(roll) AS entries, datetime(added/1000, 'unixepoch') AS first_seen, " +
    '(SELECT count(*) FROM blogs WHERE roll_checked IS NOT NULL) AS checked FROM blogs WHERE registered = 1 AND roll_link IS NOT NULL ORDER BY added DESC',
  checks: "SELECT substr(key, 7) AS domain, datetime(json_extract(value, '$.at') / 1000, 'unixepoch') AS last_checked FROM state WHERE key LIKE 'check:%' AND json_extract(value, '$.at') > (unixepoch() - 7 * 86400) * 1000 ORDER BY last_checked DESC",
  usage: "SELECT substr(key, 7) AS day, value FROM state WHERE key LIKE 'usage:%' ORDER BY key DESC LIMIT 30",
  queue: 'SELECT domain, registered, roll_link, roll, roll_due, feed_due, feed_last_post FROM blogs',
  // weeks start monday. linking: blogs that linked; mentioned: blogs they linked
  mentions: "SELECT week, mentions, linking, mentioned FROM (SELECT date(found_at, '-6 days', 'weekday 1') AS week, count(*) AS mentions, " +
    'count(DISTINCT from_domain) AS linking, count(DISTINCT to_domain) AS mentioned, 0 AS last FROM mentions GROUP BY week ' +
    "UNION ALL SELECT 'total', count(*), count(DISTINCT from_domain), count(DISTINCT to_domain), 1 FROM mentions) ORDER BY last, week DESC"
}

const width = (rows, key) => Math.max(...rows.map(row => String(row[key]).length))

export const formatRolls = rows => {
  if (!rows.length) return 'none yet'
  const pad = width(rows, 'domain')
  const lines = rows.map(row =>
    `${row.domain.padEnd(pad)}  ${String(row.entries).padStart(2)} entries  since ${row.first_seen.slice(0, 10)}`
  )
  const { checked } = rows[0]
  return [...lines, '', `${rows.length} rolls of ${checked} blogs checked (${Math.round(rows.length / checked * 100)}%)`].join('\n')
}

export const formatChecks = rows => {
  if (!rows.length) return 'none yet'
  const pad = width(rows, 'domain')
  return rows.map(row => `${row.domain.padEnd(pad)}  ${row.last_checked.slice(0, 16)}`).join('\n')
}

const count = num => num.toLocaleString('en-US')

// each day's cron fetches, runs and worst lag, as it ran. whether free would
// hold is npm run queue's: a day on paid ran at paid's pace
export const formatUsage = rows => {
  if (!rows.length) return 'none yet'
  const days = rows.map(row => ({ day: row.day, ...JSON.parse(row.value) }))
  const fetchWidth = Math.max(...days.map(day => count(day.fetches).length))
  const runWidth = Math.max(...days.map(day => String(day.runs).length))
  return days.map(day => `${day.day}  ${count(day.fetches).padStart(fetchWidth)} fetches  ${String(day.runs).padStart(runWidth)} ${day.runs === 1 ? 'run ' : 'runs'}  worst lag ${Math.floor(day.maxLagMs / 3600000)}h`).join('\n')
}

// one blog's roll, in order, with the blogs the cron has seen a tag on. the
// domain is checked before it goes into the sql: nothing else can
export const tagsQuery = raw => {
  const domain = typedDomain(raw)
  if (!domain) return null
  return 'SELECT json_extract(j.value, \'$.domain\') AS domain, b.roll_checked IS NOT NULL AS read, b.roll_link IS NOT NULL AS tagged, json_array_length(b.roll) AS entries ' +
    'FROM blogs o, json_each(o.roll) j LEFT JOIN blogs b ON b.domain = json_extract(j.value, \'$.domain\') ' +
    `WHERE o.domain = '${domain}' ORDER BY CAST(j.key AS INTEGER)`
}

export const formatTags = rows => {
  if (!rows.length) return 'no roll stored for that blog yet: check it first'
  const pad = width(rows, 'domain')
  // blank: read, no tag. "not read yet": the cron hasn't got to their roll
  return rows.map(row => row.tagged
    ? `${row.domain.padEnd(pad)}  ○ tag  ${String(row.entries).padStart(2)} entries`
    : row.read ? row.domain : `${row.domain.padEnd(pad)}  not read yet`).join('\n')
}

// what's waiting for the cron right now, and the longest wait
export const formatQueue = state => {
  const rows = [['feeds', state.feedsDue, state.feeds, state.oldestFeedMs], ['rolls', state.rollsDue, state.rolls, state.oldestRollMs]]
  const dueWidth = Math.max(...rows.map(([, due]) => String(due).length))
  const totalWidth = Math.max(...rows.map(([, , total]) => `${total} due`.length))
  return rows.map(([label, due, total, oldest]) =>
    `${label}  ${String(due).padStart(dueWidth)} of ${`${total} due`.padEnd(totalWidth)}  oldest waiting ${Math.floor(oldest / 3600000)}h`)
    .concat(`on free  ${count(state.freePerDay)} fetches a day of ${count(FREE_FETCHES_PER_DAY)}: ${state.freePerDay > FREE_FETCHES_PER_DAY ? 'falls behind' : 'holds'}`).join('\n')
}

// a week a line, newest first, then all time
export const formatMentions = rows => {
  if (rows.length < 2) return 'none yet'
  const countWidth = Math.max(...rows.map(row => count(row.mentions).length))
  return rows.map(row => `${row.week === 'total' ? 'all time  ' : row.week}  ${count(row.mentions).padStart(countWidth)} mentions  ${row.linking} blogs linking  ${row.mentioned} mentioned`).join('\n')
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
