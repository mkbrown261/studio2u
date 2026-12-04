import type { PackagePurchase } from '../lib/db-packages'

// Mirrors pages/confirmation.tsx's poll-until-paid pattern for a package purchase.
export function PackageConfirmationPage({
  purchase,
  engineerName,
  pollUrl,
  bookUrl,
  privateUrl
}: {
  purchase: PackagePurchase
  engineerName: string
  pollUrl: string
  bookUrl: string
  privateUrl: string
}) {
  const paid = purchase.status !== 'pending_payment'

  return (
    <div class="max-w-xl mx-auto px-5 py-16">
      <div class="text-center mb-8">
        <div class="w-14 h-14 rounded-full bg-gold/15 flex items-center justify-center text-gold text-2xl mx-auto mb-4">
          <i class={`fa-solid ${paid ? 'fa-circle-check' : 'fa-spinner fa-spin'}`}></i>
        </div>
        <h1 class="font-display text-3xl font-bold">{cancelled ? 'Purchase Not Completed' : paid ? 'Package Purchased!' : 'Confirming Payment...'}</h1>
        <p class="text-muted mt-3">with {engineerName}</p>
      </div>

      {cancelled ? (
        <div class="bg-wine/10 border border-wine/30 rounded-2xl p-7 mb-8 text-center text-cream/80">
          This purchase wasn't completed, so nothing was charged.
        </div>
      ) : paid ? (
        <div class="bg-emerald-500/10 border border-emerald-500/30 rounded-2xl p-7 mb-8 text-center">
          <p class="text-emerald-400 font-semibold mb-2">
            <i class="fa-solid fa-check mr-2"></i>Payment received
          </p>
          <div class="text-2xl font-bold text-cream mb-1">{purchase.hours_total} hours</div>
          <p class="text-xs text-muted mb-1">${(purchase.price_paid_cents / 100).toFixed(2)} paid</p>
          <p class="text-sm text-cream/70 mt-4">
            You're all set — book a session with {engineerName.split(' ')[0]} anytime and choose "Use my package" to redeem hours.
          </p>
          <a href={bookUrl} class="inline-block mt-5 text-sm font-semibold bg-gold hover:bg-gold-light text-ink px-5 py-2.5 rounded-full transition">
            Book a session with my package
          </a>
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
          <div class="text-2xl font-bold text-cream mb-1">${(purchase.price_paid_cents / 100).toFixed(2)}</div>
          <p class="text-xs text-muted">{purchase.hours_total} hours</p>
        </div>
      )}

      {paid && (
        <div class="text-center mb-6">
          <a href={bookUrl} class="inline-block text-sm font-semibold bg-gold hover:bg-gold-light text-ink px-5 py-2.5 rounded-full transition">
            Book a session with my package
          </a>
        </div>
      )}
      <div class="bg-surface border border-gold/20 rounded-2xl p-5 mb-6 text-sm">
        <p class="text-cream font-semibold mb-1">
          <i class="fa-solid fa-key text-gold mr-2"></i>Save your private package link
        </p>
        <p class="text-muted mb-3">
          Open this link (or sign in to the account you bought with) to redeem your hours. Bookmark it and don't share it.
        </p>
        <code class="block text-xs bg-ink border border-gold/20 rounded-lg px-3 py-2 text-gold break-all select-all">{privateUrl}</code>
      </div>

      {!paid && (
        <script
          dangerouslySetInnerHTML={{
            __html: `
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
