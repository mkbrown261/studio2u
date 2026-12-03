import { Hono } from 'hono'
import type { AppEnv } from '../types'
import { getBookingById } from '../lib/db'
import { getReviewByBookingId, createReview } from '../lib/db-engineers'
import { markReviewRequestReviewed } from '../lib/db-review-requests'
import { getSessionUser } from '../lib/session'
import { ReviewFormPage } from '../pages/review-form'
import { getReviewRequestByToken } from '../lib/db-review-requests'
import { canAccessBooking, bookingLink, accessToken } from '../lib/booking-access'
import { rateLimit, getClientIp } from '../lib/rate-limit'

export const reviewsRoutes = new Hono<AppEnv>()

// Token-based review link (/r/:token) — the link an admin copies out of the "Review
// Requests" manual-nudge queue (or, once Resend is wired, the link an automated email
// sends). Resolves the token to its booking and redirects into the existing /review/:id
// flow with the customer's email pre-filled, so it reuses all the same authorization
// logic in loadReviewableBooking below instead of duplicating it.
reviewsRoutes.get('/r/:token', async (c) => {
  const token = c.req.param('token')
  const reviewRequest = await getReviewRequestByToken(c.env.DB, token)
  if (!reviewRequest) return c.notFound()
  const booking = await getBookingById(c.env.DB, reviewRequest.booking_id)
  if (!booking) return c.notFound()
  // The review-request token proves this link came from us for this booking; hand off
  // to the normal review page with the booking's private link.
  return c.redirect(await bookingLink(c.env, booking.id, `/review/${booking.id}`))
})

// Gate: only the customer on a completed, unreviewed booking can review it: proven by
// the booking's private link (?t=) or by being signed in to the account that booked.
// (Email match is no longer accepted — email addresses are not secret.)
async function loadReviewableBooking(c: any, id: number, token: string) {
  const booking = await getBookingById(c.env.DB, id)
  if (!booking) return { booking: null, reason: 'not_found' as const }
  if (booking.status !== 'completed') return { booking: null, reason: 'not_completed' as const }
  if (!booking.engineer_profile_id) return { booking: null, reason: 'no_engineer' as const }

  const existingReview = await getReviewByBookingId(c.env.DB, id)
  if (existingReview) return { booking: null, reason: 'already_reviewed' as const }

  const sessionUser = await getSessionUser(c.env.DB, c.req.raw)
  if (!(await canAccessBooking(c.env, booking, token, sessionUser))) {
    return { booking: null, reason: 'unauthorized' as const }
  }

  return { booking, reason: null, sessionUser }
}

reviewsRoutes.get('/review/:id', async (c) => {
  const id = parseInt(c.req.param('id'), 10)
  const { booking, reason } = await loadReviewableBooking(c, id, String(c.req.query('t') || '').slice(0, 64))
  if (!booking) {
    return c.render(
      <div class="max-w-lg mx-auto px-5 py-24 text-center text-muted">
        <i class="fa-solid fa-circle-exclamation text-3xl mb-4 text-gold"></i>
        <p>
          {reason === 'already_reviewed'
            ? "You've already reviewed this booking."
            : reason === 'unauthorized'
            ? 'This page needs your private booking link. Open the review button from your booking page, or sign in to the account you booked with.'
            : "This booking isn't eligible for a review yet."}
        </p>
      </div>,
      { title: 'Review Unavailable' }
    )
  }
  const t = (await accessToken(c.env, 'booking', booking.id)) || ''
  return c.render(<ReviewFormPage booking={booking} token={t} />, { title: 'Leave a Review' })
})

reviewsRoutes.post('/review/:id', async (c) => {
  const id = parseInt(c.req.param('id'), 10)
  const body = await c.req.parseBody()
  const token = typeof body['t'] === 'string' ? body['t'].slice(0, 64) : ''
  const micRating = parseInt((body['mic_rating'] as string) || '0', 10)
  const comment = ((body['comment'] as string) || '').trim().slice(0, 2000)

  const limit = await rateLimit(c.env.DB, `review:${getClientIp(c.req.raw)}`, 10, 3600)
  if (!limit.ok) return c.text('Too many requests. Please try again later.', 429)

  const { booking, reason, sessionUser } = (await loadReviewableBooking(c, id, token)) as any
  if (!booking) {
    if (reason === 'already_reviewed') return c.redirect(await bookingLink(c.env, id))
    return c.text('Unauthorized', 403)
  }
  if (micRating < 1 || micRating > 5) {
    return c.render(<ReviewFormPage booking={booking} token={token} error="Please select a mic rating from 1 to 5." />, { title: 'Leave a Review' })
  }

  await createReview(c.env.DB, {
    bookingId: booking.id,
    engineerProfileId: booking.engineer_profile_id!,
    customerUserId: sessionUser?.id ?? null,
    customerName: booking.customer_name,
    micRating,
    comment
  })
  await markReviewRequestReviewed(c.env.DB, booking.id)

  return c.redirect(await bookingLink(c.env, booking.id))
})
