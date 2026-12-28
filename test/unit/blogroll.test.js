import { unit as test } from '../testpup.js'
import { readFileSync } from 'node:fs'
import { parseBlogroll, skippedLines, findBlogrollLink, decodeDataUrl, loadRoll, MAX_ENTRIES } from '../../worker/blogroll.js'
import { makeWeb } from '../helpers/web.js'

// made-up blogrolls with the quirks real ones have: folders, page layouts, 58 entries
const fixture = name => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')

const opml = outlines => `<?xml version="1.0"?><opml version="2.0"><body>${outlines}</body></opml>`
const outline = (num, host = `blog${num}.com`) =>
  `<outline text="Blog ${num}" type="rss" xmlUrl="https://${host}/feed.xml" htmlUrl="https://${host}"/>`

test('parseBlogroll: a folder outline is not a blog', t => {
  const roll = parseBlogroll(fixture('folder.opml'))
  t.is(roll.length, 29)
  t.deepEqual(roll[0], { url: 'https://notes.basil.example/rss.xml', home: 'https://notes.basil.example', domain: 'notes.basil.example', title: 'Basil Notes' })
  t.is(roll[28].domain, 'dot.example')
})

test('parseBlogroll: opml served inside a whole page layout still parses', t => {
  const roll = parseBlogroll(fixture('layout.opml'))
  t.is(roll.length, 17)
  t.deepEqual(roll[0], { url: 'https://feeds.feedhost.example/cyril', home: 'https://cyril.example', domain: 'cyril.example', title: 'Cyril Dawes' })
  t.is(roll[10].domain, 'milo.example')
})

test('parseBlogroll: the blog itself is skipped before the 42 are counted', t => {
  const outlines = [outline(0, 'me.example'), ...Array.from({ length: 42 }, (_, i) => outline(i + 1))].join('')
  const roll = parseBlogroll(opml(outlines), 'https://me.example/following.opml', new Set(['me.example']))
  t.is(roll.length, 42)
  t.is(roll.some(blog => blog.domain === 'me.example'), false)
  t.is(roll[41].domain, 'blog42.com')
})

// a profile is not a blog, and neither is a path rented on a shared domain:
// a stranger can sign up for the same domain. they don't cost a slot
test('parseBlogroll: profiles and rented paths are not blogs', t => {
  const profiles = [
    'https://mastodon.social/@davew',
    'https://threads.net/@someone',
    'https://bsky.app/profile/scripting.com',
    'https://github.com/scripting',
    'https://world.hey.com/jason',
    'https://buttondown.com/ericwbailey',
    'https://www.x.com/someone'
  ]
  const blogs = ['https://you.micro.blog/', 'https://mjtsai.com/blog/', ...Array.from({ length: 40 }, (_, i) => `https://blog${i}.example/`)]
  const roll = parseBlogroll([...profiles, ...blogs].join('\n'))
  t.deepEqual(roll.map(blog => blog.url), blogs)
})

test('parseBlogroll: an opml profile is out too', t => {
  const roll = parseBlogroll(opml(
    '<outline text="Dave" xmlUrl="https://mastodon.social/@davew.rss" htmlUrl="https://mastodon.social/@davew"/>' +
    '<outline text="Ton" xmlUrl="https://www.zylstra.org/blog/feed/" htmlUrl="https://www.zylstra.org/blog"/>'))
  t.deepEqual(roll.map(blog => blog.domain), ['zylstra.org'])
})

test('parseBlogroll: document order is kept', t => {
  const roll = parseBlogroll(opml(outline(3) + outline(1) + outline(2)))
  t.deepEqual(roll.map(blog => blog.domain), ['blog3.com', 'blog1.com', 'blog2.com'])
})

test('parseBlogroll: one blog per domain, first one wins', t => {
  const roll = parseBlogroll(opml(
    outline(1) +
    '<outline text="again" xmlUrl="https://WWW.blog1.com/rss" htmlUrl="http://www.blog1.com/"/>' +
    outline(2)
  ))
  t.deepEqual(roll.map(blog => blog.url), ['https://blog1.com/feed.xml', 'https://blog2.com/feed.xml'])
})

