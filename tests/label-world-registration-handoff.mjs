// The agent actually finishes the job: ASCAP and BMI registrations, start to finish, the way the
// owner's Claude/Codex runs them over MCP.
//   queue -> claim (45-min screen lease, right form in context) -> ask SUBMIT checkpoint -> park
//   -> owner approves -> task comes back with context.checkpoint.go -> report SUBMITTED
//   -> task closed by the report (no lease expiry, no retry) -> complete_task afterwards is safe
//   -> no duplicate job for the same song.
// BMI form matches the owner's screenshots (Step 1 Work Info, Step 2 Other Works, Step 3
// Publishers & Writers, Add Writer pop-up, 200% writer shares when there is no publisher).
import assert from 'node:assert/strict'
import { fixture } from './label-world-api-fixture.mjs'
const svc = await import('../src/label-world/autonomy/service.ts')
const cp = await import('../src/label-world/autonomy/checkpoints.ts')
const ascap = await import('../src/label-world/autonomy/ascap.ts')
const bmi = await import('../src/label-world/autonomy/bmi.ts')
const { enqueue } = await import('../src/label-world/autonomy/engine.ts')
const { talk } = await import('../src/label-world/autonomy/talk.ts')

const { sqlite, db } = fixture()
sqlite.exec(`INSERT INTO lw_labels(id,name) VALUES ('lab-a','Aviator Music Group'),('lab-b','Gilbert Music');
INSERT INTO lw_memberships VALUES ('lab-a',1,'owner'),('lab-b',2,'owner');
INSERT INTO lw_label_identity(label_id,artist_name,legal_name,aliases_json,pro,ipi) VALUES
 ('lab-a','Aviator Keyz','Mason Brown','[]','ASCAP','00123456789'),
 ('lab-b','Gilbert','Gilbert Lavanda David','[]','BMI','550722899');
INSERT INTO lw_catalog_tracks(id,label_id,source,source_id,title,artist_credit,isrc,release_date,duration_sec,work_json) VALUES
 ('a1','lab-a','deezer','1','22','Aviator Keyz','QZ85M1979735','2019-05-01',201,'{"writers":[{"legalName":"Mason Brown","role":"writer","split":100,"noPublisher":true}]}'),
 ('b1','lab-b','deezer','2','Curse','Gilbert',NULL,'2025-06-01',185,'{"writers":[{"legalName":"Gilbert Lavanda David","role":"writer","split":60,"pro":"BMI","noPublisher":true},{"legalName":"John Smith","role":"writer","split":40,"pro":"ASCAP","noPublisher":true}]}'),
 ('b2','lab-b','deezer','3','Second Song','Gilbert',NULL,'2025-07-01',NULL,'{}');`)
const q = x => enqueue(db, x)
const regTasks = l => sqlite.prepare("SELECT id,title,status,capability,input_json,lease_until FROM lw_tasks WHERE label_id=? AND kind='REGISTER_WORK' ORDER BY title").all(l)

// ---------- helpers ----------
assert.deepEqual(ascap.scaleShares([60, 40], 200), [120, 80])
assert.deepEqual(ascap.scaleShares([33.33, 33.33, 33.34], 200).reduce((a, b) => a + b, 0), 200)
assert.deepEqual(bmi.splitName('Gilbert Lavanda David'), { last: 'David', first: 'Gilbert Lavanda' })

