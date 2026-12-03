// Carla optimizes every employee's job performance. Recreates the problems found in the live
// database audit (2026-12-03) and proves each one is caught and fixed:
//   * 12 duplicate registration follow-ups (a new copy every month)     -> closed, one kept, no new pile-up
//   * owner messages unanswered for up to 881 hours                      -> ANSWER_INBOX job, first in line, closes on reply
//   * jobs waiting 30+ days with nobody running a shift                  -> scored as stale, owner told
//   * cases waiting on the owner for 36 days                             -> weekly reminder, once
//   * jobs for songs/cases already done                                  -> closed
//   * jobs claimed oldest-first (setup before the owner's own work)      -> best-first order
//   * a job type with no instructions (PREPARE_SUBMISSION)               -> has instructions
// Plus: per-employee scorecard (Carla, Eric, Executive, Builder, Ben), daily note, chat + MCP + web.
import assert from 'node:assert/strict'
import { fixture } from './label-world-api-fixture.mjs'
const perf = await import('../src/label-world/autonomy/performance.ts')
const { enqueue, claimTask, runEngine, taskKinds, KIND_PRIORITY } = await import('../src/label-world/autonomy/engine.ts')
const { claimNext, instructionsFor } = await import('../src/label-world/autonomy/service.ts')
const { talk } = await import('../src/label-world/autonomy/talk.ts')
const { createStudioMcp } = await import('../src/label-world/mcp/server.ts')
const { Client, StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client')

const { sqlite, db, app } = fixture()
const L = 'lab-a'
sqlite.exec(`INSERT INTO lw_labels(id,name) VALUES ('lab-a','Aviator Music Group'),('lab-b','Other');
INSERT INTO lw_memberships VALUES ('lab-a',1,'owner'),('lab-b',2,'owner'),('lab-a',3,'viewer');
INSERT INTO lw_catalog_tracks(id,label_id,source,source_id,title,artist_credit,release_date,pro_status,work_json) VALUES
 ('t1','lab-a','deezer','1','22','Aviator Keyz','2019-05-01','REGISTERED','{}'),
 ('t2','lab-a','deezer','2','Crash and Burn','Aviator Keyz','2013-02-25','NOT_REGISTERED','{"writers":[{"legalName":"Mason Brown","role":"writer","split":100,"noPublisher":true}]}');
INSERT INTO lw_releases(id,label_id,artist,title,release_type,state) VALUES ('r1','lab-a','Aviator Keyz','22','single','APPROVED');
INSERT INTO lw_registration_tasks(id,label_id,release_id,organization,status) VALUES ('reg1','lab-a','r1','PRO','PENDING');`)
const ago = (h) => new Date(Date.now() - h * 3600000).toISOString().replace('T', ' ').slice(0, 19)
const task = (o) => sqlite.prepare(`INSERT INTO lw_tasks(id,label_id,release_id,agent_role,status,input_json,kind,capability,title,dedupe_key,created_at,attempts,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  .run(o.id, o.label ?? L, o.release ?? null, o.role ?? 'researcher', o.status ?? 'QUEUED', JSON.stringify(o.input ?? {}), o.kind, o.cap ?? 'ANY', o.title ?? o.kind, o.dedupe ?? o.id, o.created ?? ago(1), o.attempts ?? 0, o.updated ?? o.created ?? ago(1))
const msg = (id, agent, content, hours) => sqlite.prepare(`INSERT INTO lw_employee_messages(id,label_id,user_id,agent_id,role,content,status,created_at) VALUES (?,?,?,?,'user',?,'WAITING_FOR_PROVIDER',?)`).run(id, L, 1, agent, content, ago(hours))
const status = id => sqlite.prepare('SELECT status FROM lw_tasks WHERE id=?').get(id)?.status

// ---------- who owns what ----------
assert.equal(perf.employeeFor('KNOW_ARTIST'), 'researcher'); assert.equal(perf.employeeFor('REGISTER_WORK'), 'reviewer')
assert.equal(perf.employeeFor('MAKE_IMAGE'), 'builder'); assert.equal(perf.employeeFor('PARTNER_POST'), 'partner')
assert.equal(perf.employeeFor('CASE_STEP', { playbook: 'name-dispute' }), 'executive'); assert.equal(perf.employeeFor('CASE_STEP', { playbook: 'register-songs' }), 'reviewer')
assert.equal(perf.employeeFor('ANSWER_INBOX', { employee: 'builder' }), 'builder')
for (const k of taskKinds) assert.ok(perf.EMPLOYEES[perf.employeeFor(k)], `${k} has an owner`)
// every job type has real instructions (PREPARE_SUBMISSION used to fall back to the generic text)
const generic = instructionsFor('NOT_A_KIND')
for (const k of taskKinds) assert.notEqual(instructionsFor(k), generic, `${k} has its own instructions`)

// ---------- the live problems ----------
// 12 duplicate follow-ups -> here 2 copies for the same registration (Oct + Nov)
task({ id: 'fu-oct', kind: 'REGISTRATION_FOLLOW_UP', role: 'publishing_administrator', release: 'r1', input: { registrationTaskId: 'reg1' }, created: ago(24 * 40) })
task({ id: 'fu-nov', kind: 'REGISTRATION_FOLLOW_UP', role: 'publishing_administrator', release: 'r1', input: { registrationTaskId: 'reg1' }, created: ago(24 * 26) })
// stale setup job (Carla) and a retried screen job (Ben)
task({ id: 'reach', kind: 'SETUP_REACH', created: ago(24 * 10) })
task({ id: 'shop', kind: 'SETUP_SHOP', role: 'business_partner', cap: 'SCREEN_CONTROL', created: ago(24 * 9), attempts: 3 })
// a job for a song that is already registered, and a case step for a closed case
task({ id: 'done-song', kind: 'REGISTER_WORK', role: 'publishing_administrator', cap: 'SCREEN_CONTROL', input: { trackId: 't1', mode: 'FILL' }, created: ago(48) })
sqlite.exec(`INSERT INTO lw_cases(id,label_id,playbook,playbook_version,title,status,facts_json,created_by,updated_at) VALUES
 ('c-closed','lab-a','tv-cue-sheet',1,'22 on Baddies','CLOSED','{}',1,'${ago(24)}'),
 ('c-wait','lab-a','name-dispute',1,'Someone is using my artist name','WAITING_ON_YOU','{}',1,'${ago(24 * 36)}')`)
task({ id: 'done-case', kind: 'CASE_STEP', role: 'case_manager', input: { caseId: 'c-closed', playbook: 'tv-cue-sheet' }, created: ago(30) })
// finished history for Eric (turnaround) and a failure for Ben
task({ id: 'h1', kind: 'COLLECT_INTAKE', role: 'catalog_manager', status: 'COMPLETED', created: ago(10), updated: ago(4) })
task({ id: 'h2', kind: 'SX_RECORDING', role: 'royalty_admin', status: 'COMPLETED', created: ago(30), updated: ago(20) })
task({ id: 'h3', kind: 'PARTNER_POST', role: 'business_partner', status: 'FAILED', created: ago(5), updated: ago(4) })
// unanswered owner messages (881h like the live "YO" to the Executive; fresh ones to Carla)
msg('m1', 'executive', 'YO', 881)
msg('m2', 'researcher', "I'm how do I connect my?", 307)
msg('m3', 'researcher', 'Get to know me', 2)
msg('m-new', 'builder', 'make me a cover', 0.05) // inside the 15-minute grace window: no job yet

// ---------- scorecard BEFORE Carla optimizes ----------
let p = await perf.teamPerformance(db, L)
const E = id => p.employees.find(e => e.id === id)
assert.deepEqual(p.employees.map(e => e.name), ['Carla', 'Eric', 'Executive', 'Builder', 'Ben'])
assert.equal(E('reviewer').duplicates, 1); assert.ok(E('reviewer').stale >= 1)
assert.equal(E('reviewer').last30Days.done, 2); assert.equal(E('reviewer').last30Days.medianHoursToFinish, 8)
assert.equal(E('researcher').unanswered, 2); assert.equal(E('researcher').stale, 1); assert.ok(E('researcher').oldestUnansweredHours >= 300)
assert.equal(E('executive').unanswered, 1); assert.equal(E('executive').casesWaitingOnYou, 1)
assert.equal(E('partner').retrying, 1); assert.equal(E('partner').last30Days.failed, 1)
assert.ok(E('reviewer').issues.some(i => /duplicate/.test(i.problem) && i.who === 'CARLA'))
assert.ok(E('executive').issues.some(i => /waiting on your answer/.test(i.problem) && i.who === 'YOU'))
assert.ok(['NEEDS_ATTENTION', 'STUCK'].includes(E('researcher').status)); assert.ok(E('researcher').score < 80)
assert.ok(p.teamScore < 80, `team score ${p.teamScore} reflects the problems`)
assert.ok(p.needsYou.some(x => /Connect Claude or Codex|never worked|has not worked/.test(x)), 'no agent connected is the #1 thing to fix')
const before = p.teamScore

// ---------- Carla optimizes ----------
let o = await perf.optimizeTeam(db, [L])
assert.equal(o.duplicatesClosed, 1); assert.equal(status('fu-oct'), 'CANCELLED'); assert.equal(status('fu-nov'), 'QUEUED', 'keeps the newest copy')
assert.equal(o.doneClosed, 2); assert.equal(status('done-song'), 'CANCELLED'); assert.equal(status('done-case'), 'CANCELLED')
assert.equal(o.inboxQueued, 2, 'one reply job each for Executive and Carla; the 3-minute-old Builder message waits')
assert.equal(o.caseNudges, 1)
assert.match(sqlite.prepare("SELECT title FROM lw_notifications WHERE label_id='lab-a' AND kind='CASE_WAITING'").get().title, /Executive is waiting on you: Someone is using my artist name/)
assert.equal(o.notes, 1)
assert.match(sqlite.prepare("SELECT content FROM lw_research_records WHERE label_id='lab-a' AND kind='notes' AND title LIKE 'Team performance %'").get().content, /Team performance \(Carla's check\)/)
assert.equal(status('reach'), 'QUEUED', 'real work is never closed'); assert.equal(status('shop'), 'QUEUED')
// idempotent: second pass changes nothing
o = await perf.optimizeTeam(db, [L])
assert.deepEqual(o, { duplicatesClosed: 0, doneClosed: 0, inboxQueued: 0, caseNudges: 0, notes: 0 })

// ---------- best-first claiming ----------
assert.equal(KIND_PRIORITY.ANSWER_INBOX, 1)
task({ id: 'parked', kind: 'CREATIVE_TOOL', role: 'producer', cap: 'SCREEN_CONTROL', input: { checkpointId: 'cp1' }, created: ago(1) })
task({ id: 'reg-new', kind: 'REGISTER_WORK', role: 'publishing_administrator', cap: 'SCREEN_CONTROL', input: { trackId: 't2', mode: 'FILL' }, created: ago(0.5) })
const order = []
for (let i = 0; i < 20; i++) { const t = await claimTask(db, { labels: [L], agent: 'claude', screen: true }); if (!t) break; order.push(t.kind) }
assert.deepEqual(order.slice(0, 4), ['CREATIVE_TOOL', 'ANSWER_INBOX', 'ANSWER_INBOX', 'REGISTER_WORK'], 'approved work first, then replies to the owner, then the owner\'s own work')
assert.deepEqual(order.slice(-2), ['SETUP_REACH', 'SETUP_SHOP'], 'one-time setup last (oldest first within the band)')
assert.ok(order.indexOf('REGISTRATION_FOLLOW_UP') < order.indexOf('SETUP_REACH'))
sqlite.exec("UPDATE lw_tasks SET status='QUEUED',claimed_by=NULL,lease_until=NULL WHERE label_id='lab-a' AND status='RUNNING'")

// ---------- the reply job: context, instructions, closes itself when answered ----------
const inbox = await claimNext(db, 1, [L], 'claude', false, ['ANSWER_INBOX'])
assert.equal(inbox.task.kind, 'ANSWER_INBOX'); assert.ok(['executive', 'researcher'].includes(inbox.context.employee.id))
assert.ok(inbox.context.messages.length >= 1); assert.match(inbox.instructions, /studio2u_reply_to_message/); assert.match(inbox.instructions, /never promise emails/)
const who = inbox.context.employee.id
const handler = createStudioMcp(db, { userId: 1, grantId: 'g1', labelIds: [L], scopes: ['labels:read', 'releases:read', 'tasks:read', 'tasks:write', 'messages:read'], clientName: 'Claude', toolMode: 'core' }, async () => true)
const client = new Client({ name: 't', version: '1' })
await client.connect(new StreamableHTTPClientTransport(new URL('https://studio.invalid/label-world/mcp'), { fetch: (u, x) => handler.fetch(new Request(u, x)) }))
const run = async (tool, args) => { const x = await client.callTool({ name: 'studio2u_run', arguments: { tool, args } }); return x.isError ? { error: x.content[0].text } : JSON.parse(x.content[0].text) }
const unwrap = r => r.data ?? r
const mine = sqlite.prepare("SELECT id FROM lw_employee_messages WHERE label_id='lab-a' AND agent_id=? AND role='user' AND status='WAITING_FOR_PROVIDER' ORDER BY created_at").all(who)
for (let i = 0; i < mine.length; i++) {
  const r = unwrap(await run('reply_to_message', { labelId: L, messageId: mine[i].id, reply: 'On it. Here is what I started for you.' }))
  assert.equal(Boolean(r.inboxJobClosed), i === mine.length - 1, 'job closes only after the last message is answered')
}
assert.equal(status(inbox.task.id), 'COMPLETED')
// MCP scorecard (agents check it at the start of a shift) + tenant isolation
const tp = unwrap(await run('team_performance', { labelId: L }))
assert.equal(tp.employees.length, 5); assert.ok(typeof tp.teamScore === 'number')
assert.ok((await run('team_performance', { labelId: 'lab-b' })).error)
await client.close(); await handler.close()

// ---------- the score improves once the team works ----------
p = await perf.teamPerformance(db, L)
assert.equal(E('reviewer').duplicates, 0)
assert.ok(p.teamScore > before, `score went up: ${before} -> ${p.teamScore}`)

// ---------- engine: optimizer runs every pass, follow-ups no longer pile up monthly ----------
sqlite.exec("UPDATE lw_registration_tasks SET next_review_at=NULL")
const sum = await runEngine({ DB: db }, { labelIds: [L], lookup: async () => ({}) })
assert.ok('optimizedDuplicates' in sum && 'inboxJobs' in sum && 'scorecards' in sum)
assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM lw_tasks WHERE label_id='lab-a' AND kind='REGISTRATION_FOLLOW_UP' AND status='QUEUED'").get().n, 1, 'no second open follow-up for the same registration')

// ---------- chat + web ----------
const c = await talk(db, L, 1, { text: 'how is my team doing', agent: 'researcher' })
assert.equal(c.command, true); assert.match(c.reply, /Team performance \(Carla's check\): \d+\/100/); assert.match(c.reply, /Eric/); assert.match(c.reply, /Ben/)
const web = (user) => app.request('http://localhost/api/label-world/labels/lab-a/team/performance', { headers: { Cookie: 'studio2u_session=test-session-' + user } }, { DB: db })
let r = await web(1); assert.equal(r.status, 200); assert.equal((await r.json()).employees.length, 5)
r = await web(3); assert.equal(r.status, 200, 'viewers can see the scorecard')
r = await web(2); assert.equal(r.status, 404, 'other labels cannot')

console.log(`PASS performance: Carla scores all 5 employees (open/stale/duplicate/retrying jobs, done+failed in 30 days, median time to finish, unanswered messages, cases waiting on you), team score ${before} -> ${p.teamScore} after optimizing; closes duplicate follow-ups (keeps newest) and jobs already done, turns unanswered messages into reply jobs that jump the queue and close on the last reply, weekly case reminder once, daily scorecard note, idempotent; best-first claiming (approved > replies > owner work > research > setup); every job type has instructions; engine runs it every pass with no monthly follow-up pile-up; chat "how is my team doing", MCP team_performance, web route; viewer/tenant isolation`)
