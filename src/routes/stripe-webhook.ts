// Stripe webhook handler — Phase 3 M5.
//
// This is what actually confirms a booking now that Cash App's manual
// "screenshot -> engineer eyeballs it -> approves" step is gone. Stripe calls this
// endpoint the moment a Checkout Session finishes (checkout.session.completed) or a
// PaymentIntent succeeds; we verify the signature, look up the booking by its stored
// Checkout Session id, and flip it straight to 'confirmed'.
//
// Also handles the ENGINEER SUBSCRIPTION (Free/Pro/Elite) lifecycle — see
// lib/subscriptions.ts and lib/stripe.ts's createSubscriptionCheckoutSession. This is a
// separate mode='subscription' Checkout flow on the platform's own Stripe account (not
// Connect), so it gets its own event cases below rather than being folded into the
// booking-payment case.
//
// Raw body handling: signature verification needs the exact bytes Stripe signed, so
// this route reads the body with c.req.text() BEFORE anything else touches it (per
// Hono's own Stripe webhook example) — never c.req.json() first.

import { Hono } from 'hono'
import type { AppEnv } from '../types'
import { getStripeClient, refundBookingPayment } from '../lib/stripe'
import {
  getBookingByCheckoutSessionId,
  markBookingPaid,
  reinstateExpiredBooking,
  cancelPendingBooking
} from '../lib/db'
import {
  getEngineerByStripeSubscriptionId,
  setEngineerSubscription,
  scheduleSubscriptionDowngrade
} from '../lib/db-engineers'
import {
  getPackagePurchaseByCheckoutSessionId,
  markPackagePurchasePaid,
  cancelPendingPackagePurchase,
  reinstateExpiredPackagePurchase
} from '../lib/db-packages'
import { logAuditEvent } from '../lib/audit-log'
import { logJson, errorFields, notifyOps } from '../lib/ops'

export const stripeWebhookRoutes = new Hono<AppEnv>()

// Stripe's API version pinned by this SDK build (2026-07-29.dahlia) moved
// current_period_end off the top-level Subscription object and onto each
// subscription item instead (multi-item subscriptions can each have their own
// billing period). We only ever put one item on a subscription, so item[0] is it.
function currentPeriodEndIso(subscription: {
  items?: { data?: Array<{ current_period_end?: number }> }
}): string | null {
  const unixSeconds = subscription.items?.data?.[0]?.current_period_end
  return typeof unixSeconds === 'number' ? new Date(unixSeconds * 1000).toISOString() : null
}

