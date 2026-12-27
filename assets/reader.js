// The reader page: a phrase in, a pubkey for the tag and a feed address out.
// All of it happens here; the only request is the test, when asked for.
import { readerKeys, readerDomain, scorePassphrase, STRONG_ENOUGH } from './reader-keys.js'

const domainInput = document.getElementById('domain')
const phraseInput = document.getElementById('phrase')
const out = document.getElementById('keys')
const bar = document.getElementById('strength-bar')
const flavor = document.getElementById('strength-flavor')

// bmail's bar: red, amber, green as the phrase gets harder to guess
const SCORE_COLORS = ['#c06060', '#b08040', '#b08040', '#6a9a6a', '#6a9a6a']
const meter = phrase => {
  if (!phrase) {
    bar.style.width = '0%'
    flavor.textContent = ''
    return 0
  }
  const { score, flavor: words } = scorePassphrase(phrase)
  bar.style.width = `${(score + 1) * 20}%`
  bar.style.background = SCORE_COLORS[score]
  flavor.textContent = words
  return score
}

const el = (tag, attrs = {}, ...kids) => {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value)
  for (const kid of kids) node.append(kid)
  return node
}

// the submit page's copy button: two overlapping pages, then a check
const COPY_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>'
const DONE_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>'
const look = (btn, done) => {
  btn.classList.toggle('copied', done)
  btn.innerHTML = done ? DONE_ICON : COPY_ICON
  btn.setAttribute('aria-label', done ? 'copied' : 'copy')
}

const copyable = (id, text) => {
  const btn = el('button', { type: 'button', class: 'copy' })
  look(btn, false)
  btn.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(text) } catch { return }
    look(btn, true)
    setTimeout(() => look(btn, false), 1500)
  })
  return el('pre', {}, el('code', { id }, text), btn)
}

// what the test found, in words
const verdict = (status, domain) => {
  if (status === 200) return el('p', {}, 'It works. Put the address in your feed reader.')
  if (status === 403) return el('p', {}, 'Your tag has a different pubkey. Check the phrase. Just changed the tag? ', el('a', { href: `/?domain=${domain}` }, 'Check your blog'), ' and it gets reread within the hour.')
  if (status === 404) return el('p', {}, 'No pubkey on your tag yet. Added it? ', el('a', { href: `/?domain=${domain}` }, 'Check your blog'), ' and it gets reread within the hour.')
  return el('p', { class: 'error' }, 'Couldn\'t reach blogroll. Try again in a bit.')
}

const show = (domain, { key, signature }) => {
  const address = `${location.origin}/reader/${domain}/${signature}.xml`
  const result = el('p', { id: 'verdict' })
  const test = el('button', { type: 'button', class: 'btn', id: 'test' }, 'test it')
  test.addEventListener('click', async () => {
    test.disabled = true
    let status = 0
    try { status = (await fetch(address, { cache: 'no-store' })).status } catch {}
    result.replaceWith(Object.assign(verdict(status, domain), { id: 'verdict' }))
    test.disabled = false
  })
  out.replaceChildren(
    el('h2', {}, 'Your pubkey'),
    el('p', {}, 'Add this to the <link rel="blogroll"> tag on your homepage:'),
    copyable('key', `data-pubkey="${key}"`),
    el('p', { class: 'try' }, `Like this: <link rel="blogroll" href="/blogroll.opml" data-pubkey="${key}">`),
    el('h2', {}, 'Your reader'),
    el('p', {}, 'Keep this address to yourself. Put it in your feed reader:'),
    copyable('address', address),
    el('p', {}, test),
    result
  )
}

// a moment after typing stops: the pubkey is slow to make, on purpose
let timer = null
let asked = 0
const update = () => {
  clearTimeout(timer)
  const domain = readerDomain(domainInput.value)
  const phrase = phraseInput.value.trim()
  const score = meter(phrase)
  if (!domain || !phrase || score < STRONG_ENOUGH) return out.replaceChildren()
  timer = setTimeout(async () => {
    const mine = ++asked
    out.replaceChildren(el('p', { class: 'try' }, 'Making your pubkey…'))
    const keys = await readerKeys(domain, phrase)
    // only the newest typing gets shown
    if (mine === asked) show(domain, keys)
  }, 400)
}

// bmail's eye: see what you typed, then hide it again
const EYE_OPEN = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>'
const EYE_CLOSED = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"></path><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"></path><line x1="1" y1="1" x2="23" y2="23"></line></svg>'
const eye = document.getElementById('toggle-phrase')
eye.innerHTML = EYE_OPEN
eye.addEventListener('click', () => {
  const showing = phraseInput.type === 'text'
  phraseInput.type = showing ? 'password' : 'text'
  eye.innerHTML = showing ? EYE_OPEN : EYE_CLOSED
  const label = showing ? 'Show phrase' : 'Hide phrase'
  eye.setAttribute('aria-label', label)
  eye.title = label
})

domainInput.addEventListener('input', update)
phraseInput.addEventListener('input', update)
document.getElementById('reader').addEventListener('submit', event => event.preventDefault())
