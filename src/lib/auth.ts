// Admin session management — DB-backed, revocable random tokens.
//
// History: replaced the old stateless SHA-256("studio2u-admin::" + ADMIN_PASSWORD)
// cookie (forever-valid, unrevocable). Launch hardening: admin_sessions now stores only
// SHA-256(token), never the raw cookie value, and expiry uses SQLite datetime() on both
// sides (the old JS-ISO vs CURRENT_TIMESTAMP comparison let sessions outlive expiry).

import { randomHex, sha256Hex } from './tokens'

const COOKIE_NAME = 'studio2u_admin_session'
const SESSION_HOURS = 12

export async function createAdminSession(db: D1Database): Promise<string> {
  const token = randomHex(32)
  await db
    .prepare(`INSERT INTO admin_sessions (token, expires_at) VALUES (?, datetime('now', ?))`)
    .bind(await sha256Hex(token), `+${SESSION_HOURS} hours`)
    .run()
  return token
}

export async function destroyAdminSession(db: D1Database, token: string): Promise<void> {
  await db.prepare('DELETE FROM admin_sessions WHERE token = ?').bind(await sha256Hex(token)).run()
}

export function getCookie(request: Request, name: string): string | null {
  const header = request.headers.get('Cookie') || ''
  const match = header.split(';').map((c) => c.trim()).find((c) => c.startsWith(`${name}=`))
  if (!match) return null
  try {
    return decodeURIComponent(match.substring(name.length + 1))
  } catch {
    return null
  }
}

export function buildSessionCookie(token: string): string {
  return `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_HOURS * 3600}`
}

export function buildClearCookie(): string {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`
}

export async function isAdminAuthenticated(db: D1Database, request: Request): Promise<boolean> {
  const token = getCookie(request, COOKIE_NAME)
  if (!token || token.length > 200) return false
  const row = await db
    .prepare(`SELECT token FROM admin_sessions WHERE token = ? AND expires_at > datetime('now')`)
    .bind(await sha256Hex(token))
    .first()
  return !!row
}

export { COOKIE_NAME }
