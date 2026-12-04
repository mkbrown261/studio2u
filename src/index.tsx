import {mcpRoutes} from './label-world/mcp/auth'
import {isScenePage,sceneContentSecurityPolicy} from './label-world/scene-security'
import { labelWorldRoutes } from './routes/label-world'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { csrf } from 'hono/csrf'
import { secureHeaders } from 'hono/secure-headers'
import { renderer } from './renderer'
import type { AppEnv } from './types'
import {
  getServices,
  getServiceById,
  findCustomerByEmail,
  upsertCustomer,
  markCustomerFirstBookingUsed,
  createBooking,
  getBookingById,
  getBookingsByEmail,
  getAllBookings,
  attachCheckoutSession,
  transitionBookingStatus,
  cancelPendingBooking,
  getBookingByIdempotencyKey,
  getBookingsByUserId,
  hasCustomerBookedEngineerBefore
} from './lib/db'
import { calculatePrice } from './lib/pricing'
import {
  getEngineerProfileById,
  getEngineerProfileByUserId,
  getEngineerDisplayForBooking,
  getAllEngineersForAdmin,
  setEngineerSuspended,
  getPublishedEngineersForSitemap
} from './lib/db-engineers'
import { getCommissionPercent, setCommissionPercent } from './lib/db-settings'
import { getAllDisputesForAdmin, resolveDispute, getDisputeById } from './lib/db-disputes'
import { getReviewRequestQueueForAdmin } from './lib/db-review-requests'
import { getWaitlistForAdmin, markWaitlistContacted } from './lib/db-waitlist'
import { getAccountCreditBalance, computeApplicableCreditCents } from './lib/db-referrals'
import { getSharedFilesForBookings, getSharedFileForBooking } from './lib/db-projects'
import {
  getPackageOfferById,
  createPackagePurchase,
  attachPackageCheckoutSession,
  getPackagePurchaseById,
  cancelPendingPackagePurchase,
  getActivePackagePurchasesForUser,
  type PackagePurchase
} from './lib/db-packages'
import { onBookingCompleted } from './lib/booking-lifecycle'
import {
  getMessagesForBooking,
  sendMessage,
  markMessagesReadByCustomer,
  getUnreadCountsForBookings
} from './lib/db-messages'
import { MessagesThreadPage } from './pages/messages-thread'
import { logEvent, getAnalyticsSummary } from './lib/analytics'
import { getPlatformStats } from './lib/db-stats'
import { getPlatformFeePercentForEngineer, getSubscriptionPriceIds, setSubscriptionPriceId, splitCommission } from './lib/subscriptions'
import { getAvailableHoursForDate, isRangeAvailable } from './lib/db-availability'
import { getStripeClient, createBookingCheckoutSession, createPackageCheckoutSession, createSubscriptionProductAndPrices, refundBookingPayment, toCents } from './lib/stripe'
import { HomePage } from './pages/home'
import { BookPage } from './pages/book'
import { ConfirmationPage } from './pages/confirmation'
import { PackagePurchasePage } from './pages/package-purchase'
import { PackageConfirmationPage } from './pages/package-confirmation'
import { StatusPage } from './pages/status'
import { AdminLoginPage } from './pages/admin-login'
import { AdminDashboardPage } from './pages/admin-dashboard'
import { buildSessionCookie, buildClearCookie, createAdminSession, destroyAdminSession, isAdminAuthenticated, getCookie, COOKIE_NAME as ADMIN_COOKIE_NAME } from './lib/auth'
import { constantTimeEqual } from './lib/password'
import { isRateLimited, recordAttempt, rateLimitKey, getClientIp, limitByIp, rateLimit } from './lib/rate-limit'
import { accessToken, verifyAccessToken, canAccessBooking, bookingLink } from './lib/booking-access'
import { logJson, errorFields } from './lib/ops'
import { APP_VERSION, BUILD_SHA, BUILD_TIME } from './lib/version'
import { randomHex, sha256Hex } from './lib/tokens'
import { sendEmail, emailDeliveryConfigured } from './lib/email'
import { createPasswordResetToken } from './lib/password-reset'
import { findUserByEmail } from './lib/db-users'
import type { Booking } from './types'
import { logAuditEvent } from './lib/audit-log'
import { logConsentEvent, CURRENT_RECORDING_CONSENT_VERSION } from './lib/consent-log'
import { getSessionUser, type SessionUser } from './lib/session'
import { TermsPage } from './pages/terms'
import { ConsentPage } from './pages/consent'
import { PrivacyPage } from './pages/privacy'
import { SecurityPolicyPage } from './pages/security-policy'
import { RefundPolicyPage } from './pages/refund-policy'
import { PricingPage } from './pages/pricing'
import { LabelWorldLanding } from './pages/label-world-landing'
import { authRoutes } from './routes/auth'
import { dashboardRoutes } from './routes/dashboard'
import { engineersRoutes } from './routes/engineers'
import { reviewsRoutes } from './routes/reviews'
import { disputesRoutes } from './routes/disputes'
import { stripeWebhookRoutes } from './routes/stripe-webhook'

const app = new Hono<AppEnv>()

// ---------- Observability (launch hardening #10) ----------
// One structured JSON line per request: method, PATH ONLY (query strings can carry
// private booking-link tokens and emails, so they are never logged), status, latency
// and the Cloudflare ray id for correlating with the Cloudflare dashboard.
app.use(async (c, next) => {
  const started = Date.now()
  await next()
  const ms = Date.now() - started
  const status = c.res.status
  logJson(status >= 500 ? 'error' : ms > 1500 ? 'warn' : 'info', 'request', {
    method: c.req.method,
    path: c.req.path.slice(0, 200),
    status,
    ms,
    ray: c.req.header('cf-ray') || null,
    version: APP_VERSION
  })
})

