import { unit as test } from '../testpup.js'
import { probeRoll, formatProbe } from '../../scripts/probe.js'
import { makeWeb } from '../helpers/web.js'

// read straight off the live web, not the database: who on alice's roll has
// the tag right now, and how many they list
test('probeRoll: each blog on the roll, tag or not, in roll order', async t => {
  const web = await makeWeb({
    alice: { roll: ['bob', 'carol', 'dave'] },
    bob: { roll: ['alice', 'carol'] },
    carol: {},
    dave: { status: { '/': 500 } }
  })
  try {
    const probed = await probeRoll(web.home('alice'))
    t.is(probed.error, null)
    t.deepEqual(probed.roll, [
      { domain: web.domain('bob'), tagged: true, entries: 2, error: null },
      { domain: web.domain('carol'), tagged: false, entries: 0, error: null },
      { domain: web.domain('dave'), tagged: false, entries: 0, error: 'homepage: http 500' }
    ])
  } finally { await web.close() }
})

test('probeRoll: a blog with no tag has nothing to probe', async t => {
  const web = await makeWeb({ alice: {} })
  try {
    const probed = await probeRoll(web.home('alice'))
    t.is(probed.error, 'no blogroll tag on that page')
    t.deepEqual(probed.roll, [])
  } finally { await web.close() }
})

test('formatProbe: tagged ones stand out, failures say why', t => {
  t.is(formatProbe({
    error: null,
    roll: [
      { domain: 'bob.example', tagged: true, entries: 2, error: null },
      { domain: 'carol.example', tagged: false, entries: 0, error: null },
      { domain: 'dave.example', tagged: false, entries: 0, error: 'homepage: http 500' }
    ]
  }), [
    'bob.example    ○ tag   2 entries',
    'carol.example',
    'dave.example   homepage: http 500',
    '',
    '1 of 3 have the tag'
  ].join('\n'))
})
