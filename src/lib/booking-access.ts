// Private customer links for bookings and package purchases.
//
// Why: customer-facing pages (/status, project file downloads, messages, reviews,
// disputes, the post-checkout confirmation page) used to be gated only by knowing the
// customer's email address. Email addresses are not secret, so anyone who knew (or
// guessed) one could read that customer's bookings, download their files and post
// messages as them. Signup emails are also not verified yet (no Resend), so "logged in
// with the same email" is not proof of ownership either.
//
// Now every booking / package purchase has a stateless, unguessable access token:
//   token = base64url(HMAC-SHA256(key, "studio2u:<kind>-link:v1:<id>"))[0..32]
// It is shown on the confirmation page (and can be re-issued by an admin) and carried
// as ?t=... on every customer link. Access is granted when EITHER the token verifies
// OR the signed-in user is the account that actually made the booking
// (customer_user_id), never by email match.
//
// Key: BOOKING_LINK_SECRET if set (recommended; rotate it to invalidate every link),
// otherwise falls back to an existing deployment secret with domain separation so the
// derived key never equals the secret itself.

import type { Bindings } from '../types'

export type AccessKind = 'booking' | 'package'

const enc = new TextEncoder()

function keyMaterial(env: Partial<Bindings>): string | null {
  return env.BOOKING_LINK_SECRET || env.LLM_KEY_ENCRYPTION_SECRET || env.STRIPE_WEBHOOK_SECRET || null
}

function b64url(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function accessLinksConfigured(env: Partial<Bindings>): boolean {
  return Boolean(keyMaterial(env))
}

export async function accessToken(env: Partial<Bindings>, kind: AccessKind, id: number): Promise<string | null> {
  const secret = keyMaterial(env)
  if (!secret || !Number.isInteger(id) || id <= 0) return null
  const key = await crypto.subtle.importKey('raw', enc.encode('studio2u:access-links:v1:' + secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`studio2u:${kind}-link:v1:${id}`)))
  return b64url(sig.slice(0, 24))
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}

export async function verifyAccessToken(env: Partial<Bindings>, kind: AccessKind, id: number, given: string | null | undefined): Promise<boolean> {
  if (!given || typeof given !== 'string' || given.length > 64) return false
  const want = await accessToken(env, kind, id)
  return want !== null && constantTimeEqual(want, given)
}

/** True when the request may act as the customer on this booking. */
export async function canAccessBooking(
  env: Partial<Bindings>,
  booking: { id: number; customer_user_id: number | null },
  token: string | null | undefined,
  sessionUser: { id: number } | null
): Promise<boolean> {
  if (sessionUser && booking.customer_user_id != null && booking.customer_user_id === sessionUser.id) return true
  return verifyAccessToken(env, 'booking', booking.id, token)
}

/** Relative customer link for a booking page, with its token. */
export async function bookingLink(env: Partial<Bindings>, bookingId: number, path = `/status/b/${bookingId}`): Promise<string> {
  const t = await accessToken(env, 'booking', bookingId)
  if (!t) return path
  return `${path}${path.includes('?') ? '&' : '?'}t=${encodeURIComponent(t)}`
}

/** Only allow same-site relative redirect targets (blocks //evil.com and /\evil.com). */
export function safeNextPath(next: unknown, fallback = '/dashboard'): string {
  if (typeof next !== 'string' || next.length > 500) return fallback
  if (!next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return fallback
  if (/[\u0000-\u001f]/.test(next)) return fallback
  return next
}
