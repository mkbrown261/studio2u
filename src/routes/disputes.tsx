import { Hono } from 'hono'
import type { AppEnv } from '../types'
import { getBookingById } from '../lib/db'
import { getSessionUser } from '../lib/session'
import { createDispute, getOpenDisputeForBooking, type DisputeReason } from '../lib/db-disputes'
import { DisputeFormPage } from '../pages/dispute-form'
import { canAccessBooking, bookingLink, accessToken } from '../lib/booking-access'
import { rateLimit, getClientIp } from '../lib/rate-limit'

export const disputesRoutes = new Hono<AppEnv>()

const VALID_REASONS: DisputeReason[] = ['no_show', 'quality_issue', 'billing_issue', 'other']

// Gate: same shape as the review flow (loadReviewableBooking in reviews.tsx) — a booking
// is only disputable once it's confirmed or completed (i.e. money has actually moved),
// and the requester must hold the booking's private link (?t=) or be signed in to the
// account that made the booking. Email match is no longer accepted. Engineers dispute through their own dashboard session instead
// (see dashboard.tsx), so this public route only ever raises disputes as 'customer'.
async function loadDisputableBooking(c: any, id: number, token: string) {
  const booking = await getBookingById(c.env.DB, id)
  if (!booking) return { booking: null, reason: 'not_found' as const }
  if (booking.status !== 'confirmed' && booking.status !== 'completed') {
    return { booking: null, reason: 'not_eligible' as const }
  }

  const existingOpen = await getOpenDisputeForBooking(c.env.DB, id)
  if (existingOpen) return { booking: null, reason: 'already_open' as const }

  const sessionUser = await getSessionUser(c.env.DB, c.req.raw)
  if (!(await canAccessBooking(c.env, booking, token, sessionUser))) {
    return { booking: null, reason: 'unauthorized' as const }
  }

  return { booking, reason: null }
}

disputesRoutes.get('/disputes/new/:id', async (c) => {
  const id = parseInt(c.req.param('id'), 10)
  const { booking, reason } = await loadDisputableBooking(c, id, String(c.req.query('t') || '').slice(0, 64))
  if (!booking) {
    return c.render(
      <div class="max-w-lg mx-auto px-5 py-24 text-center text-muted">
        <i class="fa-solid fa-circle-exclamation text-3xl mb-4 text-gold"></i>
        <p>
          {reason === 'already_open'
            ? "There's already an open report for this booking — our team is reviewing it."
            : reason === 'unauthorized'
            ? 'This page needs your private booking link. Open it from your booking page, or sign in to the account you booked with.'
            : "This booking isn't eligible for a dispute report yet."}
        </p>
      </div>,
      { title: 'Report Unavailable' }
    )
  }
  const t = (await accessToken(c.env, 'booking', booking.id)) || ''
  return c.render(<DisputeFormPage booking={booking} token={t} />, { title: 'Report a Problem' })
})

disputesRoutes.post('/disputes/new/:id', async (c) => {
  const id = parseInt(c.req.param('id'), 10)
  const body = await c.req.parseBody()
  const token = String(body['t'] || '').slice(0, 64)
  const reason = (body['reason'] as string) || ''
  const description = ((body['description'] as string) || '').trim().slice(0, 4000)

  const limit = await rateLimit(c.env.DB, `dispute:${getClientIp(c.req.raw)}`, 5, 3600)
  if (!limit.ok) return c.text('Too many requests. Please try again later.', 429)

  const { booking, reason: gateReason } = await loadDisputableBooking(c, id, token)
  if (!booking) {
    return c.text(gateReason === 'already_open' ? 'Already reported' : 'Unauthorized', 403)
  }
  if (!VALID_REASONS.includes(reason as DisputeReason)) {
    return c.render(<DisputeFormPage booking={booking} token={token} error="Please choose a valid reason." />, { title: 'Report a Problem' })
  }
  if (description.length < 10) {
    return c.render(<DisputeFormPage booking={booking} token={token} error="Please add a few more details (at least 10 characters) so we can help." />, {
      title: 'Report a Problem'
    })
  }

  await createDispute(c.env.DB, {
    bookingId: booking.id,
    raisedBy: 'customer',
    raisedByUserId: sessionUser?.id ?? null,
    reason: reason as DisputeReason,
    description
  })

  const back = await bookingLink(c.env, booking.id)
  return c.render(
    <div class="max-w-lg mx-auto px-5 py-24 text-center">
      <i class="fa-solid fa-circle-check text-3xl mb-4 text-emerald-400"></i>
      <h1 class="font-display text-2xl font-bold mb-3">Report received</h1>
      <p class="text-muted mb-6">
        Our team will review your report on booking #{booking.id} and follow up by email. Thanks for letting us know.
      </p>
      <a href={await bookingLink(c.env, booking.id)} class="text-gold hover:underline">
        Back to my bookings
      </a>
    </div>,
    { title: 'Report Received' }
  )
})