app.onError((err, c) => {
  if (err instanceof HTTPException) return err.getResponse()
  const ray = c.req.header('cf-ray') || null
  logJson('error', 'request.unhandled', { method: c.req.method, path: c.req.path.slice(0, 200), ray, ...errorFields(err) })
  if (c.req.path.startsWith('/api/')) return c.json({ error: 'Something went wrong. Please try again.', ray }, 500)
  return c.html(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Something went wrong · Studio2U</title></head><body style="background:#0f0d0b;color:#f5ead8;font:16px system-ui;display:grid;place-items:center;min-height:100vh;margin:0"><main style="max-width:420px;padding:24px;text-align:center"><h1>Something went wrong</h1><p>Please try again in a moment. If it keeps happening, email booking@studio2u.com${ray ? ` and mention reference ${String(ray).replace(/[^A-Za-z0-9-]/g, '')}` : ''}.</p><p><a href="/" style="color:#e8bd6b">Back to Studio2U</a></p></main></body></html>`,
    500
  )
})

// Health check for uptime monitors / deploy smoke tests. Touches D1 so a broken
// database binding shows up as 503 instead of a "healthy" static 200.
app.get('/healthz', async (c) => {
  c.header('Cache-Control', 'no-store')
  const started = Date.now()
  let db = 'ok'
  try {
    await c.env.DB.prepare('SELECT 1 AS ok').first()
  } catch {
    db = 'error'
  }
  return c.json({ status: db === 'ok' ? 'ok' : 'degraded', db, dbMs: Date.now() - started, version: APP_VERSION, sha: BUILD_SHA }, db === 'ok' ? 200 : 503)
})

// Deployed build identity (semantic version from package.json + git SHA).
app.get('/version', (c) => {
  c.header('Cache-Control', 'no-store')
  return c.json({ name: 'studio2u', version: APP_VERSION, sha: BUILD_SHA, builtAt: BUILD_TIME })
})

// Stripe webhook must be mounted BEFORE `app.use(renderer)` — the renderer middleware
// calls getSessionUser() on every request, which is harmless here but unnecessary
// overhead on a high-frequency webhook endpoint, and more importantly this route
// needs the raw, untouched request body for signature verification.
app.route('/', stripeWebhookRoutes)

// Security hardening pass (pre-Stripe-go-live):
// - CSRF: rejects cross-site form POSTs whose Origin/Sec-Fetch-Site doesn't match
//   this app — mounted globally so every state-changing route is covered, not just
//   ones we remember to protect individually. Stripe webhook is exempt (mounted
//   above, before this) since it's a legitimate cross-origin POST from Stripe
//   verified by signature instead.
// - secureHeaders: sets CSP, X-Frame-Options, HSTS, etc. CSP is scoped to the actual
//   third-party origins this app loads (Tailwind CDN, jsDelivr, Google Fonts, unpkg
//   for Leaflet, SoundCloud/YouTube portfolio embeds) rather than left wide open.
// Wrap the existing security middleware so its post-response headers cannot
// overwrite the scene-only policy needed for embedded glTF image blobs.
app.use(async(c,next)=>{
  await next()
  if(isScenePage(c.req.path))c.res.headers.set('Content-Security-Policy',sceneContentSecurityPolicy)
})
// MCP bearer/PKCE routes enforce their own authorization and consent CSRF.
app.route('/',mcpRoutes)
app.use(csrf())
app.use(
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", 'https://cdn.tailwindcss.com', 'https://cdn.jsdelivr.net', 'https://unpkg.com'],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com', 'https://cdn.jsdelivr.net', 'https://unpkg.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com', 'https://cdn.jsdelivr.net'],
      imgSrc: ["'self'", 'data:', 'https:'],
      connectSrc: ["'self'", 'https://api.stripe.com'],
      frameSrc: ["'self'", 'https://w.soundcloud.com', 'https://www.youtube.com', 'https://youtube.com', 'https://www.youtube-nocookie.com', 'https://checkout.stripe.com', 'https://js.stripe.com'],
      objectSrc: ["'none'"]
    },
    // hono's secureHeaders() defaults Referrer-Policy to "no-referrer" when this
    // isn't set explicitly. YouTube's embedded player uses the referrer to
    // validate which site is embedding it — with no referrer at all, YouTube
    // rejects the embed with a "video player config error" even though the
    // iframe src/CSP are otherwise correct. strict-origin-when-cross-origin
    // still sends only the origin (not full path/query) to cross-origin
    // destinations, which is enough for YouTube while staying privacy-conscious.
    referrerPolicy: 'strict-origin-when-cross-origin'
  })
)

app.route('/', labelWorldRoutes)
app.use(renderer)

app.route('/', authRoutes)
app.route('/', dashboardRoutes)
app.route('/', engineersRoutes)
app.route('/', reviewsRoutes)
app.route('/', disputesRoutes)

// ---------- Public marketing pages ----------

app.get('/', async (c) => {
  const services = await getServices(c.env.DB)
  const stats = await getPlatformStats(c.env.DB)
  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'LocalBusiness',
    name: 'Studio2U',
    description: 'Mobile recording studio service — professional recording engineers who come to you.',
    url: new URL(c.req.url).origin,
    ...(stats.total_reviews > 0
      ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: stats.average_rating, reviewCount: stats.total_reviews } }
      : {})
  })
  return c.render(<HomePage services={services} stats={stats} />, {
    title: 'Home',
    description: 'Studio2U brings professional recording engineers directly to you. Book a mobile recording session tonight — no studio required.',
    jsonLd
  })
})

// Label World marketing page (the app itself lives under /label-world).
app.get('/label', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  return c.render(<LabelWorldLanding signedIn={Boolean(user)} />, {
    title: 'Label World: Run Your Own Label',
    description: 'Run your own record label with AI employees. Release on UnitedMasters, register with ASCAP and SoundExchange, and recover the royalties you are owed.'
  })
})

// ---------- SEO: sitemap + robots ----------
app.get('/sitemap.xml', async (c) => {
  const origin = new URL(c.req.url).origin
  const engineers = await getPublishedEngineersForSitemap(c.env.DB)
  const staticPaths = ['/', '/label', '/engineers', '/pricing', '/terms', '/privacy', '/security', '/refund-policy', '/consent']
  const urls = [
    ...staticPaths.map((p) => `<url><loc>${origin}${p}</loc></url>`),
    ...engineers.map((e) => `<url><loc>${origin}/engineers/${e.id}</loc></url>`)
  ].join('')
  return c.body(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`, 200, {
    'Content-Type': 'application/xml'
  })
})

app.get('/robots.txt', (c) => {
  const origin = new URL(c.req.url).origin
  return c.text(
    `User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /dashboard\nDisallow: /status\nDisallow: /book/confirmation\nDisallow: /packages/confirmation\nDisallow: /reset-password\nSitemap: ${origin}/sitemap.xml\n`
  )
})

// Engineer Subscription Tiers (Free / Pro / Elite) — distinct from the customer-facing
// "Pricing" section on the homepage (#pricing, about per-session booking rates).
app.get('/pricing', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  const profile = user && user.is_engineer === 1 ? await getEngineerProfileByUserId(c.env.DB, user.id) : null
  return c.render(<PricingPage user={user} profile={profile} />, { title: 'Engineer Plans' })
})

// Customer picks an engineer first (from the directory), then books that specific
// engineer here. Pricing is pulled from that engineer's own profile, not a fixed rate.
app.get('/book/:engineerId', async (c) => {
  const engineerId = parseInt(c.req.param('engineerId'), 10)
  const engineer = await getEngineerProfileById(c.env.DB, engineerId)
  if (!engineer || engineer.is_published !== 1 || engineer.is_suspended === 1 || engineer.stripe_charges_enabled !== 1) {
    return c.notFound()
  }
  return c.render(<BookPage engineer={engineer} />, { title: `Book ${engineer.display_name}` })
})

// Legacy /book with no engineer picked — send them to the directory instead.
app.get('/book', async (c) => {
  return c.redirect('/engineers')
})

// ---------- Packages (prepaid hours bundles) ----------
// See migrations/0016_packages.sql for the design. Purchase mechanics mirror the
// booking flow: full price via Stripe Checkout with an instant Connect transfer.
// Launch hardening: rate limited, Checkout failures release the purchase row, and the
// confirmation page / status poll need the purchase's private link (#3).

const EMAIL_RE = /^[^\s@<>"']{1,64}@[^\s@<>"']{1,190}\.[^\s@<>"']{2,}$/
const clip = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '')
const tokenParam = (c: any) => clip(c.req.query('t'), 64)

app.get('/packages/:offerId', async (c) => {
  const offerId = parseInt(c.req.param('offerId'), 10)
  const offer = await getPackageOfferById(c.env.DB, offerId)
  if (!offer || offer.active !== 1) return c.notFound()
  const engineer = await getEngineerProfileById(c.env.DB, offer.engineer_profile_id)
  if (!engineer || engineer.is_published !== 1 || engineer.is_suspended === 1 || engineer.stripe_charges_enabled !== 1) {
    return c.notFound()
  }
  return c.render(<PackagePurchasePage engineer={engineer} offer={offer} />, { title: `Buy ${offer.title || 'Package'}` })
})

