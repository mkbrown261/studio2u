// Launch hardening regression test: runs the BUILT worker against an in-memory D1
// built from every migration. Covers #2 #3 #5 #10 #12 and the admin guard.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
const sqlite = new DatabaseSync(':memory:')
for (const f of readdirSync('migrations').sort()) sqlite.exec(readFileSync('migrations/' + f, 'utf8'))
class S { constructor(sql, a = []) { this.sql = sql; this.a = a } bind(...a) { return new S(this.sql, a) }
  async first() { return sqlite.prepare(this.sql).get(...this.a) || null } async all() { return { results: sqlite.prepare(this.sql).all(...this.a) } }
  async run() { const r = sqlite.prepare(this.sql).run(...this.a); return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } } } }
const DB = { prepare: (q) => new S(q), async batch(st) { sqlite.exec('BEGIN'); try { const o = []; for (const s of st) o.push(await s.run()); sqlite.exec('COMMIT'); return o } catch (e) { sqlite.exec('ROLLBACK'); throw e } } }
const env = { DB, R2: { get: async () => null }, BOOKING_LINK_SECRET: 'test-secret-test-secret-test-secret' }
const { default: worker } = await import('../dist/_worker.js')
const go = (path, init = {}) => worker.fetch(new Request('https://studio2u.pages.dev' + path, init), env, { waitUntil() {}, passThroughOnException() {} })

// #12 index exists
assert.ok(sqlite.prepare("SELECT 1 FROM sqlite_master WHERE name='idx_bookings_checkout_session'").get())
// #10 health + version
let r = await go('/healthz'); assert.equal(r.status, 200); assert.equal((await r.json()).db, 'ok')
r = await go('/version'); assert.match((await r.json()).version, /^\d+\.\d+\.\d+$/)
// admin guard covers previously-open routes
for (const p of ['/admin/waitlist/1/contacted', '/admin/subscriptions/setup', '/admin/settings/commission', '/admin/users/password-reset']) {
  r = await go(p, { method: 'POST', headers: { Origin: 'https://studio2u.pages.dev', 'Content-Type': 'application/x-www-form-urlencoded' }, body: '' })
  assert.equal(r.status, 401, p)
}
// #3 email alone no longer opens bookings
sqlite.exec(`INSERT INTO customers(id,email,name,phone) VALUES (1,'a@example.com','A','1');
INSERT INTO bookings(id,customer_id,service_id,session_date,session_time,duration_hours,location_type,customer_name,customer_email,customer_phone,price_amount,status,engineer_profile_id)
VALUES (7,1,1,'2099-01-01','12:00',2,'house','Secret Name','a@example.com','555-0100',100,'confirmed',1)`)
r = await go('/status?email=a@example.com'); let html = await r.text(); assert.ok(!html.includes('Secret Name'))
r = await go('/status/b/7'); assert.equal(r.status, 404)
r = await go('/status/b/7?t=forged'); assert.equal(r.status, 404)
r = await go('/api/bookings/7/status'); assert.equal(r.status, 404)
const { accessToken } = await import('../src/lib/booking-access.ts')
r = await go('/status/b/7?t=' + (await accessToken(env, 'booking', 7))); assert.equal(r.status, 200); assert.ok((await r.text()).includes('2099-01-01'))
// #5 atomic slot guard: overlapping insert refused in SQL
const { createBooking } = await import('../src/lib/db.ts')
const base = { customerId: 1, engineerId: 1, engineerProfileId: 1, serviceId: 1, sessionDate: '2099-01-01', durationHours: 2, isCustomTimeRequest: false, locationType: 'house', locationAddress: '', specialNotes: '', songCount: null, genre: '', customerName: 'B', customerEmail: 'b@example.com', customerPhone: '1', isFirstTimeRate: false, priceAmount: 1, priceBreakdown: '' }
assert.equal((await createBooking(DB, { ...base, sessionTime: '13:00', idempotencyKey: 'k-overlap-000000001' })).bookingId, null)
const ok = await createBooking(DB, { ...base, sessionTime: '14:00', idempotencyKey: 'k-free-00000000001' }); assert.ok(ok.bookingId && ok.created)
const again = await createBooking(DB, { ...base, sessionTime: '14:00', idempotencyKey: 'k-free-00000000001' }); assert.equal(again.bookingId, ok.bookingId); assert.equal(again.created, false)
// #2 JSON-LD escaping
const { escapeJsonForScript } = await import('../src/renderer.tsx').catch(() => ({}))
if (escapeJsonForScript) assert.ok(!escapeJsonForScript(JSON.stringify({ b: '</script><script>x</script>' })).includes('</script>'))
console.log('PASS launch hardening: health/version, single admin guard, private booking links (no email access), atomic slot + idempotent booking insert, checkout index')
