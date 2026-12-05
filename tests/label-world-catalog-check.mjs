// "Don't make me pick 38 dropdowns." The owner's agent checks the whole catalog in ONE job while the
// owner is logged in to ASCAP/BMI, reports every song in one call, the owner saves "I wrote my own
// songs 100%" once for all of them, and approves registering the whole batch with one tap.
import assert from 'node:assert/strict'
import { fixture } from './label-world-api-fixture.mjs'
const cc = await import('../src/label-world/autonomy/catalog-check.ts')
const svc = await import('../src/label-world/autonomy/service.ts')
const cp = await import('../src/label-world/autonomy/checkpoints.ts')
const ascap = await import('../src/label-world/autonomy/ascap.ts')
const { enqueue, runEngine } = await import('../src/label-world/autonomy/engine.ts')
const { ownerCommand } = await import('../src/label-world/autonomy/commands.ts')
const { TOPICS } = await import('../src/label-world/mcp/toolsets.ts')

const { sqlite, db, app } = fixture()
sqlite.exec(`INSERT INTO lw_labels(id,name) VALUES ('lab-a','Aviator Music Group'),('lab-b','Other');
INSERT INTO lw_memberships VALUES ('lab-a',1,'owner'),('lab-a',3,'viewer'),('lab-b',2,'owner');
INSERT INTO lw_label_identity(label_id,artist_name,aliases_json,pro,discovered_at) VALUES ('lab-a','AVIATORKEYZ','[]','ASCAP',CURRENT_TIMESTAMP),('lab-b','Gilbert','[]','BMI',CURRENT_TIMESTAMP);
INSERT INTO lw_catalog_tracks(id,label_id,source,source_id,title,artist_credit,isrc,release_date,duration_sec) VALUES
 ('t1','lab-a','itunes','1','Hawaii','Aviator Keyz','QZ85M2400001','2024-03-04',171),
 ('t2','lab-a','itunes','2','22','Aviator Keyz','QZ85M1979735','2018-11-16',196),
 ('t3','lab-a','itunes','3','This Christmas','Aviator Keyz',NULL,'2025-12-12',205),
 ('f1','lab-a','itunes','4','Like Ooouuu (feat. Aviator Keyz)','Uncle Murda',NULL,'2017-11-24',192),
 ('n1','lab-a','itunes','5','Someone Else','Aviator Keyz',NULL,'2020-01-01',150),
 ('b1','lab-b','itunes','6','Curse','Gilbert',NULL,'2025-06-01',185);
UPDATE lw_catalog_tracks SET pro_status='NOT_MINE' WHERE id='n1';`)
const env = { DB: db }
const st = id => sqlite.prepare('SELECT pro_status,sx_status,pro_work_id,work_json,notes FROM lw_catalog_tracks WHERE id=?').get(id)
const tasks = (kind, l = 'lab-a') => sqlite.prepare('SELECT id,status,capability,input_json FROM lw_tasks WHERE label_id=? AND kind=? ORDER BY created_at').all(l, kind)

// ---------- whose song is it ----------
const idn = { artist_name: 'AVIATORKEYZ', aliases_json: '[]' }
assert.equal(cc.isOwnSong({ artist_credit: 'Aviator Keyz' }, idn), true) // "AVIATORKEYZ" = "Aviator Keyz"
assert.equal(cc.isOwnSong({ artist_credit: 'Uncle Murda' }, idn), false)
assert.equal(cc.isOwnSong({ artist_credit: 'LANDED ON TOUR, Aviator Keyz & Baby B' }, idn), false)

// ---------- one job for the whole catalog ----------
await assert.rejects(cc.requestCatalogCheck(db, 'lab-a', 3), /permission/i) // viewer
await assert.rejects(cc.requestCatalogCheck(db, 'lab-a', 9), /not found/i)
let r = await cc.requestCatalogCheck(db, 'lab-a', 1)
assert.equal(r.queued, true); assert.equal(r.pro, 'ASCAP'); assert.equal(r.songs, 4); assert.match(r.say, /log in to ASCAP yourself/)
assert.equal(tasks('AUDIT_CATALOG').length, 1); assert.equal(tasks('AUDIT_CATALOG')[0].capability, 'SCREEN_CONTROL')
r = await cc.requestCatalogCheck(db, 'lab-a', 1); assert.equal(r.alreadyOpen, true); assert.equal(tasks('AUDIT_CATALOG').length, 1, 'no duplicate check jobs')
let s = await cc.catalogCheckStatus(db, 'lab-a', 3) // viewers can see it
assert.equal(s.open.status, 'QUEUED'); assert.equal(s.counts.songs, 4); assert.equal(s.counts.proUnknown, 4)