app.post('/packages/:offerId', async (c) => {
  const offerId = parseInt(c.req.param('offerId'), 10)
  const offer = await getPackageOfferById(c.env.DB, offerId)
  if (!offer || offer.active !== 1) return c.notFound()
  const engineer = await getEngineerProfileById(c.env.DB, offer.engineer_profile_id)
  if (!engineer || engineer.is_published !== 1 || engineer.is_suspended === 1 || engineer.stripe_charges_enabled !== 1) {
    return c.notFound()
  }
  const page = (error: string) => c.render(<PackagePurchasePage engineer={engineer} offer={offer} error={error} />, { title: 'Buy Package' })
  if (!c.env.STRIPE_SECRET_KEY) return page('Payments are not configured on this deployment yet.')

  const limit = await limitByIp(c.env.DB, c.req.raw, 'package-checkout', 10, 600)
  if (!limit.ok) return page('Too many attempts. Please wait a few minutes and try again.')

  const body = await c.req.parseBody()
  const customerName = clip(body['customer_name'], 120)
  const customerEmail = clip(body['customer_email'], 254).toLowerCase()
  const customerPhone = clip(body['customer_phone'], 40)

  if (!customerName || !customerEmail || !customerPhone) return page('Please fill out all fields.')
  if (!EMAIL_RE.test(customerEmail)) return page('Please enter a valid email address.')

  const sessionUser = await getSessionUser(c.env.DB, c.req.raw)
  const customerUserId = sessionUser ? sessionUser.id : null
  const existingCustomer = await findCustomerByEmail(c.env.DB, customerEmail)
  const customerId = await upsertCustomer(c.env.DB, { email: customerEmail, name: customerName, phone: customerPhone })

  // Fee split from the engineer's CURRENT tier, locked onto the purchase row below.
  const commissionPercent = await getPlatformFeePercentForEngineer(c.env.DB, engineer)
  const { platformFee, engineerPayout } = splitCommission(offer.price_cents / 100, commissionPercent)

  const purchaseId = await createPackagePurchase(c.env.DB, {
    packageOfferId: offer.id,
    engineerProfileId: engineer.id,
    customerId: existingCustomer ? existingCustomer.id : customerId,
    customerUserId,
    customerName,
    customerEmail,
    customerPhone,
    hoursTotal: offer.total_hours,
    priceCents: offer.price_cents
  })

  const origin = new URL(c.req.url).origin
  const t = await accessToken(c.env, 'package', purchaseId)
  let checkout: { sessionId: string; url: string }
  try {
    checkout = await createPackageCheckoutSession(getStripeClient(c.env.STRIPE_SECRET_KEY), {
      packagePurchaseId: purchaseId,
      engineerStripeAccountId: engineer.stripe_account_id,
      grossAmountCents: offer.price_cents,
      platformFeeCents: toCents(platformFee),
      customerEmail,
      description: `${offer.title || `${offer.total_hours}h Package`} — ${offer.total_hours} hours with ${engineer.display_name}`,
      successUrl: `${origin}/packages/confirmation/${purchaseId}?t=${encodeURIComponent(t || '')}&session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${origin}/packages/${offer.id}`
    })
  } catch (err) {
    // Compensating action: never leave an orphaned pending purchase behind.
    await cancelPendingPackagePurchase(c.env.DB, purchaseId, 'checkout_failed')
    logJson('error', 'package.checkout_create_failed', { purchaseId, ...errorFields(err) })
    return page('We could not reach our payment provider. Nothing was charged. Please try again in a moment.')
  }

  await attachPackageCheckoutSession(c.env.DB, purchaseId, {
    checkoutSessionId: checkout.sessionId,
    platformFeeAmount: toCents(platformFee) / 100,
    engineerPayoutAmount: engineerPayout,
    platformFeePercent: commissionPercent
  })

  await logEvent(c.env.DB, { eventType: 'package_purchase_started', engineerProfileId: engineer.id, metadata: { purchaseId } })

  return c.redirect(checkout.url)
})

async function canAccessPackage(c: any, purchase: PackagePurchase): Promise<boolean> {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (user && purchase.customer_user_id != null && purchase.customer_user_id === user.id) return true
  return verifyAccessToken(c.env, 'package', purchase.id, tokenParam(c))
}

app.get('/packages/confirmation/:id', async (c) => {
  c.header('Cache-Control', 'private, no-store')
  const id = parseInt(c.req.param('id'), 10)
  const purchase = await getPackagePurchaseById(c.env.DB, id)
  if (!purchase || !(await canAccessPackage(c, purchase))) return privateLinkPage(c)
  const engineer = await getEngineerProfileById(c.env.DB, purchase.engineer_profile_id)
  const t = (await accessToken(c.env, 'package', purchase.id)) || ''
  return c.render(
    <PackageConfirmationPage
      purchase={purchase}
      engineerName={engineer?.display_name || 'your engineer'}
      pollUrl={`/api/package-purchases/${purchase.id}/status?t=${encodeURIComponent(t)}`}
      bookUrl={`/book/${purchase.engineer_profile_id}?package=${purchase.id}&pt=${encodeURIComponent(t)}`}
      privateUrl={`${new URL(c.req.url).origin}/packages/confirmation/${purchase.id}?t=${encodeURIComponent(t)}`}
    />,
    { title: 'Package Confirmed' }
  )
})

app.get('/api/package-purchases/:id/status', async (c) => {
  c.header('Cache-Control', 'no-store')
  const id = parseInt(c.req.param('id'), 10)
  const purchase = await getPackagePurchaseById(c.env.DB, id)
  if (!purchase || !(await canAccessPackage(c, purchase))) return c.json({ status: null }, 404)
  return c.json({ status: purchase.status })
})

// Shown whenever a customer page is opened without a valid private link (or by a
// signed-in account that did not make the booking). Deliberately identical for
// "doesn't exist" and "not yours" so ids can't be probed.
function privateLinkPage(c: any) {
  c.status(404)
  return c.render(
    <div class="max-w-lg mx-auto px-5 py-24 text-center">
      <i class="fa-solid fa-lock text-3xl mb-4 text-gold"></i>
      <h1 class="font-display text-2xl font-bold mb-3">This page needs your private link</h1>
      <p class="text-muted mb-6">
        For your privacy, bookings open only from the private link on your confirmation page, or when you're signed in to the
        account you booked with. Lost your link? Email <span class="text-gold">booking@studio2u.com</span> from the address you
        booked with and we'll resend it.
      </p>
      <a href="/login" class="inline-block text-sm font-semibold bg-gold hover:bg-gold-light text-ink px-5 py-2.5 rounded-full transition">Sign in</a>
    </div>,
    { title: 'Private link needed' }
  )
}

// ---------- Legal documents ----------
// Real, linkable pages for the legal docs stored in /legal/*.md (source of
// truth). Both the signup ToS checkbox and the booking-flow recording-consent
// checkbox link here so users can actually read what they're agreeing to
// instead of trusting an unopened PDF.
app.get('/terms', async (c) => {
  return c.render(<TermsPage />, { title: 'Terms of Service' })
})

app.get('/consent', async (c) => {
  return c.render(<ConsentPage />, { title: 'Recording Consent Agreement' })
})

app.get('/privacy', async (c) => {
  return c.render(<PrivacyPage />, { title: 'Privacy Policy' })
})

app.get('/security', async (c) => {
  return c.render(<SecurityPolicyPage />, { title: 'Security & Acceptable Use Policy' })
})

app.get('/refund-policy', async (c) => {
  return c.render(<RefundPolicyPage />, { title: 'Refund & Cancellation Policy' })
})

// ---------- Booking API ----------

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^([01]\d|2[0-3]):00$/
const LOCATION_TYPES = ['apartment', 'house', 'hotel', 'studio', 'other']
const IDEMPOTENCY_RE = /^[A-Za-z0-9-]{16,64}$/

function tooMany(c: any, r: { retryAfterSeconds: number }) {
  c.header('Retry-After', String(Math.max(1, r.retryAfterSeconds)))
  return c.json({ error: 'Too many requests. Please wait a moment and try again.' }, 429)
}

