// "Don't make me check 38 dropdowns." The owner's agent checks the whole catalog at once:
//   * AUDIT_CATALOG job (screen control): the owner logs in to ASCAP/BMI (and SoundExchange if they
//     have it), the agent reads the Works / catalog list ONCE, matches every song and reports all of
//     them in one call (report_catalog_check). Features are looked up in the public repertory.
//   * Bulk tools instead of one dropdown per song: mark many at once, save "I wrote these 100%
//     myself, no publisher" for all of the owner's own songs in one form.
//   * One approval for the whole batch: the owner taps "Register all N" once; each registration job
//     carries that APPROVED checkpoint, so the agent fills + submits each song without asking again.
//     STOP still halts everything (checkpoint go=false while paused).
import { ServiceError, memberRole, requireEditor } from './service'
import { enqueue, wakeAgents } from './engine'
import { intakePatch, applyPatch, normalizeIpi } from './intake'

const PRO_OUT = ['REGISTERED', 'NOT_REGISTERED', 'NOT_MINE'] as const
const SX_OUT = ['CLAIMED', 'NOT_CLAIMED', 'NOT_MINE'] as const
const norm = (s = '') => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
const tight = (s = '') => norm(s).replace(/ /g, '')
const txt = (v: unknown, max: number) => typeof v === 'string' ? v.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').trim().slice(0, max) || null : null
const today = () => new Date().toISOString().slice(0, 10)

async function identityRow(db: any, label: string) {
  return db.prepare('SELECT artist_name,legal_name,aliases_json,pro,ipi,sx_json FROM lw_label_identity WHERE label_id=?').bind(label).first() as Promise<any>
}
function myNames(id: any) { if (!id) return [] as string[]; let a: string[] = []; try { a = JSON.parse(id.aliases_json || '[]') } catch { a = [] } return [id.artist_name, ...a].filter(Boolean).map((n: string) => tight(n)) }
/** "Aviator Keyz" alone (not "Uncle Murda" or "LANDED ON TOUR, Aviator Keyz & ..."). */
export function isOwnSong(t: any, id: any) { return myNames(id).includes(tight(t.artist_credit ?? '')) }
const proOf = (id: any) => id?.pro === 'BMI' ? 'BMI' : 'ASCAP'
const sxActive = (id: any) => { try { return JSON.parse(id?.sx_json || '{}').status === 'ACTIVE' } catch { return false } }

// ---------------------------------------------------------------- the check job
export async function requestCatalogCheck(db: any, label: string, actor: number, env?: any, fetcher?: typeof fetch) {
  await requireEditor(db, label, actor)
  const id = await identityRow(db, label)
  const n: any = await db.prepare(`SELECT COUNT(*) songs, SUM(pro_status='UNKNOWN') pro_unknown, SUM(sx_status='UNKNOWN') sx_unknown FROM lw_catalog_tracks WHERE label_id=? AND confirmed=1 AND pro_status<>'NOT_MINE'`).bind(label).first()
  if (!n?.songs) throw new ServiceError('Import your songs first (Find my music), then your team can check them.', 409)
  const pro = proOf(id)
  const open: any = await db.prepare(`SELECT id,status FROM lw_tasks WHERE label_id=? AND kind='AUDIT_CATALOG' AND status IN ('QUEUED','RUNNING') LIMIT 1`).bind(label).first()
  const queued = open ? false : await enqueue(db, { label, kind: 'AUDIT_CATALOG', role: 'publishing_administrator', capability: 'SCREEN_CONTROL', title: `Check all ${n.songs} songs at ${pro}${sxActive(id) ? ' and SoundExchange' : ''} (you just log in)`, input: { pro, songs: n.songs, sx: sxActive(id) }, dedupe: `audit:${crypto.randomUUID()}` })
  if (!open && !queued) throw new ServiceError('Your team is paused (STOP is on). Press Resume first.', 423)
  const woke = env ? await wakeAgents(db, env, label, fetcher ?? fetch).catch(() => 'FAILED') : 'NO_ENV'
  const { teamHealth } = await import('./team')
  const health = await teamHealth(db, label).catch(() => null)
  const start = woke === 'WOKEN' || woke === 'THROTTLED' ? 'Your agent has been told and is starting.'
    : health?.state === 'NOT_CONNECTED' ? 'Connect Claude or Codex first (Executive > Keep my team running), then it starts.'
    : 'To start right now: open Claude (Studio2U connected, Claude in Chrome on) and say "do my Studio2U tasks".'
  return { queued, alreadyOpen: Boolean(open), pro, songs: n.songs, woke, health: health ? { state: health.state, say: health.say } : null,
    say: `${open ? 'Your team is already on it' : 'Done, your team will check'}: all ${n.songs} songs at ${pro}${sxActive(id) ? ' and SoundExchange' : ''}. When it asks, log in to ${pro} yourself (it never types passwords). It reads your works list once and fills in every song here. ${start}` }
}

