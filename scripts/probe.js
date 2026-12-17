// npm run probe <domain>: read a blog's roll off the live web, then look at
// each blog on it for a blogroll tag of its own. Nothing touches the database.
import { pathToFileURL } from 'node:url'
import { loadRoll } from '../worker/blogroll.js'
import { typedDomain } from '../worker/read.js'
import { mapPool } from '../worker/utils.js'

const AGENT_DOMAIN = 'blogroll.brine.dev'

export const probeRoll = async (home, { domain = AGENT_DOMAIN } = {}) => {
  const owner = await loadRoll(home, { domain })
  if (!owner.link) return { error: owner.error || 'no blogroll tag on that page', roll: [] }
  if (owner.error) return { error: owner.error, roll: [] }
  const roll = await mapPool(owner.roll, 6, async blog => {
    const friend = await loadRoll(blog.home || blog.url, { domain })
    return { domain: blog.domain, tagged: Boolean(friend.link), entries: friend.roll.length, error: friend.error }
  })
  return { error: null, roll }
}

export const formatProbe = ({ error, roll }) => {
  if (error) return error
  const pad = Math.max(...roll.map(blog => blog.domain.length))
  const lines = roll.map(blog => blog.tagged
    ? `${blog.domain.padEnd(pad)}  ○ tag  ${String(blog.entries).padStart(2)} entries`
    : blog.error ? `${blog.domain.padEnd(pad)}  ${blog.error}` : blog.domain)
  const tagged = roll.filter(blog => blog.tagged).length
  return [...lines, '', `${tagged} of ${roll.length} have the tag`].join('\n')
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const domain = typedDomain(process.argv[2])
  if (!domain) {
    console.error('usage: npm run probe <domain>')
    process.exit(1)
  }
  console.log(formatProbe(await probeRoll(`https://${domain}/`)))
}
