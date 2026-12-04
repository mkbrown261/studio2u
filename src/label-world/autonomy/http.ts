// Free public music APIs (Apple iTunes Search, Deezer, MusicBrainz) called from Cloudflare.
// Cloudflare's outgoing addresses are shared with many other sites, so Apple sometimes answers
// 429 "Rate limit has been exceeded" for a request that is not ours. Those (and 5xx/network
// blips) are retried with backoff; a real "no such artist" answer is never retried.
export class LookupUnavailable extends Error {
  host: string; status: number | null
  constructor(host: string, status: number | null) { super(`${host} did not answer (${status ?? 'network'})`); this.host = host; this.status = status }
}
const BACKOFF_MS = [350, 900, 1800, 3000]
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

export async function fetchJsonRetry(url: string, headers: Record<string, string>, opts: { attempts?: number; wait?: (ms: number) => Promise<unknown>; fetcher?: typeof fetch } = {}) {
  const attempts = Math.max(1, Math.min(opts.attempts ?? BACKOFF_MS.length + 1, BACKOFF_MS.length + 1))
  const wait = opts.wait ?? sleep, f = opts.fetcher ?? fetch
  const host = (() => { try { return new URL(url).host } catch { return 'lookup' } })()
  let status: number | null = null
  for (let i = 0; i < attempts; i++) {
    try {
      const r = await f(url, { headers })
      if (r.ok) return await r.json()
      status = r.status
      if (status !== 429 && status < 500) throw new LookupUnavailable(host, status) // 4xx: retrying won't help
    } catch (e) {
      if (e instanceof LookupUnavailable) throw e
      status = null // network error: retry
    }
    if (i < attempts - 1) await wait(BACKOFF_MS[i] + Math.floor(Math.random() * 250))
  }
  throw new LookupUnavailable(host, status)
}