export async function catalogCheckStatus(db: any, label: string, actor: number) {
  if (!await memberRole(db, label, actor)) throw new ServiceError('Label not found', 404)
  const id = await identityRow(db, label)
  const open: any = await db.prepare(`SELECT id,status,created_at,updated_at FROM lw_tasks WHERE label_id=? AND kind='AUDIT_CATALOG' AND status IN ('QUEUED','RUNNING') ORDER BY created_at DESC LIMIT 1`).bind(label).first()
  const last: any = await db.prepare(`SELECT id,status,result_json,updated_at FROM lw_tasks WHERE label_id=? AND kind='AUDIT_CATALOG' AND status NOT IN ('QUEUED','RUNNING') ORDER BY updated_at DESC LIMIT 1`).bind(label).first()
  const c: any = await db.prepare(`SELECT COUNT(*) songs, SUM(pro_status='UNKNOWN') pro_unknown, SUM(pro_status='NOT_REGISTERED') pro_missing, SUM(pro_status='REGISTERED') pro_registered,
    SUM(sx_status='UNKNOWN') sx_unknown, SUM(sx_status='CLAIMED') sx_claimed FROM lw_catalog_tracks WHERE label_id=? AND confirmed=1 AND pro_status<>'NOT_MINE'`).bind(label).first()
  let lastSummary: string | null = null; try { lastSummary = last ? JSON.parse(last.result_json || '{}').summary ?? null : null } catch { lastSummary = null }
  const { teamHealth } = await import('./team')
  const health = await teamHealth(db, label).catch(() => null)
  return { pro: proOf(id), soundexchange: sxActive(id), open: open ? { id: open.id, status: open.status, since: open.created_at } : null, last: last ? { status: last.status, at: last.updated_at, summary: lastSummary } : null,
    counts: { songs: c?.songs ?? 0, proUnknown: c?.pro_unknown ?? 0, proMissing: c?.pro_missing ?? 0, proRegistered: c?.pro_registered ?? 0, sxUnknown: c?.sx_unknown ?? 0, sxClaimed: c?.sx_claimed ?? 0 },
    health: health ? { state: health.state, say: health.say } : null }
}

/** Everything the agent needs for AUDIT_CATALOG, compact. */
export async function auditContext(db: any, label: string) {
  const id = await identityRow(db, label)
  const rows = (await db.prepare(`SELECT id,title,artist_credit,album,isrc,release_date,pro_status,sx_status,pro_work_id FROM lw_catalog_tracks WHERE label_id=? AND confirmed=1 ORDER BY release_date DESC, title LIMIT 400`).bind(label).all()).results as any[]
  return {
    pro: proOf(id), soundexchange: sxActive(id),
    owner: { artistName: id?.artist_name ?? null, aliases: (() => { try { return JSON.parse(id?.aliases_json || '[]') } catch { return [] } })(), legalName: id?.legal_name ?? null, ipi: id?.ipi ?? null },
    songs: rows.map(t => ({ trackId: t.id, title: t.title, credit: t.artist_credit, own: isOwnSong(t, id), isrc: t.isrc, released: t.release_date, pro: t.pro_status, sx: t.sx_status, workId: t.pro_work_id }))
  }
}