test('parseBlogroll: htmlUrl only still counts, the fetch finds the feed', t => {
  const roll = parseBlogroll(opml('<outline text="Homepage" htmlUrl="https://home.page/"/>'))
  t.deepEqual(roll, [{ url: 'https://home.page/', home: 'https://home.page/', domain: 'home.page', title: 'Homepage' }])
})

test('parseBlogroll: entities in attributes are decoded', t => {
  const roll = parseBlogroll(opml('<outline text="Tom &amp; Jerry" xmlUrl="https://tj.com/feed?a=1&amp;b=2"/>'))
  t.deepEqual(roll, [{ url: 'https://tj.com/feed?a=1&b=2', home: 'https://tj.com/', domain: 'tj.com', title: 'Tom & Jerry' }])
})

test('parseBlogroll: caps at the first 42, junk never takes a slot', t => {
  const outlines = Array.from({ length: 50 }, (_, i) => outline(i + 1)).join('')
  const junk = '<outline text="nope" xmlUrl="javascript:alert(1)"/><outline text="nope" xmlUrl="not a url"/>'
  const roll = parseBlogroll(opml(junk + outlines))
  t.is(MAX_ENTRIES, 42)
  t.is(roll.length, 42)
  t.is(roll[0].domain, 'blog1.com')
  t.is(roll[41].domain, 'blog42.com')
})

test('parseBlogroll: plain text, one url per line', t => {
  const roll = parseBlogroll('https://one.blog/feed.xml\n\n  https://two.blog  \n# my pals\nnot a url\nhttps://one.blog/other\n')
  t.deepEqual(roll, [
    { url: 'https://one.blog/feed.xml', home: 'https://one.blog/', domain: 'one.blog', title: '' },
    { url: 'https://two.blog', home: 'https://two.blog/', domain: 'two.blog', title: '' }
  ])
})

// lines a text roll drops: a bare domain isn't a url
test('skippedLines: lines that are not urls, blanks and # comments don\'t count', t => {
  t.is(skippedLines('# my pals\nhttps://a.example\nb.example\n\n  \nnot a url\nhttps://c.example/feed.xml\n'), 2)
})

test('skippedLines: opml skips nothing by line', t => {
  t.is(skippedLines(opml(outline(1))), 0)
})

test('parseBlogroll: ports are part of the domain', t => {
  const roll = parseBlogroll('http://alice.localhost:8787/\nhttp://alice.localhost:9999/')
  t.deepEqual(roll.map(blog => blog.domain), ['alice.localhost:8787', 'alice.localhost:9999'])
})

test('parseBlogroll: an html page with no outlines is an empty roll', t => {
  t.deepEqual(parseBlogroll('<!doctype html><html><body><a href="https://x.com">x</a></body></html>'), [])
  t.deepEqual(parseBlogroll(''), [])
  t.deepEqual(parseBlogroll(undefined), [])
})

// most blogrolls are a page of links, not a file: the links in its list
// items that go to other sites. nav, paragraphs and footers aren't the roll
test('parseBlogroll: a blogroll page reads its list of links to other sites', t => {
  const roll = parseBlogroll(fixture('page.roll.html'), 'https://wren.example/blogroll/')
  t.deepEqual(roll.map(blog => blog.domain), ['alder.example', 'birch.example', 'cedar.example', 'dogwood.example'])
  t.deepEqual(roll.map(blog => blog.title), ['Alder & Ash', 'Birch', 'Cedar Notes', 'Dogwood'])
  t.is(roll[1].url, 'https://birch.example/blog/index.html')
})

// markdown with one link per line, rendered by a host like Bear: a page of
// paragraphs that are only a link. prose with a link in it isn't an entry
test('parseBlogroll: a page with a link per paragraph reads those links', t => {
  const roll = parseBlogroll(fixture('paragraphs.roll.html'), 'https://notes.example/listsblogroll/')
  t.deepEqual(roll.map(blog => blog.domain), ['tala.example', 'minimal.example', 'hyeonje.example'])
  t.deepEqual(roll.map(blog => blog.title), ['tala’s blog', 'minimal', 'hyeonje!'])
})