stripeWebhookRoutes.post('/api/stripe/webhook', async (c) => {
  const secretKey = c.env.STRIPE_SECRET_KEY
  const webhookSecret = c.env.STRIPE_WEBHOOK_SECRET

  if (!secretKey || !webhookSecret) {
    console.error('Stripe webhook received but STRIPE_SECRET_KEY/STRIPE_WEBHOOK_SECRET not configured.')
    return c.text('Stripe not configured', 500)
  }

  const signature = c.req.header('stripe-signature')
  if (!signature) {
    return c.text('Missing stripe-signature header', 400)
  }

  const stripe = getStripeClient(secretKey)
  const body = await c.req.text()

  let event
  try {
    event = await stripe.webhooks.constructEventAsync(body, signature, webhookSecret)
  } catch (err) {
    console.error('Stripe webhook signature verification failed', err)
    return c.text('Invalid signature', 400)
  }

  // Dedupe (#6): Stripe delivers at-least-once. Events we already finished are
  // acknowledged without re-running. The row is written only AFTER the handler
  // succeeds, so a failed attempt is retried by Stripe; every handler below is also
  // idempotent on its own, so a concurrent duplicate is harmless.
  const seen = await c.env.DB.prepare('SELECT id FROM stripe_events WHERE id = ?').bind(event.id).first().catch(() => null)
  if (seen) return c.text('', 200)

  try {
    switch (event.type) {
      case 'checkout.session.expired':
      case 'checkout.session.async_payment_failed': {
        // #4: abandoned checkout. Release the slot / purchase right away instead of
        // holding it forever. Only ever touches rows that are still unpaid.
        const session = event.data.object as { id: string; mode: string; metadata: Record<string, string> | null }
        if (session.mode !== 'payment') break
        const reason = event.type === 'checkout.session.expired' ? 'checkout_expired' : 'checkout_failed'
        if (session.metadata?.package_purchase_id) {
          const purchase = await getPackagePurchaseByCheckoutSessionId(c.env.DB, session.id)
          if (purchase) await cancelPendingPackagePurchase(c.env.DB, purchase.id, reason)
          break
        }
        const booking = await getBookingByCheckoutSessionId(c.env.DB, session.id)
        if (booking && (await cancelPendingBooking(c.env.DB, booking.id, reason))) {
          logJson('info', 'booking.checkout_released', { bookingId: booking.id, reason })
        }
        break
      }

      case 'checkout.session.async_payment_succeeded':
      case 'checkout.session.completed': {
        const session = event.data.object as {
          id: string
          mode: string
          payment_intent: string | null
          payment_status: string
          subscription: string | null
          metadata: Record<string, string> | null
        }

        // Two totally different Checkout flows share this one event type — branch on
        // `mode` first. mode='payment' is a booking; mode='subscription' is an
        // engineer Pro/Elite subscription purchase.
        if (session.mode === 'subscription') {
          // Don't act on the tier here at all — customer.subscription.updated fires
          // right alongside this with the authoritative, fully-populated Subscription
          // object (status, current_period_end, etc). Acting on BOTH events would just
          // mean duplicate work for no benefit, so subscription tier changes are
          // handled entirely in the 'customer.subscription.updated' case below.
          break
        }

        if (session.payment_status !== 'paid') break

        // Packages share this same mode='payment' Checkout flow (see
        // createPackageCheckoutSession in lib/stripe.ts) but are a completely separate
        // record from a booking — check for a package purchase first via its own
        // metadata tag before falling through to the normal booking lookup.
        if (session.metadata?.package_purchase_id) {
          const purchaseId = parseInt(session.metadata.package_purchase_id, 10)
          const purchase = await getPackagePurchaseByCheckoutSessionId(c.env.DB, session.id)
          if (!purchase) {
            console.error(`Stripe webhook: no package purchase found for checkout session ${session.id}`)
            break
          }
          const pi = typeof session.payment_intent === 'string' ? session.payment_intent : ''
          // Idempotent: only flips a still-unpaid purchase. A payment that lands after
          // we expired the checkout reactivates it (package hours are not slot-bound).
          if (purchase.status === 'pending_payment') {
            await markPackagePurchasePaid(c.env.DB, purchaseId, pi)
          } else if (purchase.status === 'cancelled' && purchase.cancel_reason === 'checkout_expired') {
            await reinstateExpiredPackagePurchase(c.env.DB, purchaseId, pi)
            logJson('warn', 'package.late_payment_reinstated', { purchaseId })
          }
          break
        }

        const booking = await getBookingByCheckoutSessionId(c.env.DB, session.id)
        if (!booking) {
          console.error(`Stripe webhook: no booking found for checkout session ${session.id}`)
          break
        }
        const paymentIntentId = typeof session.payment_intent === 'string' ? session.payment_intent : ''

        // Idempotent + atomic: confirms only a still-unpaid booking and debits any
        // applied credit in the same D1 batch (at most one debit per booking).
        if (booking.status === 'pending_payment') {
          await markBookingPaid(c.env.DB, booking, { paymentIntentId })
        } else if (booking.status === 'cancelled' && booking.cancel_reason === 'checkout_expired') {
          // Payment arrived after we released the slot (delayed delivery / race with
          // the expiry sweep). Reinstate only if nobody took the slot meanwhile;
          // otherwise refund automatically so the customer is never charged for a
          // session they cannot have.
          if (await reinstateExpiredBooking(c.env.DB, booking, paymentIntentId)) {
            logJson('warn', 'booking.late_payment_reinstated', { bookingId: booking.id })
          } else if (paymentIntentId) {
            const refund = await refundBookingPayment(getStripeClient(secretKey), {
              paymentIntentId,
              idempotencyKey: `late-payment-refund-${booking.id}`
            })
            await logAuditEvent(c.env.DB, {
              actorType: 'admin',
              actorId: 'system',
              action: 'booking.late_payment_refunded',
              targetType: 'booking',
              targetId: booking.id,
              metadata: { refundId: refund.refundId, paymentIntentId }
            })
            logJson('warn', 'booking.late_payment_refunded', { bookingId: booking.id, refundId: refund.refundId })
            await notifyOps(c.env, 'Studio2U: late payment refunded', `Booking #${booking.id} was paid after its slot was released and rebooked. Refund ${refund.refundId} issued automatically.`)
          }
        }
        break
      }

      // Fires on subscription creation AND every later change (renewal, plan swap,
      // Billing Portal cancel-at-period-end toggle). This is the single source of
      // truth for "what tier is this engineer on right now" — we deliberately don't
      // try to infer anything from checkout.session.completed for subscriptions (see
      // above).
      case 'customer.subscription.updated':
      case 'customer.subscription.created': {
        const subscription = event.data.object as {
          id: string
          status: string
          cancel_at_period_end: boolean
          metadata: Record<string, string> | null
          items?: { data?: Array<{ current_period_end?: number }> }
        }

        const engineerProfileId = subscription.metadata?.engineer_profile_id
          ? parseInt(subscription.metadata.engineer_profile_id, 10)
          : null
        if (!engineerProfileId || Number.isNaN(engineerProfileId)) {
          console.error(`Stripe webhook: subscription ${subscription.id} has no engineer_profile_id metadata`)
          break
        }

        const tier = subscription.metadata?.tier === 'elite' ? 'elite' : subscription.metadata?.tier === 'pro' ? 'pro' : null
        const period = subscription.metadata?.period === 'annual' ? 'annual' : 'monthly'
        const periodEnd = currentPeriodEndIso(subscription)

        if (!tier) {
          console.error(`Stripe webhook: subscription ${subscription.id} metadata missing/invalid tier`)
          break
        }

        if (subscription.cancel_at_period_end) {
          // Portal cancellation: keep current (paid) tier's benefits active until
          // period end, then drop to Free. We do NOT flip subscription_tier here —
          // scheduleSubscriptionDowngrade only sets the pending_tier + cancel flag;
          // the actual downgrade happens via customer.subscription.deleted (below) or
          // the lazy applyScheduledDowngradeIfDue safety net on dashboard load.
          await scheduleSubscriptionDowngrade(c.env.DB, engineerProfileId, {
            pendingTier: 'free',
            periodEnd
          })
        } else if (subscription.status === 'active' || subscription.status === 'trialing') {
          await setEngineerSubscription(c.env.DB, engineerProfileId, {
            tier,
            billingPeriod: period,
            status: subscription.status,
            subscriptionId: subscription.id,
            periodEnd
          })
        } else if (subscription.status === 'past_due' || subscription.status === 'unpaid') {
          // Payment failing — keep the tier as-is (Stripe/the Portal will keep retrying
          // per the platform's dunning settings) but record the status so it's visible
          // on the engineer's own subscription page if we ever want to surface it.
          await setEngineerSubscription(c.env.DB, engineerProfileId, {
            tier,
            billingPeriod: period,
            status: subscription.status,
            subscriptionId: subscription.id,
            periodEnd
          })
        }
        break
      }

      // Stripe itself has fully ended the subscription (final state after
      // cancel-at-period-end actually elapses, or an immediate admin-side cancel).
      // Drop straight to Free now rather than waiting on the lazy dashboard-load
      // safety net.
      case 'customer.subscription.deleted': {
        const subscription = event.data.object as { id: string; metadata: Record<string, string> | null }
        const metaId = subscription.metadata?.engineer_profile_id
          ? parseInt(subscription.metadata.engineer_profile_id, 10)
          : null

        // Prefer metadata (cheap, no extra lookup); fall back to matching by the
        // stored stripe_subscription_id in case metadata is ever missing.
        let targetId: number | null = metaId && !Number.isNaN(metaId) ? metaId : null
        if (!targetId) {
          const profile = await getEngineerByStripeSubscriptionId(c.env.DB, subscription.id)
          targetId = profile?.id ?? null
        }
        if (!targetId) {
          console.error(`Stripe webhook: subscription.deleted ${subscription.id} — could not resolve engineer_profile_id`)
          break
        }

        await setEngineerSubscription(c.env.DB, targetId, {
          tier: 'free',
          billingPeriod: null,
          status: null,
          subscriptionId: null,
          periodEnd: null
        })
        break
      }

      default:
        break
    }
    await c.env.DB.prepare('INSERT OR IGNORE INTO stripe_events (id, type) VALUES (?, ?)').bind(event.id, event.type).run().catch(() => {})
    return c.text('', 200)
  } catch (err) {
    // Return 500 so Stripe retries with its own exponential backoff (for up to ~3
    // days). Safe now that every handler above is idempotent. Previously this
    // returned 200, which silently dropped the event: a paid booking could stay
    // unconfirmed forever after a transient D1 error.
    logJson('error', 'stripe.webhook_failed', { eventId: event.id, type: event.type, ...errorFields(err) })
    await notifyOps(c.env, 'Studio2U: Stripe webhook failed', `${event.type} ${event.id} failed and will be retried by Stripe. Check Workers logs for stripe.webhook_failed.`)
    return c.text('Handler error', 500)
  }
})
