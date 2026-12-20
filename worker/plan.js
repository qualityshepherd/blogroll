// What one cron run may spend, by Workers plan. free allows 50 subrequests
// and 50 D1 queries a run; paid 10,000 and 1,000. we stay under both.
// checks: fresh checks a day across everyone, each up to a run's fetches.
// feedEvery: how often a roll's own blogs are read; friends of friends, half as often
// rollEvery: how often rolls are re-read, so a blog added to one counts
const HOUR = 3600000
export const PLANS = {
  free: { fetches: 45, queries: 45, checks: 420, feedEvery: 6 * HOUR, rollEvery: 24 * HOUR },
  paid: { fetches: 500, queries: 900, checks: 4200, feedEvery: HOUR, rollEvery: 6 * HOUR }
}

export const limitsFor = env => {
  const asked = String(env.PLAN || '').trim().toLowerCase()
  const plan = Object.hasOwn(PLANS, asked) ? asked : 'free'
  const override = Number(env.FETCH_BUDGET)
  const fetches = Number.isInteger(override) && override > 0 ? override : PLANS[plan].fetches
  const { queries, checks, feedEvery, rollEvery } = PLANS[plan]
  return { plan, fetches, queries, checks, feedEvery, rollEvery }
}
