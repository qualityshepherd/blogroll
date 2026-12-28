// The submit page: type a domain, get the tag to add, or see your roll read
// back with a status for every blog on it. All the work is /check.
(() => {
  const form = document.getElementById('check')
  const input = document.getElementById('domain')
  const result = document.getElementById('result')
  const origin = location.origin

  const el = (tag, attrs = {}, ...kids) => {
    const node = document.createElement(tag)
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value)
    for (const kid of kids) node.append(kid)
    return node
  }
  // two overlapping pages, outline only
  const COPY_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>'
  const DONE_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>'

  const look = (btn, done) => {
    btn.classList.toggle('copied', done)
    btn.innerHTML = done ? DONE_ICON : COPY_ICON
    btn.setAttribute('aria-label', done ? 'copied' : 'copy')
  }

  // copies whatever the box shows right now, so the data: tag box works too
  const copyButton = code => {
    const btn = el('button', { type: 'button', class: 'copy' })
    look(btn, false)
    btn.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(code.textContent) } catch { return }
      look(btn, true)
      setTimeout(() => look(btn, false), 1500)
    })
    return btn
  }

  const box = code => el('pre', {}, code, copyButton(code))
  const snippet = text => box(el('code', {}, text))

  // what people type: brine.dev, https://www.brine.dev/some/post
  const domainOf = raw => {
    let host = raw.trim().toLowerCase()
    try { if (host.includes('://')) host = new URL(host).host } catch { return null }
    host = host.split('/')[0].replace(/^www\./, '')
    return /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]*[a-z0-9])?(:\d{1,5})?$/.test(host) ? host : null
  }

  // first, because a mention lands under a post without a word to anyone
  const mentionsFeed = domain => el('section', { class: 'mentions-feed' },
    el('h2', {}, 'Get your mentions'),
    el('p', {}, 'When a blog in your circle links one of your posts, nothing pings you. Subscribe to this feed and your reader tells you:'),
    snippet(`${origin}/mentions/${domain}.xml`),
    el('p', { class: 'try' }, 'Or just ', el('a', { href: `/mentions/${domain}` }, 'read them here'), '.'),
    el('p', { class: 'try' }, 'Put it on your roll, too: whoever linked you last shows up there.'))

  const howToShow = domain => el('section', { class: 'use' },
    el('h2', {}, 'Show them on your posts'),
    el('p', {}, 'The list appears right where the script sits, so put it in your post template after the post itself, just before </article> on most blogs:'),
    snippet(`<script src="${origin}/embed.js" defer></script>`),
    el('p', {}, 'Rather host the script yourself? ',
      el('a', { href: '/embed.js', download: 'embed.js' }, 'Download embed.js'),
      ', put it on your site, and point it back here for the data:'),
    snippet(`<script src="/embed.js" data-api="${origin}" defer></script>`)
  )

  const dataTag = lines => {
    const urls = lines.split('\n').map(line => line.trim()).filter(Boolean)
    return urls.length
      ? `<link rel="blogroll" href="data:text/plain,${encodeURIComponent(urls.join('\n'))}">`
      : 'paste some urls above'
  }

  // paste blogs, get a tag with the list inside it
  const listInTag = () => {
    const list = el('textarea', { id: 'roll-list', rows: '4', placeholder: 'https://a-friend.blog\nhttps://another.blog/feed.xml', spellcheck: 'false' })
    const tag = el('code', { id: 'data-tag' }, dataTag(''))
    list.addEventListener('input', () => { tag.textContent = dataTag(list.value) })
    return [list, box(tag)]
  }

  const noTag = report => {
    return el('div', { class: 'no-tag' },
      el('p', {}, `No blogroll tag on ${report.domain} yet. Add this to the <head> of your homepage:`),
      snippet('<link rel="blogroll" href="/blogroll">'),
      el('p', {}, 'Point it at a web page with your links in a list, an OPML file, a markdown list of links, or a plain text file with one url per line. Only the first 42 blogs count, in the order you list them.'),
      el('p', {}, 'No way to host a file? Put the list inside the tag instead. Paste your blogs here, one per line:'),
      ...listInTag(),
      el('p', {}, 'Then check again.'),
      mentionsFeed(report.domain),
      howToShow(report.domain)
    )
  }

  // the dot is the status, its hover the http code, or what broke; the
  // domain links the blog
  const month = iso => new Date(iso).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })
  const hover = blog => {
    if (blog.status === 'dormant') return `last post ${month(blog.lastPost)}`
    if (blog.status === 'error' && blog.error) return blog.error
    return blog.code ? String(blog.code) : blog.status === 'unchecked' ? 'not checked' : 'no answer'
  }
  // "2 days ago", the same words the live roll uses
  const UNITS = [['year', 31557600], ['month', 2629800], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60], ['second', 1]]
  const ago = iso => {
    const seconds = (Date.parse(iso) - Date.now()) / 1000
    const [unit, size] = UNITS.find(([, unitSeconds]) => Math.abs(seconds) >= unitSeconds) || UNITS[UNITS.length - 1]
    return new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }).format(Math.round(seconds / size), unit)
  }
  const web = href => { try { return /^https?:$/.test(new URL(href).protocol) } catch { return false } }

  // what they last wrote, as far as the cron has read: the live roll, previewed
  // a guest's post is someone's: it says whose
  const lastPost = (post, whose) => post && web(post.url)
    ? [' ', el('a', { class: 'roll-post', href: post.url, target: '_blank', rel: 'noopener' }, whose ? `${post.title} · ${whose}` : post.title),
        ...(post.date && !isNaN(Date.parse(post.date)) ? [' ', el('time', { datetime: post.date }, ago(post.date))] : [])]
    : []
  // their avatar from their own server with no referrer, or their first
  // letter in their color: what the live roll shows (copied from embed.js)
  const SVG = 'http://www.w3.org/2000/svg'
  const svg = (tag, attrs) => {
    const node = document.createElementNS(SVG, tag)
    for (const name in attrs) node.setAttribute(name, attrs[name])
    return node
  }
  const letterMark = blog => {
    const color = /^#[0-9a-f]{6}$/i.test(blog.color || '') ? blog.color : '#8a8f98'
    const mark = svg('svg', { class: 'roll-mark', width: '48', height: '48', viewBox: '0 0 48 48', 'aria-hidden': 'true' })
    mark.appendChild(svg('circle', { cx: '24', cy: '24', r: '24', fill: color, 'fill-opacity': '0.2' }))
    const letter = svg('text', { x: '24', y: '24', 'text-anchor': 'middle', 'dominant-baseline': 'central', 'font-size': '22', fill: color })
    letter.textContent = blog.guest === 'tag' ? '#' : ((blog.domain || '').match(/[\p{L}\p{N}]/u) || ['?'])[0].toUpperCase()
    mark.appendChild(letter)
    return mark
  }
  const picture = blog => {
    if (!blog.image || !web(blog.image)) return letterMark(blog)
    const img = el('img', { class: 'roll-image', src: blog.image, alt: '', width: '48', height: '48', loading: 'lazy', referrerpolicy: 'no-referrer' })
    img.addEventListener('error', () => img.replaceWith(letterMark(blog)), { once: true })
    return img
  }

  // picture | blog ... when, dot, with the newest post under the blog
  // a blog with its own tag gets a ring, and the ring is a door: its roll
  // is your hop 1, so its picks can mention you too
  const door = blog => blog.hasRoll
    ? el('a', { class: 'roll-door', href: `/?domain=${encodeURIComponent(blog.domain)}`, title: 'see their roll' }, picture(blog))
    : blog.guest || blog.mentions
      // your mentions, a tag, a pub or notes is a guest, not a blog: a dashed ring
      ? el('span', { class: 'roll-guest', title: GUEST_TITLES[blog.guest] || GUEST_TITLES.mentions }, picture(blog))
      : picture(blog)
  const GUEST_TITLES = { tag: 'a tag: the newest post tagged it', mentions: 'a mentions feed: whoever linked them last', pub: 'a pub: its top story', notes: 'notes: the newest post' }
  const nameOf = blog => blog.guest === 'tag' ? blog.tag.split(',').map(tag => `#${tag}`).join(' ') : blog.mentions ? 'mentions' : blog.guest === 'pub' || blog.guest === 'notes' ? blog.title || blog.domain : blog.domain

  const rollItem = blog => el('li', {},
    door(blog),
    ' ',
    el('a', { class: 'roll-blog', href: blog.home, target: '_blank', rel: 'noopener' }, nameOf(blog)),
    ...lastPost(blog.post, blog.guest && blog.post?.domain),
    ' ',
    el('span', { class: `status-dot status-${blog.status}`, title: hover(blog) }))

  // an arrow into a tray, outline like the copy icon
  const DOWNLOAD_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>'
  const circleLink = report => {
    const link = el('a', { class: 'circle-opml', href: `/circle/${report.domain}.opml`, title: 'everyone who can mention you, for your feed reader' })
    link.innerHTML = `${DOWNLOAD_ICON} OPML`
    return el('p', { class: 'opml' }, link)
  }

  // what the dots on this roll mean, only the ones it has: phones can't hover
  const DOTS = [['ok', 'reads fine'], ['moved', 'moved'], ['error', 'error'], ['empty', 'empty'], ['dormant', 'quiet a year'], ['unchecked', 'not checked yet']]
  const legend = roll => el('p', { class: 'roll-legend' },
    ...DOTS.filter(([status]) => roll.some(blog => blog.status === status))
      .map(([status, words]) => el('span', {}, el('span', { class: `status-dot status-${status}` }), words)),
    ...(roll.some(blog => blog.hasRoll) ? [el('span', {}, el('span', { class: 'roll-door-key' }), 'has a roll, click to see it')] : []),
    ...(roll.some(blog => blog.mentions) ? [el('span', {}, el('span', { class: 'roll-guest-key' }), 'mentions, whoever linked you last')] : []),
    ...(roll.some(blog => blog.guest === 'tag') ? [el('span', {}, el('span', { class: 'roll-guest-key' }), 'tags, the newest post tagged it')] : []),
    ...(roll.some(blog => blog.guest === 'pub') ? [el('span', {}, el('span', { class: 'roll-guest-key' }), 'pubs, the top story')] : []),
    ...(roll.some(blog => blog.guest === 'notes') ? [el('span', {}, el('span', { class: 'roll-guest-key' }), 'notes, the newest post')] : []))

  // the list above, on their own blog
  const liveRoll = () => el('section', { class: 'live-roll' },
    el('h2', {}, 'Your roll, live'),
    el('p', {}, 'Put this on any page of your blog for a live copy, freshest post first:'),
    snippet(`<script src="${origin}/embed.js" data-roll defer></script>`),
    el('p', {}, 'A markdown page? Load the script once in your theme, then put <div data-blogroll-roll></div> where the list goes.'))

  const found = report => el('div', { class: 'roll-found' },
    el('p', {},
      report.error
        ? el('span', { class: 'mark mark-bad', 'aria-label': 'can\'t be read' }, '✗')
        : el('span', { class: 'mark mark-ok', 'aria-label': 'readable' }, '✓'),
      ` Found a blogroll for ${report.domain} at ${report.link.startsWith('data:') ? 'a data: url in the tag' : report.link}`,
      report.roll.length ? ` with ${report.roll.length} ${report.roll.length === 1 ? 'entry' : 'entries'}.` : '.'),
    ...(report.error
      ? [
          el('p', { class: 'error' }, `But it couldn't be read: ${report.error}`),
          el('p', {}, 'Or skip the file: paste your blogs here, one per line, and use this tag instead:'),
          ...listInTag()
        ]
      : []),
    ...(report.roll.length
      ? [
          el('ul', { class: 'roll' }, ...report.roll.map(rollItem)),
          legend(report.roll)
        ]
      : [el('p', {}, 'Your blogroll is empty, so nobody can mention you yet.')]),
    // a bare domain on a line reads as nothing
    ...(report.skipped
      ? [el('p', { class: 'error' }, `${report.skipped} line${report.skipped === 1 ? ' was' : 's were'} skipped: each line needs a full address, like https://example.com`)]
      : []),
    ...(report.profiles
      ? [el('p', { class: 'try' }, el('em', {}, `${report.profiles} profile${report.profiles === 1 ? '' : 's'} left out: a profile isn't a blog.`))]
      : []),
    ...(report.over
      ? [el('p', { class: 'try' }, el('em', {}, `${report.over} more blog${report.over === 1 ? ' is' : 's are'} listed past the first 42, and only the first 42 count. Order is priority: the top 42 are your circle.`))]
      : []),
    mentionsFeed(report.domain),
    ...(report.roll.length ? [liveRoll()] : []),
    circleLink(report),
    howToShow(report.domain)
  )

  const show = (...nodes) => result.replaceChildren(...nodes)

  const check = async raw => {
    const domain = domainOf(raw)
    if (!domain) return show(el('p', { class: 'error' }, 'That doesn\'t look like a domain. Try something like example.com.'))
    history.replaceState(null, '', `?domain=${encodeURIComponent(domain)}`)
    // the roll rolls while it reads; the button waits so a check runs once
    const button = form.querySelector('button')
    button.disabled = true
    show(el('p', { class: 'muted checking' },
      el('img', { class: 'spinner', src: '/favicon.svg', alt: '' }),
      ` Checking ${domain}: reading your homepage, your blogroll and every feed on it...`))
    try {
      // over, obviously. /check turns away anyone who doesn't say so
      const res = await fetch(`/check?domain=${encodeURIComponent(domain)}`, { headers: { 'X-Toilet-Paper': 'over' } })
      // a cloudflare error page is a whole html document; the status is enough
      if (!res.ok) throw new Error(`${res.status}`)
      const report = await res.json()
      if (report.link) return show(found(report))
      if (report.error) return show(el('p', { class: 'error' }, `Couldn't check ${report.domain}: ${report.error}`))
      show(noTag(report))
    } catch (err) {
      show(el('p', { class: 'error' }, `Something broke (${err.message}). Try again in a minute.`))
    } finally {
      button.disabled = false
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault()
    check(input.value)
  })

  const asked = new URLSearchParams(location.search).get('domain')
  if (asked) {
    input.value = asked
    check(asked)
  }
})()
