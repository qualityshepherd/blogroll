// npm run rolls / npm run checks: what's in the live database, as a plain
// table instead of wrangler's json. Read-only. Uses your own wrangler login.
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { FREE_FETCHES_PER_DAY } from '../worker/usage.js'

const QUERIES = {
  rolls: "SELECT domain, registered, json_array_length(roll) AS entries, datetime(added/1000, 'unixepoch') AS first_seen FROM blogs WHERE roll_link IS NOT NULL ORDER BY added DESC",
  checks: "SELECT substr(key, 7) AS domain, datetime(json_extract(value, '$.at') / 1000, 'unixepoch') AS last_checked FROM state WHERE key LIKE 'check:%' ORDER BY last_checked DESC",
  usage: "SELECT substr(key, 7) AS day, value FROM state WHERE key LIKE 'usage:%' ORDER BY key DESC LIMIT 30"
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
    const verdict = u.fetches <= FREE_FETCHES_PER_DAY ? 'free would hold' : 'free falls behind'
    return `${r.day}  ${n(u.fetches)} fetches of ${n(FREE_FETCHES_PER_DAY)} on free  ${u.runs} runs  worst lag ${Math.floor(u.maxLagMs / 3600000)}h  ${verdict}`
  }).join('\n')
}

const FORMAT = { rolls: rows => formatRolls(rows), checks: rows => formatChecks(rows), usage: rows => formatUsage(rows) }

const run = what => {
  const env = { ...process.env }
  // the token in this shell can't read d1; your own login can
  delete env.CLOUDFLARE_API_TOKEN
  const out = spawnSync('npx', ['wrangler', 'd1', 'execute', 'blogroll', '--remote', '--json', '--command', QUERIES[what]], { env, encoding: 'utf8' })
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
  if (!QUERIES[what]) {
    console.error('usage: node scripts/report.js rolls|checks|usage')
    process.exit(1)
  }
  run(what)
}