/** One call for many songs. Never downgrades what the owner set (NOT_MINE stays; REGISTERED is not undone by "not found"). */
export async function reportCatalogCheck(db: any, label: string, actor: number, b: any, by: string) {
  await requireEditor(db, label, actor)
  const results = Array.isArray(b?.results) ? b.results : null
  if (!results || results.length > 400) throw new ServiceError('results must list up to 400 songs')
  const id = await identityRow(db, label), site = proOf(id)
  const rows = new Map<string, any>(((await db.prepare('SELECT id,pro_status,sx_status,pro_work_id,notes FROM lw_catalog_tracks WHERE label_id=?').bind(label).all()).results as any[]).map(r => [r.id, r]))
  const count = { REGISTERED: 0, NOT_REGISTERED: 0, NOT_MINE: 0, CLAIMED: 0, NOT_CLAIMED: 0 } as Record<string, number>
  const skipped: string[] = [], kept: string[] = [], stmts: any[] = []
  for (const r of results) {
    const t = rows.get(String(r?.trackId ?? ''))
    if (!t) { skipped.push(String(r?.trackId ?? '?').slice(0, 40)); continue }
    const pro = r?.pro == null ? null : String(r.pro), sx = r?.sx == null ? null : String(r.sx)
    if (pro && !(PRO_OUT as readonly string[]).includes(pro)) throw new ServiceError(`pro must be one of ${PRO_OUT.join(', ')}`)
    if (sx && !(SX_OUT as readonly string[]).includes(sx)) throw new ServiceError(`sx must be one of ${SX_OUT.join(', ')}`)
    if (!pro && !sx) continue
    const workId = r?.workId == null || r.workId === '' ? null : String(r.workId).replace(/[^\w-]/g, '').slice(0, 40) || null
    const evidence = txt(r?.evidence, 300)
    if (pro === 'REGISTERED' && !evidence && !workId) throw new ServiceError(`Song ${t.id}: say what you saw (work ID or the Works list entry).`)
    let nextPro = t.pro_status, nextSx = t.sx_status
    if (pro) {
      if (t.pro_status === 'NOT_MINE' && pro !== 'NOT_MINE') kept.push(t.id)
      else if (t.pro_status === 'REGISTERED' && pro === 'NOT_REGISTERED') kept.push(t.id)
      else { nextPro = pro; count[pro]++ }
    }
    if (sx) {
      if (t.sx_status === 'NOT_MINE' && sx !== 'NOT_MINE') kept.push(t.id)
      else if (t.sx_status === 'CLAIMED' && sx === 'NOT_CLAIMED') kept.push(t.id)
      else { nextSx = sx; count[sx]++ }
    }
    const note = `${today()} ${pro ? `${site}: ${pro.toLowerCase().replace('_', ' ')}${workId ? ` (work ${workId})` : ''}` : ''}${pro && sx ? '; ' : ''}${sx ? `SoundExchange: ${sx.toLowerCase().replace('_', ' ')}` : ''}${evidence ? ` - ${evidence}` : ''} [checked by ${by.slice(0, 40)}]`.slice(0, 1000)
    stmts.push(db.prepare('UPDATE lw_catalog_tracks SET pro_status=?,sx_status=?,pro_work_id=COALESCE(?,pro_work_id),notes=?,updated_at=CURRENT_TIMESTAMP WHERE label_id=? AND id=?').bind(nextPro, nextSx, workId, note, label, t.id))
  }
  // Account details seen while logged in fill the gaps (never overwrite what the owner typed).
  let ipi: string | null = null
  if (b?.ipi) { try { ipi = normalizeIpi(String(b.ipi)) } catch { throw new ServiceError('ipi must be a 9-11 digit IPI number') } }
  const legal = txt(b?.legalName, 120)
  if (ipi || legal) stmts.push(db.prepare('UPDATE lw_label_identity SET ipi=COALESCE(ipi,?),legal_name=COALESCE(legal_name,?) WHERE label_id=?').bind(ipi, legal, label))
  const changed = Object.values(count).reduce((a, x) => a + x, 0)
  const summary = `${site} check: ${count.REGISTERED} registered, ${count.NOT_REGISTERED} not registered${count.NOT_MINE ? `, ${count.NOT_MINE} not yours` : ''}${count.CLAIMED + count.NOT_CLAIMED ? `; SoundExchange: ${count.CLAIMED} claimed, ${count.NOT_CLAIMED} not claimed` : ''}.`
  stmts.push(db.prepare('INSERT INTO lw_audit_events(id,label_id,actor_id,action,payload_json) VALUES (?,?,?,?,?)').bind(crypto.randomUUID(), label, actor, 'catalog.checked', JSON.stringify({ by, count, skipped: skipped.length, kept: kept.length })))
  let closed = 0
  if (b?.done) {
    const open = (await db.prepare(`SELECT id FROM lw_tasks WHERE label_id=? AND kind='AUDIT_CATALOG' AND status IN ('QUEUED','RUNNING')`).bind(label).all()).results as any[]
    const result = JSON.stringify({ outcome: 'COMPLETED', summary, by: 'report_catalog_check' })
    for (const o of open) {
      stmts.push(db.prepare(`UPDATE lw_tasks SET status='COMPLETED',result_json=?,claimed_by=NULL,lease_until=NULL,run_after=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('QUEUED','RUNNING')`).bind(result, o.id))
      stmts.push(db.prepare('INSERT INTO lw_task_events(label_id,task_id,status,payload_json) VALUES (?,?,?,?)').bind(label, o.id, 'COMPLETED', JSON.stringify({ by: 'report_catalog_check' })))
    }
    closed = open.length
  }
  if (stmts.length) await db.batch(stmts)
  if (b?.done) { const { notify } = await import('./engine'); await notify(db, { label, kind: 'CATALOG_CHECKED', title: `Your songs are checked: ${summary}`.slice(0, 200), body: `${summary}\n\nOpen Money Found > Catalog. Songs that are not registered are lined up for registration.`, link: '/label-world/money#catalog', dedupe: `catalog-checked:${today()}` }).catch(() => 0) }
  return { updated: changed, counts: count, skipped, keptOwnerChoice: kept, ipiSaved: Boolean(ipi), jobClosed: closed > 0, summary, say: b?.done ? `${summary} The check job is closed. Songs that are not registered get registration jobs as soon as their writer info is in (one form for all your songs).` : `Saved ${changed} result(s). Send the rest, then done=true.` }
}