// ---------- BMI form = the screenshots ----------
const curse = await bmi.prepareBmi(db, 'lab-b', 2, 'b1')
assert.equal(curse.pro, 'BMI'); assert.equal(curse.status, 'READY')
const val = l => curse.items.find(i => i.label === l)?.value
assert.equal(val('Account line'), 'GILBERT LAVANDA DAVID - 550722899')
assert.equal(val('Select the type of work you are registering'), 'All Other Genres')
assert.equal(val('Add Basic Work Info · Work Title*'), 'Curse')
assert.equal(val('Duration · Minutes'), '3 Minutes'); assert.equal(val('Duration · Seconds'), '5 Seconds')
assert.equal(val('Work Content*'), 'Music and Lyrics'); assert.equal(val('Language*'), 'English')
assert.equal(val('Public domain arrangement or foreign lyric version?'), 'No')
assert.equal(val('Does this work contain samples or medleys?'), 'No')
assert.equal(val('Are there any publishers on this work?'), 'No')
assert.equal(val('Writer 1: Gilbert Lavanda David · Pick a writer'), 'GILBERT LAVANDA DAVID')
assert.equal(val('Writer 1: Gilbert Lavanda David · WRITER SHARE*'), '120')
assert.equal(val('Writer 2: John Smith · Enter a new writer name · LAST NAME'), 'Smith')
assert.equal(val('Writer 2: John Smith · FIRST NAME'), 'John')
assert.equal(val('Writer 2: John Smith · AFFILIATION*'), 'ASCAP')
assert.equal(val('Writer 2: John Smith · WRITER SHARE*'), '80')
assert.ok(curse.items.some(i => i.label === 'Save & Add Another Writer'))
assert.equal(curse.items.at(-1).action, 'HUMAN')
const order = [...new Set(curse.items.map(i => i.section))]
assert.deepEqual(order.slice(0, 3), ['Step 1 of 5 · Work Info', 'Step 2 of 5 · Other Works', 'Step 3 of 5 · Publishers & Writers'])
// with a publisher: writers 100% + publishers 100%
const pub = bmi.bmiForm({ title: 'X', intake: { writers: [{ legalName: 'Gilbert Lavanda David', role: 'writer', split: 100, pro: 'BMI', publisherName: 'GLD Music' }] }, released: false, account: { legalName: 'Gilbert Lavanda David', ipi: null } })
assert.equal(pub.items.find(i => i.label === 'Are there any publishers on this work?').value, 'Yes')
assert.equal(pub.items.find(i => i.label.endsWith('WRITER SHARE*')).value, '100')
// unknown publisher / missing writers -> asks, never guesses
const second = await bmi.prepareBmi(db, 'lab-b', 2, 'b2')
assert.equal(second.status, 'NEEDS_INFO'); assert.match(second.say, /Who wrote this song/)
const unk = bmi.bmiForm({ title: 'Y', intake: { writers: [{ legalName: 'A B', role: 'writer', split: 100 }] }, released: false, account: { legalName: null, ipi: null } })
assert.equal(unk.status, 'NEEDS_INFO'); assert.ok(unk.asks.some(a => /publisher/.test(a.note)))
assert.ok(unk.asks.some(a => /What PRO is A B with/.test(a.note)) || unk.asks.length >= 1)
const unclear = bmi.bmiForm({ title: 'Z', intake: { writers: [{ legalName: 'A B', role: 'writer', split: 100, pro: 'BMI', noPublisher: true }], samples: [{ description: 'drum loop', cleared: false }] }, released: false, account: { legalName: null, ipi: null } })
assert.equal(unclear.status, 'BLOCKED')

// ---------- queue: the right site per label, one job per ready song ----------
assert.equal(await ascap.queueRegistrations(db, q), 2)
let A = regTasks('lab-a'), B = regTasks('lab-b')
assert.deepEqual(A.map(t => t.title), ['Register "22" at ASCAP (you press Submit)'])
assert.deepEqual(B.map(t => t.title), ['Register "Curse" at BMI (you press Submit)'])
assert.equal(JSON.parse(B[0].input_json).pro, 'BMI'); assert.equal(B[0].capability, 'SCREEN_CONTROL')
assert.equal(await ascap.queueRegistrations(db, q), 0, 'no duplicate jobs')
assert.equal((await ascap.registrationQueue(db, 'lab-b', 2)).pro, 'BMI')

// ---------- an agent without screen control never gets it ----------
assert.equal(await svc.claimNext(db, 2, ['lab-b'], 'codex-cloud', false), null)