// the agent gets every song + the plan, and is told never to register in this job
const claimed = await svc.claimNext(db, 1, ['lab-a'], 'Claude', true, ['AUDIT_CATALOG'])
assert.equal(claimed.task.kind, 'AUDIT_CATALOG'); assert.equal(claimed.context.catalog.pro, 'ASCAP')
assert.equal(claimed.context.catalog.songs.length, 5)
assert.deepEqual(claimed.context.catalog.songs.filter(x => x.own).map(x => x.trackId).sort(), ['n1', 't1', 't2', 't3'])
assert.equal(claimed.context.catalog.songs.find(x => x.trackId === 'f1').own, false)
assert.match(claimed.instructions, /report_catalog_check/); assert.match(claimed.instructions, /Never register or submit anything in this job/)
assert.match(claimed.instructions, /never type or ask for passwords/)
assert.equal(await svc.claimNext(db, 1, ['lab-a'], 'Claude', false, ['AUDIT_CATALOG']), null, 'needs screen control')

// ---------- one report for every song ----------
await assert.rejects(cc.reportCatalogCheck(db, 'lab-a', 3, { results: [] }, 'x'), /permission/i)
await assert.rejects(cc.reportCatalogCheck(db, 'lab-a', 1, { results: [{ trackId: 't1', pro: 'REGISTERED' }] }, 'Claude'), /say what you saw/)
await assert.rejects(cc.reportCatalogCheck(db, 'lab-a', 1, { results: [{ trackId: 't1', pro: 'MAYBE', evidence: 'x' }] }, 'Claude'), /pro must be/)
await assert.rejects(cc.reportCatalogCheck(db, 'lab-a', 1, { results: [], ipi: 'abc' }, 'Claude'), /IPI/)
await assert.rejects(cc.reportCatalogCheck(db, 'lab-a', 1, { results: Array(401).fill({ trackId: 't1' }) }, 'Claude'), /400/)
r = await cc.reportCatalogCheck(db, 'lab-a', 1, { legalName: 'Mason Brown', ipi: '00123456789', done: true, results: [
  { trackId: 't1', pro: 'REGISTERED', workId: '895123456', evidence: 'Works list: HAWAII, Brown Mason 100%' },
  { trackId: 't2', pro: 'NOT_REGISTERED', evidence: 'not in Works list' },
  { trackId: 't3', pro: 'NOT_REGISTERED', evidence: 'not in Works list' },
  { trackId: 'f1', pro: 'NOT_REGISTERED', evidence: 'ACE: registered by Uncle Murda without Mason Brown' },
  { trackId: 'n1', pro: 'REGISTERED', evidence: 'found something' }, // owner said Not my song: kept
  { trackId: 'b1', pro: 'REGISTERED', evidence: 'other label' }, // not this label: skipped
  { trackId: 'zz', pro: 'REGISTERED', evidence: 'x' }
] }, 'Claude')
assert.deepEqual(r.counts, { REGISTERED: 1, NOT_REGISTERED: 3, NOT_MINE: 0, CLAIMED: 0, NOT_CLAIMED: 0 })
assert.deepEqual(r.skipped.sort(), ['b1', 'zz']); assert.deepEqual(r.keptOwnerChoice, ['n1']); assert.equal(r.jobClosed, true); assert.equal(r.ipiSaved, true)
assert.equal(st('t1').pro_status, 'REGISTERED'); assert.equal(st('t1').pro_work_id, '895123456'); assert.match(st('t1').notes, /ASCAP: registered \(work 895123456\).*checked by Claude/)
assert.equal(st('t2').pro_status, 'NOT_REGISTERED'); assert.equal(st('n1').pro_status, 'NOT_MINE'); assert.equal(st('b1').pro_status, 'UNKNOWN', 'other labels untouched')
assert.equal(tasks('AUDIT_CATALOG')[0].status, 'COMPLETED')
const who = sqlite.prepare("SELECT legal_name,ipi FROM lw_label_identity WHERE label_id='lab-a'").get()
assert.equal(who.legal_name, 'Mason Brown'); assert.equal(who.ipi, '00123456789')
assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM lw_notifications WHERE label_id='lab-a' AND kind='CATALOG_CHECKED'").get().n, 1)
// "not found" never undoes a registration; the owner's own identity is never overwritten
r = await cc.reportCatalogCheck(db, 'lab-a', 1, { results: [{ trackId: 't1', pro: 'NOT_REGISTERED', evidence: 'page 2 did not load' }], legalName: 'Someone Else' }, 'Claude')
assert.deepEqual(r.keptOwnerChoice, ['t1']); assert.equal(st('t1').pro_status, 'REGISTERED')
assert.equal(sqlite.prepare("SELECT legal_name FROM lw_label_identity WHERE label_id='lab-a'").get().legal_name, 'Mason Brown')
s = await cc.catalogCheckStatus(db, 'lab-a', 1)
assert.equal(s.open, null); assert.match(s.last.summary, /1 registered, 3 not registered/); assert.equal(s.counts.proMissing, 3); assert.equal(s.counts.proRegistered, 1)

