import type { Booking } from '../types'
import type { ProjectFile } from '../lib/db-projects'

const STATUS_STYLES: Record<string, string> = {
  pending_payment: 'bg-muted/20 text-muted border-muted/30',
  pending_approval: 'bg-gold/15 text-gold border-gold/30',
  confirmed: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  completed: 'bg-blue-500/15 text-blue-400 border-blue-500/30',
  cancelled: 'bg-wine/15 text-wine-light border-wine/30',
  rejected: 'bg-red-500/15 text-red-400 border-red-500/30'
}

const STATUS_LABELS: Record<string, string> = {
  pending_payment: 'Pending Payment',
  pending_approval: 'Pending Approval',
  confirmed: 'Confirmed',
  completed: 'Completed',
  cancelled: 'Cancelled',
  rejected: 'Rejected'
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${bytes} B`
}

export function StatusPage({
  bookings,
  tokens,
  mode,
  notice,
  emailEnabled,
  projectFilesByBooking,
  unreadMessageCounts
}: {
  bookings: Booking[]
  tokens: Record<number, string>
  mode: 'account' | 'single' | 'lookup'
  notice?: string
  emailEnabled?: boolean
  projectFilesByBooking?: Record<number, { projectName: string; files: ProjectFile[] }[]>
  unreadMessageCounts?: Record<number, number>
}) {
  const q = (id: number) => `t=${encodeURIComponent(tokens[id] || '')}`
  const withT = (id: number, path: string) => `${path}?${q(id)}`
  return (
    <div class="max-w-3xl mx-auto px-5 py-16">
      <div class="text-center mb-10">
        <p class="text-gold text-xs font-semibold uppercase tracking-[0.2em] mb-3">My Bookings</p>
        <h1 class="font-display text-3xl md:text-4xl font-bold">
          {mode === 'single' ? 'Your booking' : 'Check your session status'}
        </h1>
        {mode === 'account' && <p class="text-muted mt-3">Bookings made while signed in to this account.</p>}
      </div>

      {notice && (
        <div class="bg-gold/10 border border-gold/30 rounded-xl px-4 py-3 mb-6 text-sm text-cream/90">
          <i class="fa-solid fa-circle-info text-gold mr-2"></i>
          {notice}
        </div>
      )}

      {mode === 'lookup' && (
        <div class="bg-surface border border-gold/10 rounded-2xl p-6 mb-6">
          <p class="text-sm text-cream/90 mb-4">
            For your privacy, a booking opens only from its <b>private link</b> (shown on your confirmation page after
            checkout), or when you're <a href="/login" class="text-gold hover:underline">signed in</a> to the account you
            booked with.
          </p>
          {emailEnabled ? (
            <form method="POST" action="/status/send-links" class="flex flex-col sm:flex-row gap-3">
              <input
                type="email"
                name="email"
                required
                placeholder="Email you booked with"
                class="flex-1 min-w-0 w-full bg-ink border border-gold/20 rounded-full px-5 py-3 text-cream focus:outline-none focus:border-gold"
              />
              <button type="submit" class="bg-gold hover:bg-gold-light text-ink font-semibold px-6 py-3 rounded-full transition shrink-0">
                Email me my links
              </button>
            </form>
          ) : (
            <p class="text-sm text-muted">
              Lost your link? Email <span class="text-gold">booking@studio2u.com</span> from the address you booked with and
              we'll resend it.
            </p>
          )}
        </div>
      )}

      <div class="flex items-start gap-3 text-xs text-muted bg-surface border border-gold/10 rounded-xl px-4 py-3 mb-10">
        <i class="fa-solid fa-shield-halved text-gold mt-0.5"></i>
        <span>Every session booked through Studio2U is covered by our <a href="/refund-policy" class="text-gold hover:underline">Refund &amp; Cancellation Policy</a> — payment is held securely and only released per that policy, whether or not anything goes as planned.</span>
      </div>

      {mode === 'account' && bookings.length === 0 && (
        <div class="text-center py-16 text-muted bg-surface border border-gold/10 rounded-2xl">
          <i class="fa-solid fa-calendar text-3xl mb-4"></i>
          <p>No bookings on this account yet. Bookings made as a guest open from their private link.</p>
        </div>
      )}

      {bookings.length > 0 && (
        <div class="space-y-4">
          {bookings.map((b) => (
            <div class="bg-surface border border-gold/10 rounded-2xl p-6">
              <div class="flex items-start justify-between gap-4 mb-3">
                <div>
                  <div class="font-display text-lg font-bold">{b.session_date} @ {b.session_time}</div>
                  <div class="text-sm text-muted mt-1">{b.duration_hours} hours · <span class="capitalize">{b.location_type}</span></div>
                </div>
                <span class={`text-xs font-semibold px-3 py-1 rounded-full border whitespace-nowrap ${STATUS_STYLES[b.status]}`}>
                  {STATUS_LABELS[b.status]}
                </span>
              </div>

              {b.status === 'pending_payment' && (
                <div class="text-sm text-muted bg-ink/50 rounded-xl px-4 py-3 mt-3">
                  <i class="fa-solid fa-hourglass-half mr-2 text-gold"></i>
                  Waiting on payment for this booking (${b.price_amount}). If you closed the Stripe checkout page before finishing, the time is released after about an hour. Just book again.
                </div>
              )}

              {b.status === 'pending_approval' && (
                <div class="text-sm text-muted bg-ink/50 rounded-xl px-4 py-3 mt-3">
                  <i class="fa-solid fa-hourglass-half mr-2 text-gold"></i>
                  We've received your payment proof — your booking will be confirmed shortly.
                </div>
              )}

              {b.status === 'confirmed' && (
                <div class="text-sm text-emerald-400 bg-emerald-500/10 rounded-xl px-4 py-3 mt-3">
                  <i class="fa-solid fa-circle-check mr-2"></i>
                  You're all set! Your engineer will see you on {b.session_date} at {b.session_time}.
                </div>
              )}

              {b.status === 'completed' && b.reviewed !== 1 && b.engineer_profile_id != null && (
                <div class="bg-gold/10 border border-gold/30 rounded-xl px-5 py-4 mt-3">
                  <p class="text-sm text-cream/80 mb-3">
                    <i class="fa-solid fa-microphone-lines text-gold mr-1"></i> How did your session go? Leave a review for your engineer.
                  </p>
                  <a
                    href={withT(b.id, `/review/${b.id}`)}
                    class="inline-flex items-center gap-2 bg-gold hover:bg-gold-light text-ink font-semibold text-sm px-5 py-2.5 rounded-full transition"
                  >
                    Leave a Review <i class="fa-solid fa-arrow-right text-xs"></i>
                  </a>
                </div>
              )}

              {b.status === 'completed' && b.engineer_profile_id != null && (
                <div class="mt-3">
                  <a
                    href={`/book/${b.engineer_profile_id}`}
                    class="inline-flex items-center gap-2 border border-gold/30 hover:bg-gold/10 text-cream font-semibold text-sm px-5 py-2.5 rounded-full transition"
                  >
                    <i class="fa-solid fa-rotate-right text-xs"></i> Book This Engineer Again
                  </a>
                </div>
              )}

              {projectFilesByBooking && projectFilesByBooking[b.id] && (
                <div class="bg-ink/50 border border-gold/20 rounded-xl px-4 py-4 mt-3">
                  <p class="text-sm text-cream font-medium mb-3">
                    <i class="fa-solid fa-folder-open text-gold mr-1.5"></i> Files from your engineer
                  </p>
                  <div class="space-y-3">
                    {projectFilesByBooking[b.id].map((entry) => (
                      <div>
                        <div class="text-xs text-muted uppercase tracking-wide mb-1.5">{entry.projectName}</div>
                        <div class="space-y-1.5">
                          {entry.files.map((f) => (
                            <a
                              href={withT(b.id, `/status/projects/${b.id}/files/${f.id}`)}
                              class="flex items-center justify-between gap-3 bg-surface hover:bg-surface/70 border border-gold/10 rounded-lg px-3 py-2.5 text-sm transition"
                            >
                              <span class="truncate text-cream">{f.relative_path || f.file_name}</span>
                              <span class="text-xs text-gold shrink-0"><i class="fa-solid fa-download mr-1"></i>{formatBytes(f.size_bytes)}</span>
                            </a>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {(b.status === 'confirmed' || b.status === 'completed') && (
                <div class="mt-3 flex items-center gap-4">
                  <a
                    href={withT(b.id, `/status/messages/${b.id}`)}
                    class="inline-flex items-center gap-1.5 text-xs text-gold hover:underline"
                  >
                    <i class="fa-solid fa-message text-[10px]"></i> Message Engineer
                    {unreadMessageCounts && unreadMessageCounts[b.id] > 0 && (
                      <span class="inline-flex items-center justify-center bg-wine text-cream text-[10px] font-bold rounded-full w-4 h-4">
                        {unreadMessageCounts[b.id]}
                      </span>
                    )}
                  </a>
                  <a
                    href={withT(b.id, `/disputes/new/${b.id}`)}
                    class="inline-flex items-center gap-1.5 text-xs text-muted hover:text-gold transition"
                  >
                    <i class="fa-solid fa-flag text-[10px]"></i> Report a Problem
                  </a>
                </div>
              )}

              {b.status === 'cancelled' && (b.cancel_reason === 'checkout_expired' || b.cancel_reason === 'checkout_failed') && (
                <div class="text-sm text-muted bg-ink/50 rounded-xl px-4 py-3 mt-3">
                  Payment wasn't completed, so this time was released. Nothing was charged.
                </div>
              )}

              <div class="text-xs text-muted mt-3">
                Booking #{b.id} · ${b.price_amount} · {b.genre || 'No genre specified'}
                {mode === 'account' && (
                  <>
                    {' · '}
                    <a href={`/status/b/${b.id}?${q(b.id)}`} class="text-gold hover:underline">Private link</a>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
