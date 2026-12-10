// Texts when the queue can't keep up. No urls: carriers flag them as spam.
import { FEED_EVERY } from './queue.js'

const HOUR = 3600000
const DAY = 24 * HOUR

// a feed more than one full cycle late means we're reading at under half speed
export const outgrown = ({ plan, lagMs }) => {
  if (!(lagMs > FEED_EVERY)) return null
  const hours = Math.floor(lagMs / HOUR)
  return plan === 'paid'
    ? `blogroll: feeds ${hours}h behind. raise FETCH_BUDGET or run the cron more often`
    : `blogroll: feeds ${hours}h behind on the free plan. time for paid`
}

// the message to send now, or null. once a day at most
export const alertToSend = async (db, stats, now = Date.now()) => {
  const message = outgrown(stats)
  return message && await oncePerDay(db, 'last_alert', now) ? message : null
}

// true if nothing went out under this key in the last day, and marks it sent
const oncePerDay = async (db, key, now) => {
  const last = await db.prepare('SELECT value FROM state WHERE key = ?').bind(key).first()
  if (last && now - Number(last.value) < DAY) return false
  await db.prepare('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(key, String(now)).run()
  return true
}

const SMS_MAX = 160
const PREFIX = 'blogroll: cron failing: '

// a run that throws never reaches the lag alert. its own once a day; if the
// db is what's down and the day can't be marked, stay quiet rather than
// texting every 15 minutes. urls out: carriers flag them
export const crashAlertToSend = async (db, err, now = Date.now()) => {
  const why = String(err?.message || err).replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim()
  try {
    if (!await oncePerDay(db, 'last_crash_alert', now)) return null
  } catch { return null }
  return (PREFIX + why).slice(0, SMS_MAX)
}