// Bear again: a link per line with no blank lines is one paragraph, <br> between
test('parseBlogroll: a paragraph of links split by line breaks reads each link', t => {
  const page = '<!doctype html><html><body><main>' +
    "<p><a href='https://alvinashcraft.example'>https://alvinashcraft.example</a><br />\n" +
    "<a href='https://www.zylstra.example'>https://www.zylstra.example</a></p>" +
    "<p>Read <a href='https://prose.example/'>this</a><br>too</p></main></body></html>"
  t.deepEqual(parseBlogroll(page, 'https://me.example/').map(blog => blog.domain), ['alvinashcraft.example', 'zylstra.example'])
})

// Bear writes some bare urls as <a href=''>url</a>. the text is the link
test('parseBlogroll: a link with an empty href and a url for text reads the text', t => {
  const page = '<!doctype html><html><body><main>' +
    "<p><a href=''>https://manuelmoreale.example/feed/rss</a></p>" +
    "<p><a href=''>not a url</a></p></main></body></html>"
  const roll = parseBlogroll(page, 'https://me.example/')
  t.deepEqual(roll.map(blog => blog.url), ['https://manuelmoreale.example/feed/rss'])
})

test('parseBlogroll: a page with a list ignores its link paragraphs', t => {
  const page = '<!doctype html><html><body><p><a href="https://para.example/">para</a></p>' +
    '<ul><li><a href="https://item.example/">item</a></li></ul></body></html>'
  t.deepEqual(parseBlogroll(page, 'https://me.example/').map(blog => blog.domain), ['item.example'])
})

// findBlogrollLink: the <link rel="blogroll"> on a homepage, as a url

test('findBlogrollLink: unquoted attributes and a relative href', t => {
  t.is(findBlogrollLink(fixture('unquoted.head.html'), 'https://ada.example/'), 'https://ada.example/blogroll.opml')
})

test('findBlogrollLink: type is text/xml and the title comes after, that is fine', t => {
  t.is(findBlogrollLink(fixture('titled.head.html'), 'https://dorian.example/'), 'https://dorian.example/blog/roll/opml.xml')
})

test('findBlogrollLink: self-closing with extra attributes', t => {
  t.is(findBlogrollLink(fixture('selfclosing.head.html'), 'https://gus.example/'), 'https://gus.example/blogroll.opml')
})

test('findBlogrollLink: an absolute href', t => {
  t.is(findBlogrollLink(fixture('absolute.head.html'), 'https://hazel.example/'), 'https://hazel.example/assets/rsrc/hazel-blogroll.opml')
})

test('findBlogrollLink: rel is a list of words, any case', t => {
  t.is(findBlogrollLink('<link rel="me Blogroll" href="/r.txt">', 'https://a.com/x/'), 'https://a.com/r.txt')
  t.is(findBlogrollLink("<link href='/r.opml' rel='blogroll'>", 'https://a.com/'), 'https://a.com/r.opml')
  t.is(findBlogrollLink('<LINK REL=BLOGROLL HREF=r.opml>', 'https://a.com/blog/'), 'https://a.com/blog/r.opml')
})

test('findBlogrollLink: only a link tag with exactly that rel word', t => {
  t.is(findBlogrollLink('<a rel="blogroll" href="/r.opml">my roll</a>', 'https://a.com/'), null)
  t.is(findBlogrollLink('<link rel="blogrolls" href="/r.opml">', 'https://a.com/'), null)
  t.is(findBlogrollLink('<link rel="stylesheet" href="/blogroll.css">', 'https://a.com/'), null)
})

test('findBlogrollLink: a commented out tag is off', t => {
  t.is(findBlogrollLink('<!-- <link rel="blogroll" href="/r.opml"> -->', 'https://a.com/'), null)
})

