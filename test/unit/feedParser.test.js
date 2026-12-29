import { unit as test } from '../testpup.js'
import { parseFeedTitle, parseFeed, decodeEntities, textOf } from '../../worker/feedParser.js'

// fixtures

const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
<channel>
  <title><![CDATA[Test Blog]]></title>
  <link>https://example.com</link>
  <item>
    <title><![CDATA[Post Two]]></title>
    <link>https://example.com/post-two</link>
    <pubDate>Tue, 02 Jan 2024 00:00:00 GMT</pubDate>
    <description><![CDATA[<post>Content two</post>]]></description>
    <dc:creator>Jane Doe</dc:creator>
  </item>
  <item>
    <title><![CDATA[Post One]]></title>
    <link>https://example.com/post-one</link>
    <pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate>
    <description><![CDATA[<post>Content one</post>]]></description>
  </item>
</channel>
</rss>`

const atomXml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Atom Blog</title>
  <entry>
    <title>Atom Post</title>
    <link href="https://example.com/atom-post"/>
    <published>2024-01-03T00:00:00Z</published>
    <content>Atom content here</content>
    <author><name>John Smith</name></author>
  </entry>
</feed>`

// the basics: a feed's title, and each post's title and url, newest first as written
test('parseFeed: rss, the feed\'s title and each item\'s title and url', t => {
  t.is(parseFeedTitle(rssXml), 'Test Blog')
  t.deepEqual(parseFeed(rssXml).map(post => [post.title, post.url]), [['Post Two', 'https://example.com/post-two'], ['Post One', 'https://example.com/post-one']])
})

test('parseFeed: atom, the feed\'s title and each entry\'s title, its url from the href', t => {
  t.is(parseFeedTitle(atomXml), 'Atom Blog')
  t.deepEqual(parseFeed(atomXml).map(post => [post.title, post.url]), [['Atom Post', 'https://example.com/atom-post']])
})

// feeds whose entries carry attributes parsed as empty: 19 curated blogs had no posts
test('parseFeed: blogger atom - single-quoted xmlns, entries with attributes', t => {
  const xml = [
    '<?xml version=\'1.0\' encoding=\'UTF-8\'?><feed xmlns=\'http://www.w3.org/2005/Atom\' xmlns:gd="http://schemas.google.com/g/2005"><title>Righto</title>',
    '<entry gd:etag=\'W/"abc"\'><title>One</title><link rel=\'alternate\' href=\'https://righto.test/1\'/><published>2026-11-01T00:00:00Z</published><content type=\'html\'>hi</content></entry>',
    '<entry gd:etag=\'W/"def"\'><title>Two</title><link rel=\'alternate\' href=\'https://righto.test/2\'/><published>2026-10-01T00:00:00Z</published><content type=\'html\'>yo</content></entry></feed>'
  ].join('')
  t.deepEqual(parseFeed(xml, { url: 'https://righto.test/feed' }).map(post => post.title), ['One', 'Two'])
})

test('parseFeed: atom entry with xml:lang, rss item with rdf:about', t => {
  const atom = '<feed xmlns="http://www.w3.org/2005/Atom"><entry xml:lang="en"><title>Ploum</title><link rel="alternate" href="https://p.test/1"/></entry></feed>'
  t.deepEqual(parseFeed(atom, { url: 'https://p.test/atom.xml' }).map(post => post.title), ['Ploum'])
  const rss = '<rss><channel><item rdf:about="https://r.test/1"><title>Rdf</title><link>https://r.test/1</link></item><items><x/></items></channel></rss>'
  t.deepEqual(parseFeed(rss, { url: 'https://r.test/rss' }).map(post => post.title), ['Rdf'])
})

// blogger lists replies, edit and self links before the post itself
const bloggerEntry = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Art and Architecture, mainly</title>
<entry><title>Was Queen Mary a significant British royal?</title><published>2026-11-30T06:04:57Z</published><content>hi</content>
<link rel='replies' type='application/atom+xml' href='https://melbourneblogger.blogspot.com/feeds/5790623607447768916/comments/default' title='Post Comments'/>
<link rel='replies' type='text/html' href='https://www.blogger.com/comment/fullpage/post/3067098918914268503/5790623607447768916' title='19 Comments'/>
<link rel='edit' type='application/atom+xml' href='https://www.blogger.com/feeds/3067098918914268503/posts/default/5790623607447768916'/>
<link rel='self' type='application/atom+xml' href='https://www.blogger.com/feeds/3067098918914268503/posts/default/5790623607447768916'/>
<link rel='alternate' type='text/html' href='https://melbourneblogger.blogspot.com/2026/11/mary-of-teck-1867-1953-was-born.html' title='Was Queen Mary a significant British royal? '/>
</entry></feed>`

test('parseFeed: atom post url is the alternate link, not replies or self', t => {
  t.is(parseFeed(bloggerEntry, { url: 'x' })[0].url, 'https://melbourneblogger.blogspot.com/2026/11/mary-of-teck-1867-1953-was-born.html')
})

test('parseFeed: atom link with no rel counts as alternate', t => {
  const xml = `<feed xmlns="http://www.w3.org/2005/Atom"><title>t</title><entry><title>a</title>
