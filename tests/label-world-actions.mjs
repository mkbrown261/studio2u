// "Do it", not "tell me about it": the owner's real Label World conversation, replayed.
//  - Know-me button + "I AM AVIATOR KEYZ NOT AVIATOR KEYYZ" + Apple link -> name fixed, link
//    confirmed, public lookup, KNOW_ARTIST job; NOT a social-analytics case.
//  - "register my songs on ASCAP" / "ASCAP AND IM LOGGED IN" / "use screen control" ->
//    PRO saved, REGISTER_WORK screen-control jobs queued (owner presses Submit), never "emails",
//    never re-asks the PRO, asks only what blocks the other songs.
//  - Eric's name-dispute case: "don't worry about that" stops the question.
import assert from 'node:assert/strict'
import { fixture } from './label-world-api-fixture.mjs'
const { talk } = await import('../src/label-world/autonomy/talk.ts')
const a = await import('../src/label-world/autonomy/actions.ts')
const u = await import('../src/label-world/autonomy/understand.ts')

const { sqlite, db, app } = fixture()
sqlite.exec(`INSERT INTO lw_labels(id,name) VALUES ('lab-a','Aviator Music Group'),('lab-b','Other');
INSERT INTO lw_memberships VALUES ('lab-a',1,'owner'),('lab-b',2,'owner'),('lab-a',3,'viewer');
INSERT INTO lw_label_identity(label_id,artist_name,legal_name,aliases_json,pro,ipi) VALUES ('lab-a','Aviator Keyyz','Mason Brown','["Aviator Keyyz"]',NULL,NULL);
INSERT INTO lw_catalog_tracks(id,label_id,source,source_id,title,artist_credit,isrc,release_date,work_json) VALUES
 ('t1','lab-a','deezer','1','22','Aviator Keyz','QZ85M1979735','2019-05-01','{"writers":[{"legalName":"Mason Brown","role":"writer","split":100}]}'),
 ('t2','lab-a','deezer','2','Crash and Burn','Aviator Keyz',NULL,'2013-02-25','{}'),
 ('t3','lab-a','deezer','3','Done Already','Aviator Keyz',NULL,'2012-01-01','{}');
UPDATE lw_catalog_tracks SET pro_status='REGISTERED' WHERE id='t3';`)
const lookups = []
const lookup = async url => {
  lookups.push(url)
  if (url.includes('musicbrainz.org/ws/2/artist?query')) return { artists: [] }
  if (url.includes('api.deezer.com/search/artist')) return { data: [{ id: 9, name: 'Aviator Keyyz', nb_fan: 3 }] }
  if (url.includes('itunes.apple.com')) return { results: [{ artistId: 953548295, artistName: 'Aviator Keyz', artistLinkUrl: 'https://music.apple.com/us/artist/aviator-keyz/953548295?uo=4', primaryGenreName: 'Hip-Hop/Rap' }] }
  throw new Error('unexpected ' + url)
}
const say = (text, extra = {}) => talk(db, 'lab-a', 1, { text, agent: 'researcher', ...extra }, undefined, { lookup })
const cases = () => sqlite.prepare("SELECT id,playbook,facts_json FROM lw_cases WHERE label_id='lab-a'").all()
const tasks = kind => sqlite.prepare("SELECT title,capability,agent_role,input_json FROM lw_tasks WHERE label_id='lab-a' AND kind=? ORDER BY title").all(kind)

// ---------- helpers ----------
assert.deepEqual(a.nameCorrection('I AM AVIATOR KEYZ NOT AVIATOR KEYYZ  HERE IS MY ITUNES LINK https://x'), { name: 'Aviator Keyz', notName: 'Aviator Keyyz' })
assert.equal(a.nameCorrection("I'm logged in not at home"), null)
assert.equal(a.nameCorrection('I am tired not angry'), null)
assert.equal(a.wantsAscap('I NEED YOU TO REGISTER MY SONGS ON ASCAP FOR ME', { registerCase: false, pro: null }), true)
assert.equal(a.wantsAscap('THERE ARE NO FUCKING EMAILS YOU NEED TO USE SCREN CONTROL AND PUT MY SONGS ON ASCAP USING THE WORKFLOW', { registerCase: false, pro: null }), true)
assert.equal(a.wantsAscap('my song 22 was on Baddies and I never got paid', { registerCase: false, pro: 'ASCAP' }), false)
assert.equal(a.wantsAscap('someone is using my name, register a complaint', { registerCase: false, pro: 'ASCAP' }), false)

