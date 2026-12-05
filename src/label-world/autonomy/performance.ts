// Carla keeps the whole team sharp. Every engine pass (every 5 minutes) she:
//   * scores each employee's job performance (Carla, Eric, Executive, Builder, Ben): open work,
//     stale work, duplicates, finished vs failed, turnaround, retries, unanswered messages, and
//     cases stuck waiting on the owner;
//   * fixes what she can on her own: closes duplicate jobs (keeps one), closes jobs whose song /
//     case / inbox is already done, turns unanswered owner messages into ANSWER_INBOX jobs so the
//     agent actually replies, and nudges the owner once a week about cases waiting on them;
//   * writes one "Team performance" note a day to her research notes so the owner can see it.
// Jobs are also claimed best-first (see KIND_PRIORITY in engine.ts): approved/answered work
// first, then the owner's own asks and replies, then money/registration work, then setup.
// No AI tokens are spent here.
import { ServiceError, memberRole } from './service'
import { enqueue, notify } from './engine'
import { playbookById } from './playbooks'

export type EmployeeId = 'researcher' | 'reviewer' | 'executive' | 'builder' | 'partner'
export const EMPLOYEES: Record<EmployeeId, { name: string; job: string }> = {
  researcher: { name: 'Carla', job: 'Researcher / A&R: know-me research, trends, Agent Reach' },
  reviewer: { name: 'Eric', job: 'Reviewer: registrations (ASCAP, BMI, SoundExchange), release intake and filings' },
  executive: { name: 'Executive', job: 'Strategy: money cases, disputes, splits, decisions' },
  builder: { name: 'Builder', job: 'Producer / Builder: cover art, images, creative tools' },
  partner: { name: 'Ben', job: 'Business Partner: brand, posts, merch shop, shows' }
}
const KIND_EMPLOYEE: Record<string, EmployeeId> = {
  KNOW_ARTIST: 'researcher', SETUP_REACH: 'researcher',
  REGISTER_WORK: 'reviewer', SX_RECORDING: 'reviewer', AUDIT_CATALOG: 'reviewer', COLLECT_INTAKE: 'reviewer', PREPARE_SUBMISSION: 'reviewer', FILL_PROVIDER_FORM: 'reviewer', VERIFY_SUBMISSION: 'reviewer', REGISTRATION_FOLLOW_UP: 'reviewer',
  MAKE_IMAGE: 'builder', CREATIVE_TOOL: 'builder',
  PARTNER_POST: 'partner', PARTNER_SETUP: 'partner', BRAND_KICKOFF: 'partner', SETUP_SHOP: 'partner'
}
const isEmp = (x: unknown): x is EmployeeId => typeof x === 'string' && x in EMPLOYEES
/** Which employee owns a job. Case steps follow the playbook's owner; inbox jobs name the employee. */
export function employeeFor(kind: string, input: any = {}, agentRole?: string | null): EmployeeId {
  if (kind === 'ANSWER_INBOX' && isEmp(input?.employee)) return input.employee
  if (kind === 'CASE_STEP') { const o = playbookById(String(input?.playbook ?? ''))?.owner; return isEmp(o) ? o : 'executive' }
  if (kind === 'GENERIC') return isEmp(agentRole) ? agentRole : 'researcher'
  return KIND_EMPLOYEE[kind] ?? 'executive'
}
/** What a job is about, so two open jobs about the same thing count as duplicates. null = never a duplicate. */
export function subjectOf(kind: string, input: any = {}, release?: string | null): string | null {
  switch (kind) {
    case 'REGISTRATION_FOLLOW_UP': return input.registrationTaskId ? `reg:${input.registrationTaskId}` : null
    case 'REGISTER_WORK': case 'SX_RECORDING': return input.trackId ? `${kind}:${input.trackId}:${input.mode ?? 'FILL'}` : null
    case 'CASE_STEP': return input.caseId ? `case:${input.caseId}:${input.followUpDraftId ?? ''}:${input.followUpNumber ?? ''}` : null
    case 'FILL_PROVIDER_FORM': case 'VERIFY_SUBMISSION': return release ? `${kind}:${release}:${input.target ?? ''}` : null
    case 'COLLECT_INTAKE': return release ? `intake:${release}` : null
    case 'PARTNER_POST': return input.partnerPostId ? `post:${input.partnerPostId}` : null
    case 'ANSWER_INBOX': return input.employee ? `inbox:${input.employee}` : null
    case 'KNOW_ARTIST': case 'SETUP_REACH': case 'BRAND_KICKOFF': case 'SETUP_SHOP': case 'AUDIT_CATALOG': return kind
    default: return null
  }
}