test('findBlogrollLink: first one wins', t => {
  const html = '<link rel="blogroll" href="/one.opml"><link rel="blogroll" href="/two.opml">'
  t.is(findBlogrollLink(html, 'https://a.com/'), 'https://a.com/one.opml')
})

test('findBlogrollLink: the roll can live on another host', t => {
  t.is(findBlogrollLink('<link rel="blogroll" href="https://gist.example/me/roll.txt">', 'https://a.com/'), 'https://gist.example/me/roll.txt')
})

test('findBlogrollLink: entities in the href are decoded', t => {
  t.is(findBlogrollLink('<link rel="blogroll" href="/roll?a=1&amp;b=2">', 'https://a.com/'), 'https://a.com/roll?a=1&b=2')
})

test('findBlogrollLink: a data: href comes back as written', t => {
  t.is(findBlogrollLink('<link rel="blogroll" href="data:,https://b.blog">', 'https://a.com/'), 'data:,https://b.blog')
})

test('findBlogrollLink: no tag, no href, or not a web url is null', t => {
  t.is(findBlogrollLink('<html><head></head></html>', 'https://a.com/'), null)
  t.is(findBlogrollLink('<link rel="blogroll">', 'https://a.com/'), null)
  t.is(findBlogrollLink('<link rel="blogroll" href="">', 'https://a.com/'), null)
  t.is(findBlogrollLink('<link rel="blogroll" href="javascript:alert(1)">', 'https://a.com/'), null)
  t.is(findBlogrollLink('<link rel="blogroll" href="mailto:me@a.com">', 'https://a.com/'), null)
  t.is(findBlogrollLink(undefined, 'https://a.com/'), null)
})

// decodeDataUrl: a blogroll inside the link tag, no file to host

test('decodeDataUrl: percent encoded plain text', t => {
  t.is(decodeDataUrl('data:text/plain,https://a.blog%0Ahttps://b.blog'), 'https://a.blog\nhttps://b.blog')
  t.is(decodeDataUrl('data:,https://a.blog'), 'https://a.blog')
  t.is(decodeDataUrl('data:text/plain;charset=utf-8,https://a.blog'), 'https://a.blog')
})

test('decodeDataUrl: base64 opml, utf-8 names survive', t => {
  const xml = opml('<outline text="Łukasz" xmlUrl="https://l.blog/feed"/>')
  const url = `data:text/x-opml;base64,${Buffer.from(xml).toString('base64')}`
  t.is(decodeDataUrl(url), xml)
  t.deepEqual(parseBlogroll(decodeDataUrl(url)), [{ url: 'https://l.blog/feed', home: 'https://l.blog/', domain: 'l.blog', title: 'Łukasz' }])
})

test('decodeDataUrl: xml types are text too', t => {
  t.is(decodeDataUrl('data:text/xml,%3Copml%2F%3E'), '<opml/>')
  t.is(decodeDataUrl('data:application/xml,%3Copml%2F%3E'), '<opml/>')
})

test('decodeDataUrl: anything that is not text is null', t => {
  t.is(decodeDataUrl('data:image/png;base64,iVBORw0KGgo='), null)
  t.is(decodeDataUrl('data:application/javascript,alert(1)'), null)
})

test('decodeDataUrl: too big is null', t => {
  t.is(decodeDataUrl(`data:,${'a'.repeat(100)}`, 10), null)
  t.is(decodeDataUrl(`data:;base64,${Buffer.from('a'.repeat(100)).toString('base64')}`, 10), null)
})

test('decodeDataUrl: broken encodings and non data urls are null', t => {
  t.is(decodeDataUrl('data:,%E0%A4%A'), null)
  t.is(decodeDataUrl('data:;base64,not base64!'), null)
  t.is(decodeDataUrl('data:text/plain'), null)
  t.is(decodeDataUrl('https://a.blog'), null)
  t.is(decodeDataUrl(undefined), null)
})

// loadRoll: homepage, to tag, to roll. against the fake web