// ---------- 1) the Know-me button text ----------
const knowText = 'Get to know me. Use studio2u_guide know_me: confirm my profiles with me, search the web for my socials and press, read my analytics read-only (account totals and my last 10 posts), and ask me the next questions. Then tell me who you think I am. I AM AVIATOR KEYZ NOT AVIATOR KEYYZ  HERE IS MY ITUNES LINK https://music.apple.com/us/artist/aviator-keyz/953548295'
let t = await say(knowText)
assert.equal(t.handled, true); assert.equal(t.action, true); assert.equal(t.caseId, null)
assert.equal(cases().length, 0, 'know me must not open a social-analytics case')
const idr = sqlite.prepare("SELECT artist_name,aliases_json,apple_artist_id FROM lw_label_identity WHERE label_id='lab-a'").get()
assert.equal(idr.artist_name, 'Aviator Keyz'); assert.deepEqual(JSON.parse(idr.aliases_json), []); assert.equal(idr.apple_artist_id, '953548295')
assert.equal(sqlite.prepare("SELECT status FROM lw_artist_links WHERE label_id='lab-a' AND url='https://music.apple.com/us/artist/aviator-keyz/953548295'").get().status, 'CONFIRMED')
assert.ok(lookups.some(x => x.includes('Aviator%20Keyz')), 'public lookup uses the corrected name')
assert.ok(!lookups.some(x => /Keyyz/i.test(decodeURIComponent(x))), 'never searches the wrong name')
assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM lw_artist_links WHERE label_id='lab-a' AND url LIKE '%deezer.com/artist/9%'").get().n, 0, 'the Keyyz namesake is not suggested')
assert.equal(tasks('KNOW_ARTIST').length, 1)
assert.match(t.reply, /you're Aviator Keyz, not Aviator Keyyz/); assert.match(t.reply, /Apple Music/); assert.match(t.reply, /who I think you are/i); assert.match(t.reply, /A few questions/)
assert.doesNotMatch(t.reply, /Which accounts should I read/)
const msgs = sqlite.prepare("SELECT role,model FROM lw_employee_messages WHERE label_id='lab-a' AND agent_id='researcher' ORDER BY rowid").all()
assert.deepEqual(msgs.map(m => m.role), ['user', 'assistant']); assert.equal(msgs[1].model, 'action')
// pressing it again does not pile up research jobs
await say(knowText); assert.equal(tasks('KNOW_ARTIST').length, 1)

// ---------- 2) "I NEED YOU TO REGISTER MY SONGS ON ASCAP FOR ME" ----------
t = await say('I NEED YOU TO REGISTER MY SONGS ON ASCAP FOR ME')
assert.equal(t.action, true)
assert.equal(sqlite.prepare("SELECT pro FROM lw_label_identity WHERE label_id='lab-a'").get().pro, 'ASCAP')
assert.doesNotMatch(t.reply, /drafting|approve.*email|Which PRO/i)
assert.match(t.reply, /screen control/); assert.match(t.reply, /0 of 3 registered|1 of 3 registered/)
assert.match(t.reply, /IPI number/); assert.match(t.reply, /Who wrote "Crash and Burn"/); assert.match(t.reply, /no publisher/)
assert.equal(t.done, false); assert.ok(t.caseId)
let rc = cases().find(c => c.playbook === 'register-songs'); assert.equal(JSON.parse(rc.facts_json).pro, 'ASCAP')

// ---------- 3) "ASCAP AND IM LOGGED IN" inside the case: never saved as the publisher ----------
t = await say('ASCAP\n\nAND IM LOGGED IN', { caseId: t.caseId })
assert.equal(t.action, true); assert.doesNotMatch(t.reply, /drafting|approve.*email|Which PRO/i)
rc = cases().find(c => c.playbook === 'register-songs'); assert.doesNotMatch(String(JSON.parse(rc.facts_json).publisher), /ASCAP/)
assert.equal(sqlite.prepare("SELECT artist_name FROM lw_label_identity WHERE label_id='lab-a'").get().artist_name, 'Aviator Keyz')

// ---------- 4) answers -> screen-control jobs ----------
t = await say('my ipi is 00123456789, no publisher, just me', { caseId: t.caseId })
assert.equal(sqlite.prepare("SELECT ipi FROM lw_label_identity WHERE label_id='lab-a'").get().ipi, '00123456789')
const reg = tasks('REGISTER_WORK')
assert.deepEqual(reg.map(x => x.title), ['Register "22" at ASCAP (you press Submit)', 'Register "Crash and Burn" at ASCAP (you press Submit)'])
assert.ok(reg.every(x => x.capability === 'SCREEN_CONTROL' && x.agent_role === 'publishing_administrator' && JSON.parse(x.input_json).mode === 'FILL'))
assert.match(t.reply, /2 songs are queued/); assert.match(t.reply, /approve Submit/); assert.match(t.reply, /Register a Work/)
assert.equal(t.done, true)
const w2 = JSON.parse(sqlite.prepare("SELECT work_json FROM lw_catalog_tracks WHERE id='t2'").get().work_json).writers
assert.deepEqual(w2, [{ legalName: 'Mason Brown', role: 'writer', split: 100, noPublisher: true }])

// ---------- 5) the angry follow-up: same jobs, no duplicates, no emails ----------
t = await say('THERE ARE NO FUCKING EMAILS YOU NEED TO USE SCREN CONTROL AND PUT MY SONGS ON ASCAP USING THE WORKFLOW')
assert.equal(t.action, true); assert.equal(tasks('REGISTER_WORK').length, 2)
assert.doesNotMatch(t.reply, /drafting the emails|Which PRO/i); assert.match(t.reply, /On it: registering your songs on ASCAP with screen control/)
assert.equal(cases().filter(c => c.playbook === 'register-songs').length, 1)

// ---------- web route passes env (agent wake) and keeps permissions ----------
const web = (user, body) => app.request('http://localhost/api/label-world/labels/lab-a/talk', { method: 'POST', headers: { Cookie: 'studio2u_session=test-session-' + user, Origin: 'http://localhost', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, { DB: db })
let r = await web(1, { text: 'put my songs on ascap' }); assert.equal(r.status, 200); assert.equal((await r.json()).action, true)
r = await web(3, { text: 'put my songs on ascap' }); assert.equal(r.status, 403)
await assert.rejects(talk(db, 'lab-b', 1, { text: 'register my songs on ascap' }), /not found|permission/i)

// ---------- paused agents: nothing queued, honest reply ----------
sqlite.exec("INSERT INTO lw_agent_control(label_id,paused) VALUES ('lab-a',1)")
t = await say('register my songs on ascap'); assert.match(t.reply, /stopped/); assert.equal(tasks('REGISTER_WORK').length, 2)
sqlite.exec("DELETE FROM lw_agent_control")

// ---------- unsupported PRO: saved, honest about the workflow ----------
sqlite.exec("UPDATE lw_label_identity SET pro=NULL")
t = await say('register my songs on SESAC'); assert.match(t.reply, /built for ASCAP and BMI/)
sqlite.exec("UPDATE lw_label_identity SET pro='ASCAP'")

// ---------- the TV-money story still opens its case ----------
t = await talk(db, 'lab-a', 1, { text: 'My song 22 was on Baddies and I never got paid, nobody asked me', playbook: 'tv-cue-sheet' }, async () => [])
assert.equal(t.action, undefined); assert.equal(t.case.title.includes('22'), true)

// ---------- register-songs case parsing + per-playbook completion text ----------
let und = await u.understand('ASCAP and my IPI is 00123456789', { playbook: 'register-songs', facts: { story: 'x' }, titles: [], me: { name: 'Mason Brown', pro: null } })
assert.equal(und.facts.pro, 'ASCAP (IPI 00123456789)'); assert.equal(und.facts.publisher, undefined)
und = await u.understand('no publisher', { playbook: 'register-songs', facts: { story: 'x', pro: 'ASCAP' }, titles: [], me: { name: 'Mason Brown', pro: 'ASCAP' } })
assert.equal(und.facts.publisher, 'No publisher')
assert.doesNotMatch(u.sayUnderstood(und, null), /email/); assert.match(u.sayUnderstood(und, null), /screen control/)

// ---------- Eric's name dispute: litigation + skip ----------
assert.equal(u.isSkip('DONT WORRY ABOUT THAT'), true); assert.equal(u.isSkip('yes'), false); assert.equal(u.isSkip('I SAID IM ALREADY IN LITIGATION!!'), true)
und = await u.understand('someone is using my name, we are already in litigation, I just want my money', { playbook: 'name-dispute', titles: [], me: { name: 'Mason Brown', pro: 'ASCAP' } })
assert.equal(und.facts.firstUse, 'With your attorney (already in litigation)'); assert.match(und.facts.harm, /Money/)
assert.ok(und.ask.every(x => !['firstUse', 'evidence', 'harm'].includes(x.key)))
und = await u.understand('DONT WORRY ABOUT THAT', { playbook: 'name-dispute', facts: { story: 'x', firstUse: 'a', evidence: 'b', harm: 'c' }, titles: [], me: { name: 'Mason Brown', pro: 'ASCAP' } })
assert.equal(und.facts.otherArtist, u.SKIPPED); assert.equal(und.ask.length, 0)
und = await u.understand('his name is aviator key, hes a producer with no music out, thats not me', { playbook: 'name-dispute', facts: { story: 'x' }, titles: [], me: { name: 'Mason Brown', pro: 'ASCAP' } })
assert.match(und.facts.otherArtist, /aviator key, a producer, no music out as an artist, not you/)

console.log('PASS actions: know-me button (name fixed to Aviator Keyz, Apple link confirmed, lookup under the right name, one KNOW_ARTIST job, no analytics case), "register my songs on ASCAP" queues REGISTER_WORK screen-control jobs (PRO/IPI/writers/no-publisher from plain words, owner presses Submit), never says emails or re-asks the PRO, no duplicates, paused/other-PRO/viewer/tenant handled, TV story unaffected, name-dispute litigation + skip')
