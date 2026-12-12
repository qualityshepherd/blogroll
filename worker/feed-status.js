// One word for how a feed read went, plus the http code and newest post
// behind it. Shared by the cron and the check page so they can't disagree.
export const DORMANT_DAYS = 365
const DAY = 86400000

export const feedStatus = (feed, now = Date.now()) => {
  const lastPost = feed.lastPost || null
  if (feed.error) return { status: 'error', error: feed.error, code: feed.code || null, lastPost }
  if (feed.moved) return { status: 'moved', error: null, code: feed.moved, lastPost }
  // the cron has posts; the check page only counts them
  if (!(feed.count ?? feed.posts.length)) return { status: 'empty', error: null, code: feed.code || 200, lastPost }
  // nothing in a year: not broken, just quiet. no dates at all isn't quiet
  const quiet = lastPost && now - Date.parse(lastPost) > DORMANT_DAYS * DAY
  return { status: quiet ? 'dormant' : 'ok', error: null, code: feed.code || 200, lastPost }
}