// Lightweight self-hosted pageview beacon — fired by a tiny inline script in
// renderer.tsx on every page load. No cookies, no cross-site tracking: session_id is a
// random per-pageload string generated client-side purely to dedupe within a single
// analytics summary query, never persisted or linked back to a real identity.
app.post('/api/track', async (c) => {
  const limit = await limitByIp(c.env.DB, c.req.raw, 'track', 120, 60)
  if (!limit.ok) return c.body(null, 204)
  try {
    const body = await c.req.json()
    await logEvent(c.env.DB, {
      eventType: 'pageview',
      path: typeof body.path === 'string' ? body.path.slice(0, 200) : undefined,
      referrer: typeof body.referrer === 'string' ? body.referrer.slice(0, 300) : undefined,
      sessionId: typeof body.sessionId === 'string' ? body.sessionId.slice(0, 64) : undefined
    })
  } catch {
    // best-effort — never let a malformed beacon body surface as an error
  }
  return c.body(null, 204)
})

// Returns every open hour for this engineer on this date (weekly template +
// overrides, minus anything already booked) so the booking UI can only ever
// show real, currently-open slots.
app.get('/api/available-slots', async (c) => {
  const limit = await limitByIp(c.env.DB, c.req.raw, 'slots', 120, 60)
  if (!limit.ok) return tooMany(c, limit)
  const engineerId = parseInt(c.req.query('engineerId') || '', 10)
  const date = c.req.query('date') || ''
  if (!engineerId || !DATE_RE.test(date)) {
    return c.json({ hours: [] })
  }
  const hours = await getAvailableHoursForDate(c.env.DB, engineerId, date)
  return c.json({ hours })
})

// Packages a visitor may redeem: ones bought while signed in to THIS account, or the
// one whose private purchase link they hold. Never matched by email address (the old
// email match let anyone see, and redeem, another customer's prepaid hours).
async function redeemablePackages(
  c: any,
  engineerId: number,
  user: SessionUser | null,
  packageId: number,
  packageToken: string
): Promise<PackagePurchase[]> {
  const out = new Map<number, PackagePurchase>()
  if (user) for (const p of await getActivePackagePurchasesForUser(c.env.DB, engineerId, user.id)) out.set(p.id, p)
  if (packageId && packageToken && !out.has(packageId) && (await verifyAccessToken(c.env, 'package', packageId, packageToken))) {
    const p = await getPackagePurchaseById(c.env.DB, packageId)
    if (p && p.engineer_profile_id === engineerId && p.status === 'active' && p.hours_remaining > 0) out.set(p.id, p)
  }
  return [...out.values()]
}

app.get('/api/price-check', async (c) => {
  const limit = await limitByIp(c.env.DB, c.req.raw, 'price-check', 60, 60)
  if (!limit.ok) return tooMany(c, limit)
  const engineerId = parseInt(c.req.query('engineerId') || '', 10)
  const email = clip(c.req.query('email'), 254).toLowerCase()
  let duration = parseFloat(c.req.query('duration') || '3')
  if (!Number.isFinite(duration) || duration < 1 || duration > 12) duration = 3

  const engineer = await getEngineerProfileById(c.env.DB, engineerId)
  if (!engineer) {
    return c.json({ error: 'Engineer not found.' }, 404)
  }

  let isFirstTime = true
  if (email) {
    isFirstTime = !(await hasCustomerBookedEngineerBefore(c.env.DB, email, engineer.id))
  }

  const price = calculatePrice(duration, isFirstTime, {
    hourlyRate: engineer.hourly_rate,
    firstTimeDiscountAmount: engineer.first_time_discount_amount,
    firstTimeDiscountHours: engineer.first_time_discount_hours
  })

  // Credit preview — only logged-in customers have a spendable balance. Uses the exact
  // same cap math /api/bookings enforces server-side.
  let creditBalanceCents = 0
  let maxCreditApplicableCents = 0
  const sessionUser = await getSessionUser(c.env.DB, c.req.raw)
  if (sessionUser) {
    const balance = await getAccountCreditBalance(c.env.DB, sessionUser.id)
    creditBalanceCents = toCents(Math.max(0, balance))
    const commissionPercent = await getPlatformFeePercentForEngineer(c.env.DB, engineer)
    const { platformFee } = splitCommission(price.amount, commissionPercent)
    maxCreditApplicableCents = computeApplicableCreditCents({
      balanceCents: creditBalanceCents,
      grossAmountCents: toCents(price.amount),
      platformFeeCents: toCents(platformFee)
    })
  }

  const packages = await redeemablePackages(
    c,
    engineer.id,
    sessionUser,
    parseInt(c.req.query('packageId') || '', 10) || 0,
    clip(c.req.query('pt'), 64)
  )
  const activePackagePurchases = packages.map((p) => ({ id: p.id, hoursRemaining: p.hours_remaining, hoursTotal: p.hours_total }))

  return c.json({ ...price, creditBalanceCents, maxCreditApplicableCents, activePackagePurchases })
})

// A repeat of a request we already accepted (double click, network retry with the same
// idempotency key): answer with the original booking instead of creating another.
async function replayBooking(c: any, b: Booking) {
  const t = (await accessToken(c.env, 'booking', b.id)) || ''
  const confirmationUrl = `${new URL(c.req.url).origin}/book/confirmation/${b.id}?t=${encodeURIComponent(t)}`
  if (b.status !== 'pending_payment') {
    if (b.status === 'cancelled' && b.cancel_reason === 'checkout_failed') {
      return c.json({ error: 'We could not open the payment page. Nothing was charged. Please try again.' }, 409)
    }
    return c.json({ bookingId: b.id, checkoutUrl: confirmationUrl })
  }
  if (b.stripe_checkout_session_id && c.env.STRIPE_SECRET_KEY) {
    try {
      const session = await getStripeClient(c.env.STRIPE_SECRET_KEY).checkout.sessions.retrieve(b.stripe_checkout_session_id)
      if (session.status === 'open' && session.url) return c.json({ bookingId: b.id, checkoutUrl: session.url })
      if (session.status === 'complete') return c.json({ bookingId: b.id, checkoutUrl: confirmationUrl })
    } catch (err) {
      logJson('warn', 'booking.replay_lookup_failed', { bookingId: b.id, ...errorFields(err) })
    }
  }
  return c.json({ error: 'Your booking is still being set up. Please wait a few seconds and try again.' }, 409)
}