// ---------- bulk instead of one dropdown per song ----------
await assert.rejects(cc.bulkUpdateTracks(db, 'lab-a', 3, { trackIds: ['t1'], sxStatus: 'CLAIMED' }), /permission/i)
await assert.rejects(cc.bulkUpdateTracks(db, 'lab-a', 1, { trackIds: [], sxStatus: 'CLAIMED' }), /at least one/)
await assert.rejects(cc.bulkUpdateTracks(db, 'lab-a', 1, { trackIds: ['t1'], sxStatus: 'YES' }), /sxStatus invalid/)
await assert.rejects(cc.bulkUpdateTracks(db, 'lab-a', 1, { trackIds: ['t1'] }), /Nothing to change/)
r = await cc.bulkUpdateTracks(db, 'lab-a', 1, { trackIds: ['t1', 't2', 'b1'], sxStatus: 'CLAIMED' })
assert.equal(r.updated, 2, 'only this label'); assert.equal(st('t2').sx_status, 'CLAIMED'); assert.equal(st('t2').pro_status, 'NOT_REGISTERED'); assert.equal(st('b1').sx_status, 'UNKNOWN')

// ---------- "I wrote my own songs 100%" once, for all of them ----------
await assert.rejects(cc.saveWritersBulk(db, 'lab-a', 3, {}), /permission/i)
r = await cc.saveWritersBulk(db, 'lab-a', 1, {})
assert.equal(r.updated, 2, 'own, unregistered, no writers yet: 22 + This Christmas (Hawaii is registered, n1 is not yours)')
assert.equal(r.withOtherArtists, 1); assert.equal(r.needsIpi, false)
const w = JSON.parse(st('t2').work_json).writers[0]
assert.deepEqual({ ...w }, { legalName: 'Mason Brown', role: 'writer', split: 100, pro: 'ASCAP', ipi: '00123456789', noPublisher: true })
assert.equal(st('f1').work_json, '{}', 'features keep their own splits'); assert.equal(st('t1').work_json, '{}')
assert.equal((await cc.saveWritersBulk(db, 'lab-a', 1, {})).updated, 0, 'no double save')
await assert.rejects(cc.saveWritersBulk(db, 'lab-b', 2, {}), /legal name/)

// ---------- one approval for the whole batch ----------
await assert.rejects(cc.approveAllRegistrations(db, 'lab-a', 3), /owner/)
r = await cc.approveAllRegistrations(db, 'lab-a', 1)
assert.equal(r.approved, 2); assert.deepEqual(r.songs.sort(), ['22', 'This Christmas']); assert.match(r.say, /Approved once for all 2 songs/)
const batch = tasks('REGISTER_WORK').filter(t => JSON.parse(t.input_json).batch)
assert.equal(batch.length, 2); assert.ok(batch.every(t => JSON.parse(t.input_json).checkpointId === r.checkpointId))
const c = { ...sqlite.prepare('SELECT status,kind,decided_by,requested_by FROM lw_checkpoints WHERE id=?').get(r.checkpointId) }
assert.deepEqual(c, { status: 'APPROVED', kind: 'SUBMIT', decided_by: 1, requested_by: 'owner-batch' })
assert.equal((await cc.approveAllRegistrations(db, 'lab-a', 1)).approved, 0, 'already approved: nothing new')
assert.equal(tasks('REGISTER_WORK').length, 2, 'no extra jobs')
// the agent submits each song without asking again (but searches first)
const job = await svc.claimNext(db, 1, ['lab-a'], 'Claude', true, ['REGISTER_WORK'])
assert.equal(job.context.checkpoint.go, true); assert.match(job.instructions, /IN ADVANCE/); assert.match(job.instructions, /do NOT ask_checkpoint again/)
assert.ok(!/ALREADY filled this form and the owner approved: reopen/.test(job.instructions))
assert.equal(job.context.ascap.status, 'READY')
// STOP halts the batch
await cp.stopAll(db, 'lab-a', 1)
assert.equal((await cp.checkCheckpoint(db, 'lab-a', r.checkpointId)).go, false)
await assert.rejects(cc.approveAllRegistrations(db, 'lab-a', 1), /STOP/)
await cp.resumeAll(db, 'lab-a', 1)
assert.equal((await cp.checkCheckpoint(db, 'lab-a', r.checkpointId)).go, true)
// reporting closes the job as before
const rep = await ascap.reportTrack(db, 'lab-a', 1, job.task.input.trackId, { outcome: 'SUBMITTED', evidence: 'Work submitted, confirmation 123' })
assert.equal(rep.tasksClosed, 1)

