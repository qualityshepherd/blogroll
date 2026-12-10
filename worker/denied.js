// The operator's kill switch: assets/denied.txt, one domain a line, # for
// comments. A denied domain is never fetched, never shown and brings nobody
// in. Nothing is deleted, so taking a line out undoes it. Public on purpose:
// the only thing ever removed is listed right there.
import { bareHost } from './utils.js'

export const parseDenied = text => new Set(String(text || '')
  .split('\n')
  .map(line => line.replace(/#.*/, '').trim().toLowerCase())
  .filter(Boolean)
  .map(d => d.includes('://') ? bareHost(d) : d.replace(/^www\./, '').split('/')[0])
  .filter(Boolean))

// the domain or any subdomain of it; notawful.example isn't awful.example
export const isDenied = (domain, denied) => {
  if (!denied?.size || !domain) return false
  const d = String(domain).toLowerCase().replace(/^www\./, '')
  for (const x of denied) if (d === x || d.endsWith(`.${x}`)) return true
  return false
}

export const loadDenied = async env => {
  if (!env.ASSETS) return new Set()
  try {
    const res = await env.ASSETS.fetch(new Request('https://assets.local/denied.txt'))
    return res.ok ? parseDenied(await res.text()) : new Set()
  } catch { return new Set() }
}