app.post('/api/bookings', async (c) => {
  const limit = await limitByIp(c.env.DB, c.req.raw, 'booking-create', 10, 600)
  if (!limit.ok) return tooMany(c, limit)

  let body: any
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: 'Invalid request.' }, 400)
  }
  if (!body || typeof body !== 'object') return c.json({ error: 'Invalid request.' }, 400)

  const engineerId = parseInt(String(body.engineerId ?? ''), 10)
  const sessionDate = clip(body.sessionDate, 10)
  const sessionTime = clip(body.sessionTime, 5)
  const durationHours = Number(body.durationHours)
  const locationType = clip(body.locationType, 20)
  const locationAddress = clip(body.locationAddress, 300)
  const specialNotes = clip(body.specialNotes, 2000)
  const genre = clip(body.genre, 80)
  const songCountRaw = parseInt(String(body.songCount ?? ''), 10)
  const songCount = Number.isFinite(songCountRaw) && songCountRaw > 0 && songCountRaw < 1000 ? songCountRaw : null
  const customerName = clip(body.customerName, 120)
  const customerEmail = clip(body.customerEmail, 254).toLowerCase()
  const customerPhone = clip(body.customerPhone, 40)
  const usePackagePurchaseId = parseInt(String(body.usePackagePurchaseId ?? ''), 10) || 0
  const packageToken = clip(body.packageToken, 64)
  const idempotencyKey = IDEMPOTENCY_RE.test(String(body.idempotencyKey ?? '')) ? String(body.idempotencyKey) : randomHex(16)

  if (!engineerId || !sessionDate || !sessionTime || !durationHours || !locationType || !customerName || !customerEmail || !customerPhone) {
    return c.json({ error: 'Missing required fields.' }, 400)
  }
  if (!DATE_RE.test(sessionDate) || !TIME_RE.test(sessionTime)) {
    return c.json({ error: 'Please pick a valid date and start time.' }, 400)
  }
  // One day of slack so a customer just past midnight UTC can still book "today".
  if (sessionDate < new Date(Date.now() - 86400000).toISOString().slice(0, 10)) {
    return c.json({ error: 'That date has already passed. Please pick another date.' }, 400)
  }
  if (!Number.isFinite(durationHours) || durationHours < 1 || durationHours > 12) {
    return c.json({ error: 'Please pick a session length between 1 and 12 hours.' }, 400)
  }
  if (!LOCATION_TYPES.includes(locationType)) return c.json({ error: 'Please pick a location type.' }, 400)
  if (!EMAIL_RE.test(customerEmail)) return c.json({ error: 'Please enter a valid email address.' }, 400)

  // Server-side enforcement of the Recording Consent Agreement checkbox — never
  // trust the client's disabled-button UX alone.
  if (body.recordingConsentAccepted !== true) {
    return c.json({ error: 'You must confirm the Recording Consent Agreement before booking.' }, 400)
  }

  const existing = await getBookingByIdempotencyKey(c.env.DB, idempotencyKey)
  if (existing) return replayBooking(c, existing)

  const engineer = await getEngineerProfileById(c.env.DB, engineerId)
  if (!engineer || engineer.is_published !== 1 || engineer.is_suspended === 1) {
    return c.json({ error: 'This engineer is not available for booking.' }, 404)
  }
  if (!engineer.stripe_account_id || engineer.stripe_charges_enabled !== 1) {
    return c.json({ error: 'This engineer has not finished payment setup yet. Please try another engineer.' }, 409)
  }

  const service = await getServiceById(c.env.DB, 1) // Recording — the only bookable service in V1
  if (!service) {
    return c.json({ error: 'Booking service unavailable.' }, 500)
  }

  // Fast pre-check against the engineer's real calendar (weekly template + overrides +
  // existing bookings) for a friendly 409. The atomic insert below is what actually
  // prevents two customers from getting the same slot.
  const startHour = parseInt(sessionTime.slice(0, 2), 10)
  if (!(await isRangeAvailable(c.env.DB, engineer.id, sessionDate, startHour, durationHours))) {
    return c.json({ error: 'That time is no longer available. Please pick an open slot.' }, 409)
  }

  const existingCustomer = await findCustomerByEmail(c.env.DB, customerEmail)
  const isFirstTimeWithEngineer = !(await hasCustomerBookedEngineerBefore(c.env.DB, customerEmail, engineer.id))

  // Link the booking to the signed-in account (if any). This, or the booking's private
  // link, is what grants access to it later — never the email address.
  const sessionUser = await getSessionUser(c.env.DB, c.req.raw)
  const customerUserId = sessionUser ? sessionUser.id : null

  // Packages: redeem only a package this visitor can prove is theirs.
  let packagePurchase: PackagePurchase | null = null
  if (usePackagePurchaseId) {
    const candidates = await redeemablePackages(c, engineer.id, sessionUser, usePackagePurchaseId, packageToken)
    const match = candidates.find((pp) => pp.id === usePackagePurchaseId)
    if (!match) {
      return c.json({ error: 'That package is no longer available for redemption.' }, 409)
    }
    if (match.hours_remaining < durationHours) {
      return c.json({ error: `Your package only has ${match.hours_remaining} hour(s) remaining.` }, 409)
    }
    packagePurchase = match
  }
  if (!packagePurchase && !c.env.STRIPE_SECRET_KEY) {
    return c.json({ error: 'Payments are not configured on this deployment yet.' }, 500)
  }

  const customerId = await upsertCustomer(c.env.DB, { email: customerEmail, name: customerName, phone: customerPhone })

  const price = calculatePrice(durationHours, isFirstTimeWithEngineer, {
    hourlyRate: engineer.hourly_rate,
    firstTimeDiscountAmount: engineer.first_time_discount_amount,
    firstTimeDiscountHours: engineer.first_time_discount_hours
  })

  // Fee percent from the ENGINEER's current subscription tier (Free 10% / Pro 5% /
  // Elite 2%), locked onto the booking row; the credit cap below depends on it.
  const commissionPercent = await getPlatformFeePercentForEngineer(c.env.DB, engineer)
  const { platformFee, engineerPayout } = splitCommission(price.amount, commissionPercent)

  // Credit redemption — never trust the client's number; recomputed from scratch. The
  // discount always comes out of Studio2U's fee, never the engineer's payout.
  let creditAppliedCents = 0
  if (!packagePurchase && customerUserId && body.applyCreditCents) {
    const requestedCents = Math.max(0, Math.floor(Number(body.applyCreditCents) || 0))
    const balance = await getAccountCreditBalance(c.env.DB, customerUserId)
    const maxApplicable = computeApplicableCreditCents({
      balanceCents: toCents(Math.max(0, balance)),
      grossAmountCents: toCents(price.amount),
      platformFeeCents: toCents(platformFee)
    })
    creditAppliedCents = Math.min(requestedCents, maxApplicable)
  }

  // Atomic: inserts only if the slot is still free (and, for a package redemption,
  // reserves the hours in the same transaction). See createBooking in lib/db.ts.
  const created = await createBooking(c.env.DB, {
    customerId,
    engineerId: 1, // legacy FK kept for backward compat; real routing uses engineerProfileId
    engineerProfileId: engineer.id,
    customerUserId,
    serviceId: service.id,
    sessionDate,
    sessionTime,
    durationHours,
    isCustomTimeRequest: false,
    locationType,
    locationAddress,
    specialNotes,
    songCount,
    genre,
    customerName,
    customerEmail,
    customerPhone,
    isFirstTimeRate: packagePurchase ? false : price.isFirstTimeRate,
    priceAmount: packagePurchase ? 0 : price.amount,
    priceBreakdown: packagePurchase ? `Redeemed from package — ${durationHours}h of ${packagePurchase.hours_remaining}h remaining` : price.breakdown,
    creditAppliedCents,
    packagePurchaseId: packagePurchase ? packagePurchase.id : null,
    initialStatus: packagePurchase ? 'confirmed' : 'pending_payment',
    idempotencyKey
  })
  if (!created.bookingId) {
    return c.json(
      {
        error: packagePurchase
          ? 'That time was just booked, or your package no longer has enough hours. Please pick another time.'
          : 'That time was just booked by someone else. Please pick another open time.'
      },
      409
    )
  }
  const bookingId = created.bookingId
  if (!created.created) {
    // A concurrent duplicate of this same request won the insert; answer with it.
    const dup = await getBookingById(c.env.DB, bookingId)
    if (dup) return replayBooking(c, dup)
  }

  if (!existingCustomer) {
    await markCustomerFirstBookingUsed(c.env.DB, customerId)
  }

  // Evidence trail: who accepted which Recording Consent version, for this booking.
  await logConsentEvent(c.env.DB, {
    bookingId,
    documentType: 'recording_consent',
    documentVersion: CURRENT_RECORDING_CONSENT_VERSION,
    email: customerEmail,
    ipAddress: getClientIp(c.req.raw),
    userAgent: c.req.header('User-Agent') || null
  })

  const origin = new URL(c.req.url).origin
  const t = (await accessToken(c.env, 'booking', bookingId)) || ''
  const confirmationUrl = `${origin}/book/confirmation/${bookingId}?t=${encodeURIComponent(t)}`

  // Package redemption is already paid for — no Stripe Checkout.
  if (packagePurchase) {
    await logEvent(c.env.DB, { eventType: 'booking_started', engineerProfileId: engineer.id, metadata: { bookingId, packagePurchaseId: packagePurchase.id } })
    return c.json({ bookingId, checkoutUrl: confirmationUrl })
  }

  const grossAmountCents = toCents(price.amount) - creditAppliedCents
  const platformFeeCents = toCents(platformFee) - creditAppliedCents

  let checkout: { sessionId: string; url: string }
  try {
    checkout = await createBookingCheckoutSession(getStripeClient(c.env.STRIPE_SECRET_KEY!), {
      bookingId,
      engineerStripeAccountId: engineer.stripe_account_id,
      grossAmountCents,
      platformFeeCents,
      customerEmail,
      description: `Recording session with ${engineer.display_name} — ${sessionDate} @ ${sessionTime} (${durationHours}h)`,
      successUrl: `${confirmationUrl}&session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${origin}/book/${engineer.id}`
    })
  } catch (err) {
    // Compensating action (#4): release the slot right away; nothing was charged.
    await cancelPendingBooking(c.env.DB, bookingId, 'checkout_failed')
    logJson('error', 'booking.checkout_create_failed', { bookingId, ...errorFields(err) })
    return c.json({ error: 'We could not reach our payment provider. Nothing was charged and the time was released. Please try again.' }, 502)
  }

  await attachCheckoutSession(c.env.DB, bookingId, {
    checkoutSessionId: checkout.sessionId,
    platformFeeAmount: platformFeeCents / 100,
    engineerPayoutAmount: engineerPayout,
    platformFeePercent: commissionPercent
  })

  await logEvent(c.env.DB, { eventType: 'booking_started', engineerProfileId: engineer.id, metadata: { bookingId, creditAppliedCents } })

  return c.json({ bookingId, checkoutUrl: checkout.url })
})

