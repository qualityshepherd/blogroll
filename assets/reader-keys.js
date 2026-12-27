// Your reader's key and address, made from a phrase in your browser. The
// phrase never leaves it. The same phrase on any device makes the same key
// and address; a new phrase makes new ones, and every old address dies.

// slow on purpose, so guessing phrases is slow too
export const ROUNDS = 600000

// an ed25519 private key is 32 bytes behind this fixed header
const PKCS8_HEADER = [0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]

const base64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

// what people type: brine.dev, https://www.brine.dev/about
export const readerDomain = typed => {
  const text = String(typed || '').trim().toLowerCase()
  if (!text) return null
  try {
    return new URL(text.includes('://') ? text : `https://${text}`).host.replace(/^www\./, '') || null
  } catch { return null }
}

export const readerKeys = async (domain, phrase, { rounds = ROUNDS } = {}) => {
  const text = new TextEncoder()
  const secret = await crypto.subtle.importKey('raw', text.encode(phrase.trim()), 'PBKDF2', false, ['deriveBits'])
  // the blog is in the salt: one phrase on two blogs is two keys
  const seed = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: text.encode(`blogroll reader:${domain}`), iterations: rounds }, secret, 256)
  const pkcs8 = new Uint8Array([...PKCS8_HEADER, ...new Uint8Array(seed)])
  const privateKey = await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'Ed25519' }, true, ['sign'])
  const { x } = await crypto.subtle.exportKey('jwk', privateKey)
  const signature = await crypto.subtle.sign({ name: 'Ed25519' }, privateKey, text.encode(`reader:${domain}`))
  return { key: `ed25519:${x}`, signature: base64url(signature) }
}
