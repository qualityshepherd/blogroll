// Blogroll Mentions
//
// For static blogs, drop this at the bottom of a post template. Posts someone
// in your circle has linked get a "Mentioned by" list right where the tag sits.
// Nothing at all shows when there are none:
//
//   <script src="https://blogroll.example.com/embed.js" defer></script>
//
// SPAs, add data-manual (a script injected via innerHTML never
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
// A /blogroll page? Add data-roll to list who you read, freshest post first,
// each with its newest post and when it went up. Or put
// <div data-blogroll-roll></div> anywhere, markdown included: it fills
// itself, even when a single page app draws it later. It brings a little
// style your css always beats; data-bare and it brings none.
//
// Your roll has a reader (a data-pubkey on your blogroll tag)? The roll gets a
// lock. Click it, paste your reader's address, and in your browser the roll
// becomes your reader: its newest posts, words and all. Get the address at
// blogroll's /reader page.
//
// WHAT IT WILL AND WON'T DO
// - talks to one server: the one it was loaded from, or data-api. the only
//   other requests are avatars and a reader's images, from each blog's own
//   server, no referrer
// - reads two things from your page: its address (or its canonical link)
//   and any <div data-blogroll-roll> to fill. nothing else
// - no cookies, nothing about your readers sent anywhere. the only thing it
//   ever stores is your reader's address, in your own browser, when you paste it
// - every word from the server is textContent, so a title can't inject
//   anything. a reader's posts are rebuilt from a short list of plain tags:
//   no scripts, styles, frames, forms or event handlers ever make it across
// - only http(s) links make it onto your page
// - anything fails, nothing shows. it never breaks your page
//
(() => {
  const script = document.currentScript
  if (!script) return
  const server = script.dataset.api || script.src
  const api = new URL('/mentions/for', server)

  // MENTIONS: "Mentioned by" under a post, or every mention on a page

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
    for (const mention of mentions) {
      let url
      try { url = new URL(mention.from_post) } catch { continue }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') continue
      const li = document.createElement('li')
      const link = document.createElement('a')
      link.href = url.href
      link.textContent = mention.from_title || url.href
      link.rel = 'noopener'
      li.appendChild(link)
      const via = mention.via && mention.via.length ? ' via ' + mention.via.join(', ') : ''
      // on a /mentions page, say which of your pages it linked
      let on = ''
      if (mention.to_url) { try { on = ' on ' + new URL(mention.to_url).pathname } catch {} }
      // \u00b7, not the dot itself: a page that never says utf-8 reads this file as latin-1
      li.appendChild(document.createTextNode(' \u00b7 ' + mention.from_domain + via + on))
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

  // THE ROLL: who you read, freshest first

  const web = href => {
    try {
      const url = new URL(href)
      return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null
    } catch { return null }
  }

  // "n days ago"
  const UNITS = [['year', 31557600], ['month', 2629800], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60], ['second', 1]]
  const ago = iso => {
    const seconds = (Date.parse(iso) - Date.now()) / 1000
    const [unit, size] = UNITS.find(([, unitSeconds]) => Math.abs(seconds) >= unitSeconds) || UNITS[UNITS.length - 1]
    return new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }).format(Math.round(seconds / size), unit)
  }

  // their avatar or logo, from the feed, loaded from their own server with
  // no referrer. Otherwise their first letter in a circle of their color.
  // Sized by attributes, so your css wins...
  const SVG = 'http://www.w3.org/2000/svg'
  const svg = (tag, attrs) => {
    const node = document.createElementNS(SVG, tag)
    for (const name in attrs) node.setAttribute(name, attrs[name])
    return node
  }
  const picture = blog => {
    const src = blog.image && web(blog.image)
    if (!src) return letterMark(blog)
    const img = document.createElement('img')
    img.className = 'blogroll-roll-image'
    img.alt = ''
    img.width = img.height = 48
    img.loading = 'lazy'
    img.referrerPolicy = 'no-referrer'
    img.style.objectFit = 'cover'
    // a feed can point at an image that's gone: then it's the letter
    img.addEventListener('error', () => img.replaceWith(letterMark(blog)), { once: true })
    img.src = src
    return img
  }
  const letterMark = blog => {
    const color = /^#[0-9a-f]{6}$/i.test(blog.color || '') ? blog.color : '#8a8f98'
    const mark = svg('svg', { class: 'blogroll-roll-mark', width: '48', height: '48', viewBox: '0 0 48 48', 'aria-hidden': 'true' })
    mark.appendChild(svg('circle', { cx: '24', cy: '24', r: '24', fill: color, 'fill-opacity': '0.2' }))
    const letter = svg('text', { x: '24', y: '24', 'text-anchor': 'middle', 'dominant-baseline': 'central', 'font-size': '22', fill: color })
    // "The Grumpy Welshman" is a G. a tag is a #
    const name = (blog.title || blog.domain || '').replace(/^\s*(the|an?)\s+(?=\S)/i, '')
    letter.textContent = blog.guest === 'tag' ? '#' : (name.match(/[\p{L}\p{N}]/u) || ['?'])[0].toUpperCase()
    mark.appendChild(letter)
    return mark
  }

  // a roll looks like a roll on a theme that never heard of it: no bullets,
  // the picture beside the words, one line a blog, a long post title cut
  // short. :where() weighs nothing, so any rule your css writes wins.
  // data-bare on the tag and it's all yours
  const ROLL_STYLE = ':where(.blogroll-roll){list-style:none;padding:0}' +
    ':where(.blogroll-roll li){display:flex;align-items:center;gap:.75em;margin-bottom:.75em}' +
    ':where(.blogroll-roll-image,.blogroll-roll-mark){flex:none;width:2em;height:2em;border-radius:50%}' +
    // your mentions or a tag is a guest, not a blog: a dashed ring in
    // blogroll's own color, a little darker
    ':where(.blogroll-roll-guest) :where(.blogroll-roll-image,.blogroll-roll-mark){outline:2px dashed #957a65;outline-offset:1px;filter:brightness(.8)}' +
    ':where(.blogroll-roll-blog,.blogroll-roll time){flex:none;white-space:nowrap}' +
    ':where(.blogroll-roll-post){min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    ':where(.blogroll-reader){list-style:none;padding:0}' +
    ':where(.blogroll-reader-post){margin-bottom:2em}' +
    ':where(.blogroll-reader-content img){max-width:100%;height:auto}' +
    ':where(.blogroll-reader-lock,.blogroll-reader-forget){background:none;border:0;padding:0;cursor:pointer;color:inherit;opacity:.6}'
  const styleRoll = () => {
    if (script.hasAttribute('data-bare') || document.querySelector('style[data-blogroll]')) return
    const style = document.createElement('style')
    style.setAttribute('data-blogroll', '')
    style.textContent = ROLL_STYLE
    document.head.prepend(style)
  }

  // textContent only, http(s) links only
  const buildRoll = roll => {
    const list = document.createElement('ul')
    list.className = 'blogroll-roll'
    for (const blog of roll) {
      const home = web(blog.home)
      if (!home) continue
      const li = document.createElement('li')
      // guests: -mentions stays for css written before tags
      if (blog.guest === 'tag') li.className = 'blogroll-roll-guest blogroll-roll-tag'
      else if (blog.mentions === true) li.className = 'blogroll-roll-guest blogroll-roll-mentions'
      li.appendChild(picture(blog))
      li.appendChild(document.createTextNode(' '))
      const name = document.createElement('a')
      name.className = 'blogroll-roll-blog'
      name.href = home
      name.textContent = blog.title || blog.domain
      name.rel = 'noopener'
      li.appendChild(name)
      const postUrl = blog.post && web(blog.post.url)
      if (postUrl) {
        li.appendChild(document.createTextNode(' '))
        const post = document.createElement('a')
        post.className = 'blogroll-roll-post'
        post.href = postUrl
        // a guest's post is someone's: it says whose, on the same line, so
        // any layout that has room for a post has room for it
        const whose = blog.guest && blog.post.domain ? ` \u00b7 ${blog.post.domain}` : ''
        post.textContent = (blog.post.title || postUrl) + whose
        post.rel = 'noopener'
        li.appendChild(post)
      }
      // the newest post's date, or the last one the cron saw
      const when = (blog.post && blog.post.date) || blog.updated
      if (when && !isNaN(Date.parse(when))) {
        li.appendChild(document.createTextNode(' '))
        const time = document.createElement('time')
        time.dateTime = when
        time.textContent = ago(when)
        li.appendChild(time)
      }
      list.appendChild(li)
    }
    return list.children.length ? list : null
  }

  const domain = script.dataset.domain || location.host.replace(/^www\./, '')

  // nothing shows on the page when it fails, so whoever is setting it up
  // (jsbin, localhost) gets a hint in the console instead
  const hint = why => console.info(`blogroll: ${why}`)

  const fetchRoll = forDomain => {
    const at = new URL(`/roll/${forDomain}.json`, server)
    return fetch(at)
      .then(res => {
        if (res.status === 404) hint(`no roll for ${forDomain}. Is that your blog? Set data-domain="yourblog.example" on the script tag.`)
        return res.ok ? res.json().then(roll => ({ roll, reader: res.headers.get('X-Blogroll-Reader') === 'on' })) : null
      })
      .catch(() => { hint(`${at} didn't answer with a roll. Check data-api points at a Blogroll server.`); return null })
  }

  // THE READER: for the roll's owner, in their own browser only

  const storeKey = forDomain => `blogroll-reader:${forDomain}`
  const saved = forDomain => { try { return localStorage.getItem(storeKey(forDomain)) } catch { return null } }
  const save = (forDomain, address) => { try { localStorage.setItem(storeKey(forDomain), address) } catch {} }
  const forget = forDomain => { try { localStorage.removeItem(storeKey(forDomain)) } catch {} }

  // only this server's reader for this blog, as json
  const readerAt = (forDomain, address) => {
    try {
      const url = new URL(String(address || '').trim())
      const path = /^\/reader\/([^/]+)\/([A-Za-z0-9_-]+)\.(xml|json)$/.exec(url.pathname)
      if (url.origin !== new URL(server).origin || !path || decodeURIComponent(path[1]) !== forDomain) return null
      return new URL(`/reader/${path[1]}/${path[2]}.json`, server).href
    } catch { return null }
  }

  // someone else's html, rebuilt here from plain tags. parsed into a page that
  // never runs or loads anything; only what's on these lists comes across
  const KEEP = new Set(['P', 'BR', 'A', 'EM', 'STRONG', 'B', 'I', 'U', 'S', 'DEL', 'INS', 'SMALL', 'MARK', 'SUB', 'SUP', 'CODE', 'PRE', 'KBD',
    'BLOCKQUOTE', 'Q', 'CITE', 'ABBR', 'UL', 'OL', 'LI', 'DL', 'DT', 'DD', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR', 'IMG', 'FIGURE', 'FIGCAPTION',
    'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TH', 'TD', 'CAPTION'])
  // gone with everything in them. anything else unknown keeps its words
  const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'FRAME', 'FRAMESET', 'OBJECT', 'EMBED', 'SVG', 'MATH', 'TEMPLATE', 'NOSCRIPT', 'FORM', 'INPUT',
    'BUTTON', 'SELECT', 'TEXTAREA', 'LINK', 'META', 'BASE', 'AUDIO', 'VIDEO', 'SOURCE', 'CANVAS', 'DIALOG', 'TITLE', 'HEAD'])
  const webFrom = (href, base) => {
    try {
      const url = new URL(href, base)
      return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null
    } catch { return null }
  }
  const rebuild = (from, into, base) => {
    for (const node of from.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) { into.appendChild(document.createTextNode(node.textContent)); continue }
      if (node.nodeType !== Node.ELEMENT_NODE) continue
      const tag = node.tagName.toUpperCase()
      if (DROP.has(tag)) continue
      if (!KEEP.has(tag)) { rebuild(node, into, base); continue }
      // a post's own big headings sit under its title
      const made = document.createElement(tag === 'H1' || tag === 'H2' ? 'H3' : tag)
      if (tag === 'A') {
        const href = node.hasAttribute('href') && webFrom(node.getAttribute('href'), base)
        if (href) { made.href = href; made.rel = 'noopener' }
      }
      if (tag === 'IMG') {
        const src = node.hasAttribute('src') && webFrom(node.getAttribute('src'), base)
        if (!src) continue
        made.alt = node.getAttribute('alt') || ''
        made.loading = 'lazy'
        made.referrerPolicy = 'no-referrer'
        made.src = src
      }
      if (tag === 'ABBR' && node.hasAttribute('title')) made.title = node.getAttribute('title')
      rebuild(node, made, base)
      into.appendChild(made)
    }
  }
  const content = (html, base) => {
    const box = document.createElement('div')
    box.className = 'blogroll-reader-content'
    rebuild(new DOMParser().parseFromString(String(html || ''), 'text/html').body, box, base)
    return box
  }

  // a padlock, outline like everything else
  const lockIcon = open => {
    const icon = svg('svg', { width: '16', height: '16', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'aria-hidden': 'true' })
    icon.appendChild(svg('rect', { x: '5', y: '11', width: '14', height: '10', rx: '2' }))
    icon.appendChild(svg('path', { d: open ? 'M8 11V7a4 4 0 0 1 7.5-2' : 'M8 11V7a4 4 0 0 1 8 0v4' }))
    return icon
  }
  const button = (className, label, open) => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = className
    btn.setAttribute('aria-label', label)
    btn.title = label
    btn.appendChild(lockIcon(open))
    return btn
  }

  const readerView = (forDomain, posts) => {
    const box = document.createElement('div')
    box.className = 'blogroll-reader-box'
    const lock = button('blogroll-reader-forget', 'lock: this browser forgets your reader', true)
    lock.addEventListener('click', () => {
      forget(forDomain)
      fetchRoll(forDomain).then(got => { const nodes = rollNodes(forDomain, got); if (nodes) box.replaceWith(...nodes) })
    })
    box.appendChild(lock)
    const list = document.createElement('ul')
    list.className = 'blogroll-reader'
    for (const post of Array.isArray(posts) ? posts : []) {
      const url = web(post.url)
      if (!url) continue
      const li = document.createElement('li')
      li.className = 'blogroll-reader-post'
      const meta = document.createElement('p')
      meta.className = 'blogroll-reader-meta'
      const blog = document.createElement('a')
      blog.className = 'blogroll-reader-blog'
      blog.href = new URL(url).origin + '/'
      blog.textContent = post.name || post.domain
      blog.rel = 'noopener'
      meta.appendChild(blog)
      if (post.date && !isNaN(Date.parse(post.date))) {
        meta.appendChild(document.createTextNode(' · '))
        const time = document.createElement('time')
        time.dateTime = post.date
        time.textContent = ago(post.date)
        meta.appendChild(time)
      }
      const title = document.createElement('a')
      title.className = 'blogroll-reader-title'
      title.href = url
      title.textContent = post.title || url
      title.rel = 'noopener'
      const heading = document.createElement('h3')
      heading.appendChild(title)
      li.append(meta, heading, content(post.content, url))
      list.appendChild(li)
    }
    box.appendChild(list)
    return box
  }

  // the lock under a roll that has a reader: paste the address, get the reader
  const unlockFor = (forDomain, list) => {
    const area = document.createElement('div')
    area.className = 'blogroll-reader-lock-area'
    const lock = button('blogroll-reader-lock', 'unlock your reader', false)
    lock.addEventListener('click', () => {
      lock.remove()
      const form = document.createElement('form')
      form.className = 'blogroll-reader-unlock'
      const input = document.createElement('input')
      input.placeholder = "your reader's address"
      input.setAttribute('aria-label', "your reader's address")
      const go = document.createElement('button')
      go.type = 'submit'
      go.textContent = 'unlock'
      const why = document.createElement('p')
      why.className = 'blogroll-reader-why'
      form.append(input, go, why)
      form.addEventListener('submit', event => {
        event.preventDefault()
        const at = readerAt(forDomain, input.value)
        if (!at) { why.textContent = `That's not a reader address for ${forDomain}.`; return }
        fetch(at)
          .then(res => res.ok ? res.json() : Promise.reject(res.status))
          .then(posts => {
            save(forDomain, input.value.trim())
            area.remove()
            list.replaceWith(readerView(forDomain, posts))
          })
          .catch(status => { why.textContent = status === 403 ? "That address doesn't match the key on your tag." : "Couldn't open that reader." })
      })
      area.appendChild(form)
      input.focus()
    })
    area.appendChild(lock)
    return area
  }

  const rollNodes = (forDomain, got) => {
    const list = got && Array.isArray(got.roll) && buildRoll(got.roll)
    if (!list) return null
    styleRoll()
    return got.reader ? [list, unlockFor(forDomain, list)] : [list]
  }

  // your saved reader if this browser has one, else the roll. a reader that's
  // refused (a new key, or none) is forgotten; one that just failed is kept
  const showRoll = (forDomain, place) => {
    const asRoll = () => fetchRoll(forDomain).then(got => { const nodes = rollNodes(forDomain, got); if (nodes) place(nodes) })
    const at = readerAt(forDomain, saved(forDomain))
    if (!at) return asRoll()
    // past the browser's copy: only the owner loads this, and a new key
    // should lock an old address out on the next visit
    fetch(at, { cache: 'no-cache' })
      .then(res => {
        if (res.status === 403 || res.status === 404) { forget(forDomain); return asRoll() }
        if (!res.ok) return asRoll()
        return res.json().then(posts => { styleRoll(); place([readerView(forDomain, posts)]) })
      })
      .catch(asRoll)
  }

  // SINGLE PAGE APPS: put an empty element in the page (markdown can hold
  // <div data-blogroll-roll></div>) and hand it over after rendering
  window.blogrollRoll = (el, forDomain) => {
    showRoll(forDomain || domain, nodes => {
      if (!el.isConnected || el.querySelector('.blogroll-roll, .blogroll-reader')) return
      el.append(...nodes)
    })
  }

  // any <div data-blogroll-roll></div> fills itself, now or whenever it
  // turns up: a markdown page, or a single page app drawing it later.
  const claimed = new WeakSet()
  const fillRolls = () => {
    for (const el of document.querySelectorAll('[data-blogroll-roll]')) {
      if (claimed.has(el)) continue
      claimed.add(el)
      window.blogrollRoll(el, el.getAttribute('data-blogroll-roll') || undefined)
    }
  }
  fillRolls()
  let queued = false
  new MutationObserver(() => {
    if (queued) return
    queued = true
    requestAnimationFrame(() => { queued = false; fillRolls() })
  }).observe(document.documentElement, { childList: true, subtree: true })

  // ON LOAD: what the tag's attributes ask for

  // data-manual: the page calls blogrollMentions / blogrollRoll itself
  if (script.hasAttribute('data-manual')) return

  const after = box => {
    // checked here, not at the top: two deferred copies both start before
    // either fetch lands
    if (document.querySelector('.blogroll-mentions')) return
    script.insertAdjacentElement('afterend', box)
  }

  // data-roll: your roll, live, for a /blogroll page
  if (script.hasAttribute('data-roll')) {
    showRoll(domain, nodes => {
      if (!document.querySelector('.blogroll-roll, .blogroll-reader')) script.after(...nodes)
    })
    return
  }

  // data-all: every mention of this site, for a /mentions page. data-domain
  // if the page lives somewhere other than the blog
  if (script.hasAttribute('data-all')) {
    show(new URL(`/mentions/${domain}.json`, server), after)
    return
  }

  // the default: mentions of this post, right where the tag sits.
  // canonical beats location: it's the url people actually linked
  const canonical = document.querySelector('link[rel="canonical"]')
  render((canonical && canonical.href) || (location.origin + location.pathname), after)
})()