app.get('/book/confirmation/:id', async (c) => {
  c.header('Cache-Control', 'private, no-store')
  const id = parseInt(c.req.param('id'), 10)
  const booking = await getBookingById(c.env.DB, id)
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!booking || !(await canAccessBooking(c.env, booking, tokenParam(c), user))) return privateLinkPage(c)
  const engineerDisplay = await getEngineerDisplayForBooking(c.env.DB, booking)
  const t = (await accessToken(c.env, 'booking', booking.id)) || ''
  return c.render(
    <ConfirmationPage
      booking={booking}
      engineerDisplay={engineerDisplay}
      pollUrl={`/api/bookings/${booking.id}/status?t=${encodeURIComponent(t)}`}
      privateUrl={`${new URL(c.req.url).origin}/status/b/${booking.id}?t=${encodeURIComponent(t)}`}
    />,
    { title: 'Your Booking' }
  )
})

// Polled by the confirmation page while the Stripe webhook lands. Needs the same
// private link (or owning account) as the page itself.
app.get('/api/bookings/:id/status', async (c) => {
  c.header('Cache-Control', 'no-store')
  const id = parseInt(c.req.param('id'), 10)
  const booking = await getBookingById(c.env.DB, id)
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!booking || !(await canAccessBooking(c.env, booking, tokenParam(c), user))) return c.json({ status: null }, 404)
  return c.json({ status: booking.status })
})

// ---------- Customer booking pages (#3) ----------
// Every customer page needs the booking's private link (?t=...) or the signed-in
// account that made the booking. Looking bookings up by email address is gone: the
// lookup form now EMAILS the private links to that address (when email is set up),
// so only someone who can read that inbox gets in.

async function renderStatus(
  c: any,
  bookings: Booking[],
  opts: { mode: 'account' | 'single' | 'lookup'; notice?: string }
) {
  const ids = bookings.map((b) => b.id)
  const tokens: Record<number, string> = {}
  for (const b of bookings) tokens[b.id] = (await accessToken(c.env, 'booking', b.id)) || ''
  const projectFilesByBooking = ids.length ? await getSharedFilesForBookings(c.env.DB, ids) : {}
  const unreadMessageCounts = ids.length ? await getUnreadCountsForBookings(c.env.DB, ids) : {}
  return c.render(
    <StatusPage
      bookings={bookings}
      tokens={tokens}
      mode={opts.mode}
      notice={opts.notice}
      emailEnabled={emailDeliveryConfigured(c.env)}
      projectFilesByBooking={projectFilesByBooking}
      unreadMessageCounts={unreadMessageCounts}
    />,
    { title: 'My Bookings' }
  )
}

async function loadCustomerBooking(c: any, id: number): Promise<Booking | null> {
  const booking = await getBookingById(c.env.DB, id)
  if (!booking) return null
  const user = await getSessionUser(c.env.DB, c.req.raw)
  return (await canAccessBooking(c.env, booking, tokenParam(c), user)) ? booking : null
}

app.get('/status', async (c) => {
  c.header('Cache-Control', 'private, no-store')
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (user) {
    const bookings = await getBookingsByUserId(c.env.DB, user.id)
    return renderStatus(c, bookings, { mode: 'account' })
  }
  const notice = c.req.query('email')
    ? 'For your privacy, bookings no longer open from an email address alone. Use the private link from your confirmation page, sign in, or have the links emailed to you below.'
    : c.req.query('sent') === '1'
      ? 'If that email has bookings with us, we just sent its private booking links. Check your inbox and spam folder.'
      : undefined
  return renderStatus(c, [], { mode: 'lookup', notice })
})

app.post('/status/send-links', async (c) => {
  const body = await c.req.parseBody()
  const email = clip(body['email'], 254).toLowerCase()
  if (!EMAIL_RE.test(email)) return renderStatus(c, [], { mode: 'lookup', notice: 'Please enter a valid email address.' })
  if (!emailDeliveryConfigured(c.env)) return c.redirect('/status', 303)
  const ipLimit = await limitByIp(c.env.DB, c.req.raw, 'status-links', 5, 3600)
  const emailLimit = await rateLimit(c.env.DB, `status-links-email:${await sha256Hex(email)}`, 3, 3600)
  if (ipLimit.ok && emailLimit.ok) {
    const bookings = (await getBookingsByEmail(c.env.DB, email)).slice(0, 20)
    if (bookings.length) {
      const origin = new URL(c.req.url).origin
      const lines: string[] = []
      for (const b of bookings) lines.push(`Booking #${b.id} (${b.session_date} at ${b.session_time}): ${origin}${await bookingLink(c.env, b.id)}`)
      const sent = await sendEmail(
        c.env,
        email,
        'Your Studio2U booking links',
        `Here are the private links to your Studio2U bookings:\n\n${lines.join('\n')}\n\nAnyone with one of these links can open that booking, so please don't forward them.\nIf you didn't ask for this, you can ignore this email.`
      )
      if (!sent) logJson('warn', 'status.links_email_failed', {})
    }
  }
  // Same answer whether or not the email has bookings (no account enumeration).
  return c.redirect('/status?sent=1', 303)
})

app.get('/status/b/:id', async (c) => {
  c.header('Cache-Control', 'private, no-store')
  const booking = await loadCustomerBooking(c, parseInt(c.req.param('id'), 10))
  if (!booking) return privateLinkPage(c)
  return renderStatus(c, [booking], { mode: 'single' })
})