test('loadRoll: a blog on blogroll, its roll in order', async t => {
  const web = await makeWeb({ alice: { roll: ['carol', 'bob'] }, bob: {}, carol: {} })
  try {
    const loaded = await loadRoll(web.home('alice'))
    t.is(loaded.link, `${web.home('alice')}blogroll.opml`)
    t.deepEqual(loaded.roll.map(blog => blog.domain), [web.domain('carol'), web.domain('bob')])
    t.is(loaded.error, null)
  } finally { await web.close() }
})

// end to end: alice's opml lists alice. the check page and the cron never see her
test('loadRoll: a roll that lists its own blog leaves it out', async t => {
  const web = await makeWeb({ alice: { roll: ['alice', 'bob'] }, bob: {} })
  try {
    t.deepEqual((await loadRoll(web.home('alice'))).roll.map(blog => blog.domain), [web.domain('bob')])
  } finally { await web.close() }
})

test('loadRoll: plain text roll', async t => {
  const web = await makeWeb({ alice: { roll: ['bob'], rollFormat: 'text' }, bob: {} })
  try {
    t.deepEqual((await loadRoll(web.home('alice'))).roll.map(blog => blog.domain), [web.domain('bob')])
  } finally { await web.close() }
})

test('loadRoll: no tag means not on blogroll, and that is not an error', async t => {
  const web = await makeWeb({ alice: {} })
  try {
    t.deepEqual(await loadRoll(web.home('alice')), { home: web.home('alice'), link: null, roll: [], error: null })
  } finally { await web.close() }
})

test('loadRoll: a data: roll needs no second fetch', async t => {
  const web = await makeWeb({ alice: { rollLink: 'data:,https://x.blog%0Ahttps://y.blog' } })
  try {
    const loaded = await loadRoll(web.home('alice'))
    t.deepEqual(loaded.roll.map(blog => blog.domain), ['x.blog', 'y.blog'])
    t.is(web.hits.length, 1)
  } finally { await web.close() }
})

test('loadRoll: a data: roll we cannot read is an error', async t => {
  const web = await makeWeb({ alice: { rollLink: 'data:image/png;base64,iVBORw0KGgo=' } })
  try {
    const loaded = await loadRoll(web.home('alice'))
    t.is(loaded.link, 'data:image/png;base64,iVBORw0KGgo=')
    t.deepEqual(loaded.roll, [])
    t.is(loaded.error, 'unreadable data: url')
  } finally { await web.close() }
})

test('loadRoll: homepage down, we cannot tell, so it is an error', async t => {
  const web = await makeWeb({ alice: { roll: ['bob'], status: { '/': 503 } } })
  try {
    t.deepEqual(await loadRoll(web.home('alice')), { home: web.home('alice'), link: null, roll: [], error: 'homepage: http 503' })
  } finally { await web.close() }
})

test('loadRoll: tag is there but the roll is broken', async t => {
  const web = await makeWeb({ alice: { roll: ['bob'], status: { '/blogroll.opml': 404 } } })
  try {
    const loaded = await loadRoll(web.home('alice'))
    t.is(loaded.link, `${web.home('alice')}blogroll.opml`)
    t.deepEqual(loaded.roll, [])
    t.is(loaded.error, 'blogroll: http 404')
  } finally { await web.close() }
})

test('loadRoll: a roll on another host', async t => {
  const web = await makeWeb({ alice: {}, bob: {}, files: { roll: ['bob'] } })
  web.blogs.alice.rollLink = `${web.home('files')}blogroll.opml`
  try {
    const loaded = await loadRoll(web.home('alice'))
    t.deepEqual(loaded.roll.map(blog => blog.domain), [web.domain('bob')])
  } finally { await web.close() }
})

test('loadRoll: https that cannot connect falls back to http once, and says which worked', async t => {
  const web = await makeWeb({ alice: { roll: ['bob'] }, bob: {} })
  try {
    const loaded = await loadRoll(web.home('alice').replace('http:', 'https:'))
    t.is(loaded.home, web.home('alice'))
    t.deepEqual(loaded.roll.map(blog => blog.domain), [web.domain('bob')])
  } finally { await web.close() }
})

