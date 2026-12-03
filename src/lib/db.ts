import type { Booking, Engineer, Service } from '../types'

export async function getEngineer(db: D1Database, id = 1): Promise<Engineer | null> {
  const row = await db.prepare('SELECT * FROM engineers WHERE id = ?').bind(id).first()
  return (row as unknown as Engineer) || null
}

export async function getServices(db: D1Database): Promise<Service[]> {
  const { results } = await db.prepare('SELECT * FROM services ORDER BY sort_order ASC').all()
  return (results as unknown as Service[]) || []
}

export async function getServiceBySlug(db: D1Database, slug: string): Promise<Service | null> {
  const row = await db.prepare('SELECT * FROM services WHERE slug = ?').bind(slug).first()
  return (row as unknown as Service) || null
}

export async function getServiceById(db: D1Database, id: number): Promise<Service | null> {
  const row = await db.prepare('SELECT * FROM services WHERE id = ?').bind(id).first()
  return (row as unknown as Service) || null
}

export async function findCustomerByEmail(db: D1Database, email: string) {
  const row = await db
    .prepare('SELECT * FROM customers WHERE email = ?')
    .bind(email.trim().toLowerCase())
    .first()
  return row as { id: number; email: string; name: string; phone: string | null; is_first_booking_used: number } | null
}

export async function upsertCustomer(db: D1Database, params: { email: string; name: string; phone: string }) {
  const email = params.email.trim().toLowerCase()
  const existing = await findCustomerByEmail(db, email)
  if (existing) {
    await db
      .prepare('UPDATE customers SET name = ?, phone = ? WHERE id = ?')
      .bind(params.name, params.phone, existing.id)
      .run()
    return existing.id
  }
  const result = await db
    .prepare('INSERT INTO customers (email, name, phone) VALUES (?, ?, ?)')
    .bind(email, params.name, params.phone)
    .run()
  return result.meta.last_row_id as number
}

export async function markCustomerFirstBookingUsed(db: D1Database, customerId: number) {
  await db.prepare('UPDATE customers SET is_first_booking_used = 1 WHERE id = ?').bind(customerId).run()
}

export interface CreateBookingParams {
  customerId: number
  engineerId: number
  engineerProfileId?: number | null
  customerUserId?: number | null
  serviceId: number
  sessionDate: string
  sessionTime: string
  durationHours: number
  isCustomTimeRequest: boolean
  locationType: string
  locationAddress: string
  specialNotes: string
  songCount: number | null
  genre: string
  customerName: string
  customerEmail: string
  customerPhone: string
  isFirstTimeRate: boolean
  priceAmount: number
  priceBreakdown: string
  creditAppliedCents?: number
  packagePurchaseId?: number | null
  // Package-redeemed bookings are already fully paid for (at package-purchase time), so
  // they skip Stripe checkout entirely and go straight to 'confirmed' — never
  // 'pending_payment', which would otherwise strand them waiting on a webhook that will
  // never fire since no new Checkout Session is created for a redemption.
  initialStatus?: 'pending_payment' | 'confirmed'
}

// ---------- Slot conflicts (launch hardening #4/#5) ----------
// A booking holds its hours while it is live. An unpaid checkout (pending_payment)
// only holds them for HOLD_MINUTES: Stripe Checkout sessions are created with a
// 31-minute expiry, so after an hour an unpaid row can never be paid through that
// session and must stop blocking the calendar even if the expiry webhook/sweep has
// not run yet. Same rule in SQL (atomic insert guard) and JS (slot listing).
export const HOLD_MINUTES = 60

export function liveBookingSql(a: string): string {
  return `${a}.status NOT IN ('cancelled', 'rejected') AND NOT (${a}.status = 'pending_payment' AND ${a}.created_at <= datetime('now', '-${HOLD_MINUTES} minutes'))`
}
const startSql = (a: string) => `CAST(substr(${a}.session_time, 1, 2) AS INTEGER)`
const spanSql = (a: string) => `MAX(1, CAST(${a}.duration_hours AS INTEGER) + (${a}.duration_hours > CAST(${a}.duration_hours AS INTEGER)))`
/** Binds, in order: engineerProfileId, date, newEndHour, newStartHour. */
export function overlapSql(a: string): string {
  return `${a}.engineer_profile_id = ? AND ${a}.session_date = ? AND ${liveBookingSql(a)} AND ${startSql(a)} < ? AND ? < ${startSql(a)} + ${spanSql(a)}`
}

export function bookingSpan(sessionTime: string, durationHours: number): { startHour: number; spanHours: number } {
  return { startHour: parseInt(String(sessionTime).split(':')[0], 10), spanHours: Math.max(1, Math.ceil(durationHours)) }
}

