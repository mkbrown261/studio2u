// Always-on Studio2U Label World engine (Cloudflare Worker, cron-triggered every 5 min).
// Deploy: npx wrangler deploy -c wrangler.label-world-engine.jsonc
// Also runs platform maintenance (abandoned checkouts, expired sessions, limiter
// pruning). Any failure is logged as JSON and pushed to OPS_NTFY_TOPIC if set.
import { runEngine } from '../src/label-world/autonomy/engine'
import { runMaintenance } from '../src/lib/maintenance'
import { logJson, errorFields, notifyOps } from '../src/lib/ops'

async function step(env: any, name: string, fn: () => Promise<unknown>) {
  const started = Date.now()
  try {
    const result = await fn()
    logJson('info', name, { ms: Date.now() - started, result: result ?? null })
  } catch (error) {
    logJson('error', name + '.failed', { ms: Date.now() - started, ...errorFields(error) })
    await notifyOps(env, 'Studio2U cron failed', `${name} failed: ${String((error as any)?.message ?? error).slice(0, 300)}`)
  }
}

export default {
  async scheduled(_event: any, env: any, ctx: any) {
    ctx.waitUntil((async () => {
      await step(env, 'platform-maintenance', () => runMaintenance(env.DB))
      await step(env, 'label-world-engine', () => runEngine(env))
      if (env.ENGINE_SHARED_SECRET) {
        await step(env, 'label-world-deliver', async () => {
          const r = await fetch((env.PAGES_ORIGIN || 'https://studio2u.pages.dev') + '/label-world/engine/deliver', {
            method: 'POST', headers: { 'X-Engine-Secret': env.ENGINE_SHARED_SECRET, 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(25000)
          })
          if (!r.ok) throw new Error('deliver ' + r.status)
          return r.json()
        })
      }
    })())
  },
  // Health check only; never runs the engine from an unauthenticated request.
  async fetch(_req: Request, env: any) {
    const last: any = await env.DB.prepare('SELECT started_at,finished_at,summary_json FROM lw_engine_runs ORDER BY id DESC LIMIT 1').first()
    const stale = !last?.started_at || Date.now() - Date.parse(last.started_at) > 20 * 60000
    return Response.json({ service: 'studio2u-label-world-engine', status: stale ? 'stale' : 'ok', lastRun: last ?? null }, { status: stale ? 503 : 200 })
  }
}