test('loadRoll: an https error page is an answer, no http retry', async t => {
  const web = await makeWeb({ alice: { status: { '/': 500 } } })
  try {
    const loaded = await loadRoll(web.home('alice'))
    t.is(loaded.error, 'homepage: http 500')
    t.is(web.hits.length, 1)
  } finally { await web.close() }
})

test('loadRoll: a tag pointing at a web page is a clear error, not an empty roll', async t => {
  const web = await makeWeb({ alice: { rollLink: '/', posts: [{ links: ['https://friend.blog/'] }] } })
  try {
    const loaded = await loadRoll(web.home('alice'))
    t.is(loaded.link, web.home('alice'))
    t.deepEqual(loaded.roll, [])
    t.is(loaded.error, 'blogroll: that page has no list of links to other blogs')
  } finally { await web.close() }
})

test('loadRoll: a tag pointing at a blogroll page reads the page', async t => {
  const page = fixture('page.roll.html')
  const web = await makeWeb({ alice: { rollLink: 'data:text/html;base64,' + Buffer.from(page).toString('base64') } })
  try {
    const loaded = await loadRoll(web.home('alice'))
    t.is(loaded.error, null)
    t.is(loaded.roll.length, 4)
  } finally { await web.close() }
})

test('loadRoll: opml inside a page layout still reads', async t => {
  const web = await makeWeb({ alice: { rollLink: 'data:text/html;base64,' + Buffer.from(fixture('layout.opml')).toString('base64') } })
  try {
    const loaded = await loadRoll(web.home('alice'))
    t.is(loaded.error, null)
    t.is(loaded.roll.length, 17)
  } finally { await web.close() }
})

test('loadRoll: an empty roll file is just empty', async t => {
  const web = await makeWeb({ alice: { roll: [] } })
  try {
    const loaded = await loadRoll(web.home('alice'))
    t.deepEqual([loaded.roll, loaded.error], [[], null])
  } finally { await web.close() }
})

// some rolls put html in a title
test('parseBlogroll: html in a title is stripped', t => {
  const roll = parseBlogroll(opml('<outline text="&lt;span&gt;Songs&lt;/span&gt; of the Network" xmlUrl="https://songs.example/feed.rss" htmlUrl="https://songs.example/"/>'))
  t.is(roll[0].title, 'Songs of the Network')
})

// rolls often put the feed (or a post) in htmlUrl: the tag is on the site root

test('loadRoll: a listed home that is really the feed falls back to the site root', async t => {
  const web = await makeWeb({ alice: { roll: ['bob'] }, bob: {} })
  try {
    const loaded = await loadRoll(web.feed('alice'))
    t.is(loaded.link, `${web.home('alice')}blogroll.opml`)
    t.is(loaded.home, web.home('alice'))
    t.deepEqual(loaded.roll.map(blog => blog.domain), [web.domain('bob')])
  } finally { await web.close() }
})

test('loadRoll: no tag at the listed page or the root is just no tag', async t => {
  const web = await makeWeb({ bob: { posts: [{ slug: 'p' }] } })
  try {
    const loaded = await loadRoll(web.post('bob', 'p'))
    t.deepEqual([loaded.link, loaded.error], [null, null])
    t.is(web.hits.length, 2)
  } finally { await web.close() }
})

test('loadRoll: a home that is already the root costs one fetch', async t => {
  const web = await makeWeb({ bob: {} })
  try {
    await loadRoll(web.home('bob'))
    t.is(web.hits.length, 1)
  } finally { await web.close() }
})

// a roll written in markdown: list items, names from the link text, the rest ignored
const MD = `# Blogroll

Blogs I read, the ones I'd want to hear from.

## Friends
- [Manu](https://manuelmoreale.com/feed/rss)
* [Small *Sustainable* Notes](https://smallsustainablenotes.bearblog.dev) - she writes well
1. https://chriscoyier.net
- <https://adactio.com>

Some closing words with a [stray link](https://not-a-roll-entry.example) in them.
`

