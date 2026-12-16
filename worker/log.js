// The cron's one log line: what a run did, and each error as domain: reason,
// so the dashboard shows which blogs broke and why. Capped so one bad run
// can't flood the logs; errors still counts them all.
export const LOG_ERRORS = 20

export const runLog = (plan, { errors = [], ...stats }) => {
  const queue = { plan, ...stats, errors: errors.length }
  if (errors.length) queue.failed = errors.slice(0, LOG_ERRORS).map(failure => `${failure.domain}: ${failure.error}`)
  return JSON.stringify({ queue })
}
