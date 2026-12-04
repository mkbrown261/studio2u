// Transactional email through Resend. Sends only when RESEND_API_KEY and
// ALERT_EMAIL_FROM are both configured; otherwise returns false and callers fall back
// (support-issued links). Bounded by a 10s timeout and never throws.

export function emailDeliveryConfigured(env: { RESEND_API_KEY?: string; ALERT_EMAIL_FROM?: string }): boolean {
  return Boolean(env.RESEND_API_KEY && env.ALERT_EMAIL_FROM)
}

export async function sendEmail(
  env: { RESEND_API_KEY?: string; ALERT_EMAIL_FROM?: string },
  to: string,
  subject: string,
  text: string,
  fetcher: typeof fetch = fetch
): Promise<boolean> {
  if (!emailDeliveryConfigured(env)) return false
  try {
    const r = await fetcher('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: env.ALERT_EMAIL_FROM, to: [to], subject, text }),
      signal: AbortSignal.timeout(10000)
    })
    return r.ok
  } catch {
    return false
  }
}