test('parseBlogroll: markdown list items, named by their link text, in order', t => {
  t.deepEqual(parseBlogroll(MD).map(blog => [blog.domain, blog.title, blog.url]), [
    ['manuelmoreale.com', 'Manu', 'https://manuelmoreale.com/feed/rss'],
    ['smallsustainablenotes.bearblog.dev', 'Small Sustainable Notes', 'https://smallsustainablenotes.bearblog.dev'],
    ['chriscoyier.net', '', 'https://chriscoyier.net'],
    ['adactio.com', '', 'https://adactio.com']
  ])
})

test('skippedLines: in markdown only list items without a link are mistakes', t => {
  t.is(skippedLines(MD), 0)
  t.is(skippedLines(`${MD}\n- manuelmoreale.com\n`), 1)
})

// guests: this blogroll's own feeds on a roll. each is its own entry, known
// by its address, never a blog: a roll can hold your mentions and any tags
const SITE = 'blogroll.example'
test('guests: mentions and tag feeds from this blogroll are guests, each its own entry', t => {
  const text = [
    'https://bob.example/',
    'https://blogroll.example/mentions/me.example.xml',
    'https://blogroll.example/tags/rss.xml',
    'https://blogroll.example/tags/indieweb',
    'https://blogroll.example/tags/rss.xml'
  ].join('\n')
  const roll = parseBlogroll(text, 'https://me.example/blogroll.txt', new Set(['me.example']), SITE)
  t.deepEqual(roll.map(entry => entry.guest || null), [null, { kind: 'mentions', of: 'me.example' }, { kind: 'tag', tag: 'rss' }, { kind: 'tag', tag: 'indieweb' }])
  t.deepEqual(roll.slice(1).map(entry => [entry.url, entry.home]), [
    ['https://blogroll.example/mentions/me.example.xml', 'https://blogroll.example/mentions/me.example'],
    ['https://blogroll.example/tags/rss.xml', 'https://blogroll.example/tags/rss'],
    ['https://blogroll.example/tags/indieweb.xml', 'https://blogroll.example/tags/indieweb']
  ])
})

test('guests: the same paths on any other site are just that site', t => {
  const roll = parseBlogroll('https://other.example/tags/rss.xml\nhttps://other.example/mentions/x.xml', 'https://me.example/r.txt', new Set(), SITE)
  t.deepEqual(roll.map(entry => [entry.domain, entry.guest || null]), [['other.example', null]])
})

test('guests: they count toward the 42', t => {
  const blogs = Array.from({ length: 41 }, (unused, i) => `https://b${i}.example/`)
  const roll = parseBlogroll([...blogs, 'https://blogroll.example/tags/rss.xml', 'https://blogroll.example/tags/ai.xml'].join('\n'), 'https://me.example/r.txt', new Set(), SITE)
  t.is(roll.length, 42)
  t.deepEqual(roll.at(-1).guest, { kind: 'tag', tag: 'rss' })
})

test('guests: a tag list is one guest, its tags sorted so any spelling of it is the same entry', t => {
  const roll = parseBlogroll('https://blogroll.example/tags/rss,IndieWeb.xml\nhttps://blogroll.example/tags/indieweb,rss', 'https://me.example/r.txt', new Set(), SITE)
  t.is(roll.length, 1)
  t.deepEqual(roll[0].guest, { kind: 'tag', tag: 'indieweb,rss' })
  t.is(roll[0].url, 'https://blogroll.example/tags/indieweb,rss.xml')
})

// a pub: any feed with #pub on its link. a publication, not a blog: it rides
// along as a guest, known by its address, never in anyone's circle
test('pubs: a link ending in #pub is a guest, read from its address without the #pub', t => {
  const text = '- [Bob](https://bob.example/)\n- [News](https://lemmy.example/feeds/c/news.xml?sort=Active#pub)'
  const roll = parseBlogroll(text, 'https://me.example/roll.md', new Set(['me.example']), SITE)
  t.deepEqual(roll.map(entry => entry.guest || null), [null, { kind: 'pub' }])
  t.deepEqual([roll[1].url, roll[1].title, roll[1].domain], ['https://lemmy.example/feeds/c/news.xml?sort=Active', 'News', 'lemmy.example'])
})

