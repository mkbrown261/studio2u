// Scheduled housekeeping, run by the Label World engine cron (every 5 minutes).
//
// Correctness never depends on this running: stale unpaid holds already stop blocking
// the calendar on read (liveBookingSql in db.ts), and every expiry check compares
// against datetime('now'). This pass just makes the records honest (abandoned
// checkouts show as cancelled) and keeps the bookkeeping tables small.
// Each step is independent; one failing step never stops the others.

import { HOLD_MINUTES } from './db'

export async function runMaintenance(db: D1Database): Promise<Record<string, number>> {
  const out: Record<string, number> = {}
  const step = async (name: string, stmt: D1PreparedStatement) => {
    try {
      const r = await stmt.run()
      out[name] = r.meta?.changes ?? 0
    } catch (err) {
      out[name] = -1
      console.error(JSON.stringify({ level: 'error', event: 'maintenance.step_failed', step: name, error: String(err).slice(0, 300) }))
    }
  }
  const nowSec = Math.floor(Date.now() / 1000)

  // #4: abandoned checkouts. A later payment for one of these is still honoured if the
  // slot is free, or refunded automatically (see stripe-webhook.ts).
  await step(
    'bookings_checkout_expired',
    db
      .prepare(
        `UPDATE bookings SET status = 'cancelled', cancel_reason = 'checkout_expired', updated_at = CURRENT_TIMESTAMP
         WHERE status = 'pending_payment' AND created_at <= datetime('now', ?)`
      )
      .bind(`-${HOLD_MINUTES} minutes`)
  )
  await step(
    'packages_checkout_expired',
    db.prepare(
      `UPDATE package_purchases SET status = 'cancelled', cancel_reason = 'checkout_expired', updated_at = CURRENT_TIMESTAMP
       WHERE status = 'pending_payment' AND created_at <= datetime('now', '-120 minutes')`
    )
  )
  await step('sessions_pruned', db.prepare(`DELETE FROM sessions WHERE expires_at <= datetime('now')`))
  await step('admin_sessions_pruned', db.prepare(`DELETE FROM admin_sessions WHERE expires_at <= datetime('now')`))
  await step('password_resets_pruned', db.prepare(`DELETE FROM password_resets WHERE expires_at <= datetime('now', '-1 day')`))
  await step('rate_limit_buckets_pruned', db.prepare('DELETE FROM rate_limit_buckets WHERE window_start < ?').bind(nowSec - 86400))
  await step('rate_limit_attempts_pruned', db.prepare(`DELETE FROM rate_limit_attempts WHERE created_at <= datetime('now', '-1 day')`))
  await step('stripe_events_pruned', db.prepare(`DELETE FROM stripe_events WHERE processed_at <= datetime('now', '-90 days')`))
  return out
}
