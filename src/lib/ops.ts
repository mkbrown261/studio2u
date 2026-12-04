// Operational logging + operator alerts.
//
// logJson(): one JSON object per line so Cloudflare Workers Logs / Logpush / `wrangler
// tail` can filter by field (level, event, path, status, ms, requestId). Never pass
// secrets, tokens, passwords or full request bodies in `fields`.
//
// notifyOps(): best-effort push to the operator's private ntfy.sh topic (OPS_NTFY_TOPIC)
// for things a human must look at (cron failed, Stripe webhook failed, a paid booking
// needs a manual refund). Bounded by a 5s timeout and never throws, so an alerting
// outage can never break the request or cron that triggered it.

export type LogLevel = 'info' | 'warn' | 'error'

export function logJson(level: LogLevel, event: string, fields: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ level, event, at: new Date().toISOString(), ...fields })
  if (level === 'error') console.error(line)
  else if (level === 'warn') console.warn(line)
  else console.log(line)
}

export function errorFields(err: unknown): Record<string, unknown> {
  if (err instanceof Error) return { error: err.message.slice(0, 500), stack: (err.stack || '').split('\n').slice(0, 6).join(' | ') }
  return { error: String(err).slice(0, 500) }
}

export async function notifyOps(
  env: { OPS_NTFY_TOPIC?: string } | undefined,
  title: string,
  message: string,
  fetcher: typeof fetch = fetch
): Promise<boolean> {
  const topic = env?.OPS_NTFY_TOPIC
  if (!topic || !/^[A-Za-z0-9_-]{8,64}$/.test(topic)) return false
  try {
    const r = await fetcher('https://ntfy.sh/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic, title: title.slice(0, 120), message: message.slice(0, 1000), tags: ['rotating_light'], priority: 4 }),
      signal: AbortSignal.timeout(5000)
    })
    return r.ok
  } catch {
    return false
  }
}