<link rel="self" href="https://x.test/self"/><link href="https://x.test/post"/></entry></feed>`
  t.is(parseFeed(xml, { url: 'x' })[0].url, 'https://x.test/post')
})

// in xml an & is written &amp;: a post link has to come out as the real address
test('parseFeed: escaped ampersands in post links are decoded', t => {
  const rss = '<rss version="2.0"><channel><title>B</title><item><title>P</title><link>https://b.test/post.php?type=post&amp;id=553</link></item></channel></rss>'
  const atom = '<feed xmlns="http://www.w3.org/2005/Atom"><title>A</title><entry><title>P</title><link rel="alternate" href="https://a.test/p?x=1&amp;y=2"/></entry></feed>'
  t.is(parseFeed(rss, { url: 'https://b.test/rss' })[0].url, 'https://b.test/post.php?type=post&id=553')
  t.is(parseFeed(atom, { url: 'https://a.test/atom' })[0].url, 'https://a.test/p?x=1&y=2')
})

// a micro-post with no title has no title: not its blog's name
test('parseFeed: an untitled rss item has no title', t => {
  const rss = '<rss version="2.0"><channel><title>The Blog</title><item><link>https://b.test/p</link><description>hi</description></item></channel></rss>'
  t.is(parseFeed(rss)[0].title, '')
})

// most rss escapes the post's html instead of wrapping it in cdata: its
// links have to read as links (shellsharks' feed)
test('FeedParser: escaped html content reads as html', t => {
  const xml = '<rss><channel><item><link>https://a.com/p</link>' +
    '<description>&lt;p&gt;go &lt;a href=&quot;https://b.com/x?a=1&amp;amp;b=2&quot;&gt;here&lt;/a&gt;&lt;/p&gt;</description>' +
    '</item></channel></rss>'
  t.is(parseFeed(xml)[0].content, '<p>go <a href="https://b.com/x?a=1&amp;b=2">here</a></p>')
})

test('FeedParser: escaped atom content reads as html', t => {
  const xml = '<feed xmlns="http://www.w3.org/2005/Atom"><entry><link href="https://a.com/p"/>' +
    '<content type="html">&lt;a href=&quot;https://b.com/x&quot;&gt;here&lt;/a&gt;</content></entry></feed>'
  t.is(parseFeed(xml)[0].content, '<a href="https://b.com/x">here</a>')
})

// tags: what a post says it's about, for tag feeds. categories and #hashtags
// in the text both count, lowercased, spaces and dashes dropped so
// "Small Web", small-web and #smallweb are the same tag
test('parseFeed: rss categories are a post\'s tags', t => {
  const rss = '<rss><channel><item><link>https://a.com/p</link>' +
    '<category>TTRPG</category><category><![CDATA[Small Web]]></category><category>small-web</category>' +
    '<description>hi</description></item></channel></rss>'
  t.deepEqual(parseFeed(rss)[0].tags, ['ttrpg', 'smallweb'])
})

test('parseFeed: atom categories are a post\'s tags', t => {
  const atom = '<feed xmlns="http://www.w3.org/2005/Atom"><entry><link href="https://a.com/p"/>' +
    '<category term="IndieWeb"/><category scheme="x" term="rss" label="RSS"></category>' +
    '<content>hi</content></entry></feed>'
  t.deepEqual(parseFeed(atom)[0].tags, ['indieweb', 'rss'])
})

test('parseFeed: #hashtags in the post are tags too', t => {
  const rss = '<rss><channel><item><link>https://a.com/p</link><category>rss</category>' +
    '<description><![CDATA[<p>Post. (#FKR) and #RSS</p><p>#blogroll #indieweb</p>]]></description></item></channel></rss>'
  // the writer's trailing line first, then categories, then mid-sentence ones
  t.deepEqual(parseFeed(rss)[0].tags, ['blogroll', 'indieweb', 'rss', 'fkr'])
})

test('parseFeed: anchors, colors, entities, numbers and code aren\'t hashtags', t => {
  const html = '<p style="color:#fff">see <a href="#notes">notes</a> at https://a.com/#top, it&#39;s #1, use #aa6600 or #ebebeb</p>' +
    '<pre>#include x</pre><code>#define y</code><style>p{color:#abc}</style>'
  const rss = `<rss><channel><item><link>https://a.com/p</link><description><![CDATA[${html}]]></description></item></channel></rss>`
  t.deepEqual(parseFeed(rss)[0].tags, [])
})

test('parseFeed: "uncategorized" isn\'t a tag', t => {
  const rss = '<rss><channel><item><link>https://a.com/p</link><category>Uncategorized</category><description>hi</description></item></channel></rss>'
  t.deepEqual(parseFeed(rss)[0].tags, [])
})

test('parseFeed: the british and german "uncategorized" aren\'t tags either', t => {
  const rss = '<rss><channel><item><link>https://a.com/p</link><category>Uncategorised</category><category>Allgemein</category><category>musik</category><description>hi</description></item></channel></rss>'
  t.deepEqual(parseFeed(rss)[0].tags, ['musik'])
})

