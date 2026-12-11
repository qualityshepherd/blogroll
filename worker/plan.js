// What one cron run may spend, by Workers plan. free allows 50 subrequests
// and 50 D1 queries a run; paid 10,000 and 1,000. we stay under both.
// checks: fresh checks a day across everyone, each up to a run's fetches
export const PLANS = {
  free: { fetches: 45, queries: 45, checks: 420 },
  paid: { fetches: 500, queries: 900, checks: 4200 }
}

export const limitsFor = env => {
  const asked = String(env.PLAN || '').trim().toLowerCase()
  const plan = Object.hasOwn(PLANS, asked) ? asked : 'free'
  const override = Number(env.FETCH_BUDGET)
  const fetches = Number.isInteger(override) && override > 0 ? override : PLANS[plan].fetches
  return { plan, fetches, queries: PLANS[plan].queries, checks: PLANS[plan].checks }
}
