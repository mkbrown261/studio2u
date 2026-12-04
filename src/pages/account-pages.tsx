// Password reset + account security pages (#7). Plain server-rendered forms; CSRF is
// covered by the global csrf() middleware.

const input = 'w-full bg-ink border border-gold/20 rounded-lg px-4 py-3 text-cream focus:outline-none focus:border-gold'
const btn = 'w-full bg-gold hover:bg-gold-light text-ink font-semibold py-3 rounded-lg transition'

function Shell({ title, icon, children }: { title: string; icon: string; children: any }) {
  return (
    <div class="max-w-md mx-auto px-5 py-16">
      <div class="text-center mb-8">
        <div class="w-14 h-14 rounded-full bg-gold/10 flex items-center justify-center text-gold text-2xl mx-auto mb-4">
          <i class={`fa-solid ${icon}`}></i>
        </div>
        <h1 class="font-display text-2xl font-bold">{title}</h1>
      </div>
      {children}
    </div>
  )
}

const Alert = ({ kind, text }: { kind: 'error' | 'ok'; text?: string }) =>
  text ? (
    <div
      class={
        kind === 'error'
          ? 'bg-wine/20 border border-wine/40 text-wine-light text-sm rounded-lg px-4 py-3'
          : 'bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-sm rounded-lg px-4 py-3'
      }
    >
      {text}
    </div>
  ) : null

export function ForgotPasswordPage({ sent, emailEnabled, error }: { sent?: boolean; emailEnabled: boolean; error?: string }) {
  return (
    <Shell title="Reset your password" icon="fa-key">
      <form method="POST" action="/forgot-password" class="bg-surface border border-gold/10 rounded-2xl p-7 space-y-4">
        <Alert kind="error" text={error} />
        <Alert kind="ok" text={sent ? "If that email has a Studio2U account, we've sent a reset link. It works once, for 60 minutes." : undefined} />
        {emailEnabled ? (
          <>
            <div>
              <label class="block text-sm font-medium text-muted mb-2">Email</label>
              <input type="email" name="email" required maxlength={254} autofocus class={input} />
            </div>
            <button type="submit" class={btn}>Email me a reset link</button>
          </>
        ) : (
          <p class="text-sm text-muted">
            Email <span class="text-gold">booking@studio2u.com</span> from your account's email address and we'll send you a one-time
            reset link.
          </p>
        )}
        <p class="text-center text-sm"><a href="/login" class="text-muted hover:text-gold">Back to log in</a></p>
      </form>
    </Shell>
  )
}

export function ResetPasswordPage({ token, error, invalid }: { token: string; error?: string; invalid?: boolean }) {
  return (
    <Shell title="Choose a new password" icon="fa-lock">
      {invalid ? (
        <div class="bg-surface border border-gold/10 rounded-2xl p-7 text-center space-y-4">
          <p class="text-muted">This reset link is invalid, already used, or expired.</p>
          <a href="/forgot-password" class="text-gold hover:underline">Get a new link</a>
        </div>
      ) : (
        <form method="POST" action={`/reset-password/${token}`} class="bg-surface border border-gold/10 rounded-2xl p-7 space-y-4">
          <Alert kind="error" text={error} />
          <div>
            <label class="block text-sm font-medium text-muted mb-2">New password (8+ characters)</label>
            <input type="password" name="password" required minlength={8} maxlength={1024} autocomplete="new-password" class={input} />
          </div>
          <div>
            <label class="block text-sm font-medium text-muted mb-2">Repeat new password</label>
            <input type="password" name="password2" required minlength={8} maxlength={1024} autocomplete="new-password" class={input} />
          </div>
          <p class="text-xs text-muted">Saving signs you out on every other device.</p>
          <button type="submit" class={btn}>Save new password</button>
        </form>
      )}
    </Shell>
  )
}

export function AccountSecurityPage({ email, sessionCount, error, ok }: { email: string; sessionCount: number; error?: string; ok?: string }) {
  return (
    <Shell title="Password & sessions" icon="fa-shield-halved">
      <div class="space-y-6">
        <Alert kind="error" text={error} />
        <Alert kind="ok" text={ok} />
        <form method="POST" action="/account/password" class="bg-surface border border-gold/10 rounded-2xl p-7 space-y-4">
          <h2 class="font-display text-lg font-bold">Change password</h2>
          <p class="text-xs text-muted">Signed in as {email}</p>
          <div>
            <label class="block text-sm font-medium text-muted mb-2">Current password</label>
            <input type="password" name="current" required maxlength={1024} autocomplete="current-password" class={input} />
          </div>
          <div>
            <label class="block text-sm font-medium text-muted mb-2">New password (8+ characters)</label>
            <input type="password" name="password" required minlength={8} maxlength={1024} autocomplete="new-password" class={input} />
          </div>
          <div>
            <label class="block text-sm font-medium text-muted mb-2">Repeat new password</label>
            <input type="password" name="password2" required minlength={8} maxlength={1024} autocomplete="new-password" class={input} />
          </div>
          <button type="submit" class={btn}>Change password</button>
        </form>
        <form method="POST" action="/account/sessions/revoke" class="bg-surface border border-gold/10 rounded-2xl p-7 space-y-3">
          <h2 class="font-display text-lg font-bold">Signed-in devices</h2>
          <p class="text-sm text-muted">
            You're signed in on {sessionCount} device{sessionCount === 1 ? '' : 's'}. Lost a phone or used a shared computer? Sign out
            everywhere else.
          </p>
          <button type="submit" class={btn}>Sign out all other devices</button>
        </form>
        <p class="text-center text-sm"><a href="/dashboard" class="text-muted hover:text-gold">Back to dashboard</a></p>
      </div>
    </Shell>
  )
}
