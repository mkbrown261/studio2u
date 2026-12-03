import { Hono } from 'hono'
import type { AppEnv } from '../types'
import { hashPassword, verifyPassword } from '../lib/password'
import { findUserByEmail, createUser } from '../lib/db-users'
import { generateUniqueReferralCode, findUserByReferralCode } from '../lib/db-referrals'
import { logEvent } from '../lib/analytics'
import {
  createSession,
  destroySession,
  destroyAllSessionsForUser,
  getSessionUser,
  buildSessionCookieHeader,
  buildClearSessionCookieHeader,
  getCookieValue,
  SESSION_COOKIE
} from '../lib/session'
import { isRateLimited, recordAttempt, rateLimitKey, getClientIp, rateLimit, limitByIp } from '../lib/rate-limit'
import {
  createPasswordResetToken,
  peekPasswordResetToken,
  consumePasswordResetToken,
  sendPasswordResetEmail,
  emailDeliveryConfigured,
  passwordProblem
} from '../lib/password-reset'
import { findUserById } from '../lib/db-users'
import { sha256Hex } from '../lib/tokens'
import { logAuditEvent } from '../lib/audit-log'
import { ForgotPasswordPage, ResetPasswordPage, AccountSecurityPage } from '../pages/account-pages'
import { logConsentEvent, CURRENT_TERMS_VERSION, CURRENT_PRIVACY_VERSION } from '../lib/consent-log'
import { SignupPage } from '../pages/signup'
import { LoginPage } from '../pages/login'

export const authRoutes = new Hono<AppEnv>()

authRoutes.get('/signup', async (c) => {
  const ref = c.req.query('ref') || ''
  return c.render(<SignupPage refCode={ref} />, { title: 'Sign Up' })
})

authRoutes.post('/signup', async (c) => {
  const body = await c.req.parseBody()
  const name = ((body['name'] as string) || '').trim()
  const email = ((body['email'] as string) || '').trim().toLowerCase()
  const phone = ((body['phone'] as string) || '').trim()
  const password = (body['password'] as string) || ''
  const roleArtist = body['role_artist'] === '1'
  const roleEngineer = body['role_engineer'] === '1'
  const termsAccepted = body['terms_accepted'] === '1'
  const refCode = ((body['ref_code'] as string) || '').trim()

  if (!name || !email || !phone || !password) {
    return c.render(<SignupPage error="Please fill out all fields." />, { title: 'Sign Up' })
  }
  const pwProblem = passwordProblem(password)
  if (pwProblem) {
    return c.render(<SignupPage error={pwProblem} />, { title: 'Sign Up' })
  }
  if (!roleArtist && !roleEngineer) {
    return c.render(<SignupPage error="Please select at least one: Artist or Engineer." />, { title: 'Sign Up' })
  }
  // Server-side enforcement of the Terms of Service checkbox — the HTML `required`
  // attribute is a UX nicety, not a control; a direct POST could skip it. This single
  // checkbox covers both agreeing to the Terms (contractual) and acknowledging the
  // Privacy Policy (notice) — see the two separate consent_log rows written below.
  if (!termsAccepted) {
    return c.render(<SignupPage error="You must agree to the Terms of Service and acknowledge the Privacy Policy to create an account." />, { title: 'Sign Up' })
  }

  // Rate limit signup attempts per IP to slow down automated account-farming.
  const signupLimitKey = rateLimitKey('signup', c.req.raw)
  if (await isRateLimited(c.env.DB, signupLimitKey)) {
    return c.render(<SignupPage error="Too many attempts. Please try again in a few minutes." />, { title: 'Sign Up' })
  }
  await recordAttempt(c.env.DB, signupLimitKey)

  const existing = await findUserByEmail(c.env.DB, email)
  if (existing) {
    return c.render(<SignupPage error="An account with that email already exists. Try logging in instead." />, { title: 'Sign Up' })
  }

  // Referral capture: if a valid code was passed through (?ref=... on the signup page,
  // carried into the form as a hidden field), stamp who gets credit once this new user's
  // first booking completes — see maybeCreditReferralReward() in db-referrals.ts.
  const referrer = refCode ? await findUserByReferralCode(c.env.DB, refCode) : null

  const passwordHash = await hashPassword(password)
  const newReferralCode = await generateUniqueReferralCode(c.env.DB)
  const userId = await createUser(c.env.DB, {
    email,
    passwordHash,
    name,
    phone,
    isEngineer: roleEngineer,
    isArtist: roleArtist,
    referralCode: newReferralCode,
    referredByUserId: referrer?.id ?? null
  })
  await logEvent(c.env.DB, { eventType: 'signup', path: '/signup', metadata: { referred: !!referrer } })

  // Evidence-trail write: who accepted the Terms of Service (contractual) and
  // acknowledged the Privacy Policy (notice), which versions, at signup.
  // Best-effort — never blocks account creation.
  const ip = getClientIp(c.req.raw)
  const userAgent = c.req.header('User-Agent') || null
  await logConsentEvent(c.env.DB, {
    userId,
    documentType: 'terms',
    documentVersion: CURRENT_TERMS_VERSION,
    email,
    ipAddress: ip,
    userAgent
  })
  await logConsentEvent(c.env.DB, {
    userId,
    documentType: 'privacy',
    documentVersion: CURRENT_PRIVACY_VERSION,
    email,
    ipAddress: ip,
    userAgent
  })

  const token = await createSession(c.env.DB, userId)
  c.header('Set-Cookie', buildSessionCookieHeader(token))

  if (roleEngineer) {
    return c.redirect('/dashboard/profile')
  }
  return c.redirect('/dashboard')
})

