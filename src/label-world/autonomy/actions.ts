// "Do it", not "tell me about it". When the owner asks for an ACTION that already has a job
// behind it, run the job right away instead of opening a question-and-answer case:
//   - "register my songs on ASCAP" (or BMI) / "use screen control" -> save the PRO, queue one
//     REGISTER_WORK screen-control task per ready song (the agent fills ASCAP's Register a Work
//     form or BMI's 5-step New Work form, the owner approves Submit), wake the agent, and ask in ONE message only what blocks
//     the other songs (writers/splits, IPI, publisher). Never mentions emails.
//   - "get to know me" / an Apple Music or Spotify artist link / "I am X not Y" -> fix the
//     artist name, save the owner's own links as confirmed, run the free public lookup, queue
//     the KNOW_ARTIST research job, and answer with who we think they are + the next questions.
// No AI tokens are spent here. Submit on ASCAP stays human-only (checkpoint).
import { ServiceError, requireEditor } from './service'
import { enqueue, wakeAgents } from './engine'
import type { Lookup } from './discovery'

const PRO_RE = /\b(ascap|bmi|sesac|gmr)\b/i
const tight = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '')
/** "AVIATOR KEYZ" -> "Aviator Keyz"; mixed case is kept exactly as typed. */
export function tidyName(s: string) {
  const t = s.trim().replace(/\s+/g, ' ').replace(/^["'“]|["'”]$/g, '')
  return t.length > 3 && t === t.toUpperCase() ? t.toLowerCase().replace(/(^|[\s-])([a-z])/g, (_, a, b) => a + b.toUpperCase()) : t
}

/** "I AM AVIATOR KEYZ NOT AVIATOR KEYYZ" -> { name: 'Aviator Keyz', notName: 'Aviator Keyyz' }. */
export function nameCorrection(text: string): { name: string; notName: string | null } | null {
  const m = /\bI(?:'?M| AM)\s+([A-Za-z0-9$][\w .&'$-]{1,40}?)\s*,?\s+(?:AND\s+)?NOT\s+([A-Za-z0-9$][\w .&'$-]{1,40}?)(?=\s{2,}|\s*[.,!;\n]|\s+(?:here|my|this|and|so|but|please|plz)\b|\s*$)/i.exec(text)
  // Only a real correction: the two names look alike ("Aviator Keyz" vs "Aviator Keyyz"), so
  // "I'm logged in, not at home" never renames the artist.
  if (m && tight(m[1]).slice(0, 4) === tight(m[2]).slice(0, 4) && tight(m[1]) !== tight(m[2]) && !/\b(logged|sure|going|trying|ready|done|signed)\b/i.test(m[1])) return { name: tidyName(m[1]), notName: tidyName(m[2]) }
  const n = /\bmy (?:artist |stage )?name is\s+([A-Za-z0-9$][\w .&'$-]{1,40}?)(?=\s*[.,!;\n]|\s+(?:not|and|here|my)\b|\s*$)/i.exec(text)
  return n ? { name: tidyName(n[1]), notName: null } : null
}

export function wantsKnowMe(text: string, inCase: boolean) {
  if (/\bget to know me\b|\bknow_me\b|\bknow me better\b|\bwho (do )?you think i am\b/i.test(text)) return true
  if (inCase) return false
  return /music\.apple\.com\/[^\s]*artist\/|itunes\.apple\.com\/[^\s]*artist\/|open\.spotify\.com\/artist\//i.test(text) || Boolean(nameCorrection(text))
}

/** Register-on-ASCAP requests. In an open "Register my songs" case every answer comes here too. */
export function wantsAscap(text: string, ctx: { registerCase: boolean; pro: string | null }) {
  const t = text.toLowerCase()
  const proWord = PRO_RE.test(t)
  const doIt = /\b(register|put|submit|file|upload|add|enter|fill|do|get)\b[^.!?]{0,60}\b(ascap|songs?|records?|music|catalog|works?|tracks?)\b/.test(t)
  const screen = /\b(scre+n ?control|use (the )?workflow|the workflow|your workflow|fill (it|them|the form) (in|out)|logged in)\b/.test(t)
  if (ctx.registerCase) return true
  if (proWord && (doIt || screen)) return true
  if (screen && /\b(songs?|records?|ascap|register)\b/.test(t)) return true
  // "Register my songs" with the label already at ASCAP means the same thing.
  return ctx.pro === 'ASCAP' && /\bregister\b[^.!?]{0,40}\b(songs?|records?|music|catalog|tracks?|the rest)\b/.test(t) && !/\b(using my name|stole|owe|paid|split)\b/.test(t)
}

type Ctx = { activePlaybook: string | null; caseId: string | null; env?: any; lookup?: Lookup; wakeFetch?: typeof fetch }
export type ActionResult = { reply: string; did: string[]; caseId: string | null; done: boolean }

export async function ownerAction(db: any, label: string, actor: number, text: string, ctx: Ctx): Promise<ActionResult | null> {
  const idr: any = await db.prepare('SELECT artist_name,legal_name,pro,ipi FROM lw_label_identity WHERE label_id=?').bind(label).first()
  if (wantsKnowMe(text, Boolean(ctx.caseId))) return knowMe(db, label, actor, text, ctx)
  if (wantsAscap(text, { registerCase: ctx.activePlaybook === 'register-songs', pro: idr?.pro ?? null })) return registerAtAscap(db, label, actor, text, idr, ctx)
  return null
}

async function wake(db: any, label: string, ctx: Ctx) {
  if (!ctx.env) return 'NO_ENV'
  return wakeAgents(db, ctx.env, label, ctx.wakeFetch ?? fetch).catch(() => 'FAILED')
}
const agentLine = (w: string) => w === 'WOKEN' || w === 'THROTTLED'
  ? 'Your agent has been told and is starting now.'
  : 'Your agent picks this up the next time it checks in. To start right now: open Claude (Studio2U connected, Claude in Chrome on so it can see your screen) and say "do my Studio2U tasks".'

// ---------------------------------------------------------------- ASCAP
async function registerAtAscap(db: any, label: string, actor: number, text: string, idr: any, ctx: Ctx): Promise<ActionResult> {
  await requireEditor(db, label, actor)
  const { queueRegistrations, registrationQueue, saveTrackWork, workOf } = await import('./ascap')
  const did: string[] = [], say: string[] = []
  if (!idr) return { reply: 'Tell me your artist name and legal name first (Who I am), then I can register your songs.', did, caseId: ctx.caseId, done: true }
  if (await db.prepare('SELECT paused FROM lw_agent_control WHERE label_id=? AND paused=1').bind(label).first()) {
    return { reply: 'Your agents are stopped right now. Say "resume" and I will start registering your songs on ASCAP.', did, caseId: ctx.caseId, done: true }
  }
  // 1) What they told us: PRO, IPI, writers, publisher.
  const proM = PRO_RE.exec(text), pro = proM ? proM[1].toUpperCase() : idr.pro
  const ipiM = /\b(?:ipi|cae)?\s*#?\s*:?\s*(\d[\d\s.-]{7,14}\d)\b/i.exec(text)
  let ipi: string | null = null
  if (ipiM) { const d = ipiM[1].replace(/[\s.-]/g, ''); if (/^\d{9,11}$/.test(d)) ipi = d }
  if ((proM && pro !== idr.pro) || (ipi && ipi !== idr.ipi)) {
    await db.prepare('UPDATE lw_label_identity SET pro=COALESCE(?,pro),ipi=COALESCE(?,ipi),updated_at=CURRENT_TIMESTAMP WHERE label_id=?').bind(proM ? pro : null, ipi, label).run()
    if (proM) did.push('pro'); if (ipi) did.push('ipi')
  }
  if (pro && pro !== 'ASCAP' && pro !== 'BMI') {
    return { reply: `Saved: you're with ${pro}. The screen-control registration workflows are built for ASCAP and BMI, so I can't fill ${pro}'s site yet. Your team can list exactly what to enter for each song instead.`, did, caseId: ctx.caseId, done: true }
  }
  const site = pro === 'BMI' ? 'BMI' : 'ASCAP'
  const legal = idr.legal_name as string | null
  const songs = (await db.prepare(`SELECT id,title,work_json FROM lw_catalog_tracks WHERE label_id=? AND confirmed=1 AND pro_status IN ('NOT_REGISTERED','UNKNOWN') LIMIT 60`).bind(label).all()).results as any[]
  const isMe = (n: string) => Boolean(legal) && tight(n) === tight(legal!)
  const meWords = /^(me|myself|i|mine|just me|me myself)$/i
  const t = text.toLowerCase()
  // "just me" / "I wrote them all": the owner wrote 100% of every song that has no writers yet.
  if (/\b(just me|only me|all me|all mine|i wrote (them|it|all|every|everything|all of them)|wrote (them|it) all( myself)?|100 ?% (mine|me)|i('m| am) the only (writer|songwriter)|by myself)\b/.test(t)) {
    if (!legal) say.push('What is your legal name (as it appears at ASCAP)? I need it to list you as the writer.')
    else {
      let n = 0
      for (const s of songs) if (!(workOf(s).writers ?? []).length) { await saveTrackWork(db, label, actor, s.id, { writers: [{ legalName: legal, role: 'writer', split: 100 }] }); n++ }
      if (n) { did.push('writers'); say.push(`Saved: you (${legal}) wrote 100% of ${n} song${n === 1 ? '' : 's'}.`) }
    }
  }
  // Per song: "22: me 50%, John Smith 50%"
  for (const line of text.split(/\n|;/)) {
    const m = /^\s*"?(.+?)"?\s*[:=–-]\s*(.+%.*)$/.exec(line); if (!m) continue
    const song = songs.find(s => tight(s.title) === tight(m[1])); if (!song) continue
    const writers = [...m[2].matchAll(/([A-Za-z][A-Za-z .'-]{0,60}?)\s*(\d{1,3}(?:\.\d{1,2})?)\s*%/g)].map(x => ({ legalName: meWords.test(x[1].trim()) && legal ? legal : tidyName(x[1].trim()), role: 'writer', split: Number(x[2]) }))
    if (!writers.length) continue
    try { await saveTrackWork(db, label, actor, song.id, { writers }); did.push('writers'); say.push(`Saved writers for "${song.title}": ${writers.map(w => `${w.legalName} ${w.split}%`).join(', ')}.`) }
    catch (e) { say.push(`"${song.title}": ${e instanceof ServiceError ? e.message : 'could not save those writers'}`) }
  }
  // Publisher for the owner's share.
  const noPub = /\b(no publisher|don'?t have (a )?publish(er|ing)|no publishing|not with a publisher|self[- ]?admin)\b/.test(t)
  const pubName = /\b(?:my )?(?:publishing company|publisher)(?: is| called| named|:)\s+([A-Za-z0-9][\w .&'-]{1,60}?)(?=\s*[.,!;\n]|\s*$)/i.exec(text)?.[1]
  if ((noPub || pubName) && legal) {
    let n = 0
    for (const s of await freshSongs(db, label)) {
      const w = workOf(s).writers ?? []
      if (!w.some(x => isMe(x.legalName) && !x.publisherName && !x.noPublisher)) continue
      const next = w.map(x => isMe(x.legalName) && !x.publisherName && !x.noPublisher ? { ...x, ...(pubName ? { publisherName: tidyName(pubName) } : { noPublisher: true }) } : x)
      await saveTrackWork(db, label, actor, s.id, { writers: next }); n++
    }
    if (n) { did.push('publisher'); say.push(pubName ? `Saved: your publisher is ${tidyName(pubName)}.` : 'Saved: no publisher on your share (the agent ticks "This writer has no Publisher on this work").') }
  }

  // 2) Queue every ready song as a screen-control job, right now.
  const queued = await queueRegistrations(db, x => enqueue(db, x), [label])
  const q = await registrationQueue(db, label, actor, 60)
  const open = (await db.prepare(`SELECT title FROM lw_tasks WHERE label_id=? AND kind='REGISTER_WORK' AND status IN ('QUEUED','RUNNING') ORDER BY created_at LIMIT 60`).bind(label).all()).results as any[]
  if (queued) did.push('queued')
  const w = open.length ? await wake(db, label, ctx) : 'NONE'

  // 3) Keep the "Register my songs" case in step so it never re-asks the PRO.
  const caseId = await syncRegisterCase(db, label, actor, ctx, { pro: `${site}${ipi ?? idr.ipi ? ` (IPI ${ipi ?? idr.ipi})` : ''}`, text })

  const lines: string[] = []
  lines.push(open.length ? `On it: registering your songs on ${site} with screen control. No emails.` : `Registering your songs on ${site} with screen control (no emails).`)
  if (say.length) lines.push('', ...say.map(s => `• ${s}`))
  lines.push('', `Progress: ${q.progress}.`)
  if (open.length) {
    lines.push(`${open.length} song${open.length === 1 ? ' is' : 's are'} queued for your agent${queued ? ` (${queued} just added)` : ''}: ${open.slice(0, 8).map(o => o.title.replace(/^Register |^Check (ASCAP|BMI) shows | at (ASCAP|BMI) \(you press Submit\)$| as registered$/g, '')).join(', ')}${open.length > 8 ? ', …' : ''}.`)
    lines.push(site === 'BMI'
      ? 'For each song it opens applications.bmi.com > Works Registration > New Work in your logged-in browser, checks your BMI catalog first so nothing is registered twice, goes through all 5 steps exactly as the screens show (writer shares total 200% when there is no publisher), and stops for you to approve Submit.'
      : 'For each song it opens members.ascap.com > Works > Register a Work in your logged-in browser, checks Works first so nothing is registered twice, types every field exactly as the form shows, presses Save, and stops for you to approve Submit.')
    lines.push(agentLine(w))
  }
  const blocked = q.songs.filter(s => s.status === 'BLOCKED')
  const needs = q.songs.filter(s => s.status === 'NEEDS_INFO')
  if (!q.songs.length) {
    const any: any = await db.prepare(`SELECT COUNT(*) n FROM lw_catalog_tracks WHERE label_id=? AND confirmed=1 AND pro_status<>'NOT_MINE'`).bind(label).first()
    lines.push(any?.n ? 'Every song in your catalog is already registered or checked.' : 'I don\'t see your songs yet. Import your catalog first (Money Found > Catalog > "Is this you?"), then say "register my songs on ASCAP" again.')
  }
  const ask: string[] = []
  if (needs.length) {
    const noWriters = needs.filter(s => s.needs.some(n => /Who wrote this song|You are featured/.test(n)))
    const needIpi = site === 'ASCAP' && needs.some(s => s.needs.some(n => legal && n.includes(`${legal}'s IPI`)))
    const otherIpi = [...new Set(needs.flatMap(s => s.needs.map(n => /What is (.+?)'s IPI number/.exec(n)?.[1]).filter((x): x is string => Boolean(x) && !(legal && x === legal))))]
    const needPub = needs.some(s => s.needs.some(n => legal && n.startsWith(`Does ${legal} have a publisher`)))
    const otherPub = [...new Set(needs.flatMap(s => s.needs.map(n => /^Does (.+?) have a publisher/.exec(n)?.[1]).filter((x): x is string => Boolean(x) && !(legal && x === legal))))]
    if (noWriters.length) ask.push(`Who wrote ${noWriters.length === needs.length && noWriters.length > 3 ? `these ${noWriters.length} songs` : noWriters.slice(0, 6).map(s => `"${s.title}"`).join(', ') + (noWriters.length > 6 ? ` and ${noWriters.length - 6} more` : '')}? If it was all you, say "just me". Otherwise one line per song, like: ${noWriters[0].title}: me 50%, John Smith 50%`)
    if (needIpi && !idr.ipi && !ipi) ask.push('Your IPI number (ASCAP Member Access shows it on your profile). Paste it here.')
    if (needPub) ask.push(`Do you have your own publishing company at ${site}? Say "no publisher", or "my publisher is …".`)
    const needPro = [...new Set(needs.flatMap(s => s.needs.map(n => /^What PRO is (.+?) with/.exec(n)?.[1]).filter((x): x is string => Boolean(x))))]
    if (needPro.length) ask.push(`What PRO is ${needPro.slice(0, 5).join(', ')} with (BMI, ASCAP, SESAC, or none)?`)
    if (otherIpi.length) ask.push(`IPI numbers for ${otherIpi.slice(0, 5).join(', ')} (optional: the agent can search ASCAP by name, but IPI avoids picking the wrong person).`)
    if (otherPub.length) ask.push(`Do ${otherPub.slice(0, 5).join(', ')} have a publisher? Say "no publisher" for them or name it.`)
  }
  if (blocked.length) lines.push('', `On hold (fix first): ${blocked.slice(0, 5).map(s => `"${s.title}": ${s.stops[0]}`).join(' ')}`)
  if (ask.length) {
    lines.push('', `To queue the other ${needs.length} song${needs.length === 1 ? '' : 's'} I need:`)
    ask.forEach((a, i) => lines.push(`${ask.length === 1 ? '' : `${i + 1}. `}${a}`))
    lines.push('', 'Answer right here, and I queue them as soon as they are ready.')
  }
  return { reply: lines.join('\n').trim(), did, caseId, done: !ask.length }
}
async function freshSongs(db: any, label: string) {
  return (await db.prepare(`SELECT id,title,work_json FROM lw_catalog_tracks WHERE label_id=? AND confirmed=1 AND pro_status IN ('NOT_REGISTERED','UNKNOWN') LIMIT 60`).bind(label).all()).results as any[]
}
async function syncRegisterCase(db: any, label: string, actor: number, ctx: Ctx, f: { pro: string; text: string }) {
  const { openCase, updateCase } = await import('./cases')
  const { SKIPPED } = await import('./understand')
  let id = ctx.activePlaybook === 'register-songs' ? ctx.caseId : null
  if (!id) id = (await db.prepare(`SELECT id FROM lw_cases WHERE label_id=? AND playbook='register-songs' AND status NOT IN ('RESOLVED','CLOSED') ORDER BY created_at DESC LIMIT 1`).bind(label).first() as any)?.id ?? null
  const c: any = id ? await db.prepare('SELECT facts_json FROM lw_cases WHERE id=?').bind(id).first() : null
  const have = c ? JSON.parse(c.facts_json || '{}') : {}
  const facts: Record<string, string> = { pro: f.pro }
  // The publisher question is answered per writer on the form, not as a case fact.
  if (!have.publisher || /\bascap\b/i.test(String(have.publisher))) facts.publisher = SKIPPED
  if (id) { await updateCase(db, label, actor, id, { facts, note: `Owner said: "${f.text.slice(0, 300)}" → queued ${f.pro.split(' ')[0]} screen-control registrations.` }, 'owner'); return id }
  const d = await openCase(db, label, actor, { playbook: 'register-songs', facts: { ...facts, story: f.text.slice(0, 2000) } }, 'owner')
  return d.case.id as string
}

// ---------------------------------------------------------------- Know me
async function knowMe(db: any, label: string, actor: number, text: string, ctx: Ctx): Promise<ActionResult> {
  await requireEditor(db, label, actor)
  const { addLink, discoverPublic, getDossier } = await import('./discovery')
  const did: string[] = [], lines: string[] = []
  let id: any = await db.prepare('SELECT artist_name,aliases_json FROM lw_label_identity WHERE label_id=?').bind(label).first()
  const fix = nameCorrection(text)
  if (fix) {
    if (!id) {
      await db.prepare(`INSERT INTO lw_label_identity(label_id,artist_name) VALUES (?,?)`).bind(label, fix.name).run()
      did.push('name'); lines.push(`Got it: you're ${fix.name}.`)
    } else {
      const aliases = (JSON.parse(id.aliases_json || '[]') as string[]).filter(a => !fix.notName || tight(a) !== tight(fix.notName))
      if (id.artist_name !== fix.name || aliases.length !== JSON.parse(id.aliases_json || '[]').length) {
        await db.prepare('UPDATE lw_label_identity SET artist_name=?,aliases_json=?,updated_at=CURRENT_TIMESTAMP WHERE label_id=?').bind(fix.name, JSON.stringify(aliases), label).run()
        did.push('name')
      }
      lines.push(`Got it: you're ${fix.name}${fix.notName ? `, not ${fix.notName}` : ''}. Every agent uses that name from now on.`)
    }
    if (fix.notName) {
      // Anything we suggested for the other name is not you.
      const sug = (await db.prepare(`SELECT id,evidence FROM lw_artist_links WHERE label_id=? AND status='SUGGESTED'`).bind(label).all()).results as any[]
      let n = 0
      for (const l of sug) { const q = /"([^"]{1,80})"/.exec(l.evidence ?? '')?.[1]; if (q && tight(q) === tight(fix.notName)) { await db.prepare(`UPDATE lw_artist_links SET status='NOT_ME',updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(l.id).run(); n++ } }
      if (n) lines.push(`Removed ${n} profile${n === 1 ? '' : 's'} that belong to ${fix.notName}.`)
    }
    id = await db.prepare('SELECT artist_name,aliases_json FROM lw_label_identity WHERE label_id=?').bind(label).first()
  }
  if (!id) return { reply: 'What is your artist name? Say "I am <your artist name>" (and paste your Spotify or Apple Music link if you have it).', did, caseId: null, done: true }

  // The owner's own links are confirmed on the spot.
  const urls = [...new Set((text.match(/https?:\/\/[^\s<>"')]+/gi) ?? []).map(u => u.replace(/[.,!?]+$/, '')))].slice(0, 10)
  const names: string[] = []
  for (const url of urls) {
    const apple = /(?:music|itunes)\.apple\.com\/.*artist\/(?:[^/?#]+\/)?(?:id)?(\d{5,15})/i.exec(url)?.[1]
    const spot = /open\.spotify\.com\/(?:intl-[a-z]+\/)?artist\/([A-Za-z0-9]{22})/i.exec(url)?.[1]
    if (apple) await db.prepare('UPDATE lw_label_identity SET apple_artist_id=? WHERE label_id=?').bind(apple, label).run()
    if (spot) await db.prepare('UPDATE lw_label_identity SET spotify_artist_id=? WHERE label_id=?').bind(spot, label).run()
    try {
      const r = await addLink(db, label, actor, { url, evidence: 'You sent this link in chat' }, 'OWNER', 'owner')
      if (r.duplicate && r.status !== 'CONFIRMED') await db.prepare(`UPDATE lw_artist_links SET status='CONFIRMED',source='OWNER',updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(r.id).run()
      names.push(apple ? 'Apple Music' : spot ? 'Spotify' : new URL(url).hostname.replace(/^www\./, ''))
      did.push('link')
    } catch { /* not a usable link */ }
  }
  if (names.length) lines.push(`Saved as yours (confirmed): ${names.join(', ')}.`)

  // Free public lookup under the right name, then the agent's deeper research.
  let found = ''
  try { const d = await discoverPublic(db, label, actor, ctx.lookup); found = d.say; did.push('lookup') } catch (e) { found = e instanceof ServiceError ? e.message : 'The public music databases did not answer; your agent searches the web instead.' }
  const queued = await enqueue(db, { label, kind: 'KNOW_ARTIST', role: 'researcher', capability: 'ANY', title: `Get to know ${id.artist_name} (you asked)`, input: { askedBy: 'owner', note: text.slice(0, 500) }, dedupe: `know:${label}:ask:${new Date().toISOString().slice(0, 13)}` })
  const already = !queued && Boolean(await db.prepare(`SELECT 1 FROM lw_tasks WHERE label_id=? AND kind='KNOW_ARTIST' AND status IN ('QUEUED','RUNNING')`).bind(label).first())
  if (queued) did.push('queued')
  const w = queued || already ? await wake(db, label, ctx) : 'NONE'

  const d = await getDossier(db, label, actor)
  const v = (k: string) => d.facts[k] ? { value: d.facts[k].value, sure: d.facts[k].confirmed } : null
  const list = (x: any) => Array.isArray(x) ? x.slice(0, 4).join(', ') : String(x)
  const who: string[] = []
  const idn = d.identity
  who.push(`${idn?.artistName}${idn?.legalName ? ` (${idn.legalName})` : ''}${idn?.pro ? `, ${idn.pro} writer` : ''}.`)
  for (const [k, label2] of [['genres', 'Sound'], ['hometown', 'From'], ['topTracks', 'Top songs'], ['similarArtists', 'Fans also like'], ['monthlyListeners', 'Spotify monthly listeners'], ['publicFans', 'Deezer fans'], ['goals', 'Goal']] as const) {
    const f = v(k); if (f) who.push(`${label2}: ${list(f.value)}${f.sure ? '' : ' (looks like, not confirmed)'}.`)
  }
  if (d.songs) who.push(`${d.songs} song${d.songs === 1 ? '' : 's'} in your catalog.`)
  const confirmed = d.links.filter((l: any) => l.status === 'CONFIRMED').map((l: any) => l.platform.replace('_', ' '))
  if (confirmed.length) who.push(`Confirmed profiles: ${[...new Set(confirmed)].join(', ')}.`)
  lines.push('', `Here's who I think you are so far (${d.completeness}% known):`, ...who.map(x => `• ${x}`))
  if (found) lines.push('', found)
  lines.push('', queued || already
    ? `Carla's agent ${already ? 'already has this on its list' : 'is on it'}: it searches the web for your socials and press, and reads your analytics read-only (account totals and your last 10 posts). It never posts, likes, follows or opens DMs. ${agentLine(w)}`
    : 'Your agents are stopped. Say "resume" and Carla\'s agent will search the web and read your analytics.')
  if (d.questions.length) { lines.push('', 'A few questions so the team gets you right:'); d.questions.forEach((q: any, i: number) => lines.push(`${i + 1}. ${q.question}`)) }
  return { reply: lines.join('\n').trim(), did, caseId: null, done: true }
}