// Customer download of a file the engineer shared on this booking.
app.get('/status/projects/:bookingId/files/:fileId', async (c) => {
  const bookingId = parseInt(c.req.param('bookingId'), 10)
  const fileId = parseInt(c.req.param('fileId'), 10)
  const booking = await loadCustomerBooking(c, bookingId)
  if (!booking) return privateLinkPage(c)

  const file = await getSharedFileForBooking(c.env.DB, bookingId, fileId)
  if (!file) return c.notFound()
  const object = await c.env.R2.get(file.r2_key)
  if (!object) return c.notFound()

  const asciiName = file.file_name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '')
  return new Response(object.body, {
    headers: {
      'Content-Type': file.content_type || 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(file.file_name)}`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store'
    }
  })
})

// Customer side of the per-booking message thread (confirmed/completed bookings only,
// same as the engineer side in routes/dashboard.tsx).
app.get('/status/messages/:bookingId', async (c) => {
  c.header('Cache-Control', 'private, no-store')
  const bookingId = parseInt(c.req.param('bookingId'), 10)
  const booking = await loadCustomerBooking(c, bookingId)
  if (!booking) return privateLinkPage(c)
  const back = await bookingLink(c.env, bookingId)
  if (booking.status !== 'confirmed' && booking.status !== 'completed') return c.redirect(back)

  await markMessagesReadByCustomer(c.env.DB, bookingId)
  const messages = await getMessagesForBooking(c.env.DB, bookingId)
  return c.render(
    <MessagesThreadPage
      booking={booking}
      messages={messages}
      viewer="customer"
      backHref={back}
      postAction={await bookingLink(c.env, bookingId, `/status/messages/${bookingId}`)}
    />,
    { title: 'Messages' }
  )
})

app.post('/status/messages/:bookingId', async (c) => {
  const bookingId = parseInt(c.req.param('bookingId'), 10)
  const booking = await loadCustomerBooking(c, bookingId)
  if (!booking) return privateLinkPage(c)
  const back = await bookingLink(c.env, bookingId, `/status/messages/${bookingId}`)
  if (booking.status !== 'confirmed' && booking.status !== 'completed') return c.redirect(await bookingLink(c.env, bookingId))

  const limit = await rateLimit(c.env.DB, `message:${bookingId}:${getClientIp(c.req.raw)}`, 20, 600)
  if (!limit.ok) return c.redirect(back)

  const formData = await c.req.formData()
  const text = ((formData.get('body') as string) || '').trim().slice(0, 4000)
  if (text) {
    await sendMessage(c.env.DB, { bookingId, senderType: 'customer', senderName: booking.customer_name, body: text })
  }
  return c.redirect(back)
})

// ---------- Admin ----------

app.get('/admin/login', async (c) => {
  return c.render(<AdminLoginPage />, { title: 'Admin Login' })
})

app.post('/admin/login', async (c) => {
  const body = await c.req.parseBody()
  const password = (body['password'] as string) || ''
  const adminPassword = c.env.ADMIN_PASSWORD || ''

  if (!adminPassword) {
    return c.render(<AdminLoginPage error="Admin password not configured. Set ADMIN_PASSWORD secret." />, { title: 'Admin Login' })
  }

  // Max 10 failed attempts per 15 min per IP, checked BEFORE verifying the password.
  const limitKey = rateLimitKey('admin-login', c.req.raw)
  if (await isRateLimited(c.env.DB, limitKey)) {
    return c.render(<AdminLoginPage error="Too many attempts. Try again in a few minutes." />, { title: 'Admin Login' })
  }

  if (!constantTimeEqual(password, adminPassword)) {
    await recordAttempt(c.env.DB, limitKey)
    logJson('warn', 'admin.login_failed', { ip: getClientIp(c.req.raw) })
    return c.render(<AdminLoginPage error="Incorrect password." />, { title: 'Admin Login' })
  }

  const token = await createAdminSession(c.env.DB)
  await logAuditEvent(c.env.DB, { actorType: 'admin', action: 'admin.login', metadata: { ip: getClientIp(c.req.raw) } })
  c.header('Set-Cookie', buildSessionCookie(token))
  return c.redirect('/admin')
})

app.post('/admin/logout', async (c) => {
  const token = getCookie(c.req.raw, ADMIN_COOKIE_NAME)
  if (token) {
    await destroyAdminSession(c.env.DB, token)
  }
  c.header('Set-Cookie', buildClearCookie())
  return c.redirect('/admin/login')
})

// ONE guard for every /admin route except login/logout. The previous per-prefix guards
// missed /admin/waitlist/* and /admin/subscriptions/*, which were reachable without
// signing in. New admin routes are now protected by default.
const ADMIN_PUBLIC = new Set(['/admin/login', '/admin/logout'])
const adminGuard = async (c: any, next: () => Promise<void>) => {
  if (ADMIN_PUBLIC.has(c.req.path)) return next()
  if (!(await isAdminAuthenticated(c.env.DB, c.req.raw))) {
    return c.req.method === 'GET' ? c.redirect('/admin/login') : c.text('Unauthorized', 401)
  }
  c.header('Cache-Control', 'private, no-store')
  await next()
}
app.use('/admin', adminGuard)
app.use('/admin/*', adminGuard)

app.get('/admin', async (c) => {
  const statusFilter = c.req.query('status') || 'all'
  const bookings = await getAllBookings(c.env.DB, statusFilter)
  const engineers = await getAllEngineersForAdmin(c.env.DB)
  const commissionPercent = await getCommissionPercent(c.env.DB)
  const priceIds = await getSubscriptionPriceIds(c.env.DB)
  const subscriptionPricesConfigured = !!(priceIds.pro_monthly && priceIds.pro_annual && priceIds.elite_monthly && priceIds.elite_annual)
  const disputes = await getAllDisputesForAdmin(c.env.DB)
  const reviewRequestQueue = await getReviewRequestQueueForAdmin(c.env.DB)
  const analyticsSummary = await getAnalyticsSummary(c.env.DB)
  const searchWaitlist = await getWaitlistForAdmin(c.env.DB)
  return c.render(
    <AdminDashboardPage
      bookings={bookings}
      statusFilter={statusFilter}
      engineers={engineers}
      commissionPercent={commissionPercent}
      subscriptionPricesConfigured={subscriptionPricesConfigured}
      disputes={disputes}
      reviewRequestQueue={reviewRequestQueue}
      analyticsSummary={analyticsSummary}
      searchWaitlist={searchWaitlist}
    />,
    { title: 'Admin Dashboard' }
  )
})

// Toggle contacted/not-contacted on a search-waitlist lead (see migrations/0015).
app.post('/admin/waitlist/:id/contacted', async (c) => {
  const id = parseInt(c.req.param('id'), 10)
  const body = await c.req.parseBody()
  const contacted = body['contacted'] === '1'
  if (!Number.isNaN(id)) {
    await markWaitlistContacted(c.env.DB, id, contacted)
  }
  return c.redirect('/admin')
})

// One-time setup of Stripe Products/Prices for Pro/Elite. Refuses to run twice (it
// would create duplicate prices in Stripe).
app.post('/admin/subscriptions/setup', async (c) => {
  if (!c.env.STRIPE_SECRET_KEY) return c.redirect('/admin')
  const existing = await getSubscriptionPriceIds(c.env.DB)
  if (existing.pro_monthly && existing.pro_annual && existing.elite_monthly && existing.elite_annual) return c.redirect('/admin')
  try {
    const stripe = getStripeClient(c.env.STRIPE_SECRET_KEY)
    const prices = await createSubscriptionProductAndPrices(stripe)
    await setSubscriptionPriceId(c.env.DB, 'pro_monthly', prices.pro_monthly)
    await setSubscriptionPriceId(c.env.DB, 'pro_annual', prices.pro_annual)
    await setSubscriptionPriceId(c.env.DB, 'elite_monthly', prices.elite_monthly)
    await setSubscriptionPriceId(c.env.DB, 'elite_annual', prices.elite_annual)
    await logAuditEvent(c.env.DB, { actorType: 'admin', action: 'subscriptions.setup', metadata: { productId: prices.productId } })
  } catch (err) {
    logJson('error', 'admin.subscriptions_setup_failed', errorFields(err))
  }
  return c.redirect('/admin')
})

// Platform-wide commission percentage (Phase 3 M1).
app.post('/admin/settings/commission', async (c) => {
  const body = await c.req.parseBody()
  const percent = parseFloat((body['commission_percent'] as string) || '')
  if (Number.isFinite(percent) && percent >= 0 && percent <= 50) {
    await setCommissionPercent(c.env.DB, percent)
    await logAuditEvent(c.env.DB, { actorType: 'admin', action: 'commission.update', metadata: { percent } })
  }
  return c.redirect('/admin')
})

// Guarded transition: a stale form or double click can't re-run side effects
// (e.g. completing twice used to credit referral rewards twice).
app.post('/admin/bookings/:id/status', async (c) => {
  const id = parseInt(c.req.param('id'), 10)
  const body = await c.req.parseBody()
  const status = body['status'] as string
  if (await transitionBookingStatus(c.env.DB, id, status)) {
    await logAuditEvent(c.env.DB, { actorType: 'admin', action: 'booking.status_change', targetType: 'booking', targetId: id, metadata: { status } })
    if (status === 'completed') {
      await onBookingCompleted(c.env.DB, id)
    }
  }
  return c.redirect('/admin')
})

// Re-issue a customer's private booking link (they lost it). Support verifies the
// requester first (e.g. they email from the booking address).
app.get('/admin/bookings/:id/link', async (c) => {
  const id = parseInt(c.req.param('id'), 10)
  const booking = await getBookingById(c.env.DB, id)
  if (!booking) return c.notFound()
  await logAuditEvent(c.env.DB, { actorType: 'admin', action: 'booking.link_issued', targetType: 'booking', targetId: id })
  return c.text(`${new URL(c.req.url).origin}${await bookingLink(c.env, id)}\n`)
})

// Form entry point from the admin dashboard's Customer Support box.
app.post('/admin/support/booking-link', async (c) => {
  const body = await c.req.parseBody()
  const id = parseInt(String(body['booking_id'] || ''), 10)
  if (!id) return c.redirect('/admin')
  return c.redirect(`/admin/bookings/${id}/link`, 303)
})

// #7 support path while email isn't configured: one-hour, single-use reset link for a
// verified customer. Audited.
app.post('/admin/users/password-reset', async (c) => {
  const body = await c.req.parseBody()
  const email = clip(body['email'], 254).toLowerCase()
  const user = email ? await findUserByEmail(c.env.DB, email) : null
  if (!user) return c.text('No account with that email.', 404)
  const token = await createPasswordResetToken(c.env.DB, user.id, 'admin')
  await logAuditEvent(c.env.DB, { actorType: 'admin', action: 'user.password_reset_link', targetType: 'user', targetId: user.id })
  return c.text(`${new URL(c.req.url).origin}/reset-password/${token}\n(valid once, for 60 minutes)\n`)
})

// Trust & Safety: resolve an open dispute, optionally refunding through Stripe.
// Only an OPEN dispute can be resolved (claimed atomically before any refund), and the
// refund uses the idempotency key dispute-<id>, so a double submit or retry can never
// refund twice.
app.post('/admin/disputes/:id/resolve', async (c) => {
  const id = parseInt(c.req.param('id'), 10)
  const body = await c.req.parseBody()
  const status = body['status'] as string
  const adminNotes = ((body['admin_notes'] as string) || '').trim().slice(0, 2000) || null
  const refundAmountRaw = (body['refund_amount'] as string) || ''
  const validStatuses = ['resolved_refunded', 'resolved_partial_refund', 'resolved_no_refund', 'dismissed']

  if (!validStatuses.includes(status)) return c.redirect('/admin?tab=disputes')

  const dispute = await getDisputeById(c.env.DB, id)
  if (!dispute || dispute.status !== 'open') return c.redirect('/admin?tab=disputes')

  const booking = await getBookingById(c.env.DB, dispute.booking_id)
  const wantsRefund = status === 'resolved_refunded' || status === 'resolved_partial_refund'
  let refundAmount: number | null = null
  let amountCents: number | undefined
  if (status === 'resolved_partial_refund') {
    const amt = parseFloat(refundAmountRaw)
    if (!Number.isFinite(amt) || amt <= 0 || !booking || amt > booking.price_amount) {
      await logAuditEvent(c.env.DB, { actorType: 'admin', action: 'dispute.refund_rejected', targetType: 'dispute', targetId: id, metadata: { refundAmountRaw } })
      return c.redirect('/admin?tab=disputes')
    }
    amountCents = toCents(amt)
    refundAmount = amt
  }

  // Claim the dispute first so a concurrent submit can't also refund.
  const claim = await c.env.DB.prepare(`UPDATE disputes SET status = 'processing', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'open'`).bind(id).run()
  if (!claim.meta?.changes) return c.redirect('/admin?tab=disputes')

  let stripeRefundId: string | null = null
  if (wantsRefund && c.env.STRIPE_SECRET_KEY && booking?.stripe_payment_intent_id) {
    try {
      const refund = await refundBookingPayment(getStripeClient(c.env.STRIPE_SECRET_KEY), {
        paymentIntentId: booking.stripe_payment_intent_id,
        amountCents,
        idempotencyKey: `dispute-${id}`
      })
      stripeRefundId = refund.refundId
      if (refundAmount === null) refundAmount = booking.price_amount
    } catch (err) {
      await c.env.DB.prepare(`UPDATE disputes SET status = 'open' WHERE id = ? AND status = 'processing'`).bind(id).run()
      logJson('error', 'dispute.refund_failed', { disputeId: id, ...errorFields(err) })
      await logAuditEvent(c.env.DB, { actorType: 'admin', action: 'dispute.refund_failed', targetType: 'dispute', targetId: id, metadata: { error: String(err).slice(0, 300) } })
      return c.redirect('/admin?tab=disputes')
    }
  }

  await resolveDispute(c.env.DB, id, { status: status as any, adminNotes, refundAmount, stripeRefundId })
  await logAuditEvent(c.env.DB, {
    actorType: 'admin',
    action: 'dispute.resolve',
    targetType: 'dispute',
    targetId: id,
    metadata: { status, refundAmount, stripeRefundId }
  })
  return c.redirect('/admin?tab=disputes')
})

app.get('/admin/proof/:id', async (c) => {
  const id = parseInt(c.req.param('id'), 10)
  const booking = await getBookingById(c.env.DB, id)
  if (!booking || !booking.payment_proof_url) return c.notFound()

  const object = await c.env.R2.get(booking.payment_proof_url)
  if (!object) return c.notFound()

  return new Response(object.body, {
    headers: {
      'Content-Type': object.httpMetadata?.contentType || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'attachment',
      'Cache-Control': 'private, no-store'
    }
  })
})

// Platform-oversight kill switch — suspend/reactivate any engineer profile.
app.post('/admin/engineers/:id/suspend', async (c) => {
  const id = parseInt(c.req.param('id'), 10)
  const body = await c.req.parseBody()
  const suspended = body['suspended'] === '1'
  await setEngineerSuspended(c.env.DB, id, suspended)
  await logAuditEvent(c.env.DB, { actorType: 'admin', action: 'engineer.suspend', targetType: 'engineer_profile', targetId: id, metadata: { suspended } })
  return c.redirect('/admin?tab=engineers')
})

export default app
