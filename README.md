# [blogroll](https://blogroll.brine.dev)

**Your blogroll decides who can mention you. One hop, never two. No accounts. No platform.**

Blogrolls already say who we read. Now they also say who can reach us. If a blog on your roll links one of your posts, you see it: under that post, and in a mentions feed you subscribe to like any other. If a blog on *their* roll links you, you see that too. That's it. Nobody else gets in, so there's nothing to moderate.

The idea is written up on brine.dev: [What If Blogrolls Were Infrastructure?](https://brine.dev/posts/what-if-blogrolls-were-infrastructure). This is the working version. Runs on Cloudflare Workers + D1, free tier.

## How it works

1. **You publish a blogroll.** An OPML file, or a plain text file with one `https://` url per line. Only the first 42 count, in the order you list them. Broken ones still use up a slot, so keep it tidy.
2. **You point to it** from the `<head>` of your homepage: `<link rel="blogroll" type="text/x-opml" href="/blogroll.opml">`. Matched on `rel` only, so `type="text/xml"` works too. Can't host a file? Put the list right in the tag as a `data:` url. The check page builds one for you.
3. **The cron reads your circle's feeds.** Your roll and your friends' rolls get re-read once a day. Every feed in your circle gets read every 6 hours. When a post links one of your pages, the cron fetches that post and checks the link is really there before it counts.
4. **You read your mentions** at `/mentions/yourdomain.xml`, or drop `embed.js` onto your posts and they show up under each one.

That `<link rel="blogroll">` tag is the whole opt-in. Some blogs already have one and don't need to do anything. Remove it and you're out.

## The rules

- **Hop 0:** every blog on your roll can mention you. They don't need to be on blogroll themselves.
- **Hop 1:** if a blog on your roll has its own tag, the blogs on *its* roll can mention you too.
- **Never hop 2.** Your friends' friends' rolls are never even fetched.
- **Listing you is not a way in.** If A lists you, that does nothing for A. What counts is who *you* list. You can't buy someone's attention by adding them to your roll.
- **Dropping a blog is moderation.** Take a blog off your roll and its mentions are gone. If one of your friends lists someone you can't stand, they still reach you through that friend: take it up with your friend, or drop them too.
- **A blog is its domain.** `www.` doesn't matter. Subdomains are different sites: a link to `discover.brine.dev` is not a mention of `brine.dev`.

## What a mention is

A mention is a fact: on some day, this post linked that page. Once it's verified, it's kept. It never gets re-checked, so a deleted post or an edited-out link doesn't erase it.

What you *see* is different. Your feed and the embed run every mention through your roll as it is right now. Drop a blog and its mentions disappear from your view, but the records stay. Add the blog back and they're back.

A link only gets caught if it's still in the feed when the cron comes around. Mentions from before you joined are mostly gone already, since feeds only keep their last 10 or 20 posts.

Excerpt-only feeds hide their links, so for those the cron reads each new post from its own page instead, once. Only the post itself counts (the `<article>`, or `<main>`), never the sidebar, so a blogroll widget doesn't mention everyone on every post.

## Verifying

The link has to be on the real post page, not just in the feed. A feed only speaks for posts on its own domain, so a feed can't vouch for someone else's site.

One exception: some blogs are JavaScript apps, and their post pages are an empty shell until the JS runs (alvinashcraft.com is 63 characters of "Loading…"). If a post page is nearly empty and loads scripts, the blog's own feed gets trusted instead, as long as that feed lives on the blog's own domain. A feed on feedpress or feedburner never gets that trust.

## The kill switch

`assets/denied.txt` is the only thing ever removed by hand. One domain a line, `#` for comments, subdomains covered. A domain on it never gets fetched, its mentions disappear from every feed and embed, and if it's on someone's roll it brings nobody in. Nothing gets deleted, so taking the line out undoes it. It's for legal notices and the truly awful, not taste: taste is what your own roll is for. It's public at `/denied.txt` on purpose, so you can see exactly what's been switched off.

## Endpoints

- `/` the check page. Type a domain, see the tag, the roll, and a status dot for every feed on it
- `/check?domain=` the same check, as JSON
- `/mentions/{domain}.xml` the mentions feed
- `/mentions/for?url=` one page's mentions, as JSON, for the embed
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

## Privacy

No accounts, no cookies. The embed and `/mentions/for` are never tracked: they run on other people's blogs, for their readers. If you turn on analytics (see below), only homepage visits and mention feed fetches get sent.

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
npm run db:migrate:remote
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

## Tests

```bash
npm test
npm run test:e2e
```

No mocks. The tests stand up a fake web: one real server, every blog its own `*.localhost` host, with real feeds, rolls and post pages. The real cron runs against it with real fetches and real SQLite. The e2e tests drive the check page and the embed in a real browser.

AGPL · brine