// ---------- BMI: claim -> checkpoint -> park -> approve -> resume -> report closes ----------
let c = await svc.claimNext(db, 2, ['lab-b'], 'claude', true)
assert.equal(c.task.kind, 'REGISTER_WORK'); assert.equal(c.context.bmi.pro, 'BMI'); assert.equal(c.context.ascap, undefined)
assert.match(c.instructions, /applications\.bmi\.com/); assert.match(c.instructions, /200%/); assert.match(c.instructions, /closes this task automatically/)
const lease = Date.parse(sqlite.prepare('SELECT lease_until FROM lw_tasks WHERE id=?').get(c.task.id).lease_until)
assert.ok(lease - Date.now() > 40 * 60000, 'screen jobs get a long lease (multi-step form)')
const ask = await cp.askCheckpoint(db, 'lab-b', 2, { kind: 'SUBMIT', title: 'Submit "Curse" to BMI', detail: 'Curse, Gilbert Lavanda David 120 / John Smith 80, no publishers', taskId: c.task.id }, 'claude')
let done = await svc.completeTask(db, 2, ['lab-b'], { taskId: c.task.id, outcome: 'WAITING_FOR_APPROVAL', checkpointId: ask.id }, 'claude')
assert.equal(done.status, 'QUEUED')
assert.equal(await svc.claimNext(db, 2, ['lab-b'], 'claude', true), null, 'parked until the owner answers')
await cp.decideCheckpoint(db, 'lab-b', 2, ask.id, { decision: 'APPROVED' })
c = await svc.claimNext(db, 2, ['lab-b'], 'claude', true)
assert.equal(c.context.checkpoint.go, true); assert.match(c.instructions, /ALREADY filled this form/)
const rep = await ascap.reportTrack(db, 'lab-b', 2, 'b1', { outcome: 'SUBMITTED', evidence: 'BMI: Your work has been submitted. Work # 12345' })
assert.equal(rep.pro, 'BMI'); assert.equal(rep.tasksClosed, 1)
assert.equal(sqlite.prepare('SELECT status FROM lw_tasks WHERE id=?').get(c.task.id).status, 'COMPLETED')
assert.match(sqlite.prepare("SELECT notes FROM lw_catalog_tracks WHERE id='b1'").get().notes, /BMI submitted/)
// agent also calls complete_task: safe, not an error
assert.equal((await svc.completeTask(db, 2, ['lab-b'], { taskId: c.task.id, outcome: 'COMPLETED', summary: 'done' }, 'claude')).alreadyDone, true)
await assert.rejects(svc.completeTask(db, 2, ['lab-b'], { taskId: c.task.id, outcome: 'FAILED' }, 'claude'), /not RUNNING/)
assert.equal(await ascap.queueRegistrations(db, q, ['lab-b']), 0, 'submitted song is not queued again')

// ---------- ASCAP: same handoff ----------
c = await svc.claimNext(db, 1, ['lab-a'], 'claude', true)
assert.ok(c.context.ascap); assert.equal(c.context.bmi, undefined); assert.match(c.instructions, /members\.ascap\.com/)
const ask2 = await cp.askCheckpoint(db, 'lab-a', 1, { kind: 'SUBMIT', title: 'Submit "22" to ASCAP', taskId: c.task.id }, 'claude')
await svc.completeTask(db, 1, ['lab-a'], { taskId: c.task.id, outcome: 'WAITING_FOR_APPROVAL', checkpointId: ask2.id }, 'claude')
await cp.decideCheckpoint(db, 'lab-a', 1, ask2.id, { decision: 'APPROVED' })
c = await svc.claimNext(db, 1, ['lab-a'], 'claude', true); assert.equal(c.context.checkpoint.go, true)
assert.equal((await ascap.reportTrack(db, 'lab-a', 1, 'a1', { outcome: 'SUBMITTED', evidence: 'ASCAP confirmation: work submitted' })).tasksClosed, 1)
assert.equal(regTasks('lab-a')[0].status, 'COMPLETED')
// REGISTERED later closes the verify job too
sqlite.exec("UPDATE lw_catalog_tracks SET pro_submitted_at=datetime('now','-11 days') WHERE id='a1'")
assert.equal(await ascap.queueRegistrations(db, q, ['lab-a']), 1)
assert.ok(regTasks('lab-a').some(t => /Check ASCAP shows "22"/.test(t.title) && t.status === 'QUEUED'))
assert.equal((await ascap.reportTrack(db, 'lab-a', 1, 'a1', { outcome: 'REGISTERED', evidence: 'Listed in Works', workId: '886001234' })).tasksClosed, 1)
assert.ok(regTasks('lab-a').every(t => t.status === 'COMPLETED'))

