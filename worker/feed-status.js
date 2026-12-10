// One word for how a feed read went, shared by the cron and the check page
// so they can't disagree. truncated: excerpts hide their links.
import { isFullText } from './fulltext.js'

export const feedStatus = feed => {
  if (feed.error) return { status: 'error', error: feed.error }
  if (!feed.posts.length) return { status: 'empty', error: null }
  return { status: isFullText(feed.posts) ? 'ok' : 'truncated', error: null }
}
