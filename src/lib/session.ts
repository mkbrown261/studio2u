// Real user session management (separate from the platform-admin cookie in auth.ts).
//
// Hardening (launch pass):
// - The cookie carries a random 256-bit token; the sessions table stores only its
//   SHA-256 (migration 0040 cleared every pre-existing raw-token row).
// - Expiry is computed and compared with SQLite's own datetime() on both sides. The
//   old code stored a JS ISO string ("...T...Z") and compared it to CURRENT_TIMESTAMP
//   ("YYYY-MM-DD HH:MM:SS"), which let sessions live up to a day past expiry.
// - destroyAllSessionsForUser() backs "log out everywhere", password change and
//   password reset.

import { randomHex, sha256Hex } from './tokens'

const SESSION_COOKIE = 'studio2u_session'
const SESSION_DAYS = 30

export interface SessionUser {
  id: number
  email: string
  name: string
  phone: string | null
  is_engineer: number
  is_artist: number
  is_platform_admin: number
}

export async function createSession(db: D1Database, userId: number): Promise<string> {
  const token = randomHex(32)
  await db
    .prepare(`INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', ?))`)
    .bind(await sha256Hex(token), userId, `+${SESSION_DAYS} days`)
    .run()
  return token
}

export async function destroySession(db: D1Database, token: string): Promise<void> {
  await db.prepare('DELETE FROM sessions WHERE token = ?').bind(await sha256Hex(token)).run()
}

/** Ends every session for a user, optionally keeping the one making the request. */
export async function destroyAllSessionsForUser(db: D1Database, userId: number, keepToken?: string | null): Promise<void> {
  if (keepToken) {
    await db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').bind(userId, await sha256Hex(keepToken)).run()
  } else {
    await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId).run()
  }
}

export function getCookieValue(request: Request, name: string): string | null {
  const header = request.headers.get('Cookie') || ''
  const match = header
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${name}=`))
  if (!match) return null
  try {
    return decodeURIComponent(match.substring(name.length + 1))
  } catch {
    return null
  }
}

export function buildSessionCookieHeader(token: string): string {
  const maxAge = SESSION_DAYS * 24 * 60 * 60
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`
}

export function buildClearSessionCookieHeader(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`
}

export async function getSessionUser(db: D1Database, request: Request): Promise<SessionUser | null> {
  const token = getCookieValue(request, SESSION_COOKIE)
  if (!token || token.length > 200) return null

  const row = await db
    .prepare(
      `SELECT u.id, u.email, u.name, u.phone, u.is_engineer, u.is_artist, u.is_platform_admin
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token = ? AND s.expires_at > datetime('now')`
    )
    .bind(await sha256Hex(token))
    .first()

  return (row as unknown as SessionUser) || null
}

export { SESSION_COOKIE }