export const STALE_DAYS = 7, INBOX_GRACE_MINUTES = 15, CASE_NUDGE_DAYS = 7
const hoursBetween = (a: string | null, b: Date) => a ? (b.getTime() - Date.parse(String(a).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(String(a)) ? '' : 'Z'))) / 3600000 : null
const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }
const round1 = (x: number | null) => x == null ? null : Math.round(x * 10) / 10

type Row = { id: string; kind: string; status: string; agent_role: string; input_json: string; release_id: string | null; attempts: number; created_at: string; updated_at: string; run_after: string | null; result_json: string | null }

export async function teamPerformance(db: any, label: string, at = new Date()) {
  const rows = (await db.prepare(`SELECT id,kind,status,agent_role,input_json,release_id,attempts,created_at,updated_at,run_after,result_json FROM lw_tasks
    WHERE label_id=? AND (status IN ('QUEUED','RUNNING') OR updated_at>=datetime(?, '-30 days')) LIMIT 2000`).bind(label, at.toISOString()).all()).results as Row[]
  // Messages inside the grace window are not late yet (the agent may be answering right now).
  const msgs = (await db.prepare(`SELECT agent_id, COUNT(*) n, MIN(created_at) oldest FROM lw_employee_messages WHERE label_id=? AND role='user' AND status IN ('WAITING_FOR_PROVIDER','FAILED') AND created_at<=datetime(?, ?) GROUP BY agent_id`).bind(label, at.toISOString(), `-${INBOX_GRACE_MINUTES} minutes`).all()).results as any[]
  const cases = (await db.prepare(`SELECT id,playbook,title,updated_at FROM lw_cases WHERE label_id=? AND status='WAITING_ON_YOU'`).bind(label).all()).results as any[]
  const out: Record<EmployeeId, any> = {} as any
  for (const id of Object.keys(EMPLOYEES) as EmployeeId[]) out[id] = { id, ...EMPLOYEES[id], queued: 0, scheduled: 0, running: 0, stale: 0, duplicates: 0, retrying: 0, done30: 0, failed30: 0, expired30: 0, turnarounds: [] as number[], oldestQueuedHours: null as number | null, unanswered: 0, oldestUnansweredHours: null as number | null, casesWaitingOnYou: 0, kinds: {} as Record<string, number> }
  const seen = new Map<string, number>()
  for (const r of rows) {
    let input: any = {}; try { input = JSON.parse(r.input_json || '{}') } catch { /* bad row */ }
    const e = out[employeeFor(r.kind, input, r.agent_role)]
    const open = r.status === 'QUEUED' || r.status === 'RUNNING'
    if (open) {
      e.kinds[r.kind] = (e.kinds[r.kind] ?? 0) + 1
      const later = r.run_after && Date.parse(r.run_after) > at.getTime()
      if (r.status === 'RUNNING') e.running++; else if (later) e.scheduled++; else e.queued++
      const age = hoursBetween(r.created_at, at) ?? 0
      if (r.status === 'QUEUED' && !later) { if (age > STALE_DAYS * 24) e.stale++; e.oldestQueuedHours = Math.max(e.oldestQueuedHours ?? 0, age) }
      if (r.attempts >= 2) e.retrying++
      const s = subjectOf(r.kind, input, r.release_id)
      if (s) { const k = `${r.kind}|${s}`; seen.set(k, (seen.get(k) ?? 0) + 1); if (seen.get(k)! > 1) e.duplicates++ }
    } else if (r.status === 'COMPLETED' && r.kind !== 'GENERIC') { e.done30++; const h = hoursBetween(r.created_at, new Date(Date.parse(String(r.updated_at).replace(' ', 'T') + (String(r.updated_at).endsWith('Z') ? '' : 'Z')))); if (h != null && h >= 0) e.turnarounds.push(h) }
    else if (r.status === 'COMPLETED') e.done30++
    else if (r.status === 'FAILED' || r.status === 'BLOCKED') e.failed30++
    else if (r.status === 'CANCELLED' && /EXPIRED/.test(r.result_json ?? '')) e.expired30++
  }
  for (const m of msgs) if (isEmp(m.agent_id)) { out[m.agent_id as EmployeeId].unanswered += m.n; out[m.agent_id as EmployeeId].oldestUnansweredHours = hoursBetween(m.oldest, at) }
  for (const c of cases) { const o = playbookById(c.playbook)?.owner; const e = out[isEmp(o) ? o : 'executive']; if ((hoursBetween(c.updated_at, at) ?? 0) > CASE_NUDGE_DAYS * 24) e.casesWaitingOnYou++ }

  const employees = (Object.keys(EMPLOYEES) as EmployeeId[]).map(id => {
    const e = out[id], issues: { problem: string; fix: string; who: 'CARLA' | 'YOU' | 'AGENT' }[] = []
    const finished = e.done30 + e.failed30 + e.expired30
    const completionRate = finished ? Math.round(100 * e.done30 / finished) : null
    let score = 100
    if (e.duplicates) { score -= Math.min(20, 10 * e.duplicates); issues.push({ problem: `${e.duplicates} duplicate job${e.duplicates === 1 ? '' : 's'} (same thing queued twice)`, fix: 'Carla closes the extra copies automatically and keeps one.', who: 'CARLA' }) }
    if (e.stale) { score -= Math.min(30, 10 * e.stale); issues.push({ problem: `${e.stale} job${e.stale === 1 ? ' has' : 's have'} waited more than ${STALE_DAYS} days`, fix: 'Your agent has to run a shift to do them (Executive > Keep my team running). Jobs left 30 days are closed and re-queued only if still needed.', who: 'AGENT' }) }
    if (e.unanswered) { score -= (e.oldestUnansweredHours ?? 0) > 24 ? 30 : (e.oldestUnansweredHours ?? 0) > 2 ? 15 : 5; issues.push({ problem: `${e.unanswered} message${e.unanswered === 1 ? '' : 's'} from you with no reply (oldest ${Math.round(e.oldestUnansweredHours ?? 0)}h)`, fix: 'Carla turns them into a reply job for your agent; it answers on its next shift.', who: 'CARLA' }) }
    if (e.retrying) { score -= Math.min(10, 5 * e.retrying); issues.push({ problem: `${e.retrying} job${e.retrying === 1 ? ' is' : 's are'} being retried`, fix: 'Usually the agent lost screen control or timed out; screen jobs now get 45 minutes.', who: 'AGENT' }) }
    if (e.failed30) { score -= Math.min(20, 10 * e.failed30); issues.push({ problem: `${e.failed30} job${e.failed30 === 1 ? '' : 's'} failed or got blocked in 30 days${completionRate != null ? ` (${completionRate}% succeeded)` : ''}`, fix: 'Open Today to see why; most need one answer from you, then they run again.', who: 'YOU' }) }
    if (e.casesWaitingOnYou) { score -= Math.min(20, 10 * e.casesWaitingOnYou); issues.push({ problem: `${e.casesWaitingOnYou} case${e.casesWaitingOnYou === 1 ? '' : 's'} waiting on your answer for over ${CASE_NUDGE_DAYS} days`, fix: 'Answer the question in the case (Money Found > Cases). Carla reminds you once a week.', who: 'YOU' }) }
    score = Math.max(0, score)
    const open = e.queued + e.running + e.scheduled
    const status = !open && !e.unanswered && !e.done30 && !e.casesWaitingOnYou ? 'IDLE' : score >= 80 ? 'GOOD' : score >= 50 ? 'NEEDS_ATTENTION' : 'STUCK'
    return { id, name: e.name, job: e.job, score, status, open: { queued: e.queued, running: e.running, scheduled: e.scheduled, byKind: e.kinds }, stale: e.stale, duplicates: e.duplicates, retrying: e.retrying, last30Days: { done: e.done30, failed: e.failed30, expired: e.expired30, completionRate, medianHoursToFinish: round1(median(e.turnarounds)) }, oldestQueuedHours: e.oldestQueuedHours == null ? null : Math.round(e.oldestQueuedHours), unanswered: e.unanswered, oldestUnansweredHours: e.oldestUnansweredHours == null ? null : Math.round(e.oldestUnansweredHours), casesWaitingOnYou: e.casesWaitingOnYou, issues }
  })
  const { teamHealth } = await import('./team')
  const health = await teamHealth(db, label).catch(() => null)
  const scored = employees.filter(e => e.status !== 'IDLE')
  // Nothing gets done while no agent is running shifts, however tidy the queue looks.
  const agentDown = Boolean(health && ['NOT_CONNECTED', 'NEVER_RAN', 'STALLED'].includes(health.state))
  const openWork = employees.some(e => e.open.queued || e.unanswered)
  const avg = scored.length ? Math.round(scored.reduce((a, e) => a + e.score, 0) / scored.length) : 100
  const teamScore = Math.max(0, avg - (agentDown && openWork ? 25 : 0))
  const top: string[] = []
  if (health && ['NOT_CONNECTED', 'NEVER_RAN', 'STALLED'].includes(health.state)) top.push(health.say)
  for (const e of [...employees].sort((a, b) => a.score - b.score)) for (const i of e.issues.filter(x => x.who !== 'CARLA')) if (top.length < 4) top.push(`${e.name}: ${i.problem}. ${i.fix}`)
  return { label, at: at.toISOString(), teamScore, agent: health ? { state: health.state, say: health.say, lastActive: health.lastActive } : null, employees, needsYou: top }
}