test('parseFeed: the french and spanish "uncategorized" aren\'t tags either', t => {
  const rss = '<rss><channel><item><link>https://a.com/p</link><category>Non classé</category><category>Sin categoría</category><category>rss</category><description>hi</description></item></channel></rss>'
  t.deepEqual(parseFeed(rss)[0].tags, ['rss'])
})

// the writer's own tag line says the most, then the blog's categories, then
// a #word in a sentence, which is as often an accident ("the #hashtags in
// your posts") as a tag. only the first six count
const item = (categories, html) => `<rss><channel><item><link>https://a.com/p</link>${categories.map(category => `<category>${category}</category>`).join('')}<description><![CDATA[${html}]]></description></item></channel></rss>`

test('parseFeed: a post\'s first six tags count, no more', t => {
  t.deepEqual(parseFeed(item(['a1', 'b2', 'c3', 'd4', 'e5', 'f6', 'g7', 'h8'], '<p>hi</p>'))[0].tags, ['a1', 'b2', 'c3', 'd4', 'e5', 'f6'])
})

// a link post (lemmy, a link blog) carries the article as an html enclosure.
// audio is a podcast's episode, not an article
test('parseFeed: an html enclosure is the article the post links to; audio is not', t => {
  const xml = '<rss><channel><title>News</title>' +
    '<item><title>Linked</title><link>https://lemmy.example/post/1</link><enclosure url="https://paper.example/story" length="0" type="text/html; charset=utf-8"/></item>' +
    '<item><title>Episode</title><link>https://pod.example/1</link><enclosure url="https://pod.example/1.mp3" length="9" type="audio/mpeg"/></item>' +
    '<item><title>Plain</title><link>https://blog.example/post</link></item>' +
    '</channel></rss>'
  t.deepEqual(parseFeed(xml).map(post => post.article || null), ['https://paper.example/story', null, null])
})

// a post's own picture: media:content or media:thumbnail, or an image enclosure
test('parseFeed: a post\'s picture, from media or an image enclosure', t => {
  const xml = '<rss xmlns:media="http://search.yahoo.com/mrss/"><channel><title>News</title>' +
    '<item><title>A</title><link>https://a.example/</link><media:content medium="image" url="https://img.example/a.jpg"></media:content></item>' +
    '<item><title>B</title><link>https://b.example/</link><media:thumbnail url="https://img.example/b.jpg"/></item>' +
    '<item><title>C</title><link>https://c.example/</link><enclosure url="https://img.example/c.png" length="1" type="image/png"/></item>' +
    '<item><title>D</title><link>https://d.example/</link><enclosure url="https://pod.example/d.mp3" length="1" type="audio/mpeg"/></item>' +
    '</channel></rss>'
  t.deepEqual(parseFeed(xml).map(post => post.picture || null), ['https://img.example/a.jpg', 'https://img.example/b.jpg', 'https://img.example/c.png', null])
})

// a number past unicode is a typo, not a reason to lose the feed: browsers
// show the replacement character, and so does this
test('decodeEntities: a code point past unicode is the replacement character, not a crash', t => {
  t.is(decodeEntities('a &#99999999; b &#x110000; c'), 'a � b � c')
  t.deepEqual(parseFeed('<rss><channel><item><title>Bad &#99999999; title</title><link>https://a.example/1</link></item></channel></rss>').map(post => post.title), ['Bad � title'])
})

// a short post's words for a notes page: mastodon's html, escaped in the
// description, to plain lines. a link keeps its whole address, hidden parts too
test('textOf: a mastodon post to plain text, a line a paragraph, links whole', t => {
  const xml = '<rss version="2.0"><channel><item><link>https://dice.example/@w/1</link><description>' +
    '&lt;p&gt;Fish &amp;amp; chips, ‘really’.&lt;/p&gt;&lt;p&gt;&lt;a href="https://www.academia.edu/36719998/x" rel="nofollow"&gt;&lt;span class="invisible"&gt;https://www.&lt;/span&gt;&lt;span class="ellipsis"&gt;academia.edu/3671&lt;/span&gt;&lt;span class="invisible"&gt;9998/x&lt;/span&gt;&lt;/a&gt;&lt;/p&gt;&lt;p&gt;2/2&lt;/p&gt;' +
    '</description></item></channel></rss>'
  const [post] = parseFeed(xml)
  t.is(textOf(post.content), 'Fish & chips, ‘really’.\nhttps://www.academia.edu/36719998/x\n2/2')
})

test('textOf: a line break is a line, and blank runs collapse', t => {
  t.is(textOf('<p>one<br>two</p>\n\n<p>  three   four </p>'), 'one\ntwo\nthree four')
})

// a link's words may hide where it goes: the address takes their place. a
// #tag or an @person stays the words
test('textOf: a link becomes its address, unless it\'s a #tag or an @person', t => {
  t.is(textOf('<p>see <a href="https://x.example/a?b=1&amp;c=2">this</a>, <a href="https://dice.example/tags/osr">#<span>osr</span></a> <a href="https://dice.example/@w">@<span>w</span></a></p>'),
    'see https://x.example/a?b=1&c=2, #osr @w')
})
