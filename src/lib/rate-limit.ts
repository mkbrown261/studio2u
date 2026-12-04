// Simple D1-backed rate limiter for auth endpoints (login / signup / admin-login).
// Cloudflare Workers has no built-in in-process rate limiter and this project has no
// KV binding, so we log one row per attempt to rate_limit_attempts (migration 0008)
// and count rows within a sliding window. Good enough to stop naive password-guessing
// scripts without adding new Cloudflare infrastructure; a dashboard-level Cloudflare
// Rate Limiting Rule can be layered on top later for network-level protection.

const WINDOW_MS = 15 * 60 * 1000 // 15 minutes
const MAX_ATTEMPTS = 10

export function getClientIp(request: Request): string {
  // CF-Connecting-IP is set by Cloudflare's edge and cannot be spoofed by the client.
  // X-Forwarded-For is only a local-dev fallback (first hop).
  return request.headers.get('CF-Connecting-IP') || (request.headers.get('X-Forwarded-For') || '').split(',')[0].trim() || 'unknown'
}

const WINDOW_MINUTES = WINDOW_MS / 60000

// Returns true if the request should be BLOCKED (too many attempts already).
// Does not itself record an attempt — call recordAttempt() separately once you know
// whether to count this specific request (e.g. only count failed logins, not every
// page view of the login form).
//
// Cutoff is computed with SQLite's own datetime('now', ...) rather than a
// JS-generated ISO string — created_at is stored via D1's CURRENT_TIMESTAMP, which
// uses SQLite's "YYYY-MM-DD HH:MM:SS" format (space separator, no 'T'/'Z'/millis).
// Comparing that against a JS toISOString() string breaks lexicographic ordering
// (the 'T' character sorts above a space), so mixing the two formats is a bug —
// always compare using SQLite-generated timestamps on both sides.
export async function isRateLimited(db: D1Database, key: string): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) as count FROM rate_limit_attempts
       WHERE key = ? AND created_at > datetime('now', ?)`
    )
    .bind(key, `-${WINDOW_MINUTES} minutes`)
    .first<{ count: number }>()
  return (row?.count || 0) >= MAX_ATTEMPTS
}

export async function recordAttempt(db: D1Database, key: string): Promise<void> {
  await db.prepare('INSERT INTO rate_limit_attempts (key) VALUES (?)').bind(key).run()
  // Lazily prune old rows for this key so the table doesn't grow unbounded — cheap
  // since it's scoped to a single key, not a full-table scan.
  await db
    .prepare(`DELETE FROM rate_limit_attempts WHERE key = ? AND created_at <= datetime('now', ?)`)
    .bind(key, `-${WINDOW_MINUTES} minutes`)
    .run()
}

export function rateLimitKey(route: string, request: Request): string {
  return `${route}:${getClientIp(request)}`
}

// ---------- General request rate limiting (launch hardening, #8) ----------
// Fixed-window counter in rate_limit_buckets (migration 0040): one atomic UPSERT per
// check, so concurrent requests can never both slip under the limit. Fails OPEN on a
// database error (logged) so a limiter hiccup can never take bookings offline; the
// Cloudflare WAF rate-limiting rule (custom domain) is the network-level backstop.

export interface RateLimitResult {
  ok: boolean
  count: number
  limit: number
  retryAfterSeconds: number
}

export async function rateLimit(db: D1Database, key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
  const nowSec = Math.floor(Date.now() / 1000)
  const windowStart = nowSec - (nowSec % windowSeconds)
  const retryAfterSeconds = windowStart + windowSeconds - nowSec
  try {
    const row = await db
      .prepare(
        `INSERT INTO rate_limit_buckets (key, window_start, count) VALUES (?, ?, 1)
         ON CONFLICT(key, window_start) DO UPDATE SET count = count + 1
         RETURNING count`
      )
      .bind(key.slice(0, 200), windowStart)
      .first<{ count: number }>()
    const count = row?.count ?? 1
    // Cheap probabilistic cleanup; the cron maintenance pass also prunes.
    if (Math.random() < 0.01) {
      await db.prepare('DELETE FROM rate_limit_buckets WHERE window_start < ?').bind(nowSec - 86400).run()
    }
    return { ok: count <= limit, count, limit, retryAfterSeconds }
  } catch (err) {
    console.warn(JSON.stringify({ level: 'warn', event: 'rate_limit.unavailable', key: key.split(':')[0], error: String(err).slice(0, 200) }))
    return { ok: true, count: 0, limit, retryAfterSeconds: 0 }
  }
}

/** Per-IP limit for a named route. */
export function limitByIp(db: D1Database, request: Request, name: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
  return rateLimit(db, `${name}:${getClientIp(request)}`, limit, windowSeconds)
}
