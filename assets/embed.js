// Mentions for a blog post, from the blogs on its blogroll.
//
// Static blogs drop this at the bottom of a post template. Posts someone in
// your circle has linked grow a "Mentioned by" list right where the tag
// sits. Nothing at all shows when there are none:
//
//   <script src="https://blogroll.example.com/embed.js" defer></script>
//
// Single page apps add data-manual (a script injected via innerHTML never
// runs) and call window.blogrollMentions(el) after rendering a post, with
// the post's url as a second arg when location isn't it.
//
// Rather not load a script from someone else's server? Copy this file to
// your own site and point it back for the data:
//
//   <script src="/embed.js" data-api="https://blogroll.example.com" defer></script>
//
// A /mentions page? Add data-all to list every mention of your site, each with
// the page it linked.
//
// No cookies, no tracking, unstyled: it wears your blog's css. Hooks are
// .blogroll-mentions, .blogroll-mentions-heading, .blogroll-mentions-list
(() => {
  const script = document.currentScript
  if (!script) return
  const api = new URL('/mentions/for', script.dataset.api || script.src)

  // textContent only, http(s) links only. null when nothing survives
  const buildBox = mentions => {
    const box = document.createElement('div')
    box.className = 'blogroll-mentions'

    // a heading to screen readers without a real h2's post-title sizing
    const heading = document.createElement('p')
    heading.setAttribute('role', 'heading')
    heading.setAttribute('aria-level', '2')
    heading.className = 'blogroll-mentions-heading'
    heading.textContent = 'Mentioned by'
    box.appendChild(heading)

    const list = document.createElement('ul')
    list.className = 'blogroll-mentions-list'
    for (const m of mentions) {
      let url
      try { url = new URL(m.from_post) } catch { continue }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') continue
      const li = document.createElement('li')
      const a = document.createElement('a')
      a.href = url.href
      a.textContent = m.from_title || url.href
      a.rel = 'noopener'
      li.appendChild(a)
      const via = m.via && m.via.length ? ' via ' + m.via.join(', ') : ''
      // on a /mentions page, say which of your pages it linked
      let on = ''
      if (m.to_url) { try { on = ' on ' + new URL(m.to_url).pathname } catch {} }
      li.appendChild(document.createTextNode(' · ' + m.from_domain + via + on))
      list.appendChild(li)
    }
    if (!list.children.length) return null
    box.appendChild(list)
    return box
  }

  const show = (req, place) => {
    fetch(req)
      .then(res => (res.ok ? res.json() : null))
      .then(mentions => {
        if (!Array.isArray(mentions) || !mentions.length) return
        const box = buildBox(mentions)
        if (box) place(box)
      })
      .catch(() => {})
  }

  const render = (pageUrl, place) => {
    const req = new URL(api)
    req.searchParams.set('url', pageUrl)
    show(req, place)
  }

  window.blogrollMentions = (el, url) => {
    render(url || location.origin + location.pathname, box => {
      // checked after the fetch: the app may have moved on while it was out
      if (!el.isConnected || el.querySelector('.blogroll-mentions')) return
      el.appendChild(box)
    })
  }

  if (script.hasAttribute('data-manual')) return

  const after = box => {
    // checked here, not at the top: two deferred copies both start before
    // either fetch lands
    if (document.querySelector('.blogroll-mentions')) return
    script.insertAdjacentElement('afterend', box)
  }

  // data-all: every mention of this site, for a /mentions page. data-domain
  // if the page lives somewhere other than the blog
  if (script.hasAttribute('data-all')) {
    const domain = script.dataset.domain || location.host.replace(/^www\./, '')
    show(new URL(`/mentions/${domain}.json`, script.dataset.api || script.src), after)
    return
  }

  // canonical beats location: it's the url people actually linked
  const canonical = document.querySelector('link[rel="canonical"]')
  render((canonical && canonical.href) || (location.origin + location.pathname), after)
})()