const BOOKING_COLUMNS = `customer_id, engineer_id, engineer_profile_id, customer_user_id, service_id,
        session_date, session_time, duration_hours, is_custom_time_request,
        location_type, location_address, special_notes, song_count, genre,
        customer_name, customer_email, customer_phone,
        is_first_time_rate, price_amount, price_breakdown,
        credit_applied_cents, package_purchase_id, status, package_hours_reserved, idempotency_key`

/**
 * Creates the booking only if the slot is still free (and, for a package redemption,
 * only if the package still has the hours), reserving package hours in the same
 * D1 batch. D1 runs a batch as one transaction on a single writer, so two customers
 * racing for the same slot (or the same package hours) can never both succeed.
 * Returns the new booking id, or null when the slot/hours were taken first.
 */
export async function createBooking(
  db: D1Database,
  p: CreateBookingParams & { idempotencyKey: string }
): Promise<{ bookingId: number | null; created: boolean }> {
  const { startHour, spanHours } = bookingSpan(p.sessionTime, p.durationHours)
  const pkg = p.packagePurchaseId ?? null
  const insert = db
    .prepare(
      `INSERT INTO bookings (${BOOKING_COLUMNS})
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE NOT EXISTS (SELECT 1 FROM bookings o WHERE ${overlapSql('o')})
         AND (? IS NULL OR EXISTS (
           SELECT 1 FROM package_purchases pp
           WHERE pp.id = ? AND pp.status = 'active' AND pp.hours_remaining >= ? AND pp.engineer_profile_id = ?))`
    )
    .bind(
      p.customerId,
      p.engineerId,
      p.engineerProfileId ?? null,
      p.customerUserId ?? null,
      p.serviceId,
      p.sessionDate,
      p.sessionTime,
      p.durationHours,
      p.isCustomTimeRequest ? 1 : 0,
      p.locationType,
      p.locationAddress,
      p.specialNotes,
      p.songCount,
      p.genre,
      p.customerName,
      p.customerEmail.trim().toLowerCase(),
      p.customerPhone,
      p.isFirstTimeRate ? 1 : 0,
      p.priceAmount,
      p.priceBreakdown,
      p.creditAppliedCents ?? 0,
      pkg,
      p.initialStatus ?? 'pending_payment',
      pkg ? 1 : 0,
      p.idempotencyKey,
      p.engineerProfileId ?? null,
      p.sessionDate,
      startHour + spanHours,
      startHour,
      pkg,
      pkg,
      p.durationHours,
      p.engineerProfileId ?? null
    )
  const statements = [insert]
  if (pkg) {
    statements.push(
      db
        .prepare(
          `UPDATE package_purchases SET
             hours_remaining = hours_remaining - ?,
             status = CASE WHEN hours_remaining - ? <= 0.01 THEN 'depleted' ELSE status END,
             updated_at = CURRENT_TIMESTAMP
           WHERE id = ? AND EXISTS (SELECT 1 FROM bookings WHERE idempotency_key = ?)`
        )
        .bind(p.durationHours, p.durationHours, pkg, p.idempotencyKey)
    )
  }
  let created = false
  try {
    const results = await db.batch(statements)
    created = (results[0]?.meta?.changes ?? 0) > 0
  } catch (err) {
    // A concurrent duplicate of the same request (same idempotency key) already
    // inserted; fall through and return that booking instead of failing.
    if (!/UNIQUE/i.test(String(err))) throw err
  }
  const row = await db.prepare('SELECT id FROM bookings WHERE idempotency_key = ?').bind(p.idempotencyKey).first<{ id: number }>()
  return { bookingId: row?.id ?? null, created }
}

export async function getBookingByIdempotencyKey(db: D1Database, key: string): Promise<Booking | null> {
  const row = await db.prepare('SELECT * FROM bookings WHERE idempotency_key = ?').bind(key).first()
  return (row as unknown as Booking) || null
}

/** Another live booking that overlaps this one (used after a late payment reinstates a booking). */
export async function findOverlappingBooking(db: D1Database, b: Booking): Promise<number | null> {
  if (!b.engineer_profile_id) return null
  const { startHour, spanHours } = bookingSpan(b.session_time, b.duration_hours)
  const row = await db
    .prepare(`SELECT o.id FROM bookings o WHERE ${overlapSql('o')} AND o.id != ? LIMIT 1`)
    .bind(b.engineer_profile_id, b.session_date, startHour + spanHours, startHour, b.id)
    .first<{ id: number }>()
  return row?.id ?? null
}

// "First time" is now scoped per-engineer: has this email ever booked with THIS
// specific engineer profile before?
export async function hasCustomerBookedEngineerBefore(
  db: D1Database,
  email: string,
  engineerProfileId: number
): Promise<boolean> {
  const row = await db
    .prepare('SELECT id FROM bookings WHERE customer_email = ? AND engineer_profile_id = ? LIMIT 1')
    .bind(email.trim().toLowerCase(), engineerProfileId)
    .first()
  return !!row
}