// ---------------------------------------------------------------- bulk instead of one dropdown per song
export async function bulkUpdateTracks(db: any, label: string, actor: number, b: any) {
  await requireEditor(db, label, actor)
  const ids = Array.isArray(b?.trackIds) ? [...new Set(b.trackIds.map(String))].slice(0, 400) as string[] : []
  if (!ids.length) throw new ServiceError('Pick at least one song')
  const pro = b?.proStatus ?? null, sx = b?.sxStatus ?? null
  if (pro != null && !['UNKNOWN', 'REGISTERED', 'NOT_REGISTERED', 'NOT_MINE'].includes(pro)) throw new ServiceError('proStatus invalid')
  if (sx != null && !['UNKNOWN', 'CLAIMED', 'NOT_CLAIMED', 'NOT_MINE'].includes(sx)) throw new ServiceError('sxStatus invalid')
  if (pro == null && sx == null) throw new ServiceError('Nothing to change')
  const r = await db.prepare(`UPDATE lw_catalog_tracks SET pro_status=COALESCE(?,pro_status),sx_status=COALESCE(?,sx_status),updated_at=CURRENT_TIMESTAMP WHERE label_id=? AND id IN (SELECT value FROM json_each(?))`).bind(pro, sx, label, JSON.stringify(ids)).run()
  await db.prepare('INSERT INTO lw_audit_events(id,label_id,actor_id,action,payload_json) VALUES (?,?,?,?,?)').bind(crypto.randomUUID(), label, actor, 'catalog.bulk', JSON.stringify({ n: r.meta.changes, pro, sx })).run()
  const { catalogSummary } = await import('./cases')
  return { updated: r.meta.changes, summary: await catalogSummary(db, label), say: `Updated ${r.meta.changes} song${r.meta.changes === 1 ? '' : 's'}.` }
}