// ---------- engine: unchecked songs get ONE check job a month ----------
let sum = await runEngine(env, { labelIds: ['lab-b'] })
assert.equal(sum.catalogChecks, 1); assert.equal(tasks('AUDIT_CATALOG', 'lab-b').length, 1)
assert.match(tasks('AUDIT_CATALOG', 'lab-b')[0].input_json, /"pro":"BMI"/)
sum = await runEngine(env, { labelIds: ['lab-b'] }); assert.equal(sum.catalogChecks, 0, 'one a month, one open at a time')
sum = await runEngine(env, { labelIds: ['lab-a'] }); assert.equal(sum.catalogChecks, 0, 'everything on lab-a is checked')

// ---------- chat: "check my songs on ascap" ----------
sqlite.exec("UPDATE lw_catalog_tracks SET pro_status='UNKNOWN' WHERE id='t3'")
const said = await ownerCommand(db, 'lab-a', 1, 'can you check which of my songs are registered on ASCAP')
assert.ok(said.did.includes('catalog-check')); assert.match(said.reply, /all 4 songs at ASCAP/)
assert.equal(await ownerCommand(db, 'lab-a', 1, 'what a nice day'), null)

// ---------- website routes ----------
const origin = 'https://studio.invalid'
const req = (path, method = 'GET', body, user = 1) => app.request(origin + '/api/label-world/labels/lab-a' + path, { method, headers: { Cookie: `studio2u_session=test-session-${user}`, ...(method === 'POST' ? { 'Content-Type': 'application/json', Origin: origin } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }, env)
let res = await req('/catalog/check'); assert.equal(res.status, 200); assert.equal((await res.json()).pro, 'ASCAP')
res = await req('/catalog/check', 'POST', {}, 3); assert.equal(res.status, 403)
res = await req('/catalog/check', 'POST', {}); assert.equal(res.status, 200)
res = await req('/catalog/bulk', 'POST', { trackIds: ['t3'], proStatus: 'NOT_REGISTERED' }, 3); assert.equal(res.status, 403)
res = await req('/catalog/bulk', 'POST', { trackIds: ['t3'], proStatus: 'NOT_REGISTERED' }); assert.equal(res.status, 200); assert.equal((await res.json()).updated, 1)
res = await req('/catalog/writers', 'POST', {}); assert.equal(res.status, 200, await res.clone().text())
res = await req('/catalog/register-all', 'POST', {}, 3); assert.equal(res.status, 403)
res = await req('/catalog/register-all', 'POST', {}); assert.equal(res.status, 200, await res.clone().text())
res = await app.request(origin + '/api/label-world/labels/lab-b/catalog/check', { headers: { Cookie: 'studio2u_session=test-session-1' } }, env); assert.equal(res.status, 404, 'other labels stay private')

// ---------- agents can find the tools ----------
for (const t of ['request_catalog_check', 'report_catalog_check', 'save_writers_bulk']) assert.ok(TOPICS.register.tools.includes(t))

sqlite.close()
console.log('PASS catalog check: one agent job checks every song at ASCAP/BMI (+SoundExchange) while the owner is logged in, one report updates them all (never overrides Not my song or a registration), one form saves "I wrote it 100%" for all own songs, one owner tap approves registering the whole batch (STOP still halts it), bulk select instead of dropdowns, monthly auto-check, chat command, owner/viewer permissions')
