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
// WHAT IT WILL AND WON'T DO
// - talks to one server: the one it was loaded from, or data-api. the only
//   other requests are avatars, from each blog's own server, no referrer
// - reads two things from your page: its address (or its canonical link)
//   and any <div data-blogroll-roll> to fill. nothing else
// - no cookies, no storage, nothing about your readers sent anywhere
// - never puts html from the server on your page: every word is
//   textContent, so a post title can't inject anything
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
    // your mentions, a tag, a pub or notes is a guest, not a blog: a dashed ring in
    // blogroll's own color, a little darker
    ':where(.blogroll-roll-guest) :where(.blogroll-roll-image,.blogroll-roll-mark){outline:2px dashed #957a65;outline-offset:1px;filter:brightness(.8)}' +
    ':where(.blogroll-roll-blog,.blogroll-roll time){flex:none;white-space:nowrap}' +
    ':where(.blogroll-roll-post){min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    ':where(.blogroll-roll-count){font-size:.75em;opacity:.7}'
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
      else if (blog.guest === 'pub' || blog.guest === 'notes') li.className = `blogroll-roll-guest blogroll-roll-${blog.guest}`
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

  // under the roll: how full it is (the owner's picks against the cap), where
  // it comes from (blogroll), and the roll as opml for a reader.
  // .blogroll-roll-count is yours to hide
  const countLine = (count, forDomain) => {
    const line = document.createElement('p')
    line.className = 'blogroll-roll-count'
    const link = document.createElement('a')
    link.href = new URL('/', server)
    link.textContent = 'blogroll'
    // the whole roll for a reader, with the check page's arrow-into-a-tray
    const opml = document.createElement('a')
    opml.className = 'blogroll-roll-opml'
    opml.href = new URL(`/roll/${forDomain}.opml`, server)
    const icon = svg('svg', { viewBox: '0 0 24 24', width: '12', height: '12', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })
    icon.appendChild(svg('path', { d: 'M12 4v11M7 10l5 5 5-5M5 20h14' }))
    opml.append(icon, ' OPML')
    line.append(`${count} of 42 \u00b7 `, link, ' \u00b7 ', opml)
    return line
  }

  const showRoll = (forDomain, place) => {
    const at = new URL(`/roll/${forDomain}.json`, server)
    fetch(at)
      .then(res => {
        if (res.status === 404) hint(`no roll for ${forDomain}. Is that your blog? Set data-domain="yourblog.example" on the script tag.`)
        return res.ok ? res.json() : null
      })
      .then(roll => {
        const list = Array.isArray(roll) && buildRoll(roll)
        if (!list) return
        styleRoll()
        const shown = document.createDocumentFragment()
        shown.append(list, countLine(roll.length, forDomain))
        place(shown)
      })
      .catch(() => hint(`${at} didn't answer with a roll. Check data-api points at a Blogroll server.`))
  }

  // SINGLE PAGE APPS: put an empty element in the page (markdown can hold
  // <div data-blogroll-roll></div>) and hand it over after rendering
  window.blogrollRoll = (el, forDomain) => {
    showRoll(forDomain || domain, list => {
      if (!el.isConnected || el.querySelector('.blogroll-roll')) return
      el.appendChild(list)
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
    showRoll(domain, list => {
      if (!document.querySelector('.blogroll-roll')) script.after(list)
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
