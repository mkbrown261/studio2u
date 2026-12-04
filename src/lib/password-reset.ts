// Password reset links (#7). Single-use, 60-minute, only SHA-256(token) stored.
//
// Delivery: emailed through Resend when RESEND_API_KEY + ALERT_EMAIL_FROM are set.
// Until then, support can create a link for a verified customer from /admin (audited)
// and send it to them by hand.

import { randomHex, sha256Hex } from './tokens'
import { sendEmail } from './email'
export { emailDeliveryConfigured } from './email'

const RESET_MINUTES = 60

export async function createPasswordResetToken(db: D1Database, userId: number, createdBy: 'self' | 'admin'): Promise<string> {
  const token = randomHex(32)
  await db.batch([
    // Only the newest link works.
    db.prepare(`UPDATE password_resets SET used_at = CURRENT_TIMESTAMP WHERE user_id = ? AND used_at IS NULL`).bind(userId),
    db
      .prepare(`INSERT INTO password_resets (token_hash, user_id, created_by, expires_at) VALUES (?, ?, ?, datetime('now', ?))`)
      .bind(await sha256Hex(token), userId, createdBy, `+${RESET_MINUTES} minutes`)
  ])
  return token
}

/** Read-only check used to render the reset form. */
export async function peekPasswordResetToken(db: D1Database, token: string): Promise<number | null> {
  if (!/^[a-f0-9]{64}$/.test(token)) return null
  const row = await db
    .prepare(`SELECT user_id FROM password_resets WHERE token_hash = ? AND used_at IS NULL AND expires_at > datetime('now')`)
    .bind(await sha256Hex(token))
    .first<{ user_id: number }>()
  return row?.user_id ?? null
}

/** Atomically marks the link used and returns its user, or null if invalid/used/expired. */
export async function consumePasswordResetToken(db: D1Database, token: string): Promise<number | null> {
  if (!/^[a-f0-9]{64}$/.test(token)) return null
  const row = await db
    .prepare(
      `UPDATE password_resets SET used_at = CURRENT_TIMESTAMP
       WHERE token_hash = ? AND used_at IS NULL AND expires_at > datetime('now')
       RETURNING user_id`
    )
    .bind(await sha256Hex(token))
    .first<{ user_id: number }>()
  return row?.user_id ?? null
}

export async function sendPasswordResetEmail(
  env: { RESEND_API_KEY?: string; ALERT_EMAIL_FROM?: string },
  to: string,
  link: string,
  fetcher: typeof fetch = fetch
): Promise<boolean> {
  return sendEmail(
    env,
    to,
    'Reset your Studio2U password',
    `Someone asked to reset the password for this Studio2U account.\n\nReset it here (link works once, for ${RESET_MINUTES} minutes):\n${link}\n\nIf this wasn't you, ignore this email. Your password stays the same.`,
    fetcher
  )
}

export const PASSWORD_MIN = 8
export const PASSWORD_MAX = 1024

export function passwordProblem(password: string): string | null {
  if (password.length < PASSWORD_MIN) return `Password must be at least ${PASSWORD_MIN} characters.`
  if (password.length > PASSWORD_MAX) return `Password must be at most ${PASSWORD_MAX} characters.`
  return null
}
