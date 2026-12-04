import type { Booking } from '../types'

// Phase 3 M5: no more Cash App deposit step. The customer lands here straight from
// Stripe Checkout's success_url. Stripe's webhook (src/routes/stripe-webhook.ts) is
// what actually flips the booking to "confirmed" — usually within a second or two —
// so this page shows a short "confirming payment" state that self-refreshes if the
// webhook hasn't landed yet by the time the customer's browser redirects back.
export function ConfirmationPage({
  booking,
  engineerDisplay,
  pollUrl,
  privateUrl
}: {
  booking: Booking
  engineerDisplay: { name: string; cashappHandle: string | null; photoUrl: string | null }
  pollUrl: string
  privateUrl: string
}) {
  const paid = booking.status !== 'pending_payment'
  const released = booking.status === 'cancelled' && (booking.cancel_reason === 'checkout_expired' || booking.cancel_reason === 'checkout_failed')

  return (
    <div class="max-w-xl mx-auto px-5 py-16">
      <div class="text-center mb-8">
        <div class="w-14 h-14 rounded-full bg-gold/15 flex items-center justify-center text-gold text-2xl mx-auto mb-4">
          <i class={`fa-solid ${paid ? 'fa-circle-check' : 'fa-spinner fa-spin'}`}></i>
        </div>
        <h1 class="font-display text-3xl font-bold">{released ? 'Checkout not completed' : paid ? 'Booking Confirmed!' : 'Confirming Payment...'}</h1>
        <p class="text-muted mt-3">Booking #{booking.id} — {booking.session_date} @ {booking.session_time}</p>
        <p class="text-muted text-sm mt-1">with {engineerDisplay.name}</p>
      </div>

      {released ? (
        <div class="bg-wine/10 border border-wine/30 rounded-2xl p-7 mb-8 text-center">
          <p class="text-cream/80">Payment wasn't completed, so this time was released and nothing was charged.</p>
          {booking.engineer_profile_id != null && (
            <a href={`/book/${booking.engineer_profile_id}`} class="inline-block mt-4 text-sm font-semibold bg-gold hover:bg-gold-light text-ink px-5 py-2.5 rounded-full transition">
              Book again
            </a>
          )}
        </div>
      ) : paid ? (
        <div class="bg-emerald-500/10 border border-emerald-500/30 rounded-2xl p-7 mb-8 text-center">
          <p class="text-emerald-400 font-semibold mb-2">
            <i class="fa-solid fa-check mr-2"></i>Payment received
          </p>
          <div class="text-2xl font-bold text-cream mb-1">${booking.price_amount}</div>
          <p class="text-xs text-muted mb-1">{booking.price_breakdown}</p>
          <p class="text-sm text-cream/70 mt-4">
            You're all set — {engineerDisplay.name.split(' ')[0]} has been notified and your session is confirmed.
          </p>
        </div>
      ) : (
        <div
          id="confirming-box"
          class="bg-gold/10 border border-gold/30 rounded-2xl p-7 mb-8 text-center"
          data-poll-url={pollUrl}
        >
          <p class="text-cream/80 mb-2">
            <i class="fa-solid fa-clock mr-2 text-gold"></i>
            Stripe is finalizing your payment — this usually takes just a moment.
          </p>
          <div class="text-2xl font-bold text-cream mb-1">${booking.price_amount}</div>
          <p class="text-xs text-muted">{booking.price_breakdown}</p>
        </div>
      )}

      <div class="bg-surface border border-gold/20 rounded-2xl p-5 mb-6 text-sm">
        <p class="text-cream font-semibold mb-1">
          <i class="fa-solid fa-key text-gold mr-2"></i>Save your private booking link
        </p>
        <p class="text-muted mb-3">
          This link opens your booking, files from your engineer, and messages. Bookmark it and don't share it.
        </p>
        <code class="block text-xs bg-ink border border-gold/20 rounded-lg px-3 py-2 text-gold break-all select-all">{privateUrl}</code>
      </div>

      {!paid && !released && (
        <script
          dangerouslySetInnerHTML={{
            __html: `
            // Poll our own status endpoint briefly in case the Stripe webhook hasn't
            // landed yet by the time the browser redirects back from Checkout.
            (function () {
              var box = document.getElementById('confirming-box')
              if (!box) return
              var pollUrl = box.getAttribute('data-poll-url')
              var attempts = 0
              var interval = setInterval(function () {
                attempts++
                fetch(pollUrl, { credentials: 'same-origin' })
                  .then(function (r) { return r.json() })
                  .then(function (data) {
                    if (data.status && data.status !== 'pending_payment') {
                      clearInterval(interval)
                      window.location.reload()
                    }
                  })
                  .catch(function () {})
                if (attempts >= 15) clearInterval(interval)
              }, 2000)
            })()
          `
          }}
        ></script>
      )}
    </div>
  )
}
