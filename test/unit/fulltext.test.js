import { unit as test } from '../testpup.js'
import { isFullText } from '../../worker/fulltext.js'

// isFullText - discover's full-text rule

const long = '<p>' + 'word '.repeat(160) + '</p>'

test('isFullText: nothing to read is not full text', t => {
  t.falsy(isFullText([]))
  t.falsy(isFullText(null))
  t.falsy(isFullText([{ content: '' }]))
})

test('isFullText: whole posts pass', t => {
  t.ok(isFullText([{ content: long }, { content: long }, { content: '<p>short note</p>' }]))
})

test('isFullText: posts ending in read more are excerpts, however long', t => {
  const teaser = { content: long + '<a href="/p">Continue reading &rarr;</a>' }
  t.falsy(isFullText([teaser, teaser, { content: long }]))
  t.falsy(isFullText([{ content: long + ' [&hellip;]' }, { content: long + '...' }]))
})

test('isFullText: a typical post too short to be the whole thing fails', t => {
  t.falsy(isFullText(Array.from({ length: 5 }, () => ({ content: '<p>A two-line summary of the post.</p>' }))))
})

test('isFullText: long hand-written summaries with no paragraphs are excerpts', t => {
  const summary = { content: 'A summary of the post that runs on for a while. '.repeat(14) + '<a href="/x">a link</a>.' }
  t.falsy(isFullText([summary, summary, summary]))
})

test('isFullText: the image discover appends is not a paragraph', t => {
  const summary = { content: 'A summary of the post that runs on for a while. '.repeat(14) + '<img src="https://x.test/a.jpg" loading="lazy" style="max-width:100%;display:block;margin-top:0.5em;">' }
  t.falsy(isFullText([summary, summary]))
})

test('isFullText: entity-escaped paragraphs still count', t => {
  const escaped = { content: '&lt;p&gt;' + 'word '.repeat(160) + '&lt;/p&gt;' }
  t.ok(isFullText([escaped, escaped]))
})
