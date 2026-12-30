# [blogroll](https://blogroll.brine.dev)

**What if blogrolls were infrastructure?**

Blogroll turns the list of blogs you read into a live roll, freshest post first, and gets you mentions from the circle you read. No platform, no accounts. The small web, talking over RSS.

When someone in your circle links one of your posts, it shows up in your mentions feed, under that post, or both.

The blogs *they* read count too. One hop tho, never two. You can't push your way into someone's attention; you have to give them something worth reading.

### Why not let everyone mention?

Because that's [pingbacks](https://en.wikipedia.org/wiki/Pingback), but with spam at *AI speed*. Someone gets on your nerves? Take them off your blogroll and their mentions are gone. Someone outside your circle can still introduce themselves the old way: email you a thoughtful reply.

### Pull, not push

Nobody sends anything. There's no endpoint to ping and nothing to spam. Blogroll just reads public feeds, the same way your feed reader does, and checks every link against the real post before it counts. Communication at blog speed.

The idea is written up on brine.dev: [What If Blogrolls Were Infrastructure?](https://brine.dev/posts/what-if-blogrolls-were-infrastructure). This is the working version, on Cloudflare Workers + D1.

## How it works

1. **Publish your blogroll:** a web page with your links in a list (`<li>`) or one per line, an OPML file, a markdown list, or plain text with one `https://` url per line. On a page, each list link to another site is a blog, and so is each line that's only a link; menus, headers and footers are skipped. On Bear, a page with one link per line works as is. Page laid out some other way? A text file always works. Only the first 42 count, in order. It shouldn't be a badge in your sidebar. Keep it tight.

   In markdown, each list item is a blog and its link text is the name the live roll shows. Headings and notes are yours to organize with; only list items count:

   ```markdown
   ## Friends
   - [Manu](https://manuelmoreale.com)
   - [Small Sustainable Notes](https://smallsustainablenotes.bearblog.dev) - she writes well
   ```
2. **Point to it** from the `<head>` of your homepage: `<link rel="blogroll" href="/blogroll">`. Can't host a file? The list can go right inside the tag, and the [check page](https://blogroll.brine.dev) builds that tag for you.
3. **Check it** on the [check page](https://blogroll.brine.dev). You'll see your roll and which feeds read fine.
4. **Subscribe to your mentions feed** (`/mentions/yourdomain.xml`), or drop the zero-tracking script onto your posts. New mentions show up within a few hours. Then keep blogging.

That tag is the whole opt-in. Some blogs already have one and don't need to do anything. Remove it, and Blogroll stops reading it.

Under the hood: your roll and your friends' rolls get re-read once a day, and every feed in your circle gets read every 6 hours. When a post links one of your pages, the link has to be on the real post page before it counts.

## Your roll is your algorithm

Read your roll. Hear from your circle. `/roll/yourdomain.opml` is who you read; `/circle/yourdomain.opml` is everyone who can mention you.

`/roll/yourdomain.opml` is your roll as OPML, whatever form you published it in: a page, OPML, a text file, or the list inside the tag. It's re-read daily. Subscribe to it in a feed reader that keeps OPML live (Inoreader calls them OPML subscriptions) and your reading follows your roll. Add a blog, it shows up in your reader. Drop one, it's gone.

`/circle/yourdomain.opml` is your roll, then your friends' rolls. That's other people's picks, which makes it great for mentions and lousy for reading.

Show it, too: the embed turns your roll into a live list on any page, freshest post first, with blogs gone quiet sinking to the bottom (see [The embed](#the-embed)).

## Tags

A tag goes on your roll like any blog: list `https://blogroll.brine.dev/tags/rss.xml` and your roll shows the newest posts tagged #rss. Your mentions feed (`/mentions/yourdomain.xml`) can go on your roll the same way. Both are guests, not blogs: they're never fetched, they can't mention anyone, and each counts toward your 42. On the live roll they get a dashed ring, and a tag gets a `#` for a picture.

Tags come from a feed's categories and the #hashtags in its posts, lowercased, with spaces and dashes dropped, so "Small Web", small-web and #smallweb are one tag. Each tag feed is the newest 42 posts, from whoever posted them. A blog that tags everything can fill a tag. That's honest.

Follow several at once with commas: `/tags/rss,indieweb,smallweb.xml` is every post with any of them, newest first, each post once. It's one entry on your roll, so five tags take one slot, not five. Spellings that split a topic (`ai,artificialintelligence`) come back together this way. Any order works; the address settles on the tags sorted, so a list is always one feed. That's an algorithm you wrote yourself: those topics, newest first, nothing else.

Unlike mentions, tags aren't limited to your circle. A tag reaches any blog that's connected to the rolls blogroll started with, through rolls, any number of hops. Anyone listed by someone counts. A ring of new sites that only list each other connects to nothing and reaches nobody; spam still needs a real blogger to vouch for it, and dropping or denying one site cuts off everything only it brought in. Links on tag pages are `rel="nofollow ugc"`, so a spot in a tag is worth nothing to a search engine.

Nothing extra gets fetched: tags come from the same feed reads mentions do.

The check page shows a dot by every blog on your roll: working, moved, dormant, empty, or broken. A blogroll that's mostly dots gone quiet is a badge, not a circle.

A line on your roll can be a blog's homepage or its feed. Give it a homepage and the first feed that page advertises gets read. Blogs with several feeds (everything, just the blog, a micro-blog) are where listing the feed itself pays off: you get the one you actually want. Listing the feed also fixes the two dots a homepage can earn: amber when the advertised feed has moved (list where it moved to), red when the homepage advertises no feed at all (list the feed if the blog has one). A feed hosted on another domain, like feedburner, needs OPML, where the feed and the blog each get their own address.

## Pubs

A news site, a magazine or a forum isn't a blog, but you might want one on your roll anyway. Add `#pub` to the end of its feed's address, like `https://lemmy.world/feeds/c/news.xml?sort=Active#pub`, and it rides along as a guest: it shows its top story, it's never in your circle, so it can't mention anyone, and it counts toward your 42 like everything else. Top story means the first item in its feed, in the feed's own order, so a feed that ranks its posts shows what's on top, not just what's newest. Its name opens its page here: its top 20 stories in the feed's own order. Each headline goes where the feed links it (on Lemmy, the post and its comments), and the outlet's name beside it goes to the article itself, so a slow or flaky site is never the only way in. Pubs are read when someone looks at your roll, and a visit to a pub's page never fetches anything. The `#pub` never leaves your roll: the site never sees it.

## Notes

Some people blog in short posts: a Mastodon account, a micro.blog. Add `#notes` to the end of the feed's address, like `https://mastodon.social/@someone.rss#notes`, and it rides along the same way a pub does: a guest, never in your circle, counted toward your 42. Short posts have no titles, so your roll shows the first line of the newest one. Its name opens its page here: the first line of each of its last 20 posts, each dated and linked to the original. Only those lines are kept, never the posts themselves. A hashtag's feed works too (`https://mastodon.social/tags/rss.rss#notes`), and since that's many people, each post says whose it is. Like pubs, notes are read when someone looks at your roll, and the `#notes` never leaves it.

## The rules

- **Hop 0:** every blog on your roll can mention you. They don't need to be on blogroll themselves.
- **Hop 1:** if a blog on your roll has its own tag, the blogs on *its* roll can mention you too.
- **Never hop 2.** Your friends' friends' rolls are never even fetched.
- **Listing you is not a way in.** If A lists you, that does nothing for A. What counts is who *you* list. You can't buy someone's attention by adding them to your roll.
- **Dropping a blog is moderation.** Take a blog off your roll and its mentions are gone. If one of your friends lists someone you can't stand, they still reach you through that friend: take it up with your friend, or drop them too.
- **A blog is its domain.** `www.` doesn't matter. Subdomains are different sites: a link to `discover.brine.dev` is not a mention of `brine.dev`.

## What a mention is

A mention is a fact: on some day, this post linked that page. Once it's verified, it's kept. It never gets re-checked, so a deleted post or an edited-out link doesn't erase it.

What you *see* is different. Your feed and the embed run every mention through your roll as it is right now. Drop a blog and its mentions disappear from your view (within half an hour, once cached copies expire), but the records stay. Add the blog back and they're back.

A link only gets caught if it's still in the feed when the cron comes around. Mentions from before you joined are mostly gone already, since feeds only keep their last 10 or 20 posts. The cron looks at each feed's newest 42.

Only what the feed carries counts. A summary-only feed hides its links, so its posts never mention anyone: the post pages aren't read to find them. Want your links to count? Publish a full-text feed. Your readers will thank you too.

## Verifying

The link has to be on the real post page, not just in the feed. A feed only speaks for posts on its own domain, so a feed can't vouch for someone else's site.

One exception: some blogs are JavaScript apps, and their post pages are an empty shell until the JS runs (one we've seen is 63 characters of "Loading…"). If a post page is nearly empty and loads scripts, the blog's own feed gets trusted instead, as long as that feed lives on the blog's own domain. A feed on feedpress or feedburner never gets that trust.

## The kill switch

`assets/denied.txt` is the only thing ever removed by hand. One domain a line, `#` for comments, subdomains covered. A domain on it never gets fetched, its mentions disappear from every feed and embed, and if it's on someone's roll it brings nobody in. Nothing gets deleted, so taking the line out undoes it. It's for legal notices and the truly awful, not taste: taste is what your own roll is for. It's public at `/denied.txt` on purpose, so you can see exactly what's been switched off.

## Endpoints

- `/` the check page. Type a domain, see the tag, the roll, and a status dot for every feed on it
- `/check?domain=` the same check, as JSON
- `/mentions/{domain}.xml` the mentions feed
- `/mentions/for?url=` one page's mentions, as JSON, for the embed
- `/mentions/{domain}` the mentions, as a page you can read
- `/mentions/{domain}.json` every mention of a blog (the latest 42), as JSON, for a /mentions page
- `/tags/{tag}.xml` the newest 42 posts tagged {tag}, from any connected blog. Commas for several: `/tags/rss,indieweb.xml`
- `/tags/{tag}` the same, as a page you can read
- `/pubs/{feed address}` a pub's top 20 stories, for any pub a roll lists (the address URL-encoded)
- `/notes/{feed address}` the first lines of the last 20 posts of any notes feed a roll lists
- `/roll/{domain}.opml` your roll alone, as OPML, for a feed reader: every entry in order, tags, mentions, pubs and notes included (a pub or notes as its own raw feed)
- `/roll/{domain}.json` your roll with each blog's newest post, avatar and color, freshest first, for a /blogroll page
- `/circle/{domain}.opml` everyone who can mention you (your roll plus your friends' rolls), for your feed reader
- `/embed.js` the embed

## The embed

```html
<script src="https://blogroll.brine.dev/embed.js" defer></script>
```

The list shows up right where the script sits, so put it in your post template after the post itself (just before `</article>` on most blogs). It shows nothing when a post has no mentions. It has no styles, so it picks up your css. The hooks are `.blogroll-mentions`, `.blogroll-mentions-heading` and `.blogroll-mentions-list`.

Rather host the script yourself? Copy it to your site and point it back for the data:

```html
<script src="/embed.js" data-api="https://blogroll.brine.dev" defer></script>
```

Single page app? Add `data-manual` and call `window.blogrollMentions(postElement)` after you render a post.

Want one /mentions page instead of a list under every post? Add `data-all`, and it lists every mention of your site, each with the page it linked:

```html
<script src="https://blogroll.brine.dev/embed.js" data-all defer></script>
```

Want a /blogroll page that isn't a badge? Add `data-roll`, and it lists your roll, freshest first, each blog with its newest post and how long ago it went up. A blog that's gone quiet shows its last post's date, so the list tells the truth:

```html
<script src="https://blogroll.brine.dev/embed.js" data-roll defer></script>
```

Each blog gets its avatar or logo, the image its own feed carries, or else its first letter in a circle of its own color. An avatar that won't load turns into the letter. Avatars load straight from the blog's own server, the same as in any feed reader, with no referrer, so they don't learn which page they're on. The hooks are `.blogroll-roll`, `.blogroll-roll-blog`, `.blogroll-roll-post`, and `.blogroll-roll-image` or `.blogroll-roll-mark` for the picture. A guest (a tag, your mentions, a pub or notes) is an `li.blogroll-roll-guest`, plus `.blogroll-roll-tag`, `.blogroll-roll-mentions`, `.blogroll-roll-pub` or `.blogroll-roll-notes`, and a tag's or mentions' post line says whose post it is. Under the roll, `.blogroll-roll-count` says how full it is ("37 of 42"), links Blogroll and offers the roll's OPML; hide it with one line of css if you'd rather not.

It comes with just enough style to look like a roll on any theme: no bullets, the picture beside the words, a 2em circle. Any rule your css writes for those hooks wins, and `data-bare` on the script tag turns the built-in style off. Want the name and time on one line with the newest post under them? Add this to your css:

```css
.blogroll-roll li { display: grid; grid-template-columns: 2em minmax(0, 1fr) auto; column-gap: 0.75em; }
.blogroll-roll-image, .blogroll-roll-mark { grid-row: span 2; }
.blogroll-roll-blog { grid-column: 2; }
.blogroll-roll time { grid-column: 3; grid-row: 1; font-size: 0.8em; opacity: 0.7; white-space: nowrap; }
.blogroll-roll-post { grid-column: 2 / 4; font-size: 0.85em; opacity: 0.8; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
```

Writing the page in markdown? Load the script once in your theme, then put `<div data-blogroll-roll></div>` wherever the list goes. It fills itself, even when a single page app draws it later. Showing someone else's roll? Put their domain in it: `<div data-blogroll-roll="example.com"></div>`.

Rather have no JavaScript at all? Your mentions feed is plain RSS, and your roll is plain JSON: a static site can pull `/mentions/yourdomain.xml` or `/roll/yourdomain.json` at build time and render the page itself.

## Privacy

No accounts, no cookies. The embed and `/mentions/for` are never tracked: they run on other people's blogs, for their readers. If you turn on analytics (see below), only homepage visits, mention feed fetches, and tag pages and feeds get sent.

## Run your own

Mirrors, not federation. Your copy reads the same public blogrolls and checks every link itself, so there's nothing to trust between mirrors and nothing to sync.

```bash
git clone https://github.com/qualityshepherd/blogroll
cd blogroll
npm install
cp wrangler.example.toml wrangler.toml
npx wrangler d1 create blogroll
```

Paste the database `id` into `wrangler.toml`, set `DOMAIN_NAME`, then:

```bash
npm run migrations
npm run deploy
```

Custom domains are set in the Cloudflare dashboard. Free accounts get 5 cron triggers total, and blogroll needs one.

## Config

In `wrangler.toml`:

- `DOMAIN_NAME` where your copy lives. It goes in the user agent your copy fetches with, so blogs know who's asking
- `PLAN` `free` or `paid`. Sets how much one cron run may do
- `FETCH_BUDGET` optional, overrides the plan's fetches per run
- `EMAIL_DOMAIN`, `SMS_GATEWAY_ADDRESS` and the `SMS_GATEWAY` binding: texts you when something's wrong. Leave them out and you just get log lines
- `CHALK_URL` optional analytics. Needs `npm run chalk` to set the secret. Leave it out and nothing gets sent anywhere

## Free or paid

| per cron run | free | paid |
| --- | --- | --- |
| fetches | 45 | 500 |
| D1 queries | 45 | 900 |

With the cron every 15 minutes, free does about 4,300 fetches a day. A blog whose circle is 85 feeds costs about 400 of those a day, so free covers around 10 of them, more when circles overlap (a shared feed is read once). Each run does the most overdue work first, so running out of room just makes feeds come around slower. Nothing breaks.

You get a text when feeds fall more than 6 hours behind (time for paid, or a bigger budget), and a text when the cron itself crashes. Each at most once a day.

Every page view with the embed is one Worker request, and the free plan allows 100,000 a day across your whole account. The embed's data is cached for 30 minutes per data center, so busy pages don't hit the database every time, but they still count as requests. A popular blog using the embed is the thing that pushes you to paid.

## Tests

```bash
npm test
npm run test:e2e
```

No mocks. The tests stand up a fake web: one real server, every blog its own `*.localhost` host, with real feeds, rolls and post pages. The real cron runs against it with real fetches and real SQLite. The e2e tests drive the check page and the embed in a real browser.

MIT · brine