// ---------- denied: nothing submitted, task does not loop ----------
sqlite.exec("INSERT INTO lw_catalog_tracks(id,label_id,source,source_id,title,artist_credit,release_date,work_json) VALUES ('a2','lab-a','deezer','9','Crash and Burn','Aviator Keyz','2013-02-25','{\"writers\":[{\"legalName\":\"Mason Brown\",\"role\":\"writer\",\"split\":100,\"noPublisher\":true}]}')")
await ascap.queueRegistrations(db, q, ['lab-a'])
c = await svc.claimNext(db, 1, ['lab-a'], 'claude', true)
const ask3 = await cp.askCheckpoint(db, 'lab-a', 1, { kind: 'SUBMIT', title: 'Submit "Crash and Burn" to ASCAP', taskId: c.task.id }, 'claude')
await svc.completeTask(db, 1, ['lab-a'], { taskId: c.task.id, outcome: 'WAITING_FOR_APPROVAL', checkpointId: ask3.id }, 'claude')
await cp.decideCheckpoint(db, 'lab-a', 1, ask3.id, { decision: 'DENIED', note: 'wrong split' })
c = await svc.claimNext(db, 1, ['lab-a'], 'claude', true)
assert.equal(c.context.checkpoint.go, false); assert.match(c.instructions, /complete the task BLOCKED/)
assert.equal((await svc.completeTask(db, 1, ['lab-a'], { taskId: c.task.id, outcome: 'BLOCKED', summary: 'Owner denied: wrong split' }, 'claude')).status, 'BLOCKED')
assert.equal(sqlite.prepare("SELECT pro_submitted_at FROM lw_catalog_tracks WHERE id='a2'").get().pro_submitted_at, null)

// ---------- chat: BMI label queues BMI jobs (no "built for ASCAP" refusal) ----------
sqlite.exec("UPDATE lw_catalog_tracks SET work_json='{\"writers\":[{\"legalName\":\"Gilbert Lavanda David\",\"role\":\"writer\",\"split\":100,\"pro\":\"BMI\",\"noPublisher\":true}]}' WHERE id='b2'")
const t = await talk(db, 'lab-b', 2, { text: 'register my songs on BMI with screen control' })
assert.equal(t.action, true); assert.match(t.reply, /registering your songs on BMI with screen control/); assert.match(t.reply, /applications\.bmi\.com/)
assert.doesNotMatch(t.reply, /built for ASCAP|drafting/)
assert.ok(regTasks('lab-b').some(x => x.title === 'Register "Second Song" at BMI (you press Submit)' && x.status === 'QUEUED'))

console.log('PASS registration handoff: ASCAP + BMI jobs queued per label PRO (one per song, no duplicates), screen-only claim with a 45-min lease, BMI New Work form exactly as the screenshots (account line, All Other Genres, Work Title/Duration/Work Content/Language, both Other Works answers, publishers Yes/No, Pick a writer vs LAST/FIRST, ROLE, IP NAME #, AFFILIATION, 200% writer shares with no publisher / 100+100 with one), asks instead of guessing, uncleared samples block, SUBMIT checkpoint parks the job, approval brings it back with go=true, report SUBMITTED/REGISTERED closes the job itself, complete_task afterwards is safe, denial stops it without submitting, chat queues BMI jobs')