export async function getBookingsByEngineerProfile(db: D1Database, engineerProfileId: number): Promise<Booking[]> {
  const { results } = await db
    .prepare('SELECT * FROM bookings WHERE engineer_profile_id = ? ORDER BY created_at DESC')
    .bind(engineerProfileId)
    .all()
  return (results as unknown as Booking[]) || []
}

export async function getCompletedUnreviewedBookingsByEmail(db: D1Database, email: string): Promise<Booking[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM bookings WHERE customer_email = ? AND status = 'completed' AND reviewed = 0 AND engineer_profile_id IS NOT NULL ORDER BY session_date DESC`
    )
    .bind(email.trim().toLowerCase())
    .all()
  return (results as unknown as Booking[]) || []
}

export async function getBookingById(db: D1Database, id: number): Promise<Booking | null> {
  const row = await db.prepare('SELECT * FROM bookings WHERE id = ?').bind(id).first()
  return (row as unknown as Booking) || null
}

export async function getBookingsByEmail(db: D1Database, email: string): Promise<Booking[]> {
  const { results } = await db
    .prepare('SELECT * FROM bookings WHERE customer_email = ? ORDER BY session_date DESC, session_time DESC')
    .bind(email.trim().toLowerCase())
    .all()
  return (results as unknown as Booking[]) || []
}

export async function getAllBookings(db: D1Database, statusFilter?: string): Promise<Booking[]> {
  if (statusFilter && statusFilter !== 'all') {
    const { results } = await db
      .prepare('SELECT * FROM bookings WHERE status = ? ORDER BY created_at DESC')
      .bind(statusFilter)
      .all()
    return (results as unknown as Booking[]) || []
  }
  const { results } = await db.prepare('SELECT * FROM bookings ORDER BY created_at DESC').all()
  return (results as unknown as Booking[]) || []
}

// ---------- Stripe Connect payments (Phase 3 M5) ----------

// Stashes the Checkout Session id the moment we create it, so a booking can always be
// traced back to its Stripe session even if the customer abandons checkout and the
// webhook never fires.
export async function attachCheckoutSession(
  db: D1Database,
  bookingId: number,
  params: { checkoutSessionId: string; platformFeeAmount: number; engineerPayoutAmount: number; platformFeePercent: number }
) {
  await db
    .prepare(
      `UPDATE bookings SET
        stripe_checkout_session_id = ?,
        platform_fee_amount = ?,
        engineer_payout_amount = ?,
        platform_fee_percent = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?`
    )
    .bind(params.checkoutSessionId, params.platformFeeAmount, params.engineerPayoutAmount, params.platformFeePercent, bookingId)
    .run()
}

export async function getBookingByCheckoutSessionId(db: D1Database, sessionId: string): Promise<Booking | null> {
  const row = await db.prepare('SELECT * FROM bookings WHERE stripe_checkout_session_id = ?').bind(sessionId).first()
  return (row as unknown as Booking) || null
}

// Called by the Stripe webhook once checkout.session.completed fires.
//
// Idempotent and atomic (launch hardening #6): the status flip only happens while the
// booking is still pending_payment, and the account-credit debit is written in the
// SAME D1 batch with INSERT OR IGNORE against a unique index (one redemption row per
// booking, migration 0040). A redelivered or concurrent webhook therefore can never
// confirm twice or debit a customer's credit twice, and a retry after a partial
// failure still completes the missing debit.
export async function markBookingPaid(
  db: D1Database,
  booking: Pick<Booking, 'id' | 'credit_applied_cents' | 'customer_user_id'>,
  params: { paymentIntentId: string }
): Promise<{ confirmedNow: boolean }> {
  const statements = [
    db
      .prepare(
        `UPDATE bookings SET
          stripe_payment_intent_id = ?,
          payment_method = 'stripe',
          status = 'confirmed',
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status = 'pending_payment'`
      )
      .bind(params.paymentIntentId, booking.id)
  ]
  if (booking.credit_applied_cents > 0 && booking.customer_user_id) {
    statements.push(creditDebitStatement(db, booking.customer_user_id, booking.id, booking.credit_applied_cents))
  }
  const results = await db.batch(statements)
  return { confirmedNow: (results[0]?.meta?.changes ?? 0) > 0 }
}

/** One booking_redemption row per booking; duplicates are ignored by the unique index. */
export function creditDebitStatement(db: D1Database, userId: number, bookingId: number, amountCents: number) {
  return db
    .prepare(
      `INSERT OR IGNORE INTO account_credits (user_id, amount, reason, related_booking_id)
       SELECT ?, ?, 'booking_redemption', ?
       WHERE EXISTS (SELECT 1 FROM bookings WHERE id = ? AND status IN ('confirmed', 'completed'))`
    )
    .bind(userId, -(Math.round(amountCents) / 100), bookingId, bookingId)
}

/**
 * A checkout.session.completed that arrives after we already cancelled the booking as
 * an abandoned checkout (delayed webhook delivery). Reinstate it only if the slot is
 * still free, atomically; otherwise the caller refunds the customer.
 */
export async function reinstateExpiredBooking(db: D1Database, b: Booking, paymentIntentId: string): Promise<boolean> {
  if (!b.engineer_profile_id) return false
  const { startHour, spanHours } = bookingSpan(b.session_time, b.duration_hours)
  const statements = [
    db
      .prepare(
        `UPDATE bookings SET status = 'confirmed', cancel_reason = NULL, stripe_payment_intent_id = ?, payment_method = 'stripe', updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status = 'cancelled' AND cancel_reason = 'checkout_expired'
           AND NOT EXISTS (SELECT 1 FROM bookings o WHERE ${overlapSql('o')} AND o.id != ?)`
      )
      .bind(paymentIntentId, b.id, b.engineer_profile_id, b.session_date, startHour + spanHours, startHour, b.id)
  ]
  if (b.credit_applied_cents > 0 && b.customer_user_id) {
    statements.push(creditDebitStatement(db, b.customer_user_id, b.id, b.credit_applied_cents))
  }
  const results = await db.batch(statements)
  return (results[0]?.meta?.changes ?? 0) > 0
}

/** Releases an unpaid booking's slot (abandoned/expired/failed checkout). */
export async function cancelPendingBooking(db: D1Database, bookingId: number, reason: 'checkout_expired' | 'checkout_failed'): Promise<boolean> {
  const r = await db
    .prepare(`UPDATE bookings SET status = 'cancelled', cancel_reason = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'pending_payment'`)
    .bind(reason, bookingId)
    .run()
  return (r.meta?.changes ?? 0) > 0
}

export async function getBookingsByUserId(db: D1Database, userId: number): Promise<Booking[]> {
  const { results } = await db
    .prepare('SELECT * FROM bookings WHERE customer_user_id = ? ORDER BY session_date DESC, session_time DESC LIMIT 200')
    .bind(userId)
    .all()
  return (results as unknown as Booking[]) || []
}

// Allowed manual status changes (engineer dashboard and admin). Anything else is
// refused, so a stale form / double click can never e.g. "complete" a booking twice
// (which used to re-run referral rewards and package-hour deduction).
export const BOOKING_TRANSITIONS: Record<string, string[]> = {
  confirmed: ['pending_approval'],
  rejected: ['pending_approval'],
  completed: ['confirmed'],
  cancelled: ['pending_payment', 'pending_approval', 'confirmed']
}

/**
 * Guarded status change. Returns true only if THIS call moved the booking. When a
 * booking that reserved package hours is cancelled/rejected, the hours go back to the
 * package in the same batch (exactly once: package_hours_reserved flips to 0).
 */
export async function transitionBookingStatus(db: D1Database, bookingId: number, to: string, adminNotes?: string): Promise<boolean> {
  const from = BOOKING_TRANSITIONS[to]
  if (!from) return false
  const placeholders = from.map(() => '?').join(', ')
  const statements = [
    db
      .prepare(
        `UPDATE bookings SET status = ?, admin_notes = COALESCE(?, admin_notes), updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status IN (${placeholders})`
      )
      .bind(to, adminNotes || null, bookingId, ...from)
  ]
  if (to === 'cancelled' || to === 'rejected') {
    statements.push(
      db
        .prepare(
          `UPDATE package_purchases SET
             hours_remaining = hours_remaining + (SELECT duration_hours FROM bookings WHERE id = ?),
             status = CASE WHEN status = 'depleted' THEN 'active' ELSE status END,
             updated_at = CURRENT_TIMESTAMP
           WHERE id = (SELECT package_purchase_id FROM bookings WHERE id = ? AND package_hours_reserved = 1 AND status IN ('cancelled', 'rejected'))`
        )
        .bind(bookingId, bookingId),
      db
        .prepare(`UPDATE bookings SET package_hours_reserved = 0 WHERE id = ? AND package_hours_reserved = 1 AND status IN ('cancelled', 'rejected')`)
        .bind(bookingId)
    )
  }
  const results = await db.batch(statements)
  return (results[0]?.meta?.changes ?? 0) > 0
}

export async function updateBookingStatus(
  db: D1Database,
  bookingId: number,
  status: string,
  adminNotes?: string
) {
  await db
    .prepare(
      `UPDATE bookings SET status = ?, admin_notes = COALESCE(?, admin_notes), updated_at = CURRENT_TIMESTAMP WHERE id = ?`
    )
    .bind(status, adminNotes || null, bookingId)
    .run()
}