test('pubs: only #pub itself: any other anchor is just a link', t => {
  const roll = parseBlogroll('https://bob.example/#main\nhttps://carol.example/#pubs', 'https://me.example/r.txt', new Set(), SITE)
  t.deepEqual(roll.map(entry => entry.guest || null), [null, null])
})

test('pubs: two on one site are two entries, and a blog there is a third', t => {
  const text = ['https://lemmy.example/feeds/c/news.xml#pub', 'https://lemmy.example/feeds/c/tech.xml#pub', 'https://lemmy.example/feeds/c/news.xml#pub', 'https://lemmy.example/'].join('\n')
  const roll = parseBlogroll(text, 'https://me.example/r.txt', new Set(), SITE)
  t.deepEqual(roll.map(entry => [entry.url, entry.guest?.kind || null]), [
    ['https://lemmy.example/feeds/c/news.xml', 'pub'],
    ['https://lemmy.example/feeds/c/tech.xml', 'pub'],
    ['https://lemmy.example/', null]
  ])
})

test('pubs: they count toward the 42', t => {
  const blogs = Array.from({ length: 41 }, (unused, i) => `https://b${i}.example/`)
  const roll = parseBlogroll([...blogs, 'https://news.example/feed.xml#pub', 'https://b99.example/'].join('\n'), 'https://me.example/r.txt', new Set(), SITE)
  t.is(roll.length, 42)
  t.deepEqual(roll.at(-1).guest, { kind: 'pub' })
})

test('pubs: opml and pages say it the same way', t => {
  const opml = '<opml><body><outline text="News" xmlUrl="https://news.example/feed.xml#pub" htmlUrl="https://news.example/"/></body></opml>'
  const page = '<!doctype html><html><body><ul><li><a href="https://news.example/feed.xml#pub">News</a></li></ul></body></html>'
  for (const raw of [opml, page]) {
    const [entry] = parseBlogroll(raw, 'https://me.example/', new Set(['me.example']), SITE)
    t.deepEqual([entry.url, entry.guest], ['https://news.example/feed.xml', { kind: 'pub' }])
  }
})

// a pub is never a blog, so the profile rule doesn't stop it: a micro.blog
// or mastodon feed rides along as one headline and never mentions anyone
test('pubs: a profile can be a pub; without #pub it still isn\'t a blog', t => {
  const text = ['https://mastodon.example/@someone.rss#pub', 'https://github.com/some/project/releases.atom#pub', 'https://github.com/some/project'].join('\n')
  const roll = parseBlogroll(text, 'https://me.example/r.txt', new Set(), SITE)
  t.deepEqual(roll.map(entry => [entry.url, entry.guest?.kind || null]), [
    ['https://mastodon.example/@someone.rss', 'pub'],
    ['https://github.com/some/project/releases.atom', 'pub']
  ])
})

// notes: a person's short posts, or a hashtag's, marked #notes. a guest like
// a pub, and a profile can be one: a mastodon feed is somebody's blog
test('notes: a link ending in #notes is a guest, profile or not, and counts toward the 42', t => {
  const blogs = Array.from({ length: 40 }, (unused, i) => `https://b${i}.example/`)
  const text = [...blogs, 'https://dice.example/@Wightbred.rss#notes', 'https://dice.example/tags/osr.rss#notes', 'https://b99.example/'].join('\n')
  const roll = parseBlogroll(text, 'https://me.example/r.txt', new Set(), SITE)
  t.is(roll.length, 42)
  t.deepEqual(roll.slice(-2).map(entry => [entry.url, entry.guest]), [
    ['https://dice.example/@Wightbred.rss', { kind: 'notes' }],
    ['https://dice.example/tags/osr.rss', { kind: 'notes' }]
  ])
})