authRoutes.get('/login', async (c) => {
  return c.render(<LoginPage />, { title: 'Log In' })
})

authRoutes.post('/login', async (c) => {
  const body = await c.req.parseBody()
  const email = ((body['email'] as string) || '').trim().toLowerCase()
  const password = (body['password'] as string) || ''

  if (!email || !password) {
    return c.render(<LoginPage error="Please enter your email and password." />, { title: 'Log In' })
  }

  // Rate limit by IP so a brute-force script can't hammer one or many accounts
  // unlimited times; checked before the DB lookup so it also caps user-enumeration
  // attempts against emails that don't exist.
  const loginLimitKey = rateLimitKey('login', c.req.raw)
  if (await isRateLimited(c.env.DB, loginLimitKey)) {
    return c.render(<LoginPage error="Too many attempts. Please try again in a few minutes." />, { title: 'Log In' })
  }

  // Per-account limit on top of the per-IP one, so a botnet spread across many IPs
  // still can't guess one account's password quickly.
  const accountLimit = await rateLimit(c.env.DB, `login-account:${await sha256Hex(email)}`, 20, 900)
  if (!accountLimit.ok || password.length > 1024) {
    return c.render(<LoginPage error="Too many attempts. Please try again in a few minutes." />, { title: 'Log In' })
  }

  const user = await findUserByEmail(c.env.DB, email)
  if (!user) {
    await recordAttempt(c.env.DB, loginLimitKey)
    return c.render(<LoginPage error="Incorrect email or password." />, { title: 'Log In' })
  }

  const valid = await verifyPassword(password, user.password_hash)
  if (!valid) {
    await recordAttempt(c.env.DB, loginLimitKey)
    return c.render(<LoginPage error="Incorrect email or password." />, { title: 'Log In' })
  }

  const token = await createSession(c.env.DB, user.id)
  c.header('Set-Cookie', buildSessionCookieHeader(token))
  return c.redirect('/dashboard')
})

authRoutes.post('/logout', async (c) => {
  const token = getCookieValue(c.req.raw, SESSION_COOKIE)
  if (token) {
    await destroySession(c.env.DB, token)
  }
  c.header('Set-Cookie', buildClearSessionCookieHeader())
  return c.redirect('/')
})

// ---------- Password reset + account security (#7) ----------

authRoutes.get('/forgot-password', (c) => {
  c.header('Cache-Control', 'no-store')
  return c.render(<ForgotPasswordPage emailEnabled={emailDeliveryConfigured(c.env)} />, { title: 'Reset Password' })
})

authRoutes.post('/forgot-password', async (c) => {
  const body = await c.req.parseBody()
  const email = String(body['email'] || '').trim().toLowerCase().slice(0, 254)
  const emailEnabled = emailDeliveryConfigured(c.env)
  if (!email) return c.render(<ForgotPasswordPage emailEnabled={emailEnabled} error="Please enter your email." />, { title: 'Reset Password' })
  if (emailEnabled) {
    const ipLimit = await limitByIp(c.env.DB, c.req.raw, 'forgot-password', 5, 3600)
    const emailLimit = await rateLimit(c.env.DB, `forgot-password-email:${await sha256Hex(email)}`, 3, 3600)
    if (ipLimit.ok && emailLimit.ok) {
      const user = await findUserByEmail(c.env.DB, email)
      if (user) {
        const token = await createPasswordResetToken(c.env.DB, user.id, 'self')
        await sendPasswordResetEmail(c.env, user.email, `${new URL(c.req.url).origin}/reset-password/${token}`)
      }
    }
  }
  // Same response whether or not the account exists (no account enumeration).
  return c.render(<ForgotPasswordPage emailEnabled={emailEnabled} sent={emailEnabled} />, { title: 'Reset Password' })
})