export async function getTeamPerformance(db: any, label: string, actor: number, at = new Date()) {
  if (!await memberRole(db, label, actor)) throw new ServiceError('Label not found', 404)
  return teamPerformance(db, label, at)
}

/** One chat message: the scorecard in plain words. */
export function scorecardText(p: Awaited<ReturnType<typeof teamPerformance>>) {
  const icon: Record<string, string> = { GOOD: '✅', NEEDS_ATTENTION: '⚠️', STUCK: '🛑', IDLE: '💤' }
  const lines = [`Team performance (Carla's check): ${p.teamScore}/100`]
  if (p.agent && p.agent.state !== 'WORKING') lines.push(`Your agent: ${p.agent.say}`)
  lines.push('')
  for (const e of p.employees) {
    const bits = [e.open.queued + e.open.running ? `${e.open.queued + e.open.running} open` : null, e.last30Days.done ? `${e.last30Days.done} done in 30 days` : null, e.last30Days.medianHoursToFinish != null ? `~${e.last30Days.medianHoursToFinish}h to finish` : null, e.unanswered ? `${e.unanswered} unanswered` : null].filter(Boolean)
    lines.push(`${icon[e.status]} ${e.name} ${e.status === 'IDLE' ? '(nothing to do)' : `${e.score}/100`}${bits.length ? `: ${bits.join(', ')}` : ''}`)
    for (const i of e.issues) lines.push(`   • ${i.problem}. ${i.fix}`)
  }
  if (p.needsYou.length) { lines.push('', 'What needs you:'); p.needsYou.forEach((x, i) => lines.push(`${i + 1}. ${x}`)) }
  return lines.join('\n')
}

