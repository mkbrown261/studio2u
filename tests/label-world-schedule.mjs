// One-tap scheduling: the owner never copies a prompt into their agent.
//  * Connect screen has "Keep my team running" (checked) -> CONSENTED -> the agent's very first
//    studio2u_start says FIRST: create the hourly "Studio2U shift" now (no question asked).
//  * Never answered -> the agent asks ONE yes/no question; yes -> SCHEDULED, no -> DECLINED
//    (asked again only after a week), app cannot schedule -> UNSUPPORTED (never nags).
//  * Executive page: one button ("Yes, keep my team running") -> CONSENTED; Turn off -> REMOVED.
//  * Viewers and read-only connections are never asked; other labels are isolated.
import assert from 'node:assert/strict'
import { fixture } from './label-world-api-fixture.mjs'
const team = await import('../src/label-world/autonomy/team.ts')
const { createStudioMcp } = await import('../src/label-world/mcp/server.ts')
const { Client, StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client')

const { sqlite, db, app } = fixture()
sqlite.exec(`INSERT INTO lw_labels(id,name) VALUES ('lab-a','Aviator Music Group'),('lab-b','Other');
INSERT INTO lw_memberships VALUES ('lab-a',1,'owner'),('lab-b',2,'owner'),('lab-a',3,'viewer');`)
const state = (l = 'lab-a', u = 1) => ({ ...sqlite.prepare('SELECT status,client FROM lw_agent_schedules WHERE label_id=? AND user_id=?').get(l, u) })

async function connect(user, labels, scopes, clientName = 'Claude') {
  const handler = createStudioMcp(db, { userId: user, grantId: 'g' + user, labelIds: labels, scopes, clientName, toolMode: 'core' }, async () => true)
  const client = new Client({ name: 't', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL('https://studio.invalid/label-world/mcp'), { fetch: (u, o) => handler.fetch(new Request(u, o)) }))
  const call = async (name, args = {}) => { const r = await client.callTool({ name, arguments: args }); return r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text) }
  return { start: () => call('studio2u_start'), run: (tool, args) => call('studio2u_run', { tool, args }).then(x => x.data ?? x), close: async () => { await client.close(); await handler.close() } }
}
const write = ['labels:read', 'releases:read', 'tasks:read', 'tasks:write', 'messages:read']

// ---------- never asked: one yes/no question, first thing ----------
let a = await connect(1, ['lab-a'], write)
let s = await a.start()
assert.equal(s.schedule.action, 'ASK_ONCE'); assert.equal(s.schedule.name, 'Studio2U shift'); assert.equal(s.schedule.every, '1 hour')
assert.match(s.schedule.prompt, /never wait for me in chat/); assert.match(s.next[0], /^FIRST: Ask the owner ONE yes\/no question/)
// owner says no -> not asked again for a week
assert.equal((await a.run('schedule_shift', { labelId: 'lab-a', status: 'DECLINED' })).status, 'DECLINED')
s = await a.start(); assert.equal(s.schedule, undefined, 'not asked again right away'); assert.ok(!s.next.some(x => /FIRST:/.test(x)))
sqlite.exec("UPDATE lw_agent_schedules SET updated_at=datetime('now','-8 days') WHERE label_id='lab-a'")
s = await a.start(); assert.equal(s.schedule.action, 'ASK_ONCE', 'asked again after a week')
// owner says yes -> agent creates it and reports back -> never mentioned again
let r = await a.run('schedule_shift', { labelId: 'lab-a', status: 'SCHEDULED' })
assert.equal(r.status, 'SCHEDULED'); assert.match(r.say, /Claude now runs your Studio2U team every hour/)
assert.deepEqual(state(), { status: 'SCHEDULED', client: 'Claude' })
s = await a.start(); assert.equal(s.schedule, undefined); assert.equal(s.labels[0].schedule.status, 'SCHEDULED')
assert.ok((await a.run('schedule_shift', { labelId: 'lab-b', status: 'SCHEDULED' })).error, 'other labels are isolated')
assert.ok((await a.run('schedule_shift', { labelId: 'lab-a', status: 'BOGUS' })).error)
await a.close()

// ---------- Executive page: one tap -> the agent creates it without asking ----------
sqlite.exec("DELETE FROM lw_agent_schedules")
const web = (user, body) => app.request('http://localhost/api/label-world/labels/lab-a/team/schedule', { method: 'POST', headers: { Cookie: 'studio2u_session=test-session-' + user, Origin: 'http://localhost', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, { DB: db })
assert.equal((await web(3, { on: true })).status, 403, 'viewers cannot turn it on')
r = await web(1, { on: true }); assert.equal(r.status, 200); const j = await r.json()
assert.equal(j.status, 'CONSENTED'); assert.equal(j.action, 'CREATE_NOW'); assert.match(j.say, /no copying or pasting/)
const setup = await (await app.request('http://localhost/api/label-world/labels/lab-a/team', { headers: { Cookie: 'studio2u_session=test-session-1' } }, { DB: db })).json()
assert.equal(setup.schedule.status, 'CONSENTED')
a = await connect(1, ['lab-a'], write, 'Codex')
s = await a.start()
assert.equal(s.schedule.action, 'CREATE_NOW'); assert.match(s.next[0], /^FIRST: The owner already said yes/); assert.match(s.schedule.do, /Do not ask again/)
await a.run('schedule_shift', { labelId: 'lab-a', status: 'SCHEDULED' })
assert.deepEqual(state(), { status: 'SCHEDULED', client: 'Codex' })
await a.close()
// turn off
assert.equal((await (await web(1, { on: false })).json()).status, 'REMOVED')
a = await connect(1, ['lab-a'], write); assert.equal((await a.start()).schedule, undefined, 'removed = never nagged'); await a.close()

// ---------- app that cannot schedule: never nagged ----------
sqlite.exec("DELETE FROM lw_agent_schedules")
a = await connect(1, ['lab-a'], write, 'ChatGPT')
await a.run('schedule_shift', { labelId: 'lab-a', status: 'UNSUPPORTED' })
assert.equal((await a.start()).schedule, undefined); await a.close()

// ---------- read-only connections and viewers are never asked ----------
sqlite.exec("DELETE FROM lw_agent_schedules")
const ro = await connect(1, ['lab-a'], ['labels:read', 'tasks:read']); assert.equal((await ro.start()).schedule, undefined); await ro.close()
const v = await connect(3, ['lab-a'], write); const vs = await v.start(); assert.equal(vs.schedule, undefined); assert.ok(vs.labels[0].schedule == null, 'viewer has no schedule prompt'); await v.close()

// ---------- the connect screen offers it (checked) and records consent ----------
const authSrc = (await import('node:fs')).readFileSync('src/label-world/mcp/auth.ts', 'utf8')
assert.match(authSrc, /name="keep_running" value="1" checked/); assert.match(authSrc, /'CONSENTED'/)
assert.equal(team.scheduleInstruction('NONE'), '')

console.log('PASS schedule: one-tap scheduling inside the agent (connect-screen "Keep my team running" + Executive-page button -> agent creates its own hourly Studio2U shift on its first call, no question, no copy/paste; otherwise ONE yes/no question first thing; no -> asked again after a week; SCHEDULED/UNSUPPORTED/REMOVED never nag; viewers and read-only connections never asked; label isolation)')
