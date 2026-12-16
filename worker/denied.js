// The kill switch: assets/denied.txt, one domain a line. Denied is never
// fetched, never shown and brings nobody in; nothing is deleted.
import { bareHost } from './utils.js'

export const parseDenied = text => new Set(String(text || '')
  .split('\n')
  .map(line => line.replace(/#.*/, '').trim().toLowerCase())
  .filter(Boolean)
  .map(line => line.includes('://') ? bareHost(line) : line.replace(/^www\./, '').split('/')[0])
  .filter(Boolean))

// the domain or any subdomain of it; notawful.example isn't awful.example
export const isDenied = (domain, denied) => {
  if (!denied?.size || !domain) return false
  const host = String(domain).toLowerCase().replace(/^www\./, '')
  for (const blocked of denied) if (host === blocked || host.endsWith(`.${blocked}`)) return true
  return false
}

export const loadDenied = async env => {
  if (!env.ASSETS) return new Set()
  try {
    const res = await env.ASSETS.fetch(new Request('https://assets.local/denied.txt'))
    return res.ok ? parseDenied(await res.text()) : new Set()
  } catch { return new Set() }
}