/** Carla's optimizer. Safe to run every pass: every step is idempotent. */
export async function optimizeTeam(db: any, labelIds?: string[], at = new Date()) {
  const scope = [labelIds ? 1 : null, JSON.stringify(labelIds ?? [])]
  const nowIso = at.toISOString()
  const sum = { duplicatesClosed: 0, doneClosed: 0, inboxQueued: 0, caseNudges: 0, notes: 0 }
  const close = async (ids: string[], why: string) => {
    for (const id of ids) {
      const r = await db.prepare(`UPDATE lw_tasks SET status='CANCELLED',result_json=json_object('outcome','OPTIMIZED','summary',?),claimed_by=NULL,lease_until=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='QUEUED'`).bind(why, id).run()
      if (r.meta.changes) await db.prepare('INSERT INTO lw_task_events(label_id,task_id,status,payload_json) SELECT label_id,id,?,? FROM lw_tasks WHERE id=?').bind('CANCELLED', JSON.stringify({ by: 'carla-optimizer', why }), id).run()
    }
  }
  // 1) Duplicates: keep the running one (or the newest), close the other queued copies. Never
  //    touch a job parked on the owner's checkpoint answer.
  const open = (await db.prepare(`SELECT id,label_id,kind,status,input_json,release_id,created_at FROM lw_tasks WHERE status IN ('QUEUED','RUNNING') AND kind<>'GENERIC' AND (? IS NULL OR label_id IN (SELECT value FROM json_each(?))) ORDER BY created_at DESC, id DESC LIMIT 5000`).bind(...scope).all()).results as any[]
  const groups = new Map<string, any[]>()
  for (const t of open) {
    let input: any = {}; try { input = JSON.parse(t.input_json || '{}') } catch { continue }
    t.input = input
    const s = subjectOf(t.kind, input, t.release_id); if (!s) continue
    const k = `${t.label_id}|${t.kind}|${s}`; if (!groups.has(k)) groups.set(k, []); groups.get(k)!.push(t)
  }
  const dupIds: string[] = []
  for (const g of groups.values()) {
    if (g.length < 2) continue
    const keep = g.find(t => t.status === 'RUNNING') ?? g.find(t => t.input.checkpointId) ?? g[0]
    for (const t of g) if (t !== keep && t.status === 'QUEUED' && !t.input.checkpointId) dupIds.push(t.id)
  }
  await close(dupIds, 'Duplicate of another open job for the same thing; Carla kept one.'); sum.duplicatesClosed = dupIds.length
  // 2) Jobs whose subject is already done.
  const doneIds: string[] = []
  for (const t of open) {
    if (t.status !== 'QUEUED' || !t.input || t.input.checkpointId || dupIds.includes(t.id)) continue
    if ((t.kind === 'REGISTER_WORK' || t.kind === 'SX_RECORDING') && t.input.trackId) {
      const s: any = await db.prepare('SELECT pro_status,pro_submitted_at,sx_status FROM lw_catalog_tracks WHERE label_id=? AND id=?').bind(t.label_id, t.input.trackId).first()
      const dead = !s || (t.kind === 'REGISTER_WORK' ? ['REGISTERED', 'NOT_MINE'].includes(s.pro_status) || ((t.input.mode ?? 'FILL') === 'FILL' && s.pro_submitted_at) : ['CLAIMED', 'NOT_MINE'].includes(s.sx_status))
      if (dead) doneIds.push(t.id)
    } else if (t.kind === 'CASE_STEP' && t.input.caseId) {
      const c: any = await db.prepare('SELECT status FROM lw_cases WHERE label_id=? AND id=?').bind(t.label_id, t.input.caseId).first()
      if (!c || ['RESOLVED', 'CLOSED'].includes(c.status)) doneIds.push(t.id)
    } else if (t.kind === 'ANSWER_INBOX' && t.input.employee) {
      const m = await db.prepare(`SELECT 1 FROM lw_employee_messages WHERE label_id=? AND agent_id=? AND role='user' AND status IN ('WAITING_FOR_PROVIDER','FAILED') LIMIT 1`).bind(t.label_id, t.input.employee).first()
      if (!m) doneIds.push(t.id)
    }
  }
  await close(doneIds, 'Already done (song registered/submitted, case closed, or every message answered).'); sum.doneClosed = doneIds.length
  // 3) Unanswered owner messages become a reply job per employee (one open at a time).
  const waiting = (await db.prepare(`SELECT label_id,agent_id,COUNT(*) n FROM lw_employee_messages WHERE role='user' AND status IN ('WAITING_FOR_PROVIDER','FAILED') AND created_at<=datetime(?, ?)
    AND (? IS NULL OR label_id IN (SELECT value FROM json_each(?))) GROUP BY label_id,agent_id LIMIT 500`).bind(nowIso, `-${INBOX_GRACE_MINUTES} minutes`, ...scope).all()).results as any[]
  for (const w of waiting) {
    if (!isEmp(w.agent_id)) continue
    if (await db.prepare(`SELECT 1 FROM lw_tasks WHERE label_id=? AND kind='ANSWER_INBOX' AND status IN ('QUEUED','RUNNING') AND json_extract(input_json,'$.employee')=?`).bind(w.label_id, w.agent_id).first()) continue
    const e = EMPLOYEES[w.agent_id as EmployeeId]
    if (await enqueue(db, { label: w.label_id, kind: 'ANSWER_INBOX', role: w.agent_id, capability: 'ANY', title: `Reply to ${w.n} message${w.n === 1 ? '' : 's'} sent to ${e.name}`, input: { employee: w.agent_id, count: w.n }, dedupe: `inbox:${w.label_id}:${w.agent_id}:${nowIso.slice(0, 13)}` })) sum.inboxQueued++
  }
  // 4) Cases waiting on the owner for a week: one reminder per case per week.
  const week = Math.floor(at.getTime() / (7 * 86400000))
  const stuck = (await db.prepare(`SELECT id,label_id,title,playbook FROM lw_cases WHERE status='WAITING_ON_YOU' AND updated_at<=datetime(?, ?) AND (? IS NULL OR label_id IN (SELECT value FROM json_each(?))) LIMIT 200`).bind(nowIso, `-${CASE_NUDGE_DAYS} days`, ...scope).all()).results as any[]
  for (const c of stuck) {
    const who = EMPLOYEES[(isEmp(playbookById(c.playbook)?.owner) ? playbookById(c.playbook)!.owner : 'executive') as EmployeeId].name
    sum.caseNudges += await notify(db, { label: c.label_id, kind: 'CASE_WAITING', title: `${who} is waiting on you: ${c.title}`.slice(0, 200), body: 'One answer from you and the team keeps going. Open the case and reply in your own words (or say "skip" if it does not matter).', link: '/label-world/money#cases', dedupe: `casewait:${c.id}:${week}` }).catch(() => 0)
  }
  // 5) Carla's daily note with the scorecard (labels with any work or messages).
  const labels = (await db.prepare(`SELECT l.id,(SELECT user_id FROM lw_memberships m WHERE m.label_id=l.id AND m.role='owner' LIMIT 1) owner FROM lw_labels l WHERE (? IS NULL OR l.id IN (SELECT value FROM json_each(?)))
    AND (EXISTS (SELECT 1 FROM lw_tasks t WHERE t.label_id=l.id AND t.kind<>'GENERIC' AND (t.status IN ('QUEUED','RUNNING') OR t.updated_at>=datetime(?, '-1 day'))) OR EXISTS (SELECT 1 FROM lw_employee_messages m WHERE m.label_id=l.id AND m.role='user' AND m.status<>'COMPLETED')) LIMIT 200`).bind(...scope, nowIso).all()).results as any[]
  const day = nowIso.slice(0, 10)
  for (const l of labels) {
    if (!l.owner) continue
    const title = `Team performance ${day}`
    if (await db.prepare(`SELECT 1 FROM lw_research_records WHERE label_id=? AND kind='notes' AND title=?`).bind(l.id, title).first()) continue
    const p = await teamPerformance(db, l.id, at)
    await db.prepare(`INSERT INTO lw_research_records(id,label_id,kind,title,content,created_by) VALUES (?,?,'notes',?,?,?)`).bind(crypto.randomUUID(), l.id, title, scorecardText(p).slice(0, 8000), l.owner).run()
    sum.notes++
  }
  return sum
}

/** After the agent replies: close the employee's ANSWER_INBOX job once nothing is left to answer. */
export async function closeInboxIfEmpty(db: any, label: string, employee: string) {
  const left = await db.prepare(`SELECT 1 FROM lw_employee_messages WHERE label_id=? AND agent_id=? AND role='user' AND status IN ('WAITING_FOR_PROVIDER','FAILED') LIMIT 1`).bind(label, employee).first()
  if (left) return 0
  const r = await db.prepare(`UPDATE lw_tasks SET status='COMPLETED',result_json=json_object('outcome','COMPLETED','summary','Every message answered.'),claimed_by=NULL,lease_until=NULL,updated_at=CURRENT_TIMESTAMP WHERE label_id=? AND kind='ANSWER_INBOX' AND status IN ('QUEUED','RUNNING') AND json_extract(input_json,'$.employee')=?`).bind(label, employee).run()
  return r.meta.changes as number
}
