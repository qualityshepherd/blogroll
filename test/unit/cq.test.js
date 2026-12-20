import { unit as test } from '../testpup.js'
import { cq } from '../../scripts/cq.js'
import { makeWeb } from '../helpers/web.js'

// calling any station: every site a page, feed, opml or blog's roll links to,
// and which of them publish a roll. read off the live web; nothing touches
// the database
test('cq: the sites a feed links to, and which have a roll', async t => {
  const web = await makeWeb({
    hub: { posts: [{ links: ['bob', 'carol', 'hub'] }, { links: ['bob'] }] },
    bob: { roll: ['carol'] },
    carol: {}
  })
  try {
    const heard = await cq([`${web.home('hub')}feed.xml`])
    t.deepEqual(heard, { sites: 2, rolls: [{ domain: web.domain('bob'), roll: `${web.home('bob')}blogroll.opml` }], errors: [] })
  } finally { await web.close() }
})

test('cq: an opml works too', async t => {
  const web = await makeWeb({
    alice: { roll: ['bob', 'carol'] },
    bob: { roll: ['alice'] },
    carol: { roll: ['bob'] }
  })
  try {
    const heard = await cq([`${web.home('alice')}blogroll.opml`])
    t.deepEqual(heard.rolls.map(found => found.domain).sort(), [web.domain('bob'), web.domain('carol')].sort())
  } finally { await web.close() }
})

// a bare domain is that blog's roll, wherever its tag points
test('cq: a domain means the blogs on its roll', async t => {
  const web = await makeWeb({
    alice: { roll: ['bob', 'carol'] },
    bob: { roll: ['dave'] },
    carol: {},
    dave: {}
  })
  try {
    const heard = await cq([web.domain('alice')])
    t.deepEqual(heard.rolls.map(found => found.domain), [web.domain('bob')])
  } finally { await web.close() }
})

// so the list pastes straight back in for the next ring
test('cq: many at once, each roll once, never the ones you gave it', async t => {
  const web = await makeWeb({
    alice: { roll: ['bob', 'carol'] },
    carol: { roll: ['bob', 'alice'] },
    bob: { roll: ['dave'] },
    dave: {}
  })
  try {
    const heard = await cq([web.domain('alice'), web.domain('carol')])
    t.deepEqual(heard.rolls.map(found => found.domain), [web.domain('bob')])
  } finally { await web.close() }
})

// a micro.blog setting, not a roll someone built. --all keeps them
test('cq: micro.blog recommendations are skipped unless asked for', async t => {
  const web = await makeWeb({
    alice: { roll: ['bob', 'carol'] },
    bob: { roll: ['alice'], rollLink: '/.well-known/recommendations.opml' },
    carol: { roll: ['alice'] }
  })
  try {
    t.deepEqual((await cq([web.domain('alice')])).rolls.map(found => found.domain), [web.domain('carol')])
    t.deepEqual((await cq([web.domain('alice')], { all: true })).rolls.map(found => found.domain).sort(), [web.domain('bob'), web.domain('carol')].sort())
  } finally { await web.close() }
})

test('cq: says each site as it checks it, for a progress line', async t => {
  const web = await makeWeb({ hub: { posts: [{ links: ['bob', 'carol'] }] }, bob: {}, carol: {} })
  try {
    const seen = []
    await cq([`${web.home('hub')}feed.xml`], { onSite: (site, total) => seen.push([site, total]) })
    t.deepEqual(seen.sort(), [[web.domain('bob'), 2], [web.domain('carol'), 2]])
  } finally { await web.close() }
})

test('cq: a source that won\'t load says so, and the rest still run', async t => {
  const web = await makeWeb({ hub: { status: { '/': 500 } }, alice: { roll: ['bob'] }, bob: { roll: ['alice'] } })
  try {
    const heard = await cq([web.home('hub'), web.domain('alice')])
    t.deepEqual(heard.errors, [{ source: web.home('hub'), error: 'http 500' }])
    t.deepEqual(heard.rolls.map(found => found.domain), [web.domain('bob')])
  } finally { await web.close() }
})
