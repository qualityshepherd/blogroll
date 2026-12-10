// One word for how a feed read went, shared by the cron and the check page
// so they can't disagree, plus the http code behind it. Excerpt feeds are
// fine: their posts get read from the post pages instead.
export const feedStatus = feed => {
  if (feed.error) return { status: 'error', error: feed.error, code: feed.code || null }
  if (feed.moved) return { status: 'moved', error: null, code: feed.moved }
  // the cron has posts; the check page only counts them
  if (!(feed.count ?? feed.posts.length)) return { status: 'empty', error: null, code: feed.code || 200 }
  return { status: 'ok', error: null, code: feed.code || 200 }
}