authRoutes.get('/reset-password/:token', async (c) => {
  c.header('Cache-Control', 'no-store')
  c.header('Referrer-Policy', 'no-referrer')
  const token = c.req.param('token')
  const userId = await peekPasswordResetToken(c.env.DB, token)
  return c.render(<ResetPasswordPage token={token} invalid={!userId} />, { title: 'Reset Password' })
})

authRoutes.post('/reset-password/:token', async (c) => {
  c.header('Cache-Control', 'no-store')
  const token = c.req.param('token')
  const limit = await limitByIp(c.env.DB, c.req.raw, 'reset-password', 10, 900)
  if (!limit.ok) return c.render(<ResetPasswordPage token={token} error="Too many attempts. Try again in a few minutes." />, { title: 'Reset Password' })
  const body = await c.req.parseBody()
  const password = String(body['password'] || '')
  const problem = passwordProblem(password) || (password !== String(body['password2'] || '') ? 'The two passwords do not match.' : null)
  if (problem) {
    if (!(await peekPasswordResetToken(c.env.DB, token))) return c.render(<ResetPasswordPage token={token} invalid />, { title: 'Reset Password' })
    return c.render(<ResetPasswordPage token={token} error={problem} />, { title: 'Reset Password' })
  }
  const userId = await consumePasswordResetToken(c.env.DB, token)
  if (!userId) return c.render(<ResetPasswordPage token={token} invalid />, { title: 'Reset Password' })
  await c.env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(password), userId).run()
  await destroyAllSessionsForUser(c.env.DB, userId)
  await logAuditEvent(c.env.DB, { actorType: 'user', actorId: userId, action: 'user.password_reset', targetType: 'user', targetId: userId })
  const session = await createSession(c.env.DB, userId)
  c.header('Set-Cookie', buildSessionCookieHeader(session))
  return c.redirect('/dashboard')
})

async function securityPage(c: any, user: { id: number; email: string }, msg: { error?: string; ok?: string } = {}) {
  c.header('Cache-Control', 'private, no-store')
  const row = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND expires_at > datetime('now')`).bind(user.id).first()
  return c.render(<AccountSecurityPage email={user.email} sessionCount={Number(row?.n || 0)} {...msg} />, { title: 'Password & Sessions' })
}

authRoutes.get('/account/security', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  return securityPage(c, user)
})

authRoutes.post('/account/password', async (c) => {
  const sessionUser = await getSessionUser(c.env.DB, c.req.raw)
  if (!sessionUser) return c.redirect('/login')
  const limit = await rateLimit(c.env.DB, `password-change:${sessionUser.id}`, 5, 900)
  if (!limit.ok) return securityPage(c, sessionUser, { error: 'Too many attempts. Try again in a few minutes.' })
  const body = await c.req.parseBody()
  const current = String(body['current'] || '')
  const password = String(body['password'] || '')
  const user = await findUserById(c.env.DB, sessionUser.id)
  if (!user || current.length > 1024 || !(await verifyPassword(current, user.password_hash))) {
    return securityPage(c, sessionUser, { error: 'Your current password is not right.' })
  }
  const problem = passwordProblem(password) || (password !== String(body['password2'] || '') ? 'The two new passwords do not match.' : null)
  if (problem) return securityPage(c, sessionUser, { error: problem })
  await c.env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(password), user.id).run()
  await destroyAllSessionsForUser(c.env.DB, user.id, getCookieValue(c.req.raw, SESSION_COOKIE))
  await logAuditEvent(c.env.DB, { actorType: 'user', actorId: user.id, action: 'user.password_change', targetType: 'user', targetId: user.id })
  return securityPage(c, sessionUser, { ok: 'Password changed. Every other device was signed out.' })
})

authRoutes.post('/account/sessions/revoke', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  await destroyAllSessionsForUser(c.env.DB, user.id, getCookieValue(c.req.raw, SESSION_COOKIE))
  await logAuditEvent(c.env.DB, { actorType: 'user', actorId: user.id, action: 'user.sessions_revoked', targetType: 'user', targetId: user.id })
  return securityPage(c, user, { ok: 'Signed out on every other device.' })
})
