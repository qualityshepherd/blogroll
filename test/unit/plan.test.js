import { unit as test } from '../testpup.js'
import { limitsFor, PLANS } from '../../worker/plan.js'

const HOUR = 3600000

test('limitsFor: free unless told otherwise, under the 50 a run free allows', t => {
  t.deepEqual(limitsFor({}), { plan: 'free', fetches: 45, queries: 45, checks: 420, feedEvery: 6 * HOUR, rollEvery: 24 * HOUR })
  t.ok(PLANS.free.fetches < 50 && PLANS.free.queries < 50)
})

test('limitsFor: paid, under its 10,000 fetches and 1,000 queries', t => {
  t.deepEqual(limitsFor({ PLAN: 'paid' }), { plan: 'paid', fetches: 500, queries: 900, checks: 4200, feedEvery: HOUR, rollEvery: 6 * HOUR })
  t.ok(PLANS.paid.fetches < 10000 && PLANS.paid.queries < 1000)
})

test('limitsFor: FETCH_BUDGET overrides, garbage does not', t => {
  t.is(limitsFor({ PLAN: 'paid', FETCH_BUDGET: '2000' }).fetches, 2000)
  t.is(limitsFor({ FETCH_BUDGET: 'lots' }).fetches, 45)
  t.is(limitsFor({ FETCH_BUDGET: '-3' }).fetches, 45)
})

test('limitsFor: a plan we do not know is treated as free', t => {
  t.is(limitsFor({ PLAN: 'enterprise' }).plan, 'free')
  t.is(limitsFor({ PLAN: ' Paid ' }).plan, 'paid')
})