/** "I wrote all of my own songs 100%, no publisher" saved for every song credited to the owner alone. */
export async function saveWritersBulk(db: any, label: string, actor: number, b: any) {
  await requireEditor(db, label, actor)
  const id = await identityRow(db, label)
  const legalName = txt(b?.legalName, 120) ?? id?.legal_name ?? null
  if (!legalName) throw new ServiceError('Type your legal name (the name on your ASCAP/BMI account).')
  const publisherName = txt(b?.publisherName, 120)
  const noPublisher = b?.noPublisher === true || (!publisherName && b?.noPublisher !== false)
  const writer: any = { legalName, role: 'writer', split: 100, ...(id?.pro && id.pro !== 'NONE' ? { pro: id.pro } : {}), ...(b?.ipi ? { ipi: String(b.ipi) } : id?.ipi ? { ipi: id.ipi } : {}), ...(publisherName ? { publisherName } : { noPublisher }) }
  let patch: Record<string, unknown>
  try { patch = intakePatch({ writers: [writer] }) } catch (e) { throw new ServiceError((e as Error).message) }
  const rows = (await db.prepare(`SELECT id,title,artist_credit,work_json,pro_status FROM lw_catalog_tracks WHERE label_id=? AND confirmed=1 AND pro_status NOT IN ('REGISTERED','NOT_MINE')`).bind(label).all()).results as any[]
  const pick = Array.isArray(b?.trackIds) && b.trackIds.length ? new Set(b.trackIds.map(String)) : null
  const has = (t: any) => { try { return (JSON.parse(t.work_json || '{}').writers ?? []).length > 0 } catch { return false } }
  const targets = rows.filter(t => pick ? pick.has(t.id) : isOwnSong(t, id) && !has(t))
  const others = pick ? 0 : rows.filter(t => !isOwnSong(t, id) && !has(t)).length
  const stmts: any[] = targets.map(t => { let cur: any = {}; try { cur = JSON.parse(t.work_json || '{}') } catch { cur = {} } return db.prepare('UPDATE lw_catalog_tracks SET work_json=?,updated_at=CURRENT_TIMESTAMP WHERE label_id=? AND id=?').bind(JSON.stringify(applyPatch(cur, patch)), label, t.id) })
  const ipi = (patch.writers as any[])[0].ipi ?? null
  stmts.push(db.prepare('UPDATE lw_label_identity SET legal_name=COALESCE(legal_name,?),ipi=COALESCE(ipi,?) WHERE label_id=?').bind(legalName, ipi, label))
  stmts.push(db.prepare('INSERT INTO lw_audit_events(id,label_id,actor_id,action,payload_json) VALUES (?,?,?,?,?)').bind(crypto.randomUUID(), label, actor, 'catalog.writers.bulk', JSON.stringify({ n: targets.length, noPublisher, publisher: Boolean(publisherName) })))
  await db.batch(stmts)
  return { updated: targets.length, withOtherArtists: others, needsIpi: !ipi, say: `Saved: you wrote ${targets.length} song${targets.length === 1 ? '' : 's'} 100%${publisherName ? ` (publisher ${publisherName})` : ', no publisher'}.${others ? ` ${others} song${others === 1 ? ' is' : 's are'} with other artists (features/collabs): your team checks if they are already registered; add those splits per song if not.` : ''}${!ipi ? ' Add your IPI (or let the check job read it from your ASCAP account) so the forms are complete.' : ''}` }
}

// ---------------------------------------------------------------- one approval for the batch
export async function approveAllRegistrations(db: any, label: string, actor: number, env?: any, fetcher?: typeof fetch) {
  if ((await memberRole(db, label, actor)) !== 'owner') throw new ServiceError('Only the label owner can approve registering songs', 403)
  const { isPaused } = await import('./checkpoints')
  if (await isPaused(db, label)) throw new ServiceError('STOP is on. Press Resume first.', 423)
  const { queueRegistrations, registrationQueue } = await import('./ascap')
  await queueRegistrations(db, (t: any) => enqueue(db, t), [label])
  const open = (await db.prepare(`SELECT t.id, c.title FROM lw_tasks t JOIN lw_catalog_tracks c ON c.label_id=t.label_id AND c.id=json_extract(t.input_json,'$.trackId')
    WHERE t.label_id=? AND t.kind='REGISTER_WORK' AND t.status='QUEUED' AND COALESCE(json_extract(t.input_json,'$.mode'),'FILL')='FILL' AND json_extract(t.input_json,'$.batch') IS NULL AND c.pro_submitted_at IS NULL AND c.pro_status IN ('UNKNOWN','NOT_REGISTERED')
    ORDER BY c.release_date DESC LIMIT 200`).bind(label).all()).results as any[]
  const id = await identityRow(db, label), site = proOf(id)
  if (!open.length) {
    const q = await registrationQueue(db, label, actor, 60)
    const needs = q.songs.filter((s: any) => s.status !== 'READY').length
    return { approved: 0, songs: [], say: needs ? `Nothing is ready to register yet: ${needs} song${needs === 1 ? '' : 's'} still need writer info${!id?.ipi ? ' and your IPI' : ''}. Fill "Who wrote these" above (one form for all your songs), then approve again.` : 'Every song is already registered, submitted or lined up. Nothing to approve.' }
  }
  const cp = crypto.randomUUID(), titles = open.map(o => String(o.title))
  const detail = `You approved ${site} registration for these ${open.length} songs in one go. Your agent fills each form, checks it is not already registered, and presses Submit for you.\n- ${titles.join('\n- ')}`.slice(0, 4000)
  await db.batch([
    db.prepare(`INSERT INTO lw_checkpoints(id,label_id,kind,title,detail,site,status,requested_by,decided_by,decided_at) VALUES (?,?,'SUBMIT',?,?,?,'APPROVED','owner-batch',?,CURRENT_TIMESTAMP)`).bind(cp, label, `Register ${open.length} songs at ${site}`.slice(0, 200), detail, site === 'BMI' ? 'applications.bmi.com' : 'members.ascap.com', actor),
    db.prepare(`UPDATE lw_tasks SET input_json=json_set(input_json,'$.checkpointId',?,'$.batch',1),run_after=NULL,updated_at=CURRENT_TIMESTAMP WHERE label_id=? AND status='QUEUED' AND id IN (SELECT value FROM json_each(?))`).bind(cp, label, JSON.stringify(open.map(o => o.id))),
    db.prepare('INSERT INTO lw_audit_events(id,label_id,actor_id,action,payload_json) VALUES (?,?,?,?,?)').bind(crypto.randomUUID(), label, actor, 'registrations.batch_approved', JSON.stringify({ checkpointId: cp, n: open.length, site }))
  ])
  const woke = env ? await wakeAgents(db, env, label, fetcher ?? fetch).catch(() => 'FAILED') : 'NO_ENV'
  return { approved: open.length, checkpointId: cp, songs: titles, woke, say: `Approved once for all ${open.length} songs. Your agent registers them one after another at ${site} and presses Submit for each (you just stay logged in). Press STOP anytime to halt it.` }
}
