// Money Found: the label's real work. Cases (unpaid TV, unregistered songs,
// SoundExchange money, splits, name disputes), drafts waiting for the owner's
// approval, and the "Is this you?" catalog that powers it all.
import React, {useEffect, useState} from 'react'
import {api, Badge, Button, Icon} from './ui'
import {Report, Statements, Agreements, ContentStudio, RegisterSong, SoundExchange} from './Office'
import {KnowMe} from './KnowMe'
import {Merch} from './Merch'

type Tab = 'knowme' | 'merch' | 'report' | 'cases' | 'agreements' | 'statements' | 'soundexchange' | 'content' | 'catalog' | 'identity'
const TABS: Tab[] = ['knowme', 'merch', 'report', 'cases', 'agreements', 'statements', 'soundexchange', 'content', 'catalog', 'identity']
const hashTab = (): Tab | null => { const h = (typeof location !== 'undefined' ? location.hash.slice(1) : '') as Tab; return TABS.includes(h) ? h : null }

type CaseRow = {id: string, playbook: string, playbookName: string, title: string, status: string, step: number, deadline: string | null, deadline_note: string | null, money_estimate: string | null, next_follow_up_at: string | null, drafts_waiting: number}
const STATUS: Record<string, [string, string]> = {WAITING_ON_YOU: ['Needs you', 'red'], OPEN: ['Team working', 'gold'], WAITING_ON_THEM: ['Waiting on them', 'cyan'], RESOLVED: ['Resolved', 'green'], CLOSED: ['Closed', 'muted']}
const daysLeft = (d: string) => Math.ceil((Date.parse(d + 'T23:59:59Z') - Date.now()) / 86400000)

export function MoneyFound({labelId, role, notify, onAskAgent}: {labelId: string, role: string, notify: (s: string) => void, onAskAgent: (agent: 'executive' | 'researcher' | 'reviewer' | 'builder', q: string) => void}) {
  const [tab, setTabRaw] = useState<Tab>(hashTab() ?? 'cases')
  const setTab = (t: Tab) => { setTabRaw(t); try { history.replaceState(null, '', '#' + t) } catch { /* ignore */ } }
  const [rows, setRows] = useState<CaseRow[]>([]), [open, setOpen] = useState<string | null>(null), [playbooks, setPlaybooks] = useState<any[]>([])
  const [problem, setProblem] = useState(''), [suggested, setSuggested] = useState<any[]>([]), [summary, setSummary] = useState<any>(null), [profile, setProfile] = useState<any>(null)
  const editable = role !== 'viewer'
  async function load() {
    if (!labelId) return
    const [c, p, prof] = await Promise.all([api(`/labels/${labelId}/cases`), api(`/labels/${labelId}/playbooks`), api(`/labels/${labelId}/artist-profile`)])
    setRows(c.cases); setPlaybooks(p.playbooks); setSummary(prof.catalog); setProfile(prof.profile)
    if (!hashTab()) api(`/labels/${labelId}/know-me`).then(k => { if (k.completeness < 60) setTabRaw('knowme') }).catch(() => {})
  }
  useEffect(() => { setRows([]); setOpen(null); load().catch(e => notify(e.message)) }, [labelId])
  useEffect(() => { if (problem.trim().length < 8) { setSuggested([]); return } const t = setTimeout(() => api(`/labels/${labelId}/playbooks?match=${encodeURIComponent(problem)}`).then(d => setSuggested(d.suggested)).catch(() => {}), 350); return () => clearTimeout(t) }, [problem, labelId])
  const [busy, setBusy] = useState(false), [reply, setReply] = useState<{caseId: string, text: string} | null>(null), [flash, setFlash] = useState<string | null>(null)
  function focusCase(id: string) { setOpen(id); setFlash(id); setTimeout(() => document.getElementById('case-' + id)?.scrollIntoView({behavior: 'smooth', block: 'start'}), 120); setTimeout(() => setFlash(null), 2600) }
  useEffect(() => { const on = (e: any) => { load().then(() => { if (e.detail?.caseId) focusCase(e.detail.caseId) }).catch(() => {}) }; window.addEventListener('lw-case-updated', on); return () => window.removeEventListener('lw-case-updated', on) }, [labelId])
  /** Talk instead of forms: whatever the owner types fills the case and the answer shows right here. */
  async function tell(playbook?: string) {
    const text = problem.trim() || (playbook ? (playbooks.find(p => p.id === playbook)?.name ?? '') : '')
    if (!text || busy) return
    setBusy(true)
    try {
      const t = await api(`/labels/${labelId}/talk`, {text, ...(playbook ? {playbook} : {})})
      if (!t.handled) { notify(t.suggested?.length ? 'Pick the closest problem below, or say a bit more.' : 'Say a bit more about what happened.'); return }
      setProblem(''); setSuggested([]); chime()
      if (t.command) { setReply(null); notify(t.reply); await load(); return }
      setReply({caseId: t.caseId, text: t.reply})
      await load(); focusCase(t.caseId)
      notify(t.reused ? 'Added to the case you already opened.' : 'Case opened. Answer right in the case, in your own words.')
    } catch (e) { notify((e as Error).message) } finally { setBusy(false) }
  }
  const start = (playbook: string) => tell(playbook)
  if (!labelId) return <div className="lw-mf-empty">Pick or create a label first.</div>
  const needsYou = rows.filter(r => r.status === 'WAITING_ON_YOU' || r.drafts_waiting > 0).length
  return <div className="lw-mf">
    <div className="lw-mf-hero">
      <div><p className="lw-eyebrow">MONEY FOUND</p><h2>Get paid for what you made.</h2><p>Tell your team what's wrong in plain words. They follow the label's playbooks, track deadlines, chase people down and write every email. Nothing goes out until you approve it.</p></div>
      <div className="lw-mf-stats">
        <div><strong>{summary?.songs ?? 0}</strong><span>songs in catalog</span></div>
        <div><strong>{summary ? `${summary.proRegistered}/${summary.songs}` : '0/0'}</strong><span>registered with PRO</span></div>
        <div><strong>{rows.filter(r => !['RESOLVED', 'CLOSED'].includes(r.status)).length}</strong><span>open cases</span></div>
        <div className={needsYou ? 'alert' : ''}><strong>{needsYou}</strong><span>need you</span></div>
      </div>
    </div>
    <nav className="lw-mf-tabs" role="tablist">{([['knowme', 'Know me'], ['report', 'This week'], ['cases', 'Cases'], ['agreements', 'Split sheets'], ['statements', 'Statements'], ['soundexchange', 'SoundExchange'], ['content', 'Content'], ['merch', 'Merch'], ['catalog', `My songs (${summary?.songs ?? 0})`], ['identity', 'Who I am']] as const).map(([k, t]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{t}</button>)}</nav>
    {tab === 'cases' && <>
      {editable && <section className="lw-mf-tell">
        <label htmlFor="mf-problem"><b>What's going on?</b> Say it like you'd tell your manager. Your team fills in the details and only asks what it can't figure out.</label>
        <textarea id="mf-problem" rows={3} maxLength={4000} value={problem} onChange={e => setProblem(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && problem.trim()) { e.preventDefault(); tell(suggested[0]?.id) } }} placeholder='e.g. My song 22 was on Baddies, the episode they went to Hawaii. Nobody asked me and I never got paid.'/>
        <div className="lw-mf-pick"><Button gold disabled={busy || problem.trim().length < 4} onClick={() => tell(suggested[0]?.id)}>{busy ? 'Working on it…' : 'Tell my team'}</Button>
          {(suggested.length ? suggested : []).map(s => <button key={s.id} className="primary" disabled={busy} onClick={() => tell(s.id)}><Icon name="flag" size={15}/> {s.name}</button>)}
        </div>
        {reply && <div className="lw-mf-reply" role="status" aria-live="polite"><pre>{reply.text}</pre><button className="lw-link-btn" onClick={() => focusCase(reply.caseId)}>Open the case</button></div>}
        <details><summary>All playbooks your team knows</summary><div className="lw-mf-playbooks">{playbooks.map(p => <button key={p.id} onClick={() => start(p.id)}><b>{p.name}</b><small>{p.summary}</small></button>)}</div></details>
      </section>}
      {!rows.length ? <div className="lw-mf-empty"><Icon name="wallet" size={34}/><p>No cases yet. Describe a problem above, or import your songs so your team can find what's unregistered.</p></div> :
        <div className="lw-mf-list">{rows.map(r => <CaseCard key={r.id} row={r} flash={flash === r.id} expanded={open === r.id} onToggle={() => setOpen(open === r.id ? null : r.id)} labelId={labelId} editable={editable} notify={notify} reload={load}/>)}</div>}
    </>}
    {tab === 'knowme' && <KnowMe labelId={labelId} editable={editable} notify={notify} onAsk={q => onAskAgent('researcher', q)}/>}
    {tab === 'report' && <Report labelId={labelId} editable={editable} notify={notify}/>}
    {tab === 'agreements' && <Agreements labelId={labelId} editable={editable} notify={notify}/>}
    {tab === 'statements' && <Statements labelId={labelId} editable={editable} notify={notify}/>}
    {tab === 'soundexchange' && <SoundExchange labelId={labelId} editable={editable} notify={notify} onAsk={q => onAskAgent('researcher', q)}/>}
    {tab === 'merch' && <Merch labelId={labelId} editable={editable} notify={notify} onAsk={q => onAskAgent('builder', q)}/>}
    {tab === 'content' && <ContentStudio labelId={labelId} editable={editable} notify={notify} onAsk={q => onAskAgent('builder', q)}/>}
    {tab === 'catalog' && <Catalog labelId={labelId} editable={editable} notify={notify} profile={profile} onChange={load} onAsk={q => onAskAgent('reviewer', q)}/>}
    {tab === 'identity' && <Identity labelId={labelId} editable={editable} notify={notify} profile={profile} onSaved={p => { setProfile(p); setTab('knowme') }}/>}
  </div>
}

function CaseCard({row, flash, expanded, onToggle, labelId, editable, notify, reload}: {row: CaseRow, flash?: boolean, expanded: boolean, onToggle: () => void, labelId: string, editable: boolean, notify: (s: string) => void, reload: () => void}) {
  const [detail, setDetail] = useState<any>(null), [answers, setAnswers] = useState<Record<string, string>>({}), [say, setSay] = useState(''), [talking, setTalking] = useState(false), [last, setLast] = useState<string | null>(null)
  async function answer() {
    if (!say.trim() || talking) return
    setTalking(true)
    try { const t = await api(`/labels/${labelId}/talk`, {text: say.trim(), caseId: row.id}); setSay(''); setLast(t.reply); chime(); setDetail(await api(`/labels/${labelId}/cases/${row.id}`)); reload() } catch (e) { notify((e as Error).message) } finally { setTalking(false) }
  }
  useEffect(() => { if (expanded) api(`/labels/${labelId}/cases/${row.id}`).then(setDetail).catch(e => notify(e.message)) }, [expanded, row.id])
  const [label, tone] = STATUS[row.status] ?? [row.status, 'muted']
  async function saveFacts() {
    const facts = Object.fromEntries(Object.entries(answers).filter(([, v]) => v.trim()))
    if (!Object.keys(facts).length) return
    try { const d = await api(`/labels/${labelId}/cases/${row.id}`, {facts, note: 'Owner answered: ' + Object.keys(facts).join(', ')}); setDetail(d); setAnswers({}); reload(); notify('Saved. Your team has what it needs for the next step.') } catch (e) { notify((e as Error).message) }
  }
  async function decide(id: string, decision: 'APPROVED' | 'REJECTED', body?: string, subject?: string) {
    try { await api(`/labels/${labelId}/drafts/${id}/decision`, {decision, ...(body != null ? {body} : {}), ...(subject != null ? {subject} : {})}); setDetail(await api(`/labels/${labelId}/cases/${row.id}`)); reload(); notify(decision === 'APPROVED' ? 'Approved. Your agent will send it from your email (or send it yourself and tap "I sent it").' : 'Rejected.') } catch (e) { notify((e as Error).message) }
  }
  async function contactStatus(id: string, status: string) { try { await api(`/labels/${labelId}/contacts/${id}`, {status}); setDetail(await api(`/labels/${labelId}/cases/${row.id}`)); notify('Updated. Follow-ups to them are stopped.') } catch (e) { notify((e as Error).message) } }
  async function reply(id: string) { const summary = prompt('What did they say? (a sentence is fine)'); if (!summary) return; try { await api(`/labels/${labelId}/drafts/${id}/reply`, {summary}); setDetail(await api(`/labels/${labelId}/cases/${row.id}`)); reload(); notify('Logged. Follow-ups stopped; your team will answer.') } catch (e) { notify((e as Error).message) } }
  async function sent(id: string) { try { await api(`/labels/${labelId}/drafts/${id}/sent`, {note: 'Sent by owner'}); setDetail(await api(`/labels/${labelId}/cases/${row.id}`)); reload(); notify('Logged. Follow-up scheduled.') } catch (e) { notify((e as Error).message) } }
  return <article id={'case-' + row.id} className={`lw-mf-case ${expanded ? 'open' : ''} ${flash ? 'flash' : ''}`}>
    <button className="lw-mf-case-head" onClick={onToggle} aria-expanded={expanded}>
      <div><strong>{row.title}</strong><small>{row.playbookName}</small></div>
      <div className="lw-mf-case-meta">
        {row.deadline && <span className={`lw-mf-deadline ${daysLeft(row.deadline) < 60 ? 'urgent' : ''}`}>{daysLeft(row.deadline) >= 0 ? `${daysLeft(row.deadline)} days left` : 'Deadline passed'}</span>}
        {row.drafts_waiting > 0 && <Badge tone="red">{row.drafts_waiting} to approve</Badge>}
        <Badge tone={tone}>{label}</Badge>
      </div>
    </button>
    {expanded && detail && <div className="lw-mf-case-body">
      {detail.case.deadlineNote && <p className="lw-mf-note"><Icon name="calendar" size={15}/> {detail.case.deadlineNote}</p>}
      {detail.contacts?.length > 0 && <section className="lw-mf-contacts"><h4>Who your team is contacting</h4>{detail.contacts.map((k: any) => <div key={k.id} className="lw-mf-contact"><div><b>{k.name ?? k.role}</b><small>{k.name ? `${k.role} · ` : ''}{k.company}{k.email ? ` · ${k.email}` : ''}</small>{k.source_url && <a href={k.source_url} target="_blank" rel="noopener noreferrer">where we found them</a>}</div><div><Badge tone={k.confidence === 'VERIFIED' ? 'green' : k.confidence === 'LIKELY' ? 'gold' : 'muted'}>{k.confidence.toLowerCase()}</Badge><Badge tone={k.status === 'REPLIED' ? 'green' : ['BOUNCED', 'WRONG_PERSON', 'DO_NOT_CONTACT'].includes(k.status) ? 'red' : k.status === 'CONTACTED' ? 'cyan' : 'muted'}>{k.status.toLowerCase().replace(/_/g, ' ')}</Badge>{editable && k.status !== 'DO_NOT_CONTACT' && <button className="lw-link-btn" onClick={() => contactStatus(k.id, 'DO_NOT_CONTACT')}>don't contact</button>}</div></div>)}</section>}
      {detail.drafts.filter((d: any) => d.status !== 'REJECTED').map((d: any) => <Draft key={d.id} d={d} editable={editable} onDecide={decide} onSent={sent} onReply={reply}/>)}
      {Object.keys(detail.case.facts ?? {}).filter(k => !['story', 'tvmazeShowId', 'episodeConfirmed'].includes(k)).length > 0 && <section className="lw-mf-known"><h4>What your team knows</h4><dl>{detail.playbook.needs.filter((n: any) => detail.case.facts[n.key] != null).map((n: any) => <React.Fragment key={n.key}><dt>{n.question.replace(/\?.*$/, '').replace(/^(What|Which|Who|Roughly|How|Did|Do|Is|Where) /, '')}</dt><dd>{String(detail.case.facts[n.key])}</dd></React.Fragment>)}</dl></section>}
      {editable && <section className="lw-mf-talk"><h4>{detail.stillNeeded.some((n: any) => n.required) ? 'Your team still needs a little more' : 'Tell your team anything else'}</h4>
        {last && <pre className="lw-mf-reply-text">{last}</pre>}
        {!last && detail.stillNeeded.filter((n: any) => n.required).length > 0 && <ul className="lw-mf-asks">{detail.stillNeeded.filter((n: any) => n.required).map((n: any) => <li key={n.key}>{n.question}</li>)}</ul>}
        <div className="lw-mf-row"><textarea rows={2} maxLength={4000} value={say} onChange={e => setSay(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); answer() } }} placeholder="Answer in your own words, e.g. 'the Hawaii episode, I wrote it myself'"/><Button gold disabled={talking || !say.trim()} onClick={answer}>{talking ? '…' : 'Send'}</Button></div>
        {detail.stillNeeded.length > 0 && <details className="lw-mf-form-fallback"><summary>Prefer boxes? Fill them in</summary>{detail.stillNeeded.map((n: any) => <label key={n.key}>{n.question}{n.required && <em> required</em>}<input value={answers[n.key] ?? ''} onChange={e => setAnswers({...answers, [n.key]: e.target.value})} maxLength={2000}/></label>)}<Button onClick={saveFacts}>Save answers</Button></details>}
      </section>}
      <details className="lw-mf-steps"><summary>The playbook your team follows ({detail.playbook.steps.length} steps)</summary><ol>{detail.playbook.steps.map((s: string, i: number) => <li key={i} className={i < detail.case.step ? 'done' : ''}>{s}</li>)}</ol>
        {detail.playbook.facts?.length > 0 && <><h5>Verified facts</h5><ul>{detail.playbook.facts.map((f: string) => <li key={f}>{f}</li>)}</ul></>}
        {detail.playbook.contacts?.length > 0 && <><h5>Who to contact</h5><ul>{detail.playbook.contacts.map((c: any) => <li key={c.name}><b>{c.name}:</b> {c.how}</li>)}</ul></>}
      </details>
      <section className="lw-mf-timeline"><h4>What's been done</h4>{detail.events.map((e: any, i: number) => <p key={i}><span>{new Date(e.created_at + (e.created_at.includes('Z') ? '' : 'Z')).toLocaleDateString()}</span><b>{e.actor}</b> {e.body}</p>)}</section>
    </div>}
  </article>
}

function Draft({d, editable, onDecide, onSent, onReply}: {d: any, editable: boolean, onDecide: (id: string, dec: 'APPROVED' | 'REJECTED', body?: string, subject?: string) => void, onSent: (id: string) => void, onReply: (id: string) => void}) {
  const [body, setBody] = useState(d.body), [subject, setSubject] = useState(d.subject ?? '')
  const changed = body !== d.body || subject !== (d.subject ?? '')
  return <div className={`lw-mf-draft ${d.status.toLowerCase()}`}>
    <header><Badge tone={d.status === 'DRAFT' ? 'red' : d.status === 'SENT' ? 'green' : 'gold'}>{d.status === 'DRAFT' ? 'Needs your approval' : d.status === 'APPROVED' ? 'Approved, ready to send' : 'Sent'}</Badge><span>{d.kind.toLowerCase()} {d.recipient ? `to ${d.recipient}` : ''} {d.recipient_email ? `<${d.recipient_email}>` : ''}</span><small>by {d.written_by}</small></header>
    {d.status === 'DRAFT' && editable ? <><input aria-label="Subject" value={subject} onChange={e => setSubject(e.target.value)} placeholder="Subject"/><textarea aria-label="Draft body" rows={8} value={body} onChange={e => setBody(e.target.value)}/>
      <div className="lw-mf-draft-actions"><Button onClick={() => onDecide(d.id, 'REJECTED')}>Reject</Button><button className="lw-mf-approve" onClick={() => onDecide(d.id, 'APPROVED', changed ? body : undefined, changed ? subject : undefined)}>{changed ? 'Approve with my edits' : 'Approve, send it'}</button></div></>
      : <>{d.subject && <b className="lw-mf-subject">{d.subject}</b>}<pre>{d.body}</pre>{d.status === 'APPROVED' && editable && <div className="lw-mf-draft-actions"><button className="lw-mf-copy" onClick={() => navigator.clipboard?.writeText((d.subject ? 'Subject: ' + d.subject + '\n\n' : '') + d.body)}>Copy</button><Button onClick={() => onSent(d.id)}>I sent it myself</Button></div>}{d.sent_at && <small>Sent {new Date(d.sent_at + 'Z').toLocaleString()} {d.sent_note ? '· ' + d.sent_note : ''}</small>}</>}
    {d.followUps?.length > 0 && <details className="lw-mf-seq" open={d.status === 'DRAFT'}><summary>{d.status === 'DRAFT' ? `Approving also approves ${d.followUps.length} follow-up(s) if they don't reply` : d.replied_at ? `Follow-ups stopped: they replied` : `${d.followups_sent ?? 0} of ${d.followUps.length} follow-ups sent`}</summary><ol>{d.followUps.map((f: any, i: number) => <li key={i} className={i < (d.followups_sent ?? 0) ? 'done' : ''}><b>Day {f.afterDays}{f.subject ? ` · ${f.subject}` : ''}</b><pre>{f.body}</pre></li>)}</ol></details>}
    {d.reply_summary && <p className="lw-mf-note"><b>Reply:</b> {d.reply_summary}</p>}
    {d.status === 'SENT' && !d.replied_at && editable && <div className="lw-mf-draft-actions"><Button onClick={() => onReply(d.id)}>They replied</Button></div>}
  </div>
}

function Identity({labelId, editable, notify, profile, onSaved}: {labelId: string, editable: boolean, notify: (s: string) => void, profile: any, onSaved: (p: any) => void}) {
  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); const f = new FormData(e.currentTarget)
    const aliases = String(f.get('aliases') || '').split(',').map(s => s.trim()).filter(Boolean)
    try { const d = await api(`/labels/${labelId}/artist-profile`, {artistName: f.get('artistName'), legalName: f.get('legalName'), aliases, pro: f.get('pro') || null, ipi: f.get('ipi') || null, firstUsedYear: f.get('firstUsedYear') || null, socials: {instagram: f.get('instagram'), tiktok: f.get('tiktok'), youtube: f.get('youtube')}, appleArtistUrl: String(f.get('appleArtistUrl') || '').trim() || undefined, spotifyArtistUrl: String(f.get('spotifyArtistUrl') || '').trim() || undefined}); notify(d.catalog?.say ?? 'Saved. Now find your songs.'); onSaved(d.profile) } catch (err) { notify((err as Error).message) }
  }
  return <form className="lw-mf-identity" onSubmit={save}>
    <p>Your team uses this to find your songs, search SoundExchange under every name you've used, and prove your history with your name.</p>
    <div className="lw-form-two"><label>Artist name<input name="artistName" required maxLength={120} defaultValue={profile?.artistName ?? ''} disabled={!editable}/></label><label>Legal name<input name="legalName" maxLength={120} defaultValue={profile?.legalName ?? ''} disabled={!editable}/></label></div>
    <label>Other names you've released under (comma separated)<input name="aliases" defaultValue={(profile?.aliases ?? []).join(', ')} disabled={!editable}/></label>
    <div className="lw-form-two"><label>PRO<select name="pro" defaultValue={profile?.pro ?? ''} disabled={!editable}><option value="">Not sure</option>{['ASCAP', 'BMI', 'SESAC', 'GMR', 'SOCAN', 'PRS', 'OTHER', 'NONE'].map(p => <option key={p}>{p}</option>)}</select></label><label>IPI number (if you know it)<input name="ipi" maxLength={20} defaultValue={profile?.ipi ?? ''} disabled={!editable}/></label></div>
    <label>First year you used this name publicly<input name="firstUsedYear" type="number" min={1950} max={new Date().getFullYear()} defaultValue={profile?.firstUsedYear ?? ''} disabled={!editable}/></label>
    <div className="lw-form-two"><label>Instagram<input name="instagram" defaultValue={profile?.socials?.instagram ?? ''} disabled={!editable}/></label><label>TikTok<input name="tiktok" defaultValue={profile?.socials?.tiktok ?? ''} disabled={!editable}/></label></div>
    <label>YouTube<input name="youtube" defaultValue={profile?.socials?.youtube ?? ''} disabled={!editable}/></label>
    <div className="lw-form-two"><label>Apple Music artist link (fastest way to import your songs)<input name="appleArtistUrl" placeholder="https://music.apple.com/us/artist/..." maxLength={300} defaultValue={profile?.appleArtistId ? `https://music.apple.com/us/artist/${profile.appleArtistId}` : ''} disabled={!editable}/></label><label>Spotify artist link<input name="spotifyArtistUrl" placeholder="https://open.spotify.com/artist/..." maxLength={300} defaultValue={profile?.spotifyArtistId ? `https://open.spotify.com/artist/${profile.spotifyArtistId}` : ''} disabled={!editable}/></label></div>
    {editable && <Button gold type="submit">Save and find my songs</Button>}
  </form>
}

function Catalog({labelId, editable, notify, profile, onChange, onAsk}: {labelId: string, editable: boolean, notify: (s: string) => void, profile: any, onChange: () => void, onAsk: (q: string) => void}) {
  const [tracks, setTracks] = useState<any[]>([]), [reg, setReg] = useState<string | null>(null), [summary, setSummary] = useState<any>(null), [name, setName] = useState(profile?.artistName ?? ''), [found, setFound] = useState<any[]>([]), [picked, setPicked] = useState<Record<string, boolean>>({}), [busy, setBusy] = useState(false)
  const load = () => api(`/labels/${labelId}/catalog`).then(d => { setTracks(d.tracks); setSummary(d.summary) }).catch(e => notify(e.message))
  useEffect(() => { load() }, [labelId]); useEffect(() => { if (profile?.artistName && !name) setName(profile.artistName) }, [profile])
  // Messages show right here: the page-level notice sits behind this window and can't be seen.
  const [status, setStatus] = useState<{text: string, bad?: boolean} | null>(null)
  const say = (text: string, bad = false) => { setStatus({text, bad}); notify(text) }
  async function search() { setBusy(true); setStatus(null); try { const d = await api(`/labels/${labelId}/catalog/search?name=${encodeURIComponent(name)}`); setFound(d.artists); const pre: Record<string, boolean> = {}; for (const a of d.artists) if (a.yours) pre[a.source + a.artistId] = true; setPicked(pre); if (!d.artists.length) say('No profiles found under that name. Try the exact name on your releases.', true) } catch (e) { say((e as Error).message, true) } finally { setBusy(false) } }
  // Apple's free catalog, read from your own browser (Apple sometimes rate-limits our server's shared address).
  async function appleTracks(artistId: string) {
    const r = await fetch(`https://itunes.apple.com/lookup?id=${encodeURIComponent(artistId)}&entity=song&limit=200`)
    if (!r.ok) throw new Error('Apple Music did not answer')
    const d = await r.json()
    return (d?.results ?? []).filter((x: any) => x.wrapperType === 'track').map((tr: any) => ({source: 'itunes', sourceId: String(tr.trackId), title: tr.trackName, artistCredit: tr.artistName, album: tr.collectionName, releaseDate: tr.releaseDate?.slice(0, 10), durationSec: tr.trackTimeMillis ? Math.round(tr.trackTimeMillis / 1000) : undefined, explicit: tr.trackExplicitness === 'explicit', link: tr.trackViewUrl}))
  }
  async function importPicked() {
    let chosen = found.filter(a => picked[a.source + a.artistId])
    if (!chosen.length) chosen = found.filter(a => a.yours)
    if (!chosen.length) { say('Tick the box next to each profile that is really you, then tap import.', true); return }
    const profiles = chosen.map(a => ({source: a.source, artistId: a.artistId}))
    setBusy(true); say('Importing your songs…')
    try {
      let d: any
      try { d = await api(`/labels/${labelId}/catalog/import`, {profiles}) }
      catch (first) {
        const apple = profiles.filter(p => p.source === 'itunes')
        if (!apple.length) throw first
        const tracks: any[] = []; for (const p of apple) tracks.push(...await appleTracks(p.artistId))
        if (!tracks.length) throw new Error('Apple Music has no songs on that profile.')
        d = await api(`/labels/${labelId}/catalog/import-tracks`, {tracks})
      }
      say(d.added ? `Imported ${d.added} songs. Your catalog has ${d.songs} now.` : `Those songs were already in your catalog (${d.songs} total).`)
      setFound([]); load(); onChange()
    } catch (e) { say(`Import didn't finish: ${(e as Error).message} Tap import again.`, true) } finally { setBusy(false) }
  }
  async function mark(id: string, patch: any) { try { setSummary(await api(`/labels/${labelId}/catalog/${id}`, patch)); load(); onChange() } catch (e) { notify((e as Error).message) } }
  // Your team checks ASCAP/BMI/SoundExchange for you: one job, you just log in. Bulk tools instead of 38 dropdowns.
  const [check, setCheck] = useState<any>(null), [sel, setSel] = useState<Record<string, boolean>>({}), [teamMsg, setTeamMsg] = useState<{text: string, bad?: boolean} | null>(null), [writersOpen, setWritersOpen] = useState(false), [working, setWorking] = useState<string | null>(null)
  const loadCheck = () => api(`/labels/${labelId}/catalog/check`).then(setCheck).catch(() => setCheck(null))
  useEffect(() => { loadCheck() }, [labelId])
  const team = async (key: string, fn: () => Promise<any>) => { setWorking(key); try { const r = await fn(); setTeamMsg({text: r?.say ?? 'Done.'}); notify(r?.say ?? 'Done.'); load(); loadCheck(); onChange() } catch (e) { setTeamMsg({text: (e as Error).message, bad: true}); notify((e as Error).message) } finally { setWorking(null) } }
  const picked2 = Object.keys(sel).filter(k => sel[k])
  const bulk = (patch: any) => team('bulk', async () => { const r = await api(`/labels/${labelId}/catalog/bulk`, {trackIds: picked2, ...patch}); setSel({}); return r })
  async function saveWriters(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); const f = new FormData(e.currentTarget)
    await team('writers', () => api(`/labels/${labelId}/catalog/writers`, {legalName: String(f.get('legalName') || '').trim() || undefined, ipi: String(f.get('ipi') || '').trim() || undefined, publisherName: String(f.get('publisherName') || '').trim() || undefined}))
    setWritersOpen(false)
  }
  return <div className="lw-mf-catalog">
    {editable && <section className="lw-mf-find"><label><b>Find my music</b><span>We search Apple Music. Your distributor (UnitedMasters, DistroKid...) sends the same songs to Spotify, iTunes and every store, so this is your full catalog. Similar names are common: only pick the profiles that are really you.</span></label>
      <div className="lw-mf-row"><input value={name} onChange={e => setName(e.target.value)} placeholder="Your artist name" maxLength={120}/><Button gold disabled={busy || !name.trim()} onClick={search}>{busy ? 'Searching…' : 'Search'}</Button></div>
      {found.length > 0 && <><h4>Is this you?</h4><div className="lw-mf-found">{found.map(a => <label key={a.source + a.artistId} className={picked[a.source + a.artistId] ? 'on' : ''}><input type="checkbox" checked={!!picked[a.source + a.artistId]} onChange={e => setPicked({...picked, [a.source + a.artistId]: e.target.checked})}/>{a.picture && !/artist\/\//.test(a.picture) && !/images\/artist\/\//.test(a.picture) ? <img src={a.picture} alt="" width={44} height={44} onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none' }}/> : <span className="lw-mf-avatar">{a.name[0]}</span>}<span><b>{a.name}</b><small>{a.yours ? 'Your saved profile · ' : ''}{a.source === 'itunes' ? 'Apple Music' : 'Deezer'}{a.genre ? ' · ' + a.genre : ''}{a.albums != null ? ` · ${a.albums} releases` : ''}{a.latest ? ` · latest: ${a.latest}` : ''}{a.exact ? ' · exact name' : ''}</small></span>{a.link && <a href={a.link} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()}>View</a>}</label>)}</div><Button gold disabled={busy} onClick={importPicked}>{busy ? 'Importing…' : 'Yes, import these songs'}</Button></>}
      {status && <p className={status.bad ? 'lw-error' : 'lw-mf-note'} role="status">{status.text}</p>}
    </section>}
    {summary && summary.songs > 0 && <div className="lw-mf-progress"><div><b>{summary.proRegistered} of {summary.songs}</b> registered with your PRO</div><div className="lw-mf-bar"><i style={{width: `${Math.round(100 * summary.proRegistered / Math.max(1, summary.songs))}%`}}/></div></div>}
    {editable && summary && summary.songs > 0 && <section className="lw-mf-find lw-mf-team" aria-label="Let your team check and register">
      <label><b>Let your team do it</b><span>No dropdowns. Your agent logs into {check?.pro ?? 'ASCAP'} with you (you type your own password), reads your works list once and marks every song here{check?.soundexchange ? ', plus SoundExchange' : ''}. Then it registers the missing ones.</span></label>
      {check?.counts && <div className="lw-tag-row"><Badge tone="cyan">{check.counts.proRegistered} registered</Badge><Badge tone="red">{check.counts.proMissing} not registered</Badge><Badge>{check.counts.proUnknown} not checked yet</Badge>{check.soundexchange && <Badge tone="purple">{check.counts.sxClaimed} claimed at SoundExchange</Badge>}</div>}
      {check?.open && <p className="lw-mf-note">Your team has the check job ({check.open.status === 'RUNNING' ? 'working on it now' : 'waiting for your agent to start'}). Keep {check.pro} logged in when it asks.</p>}
      {check?.last?.summary && !check?.open && <p className="lw-mf-note">Last check: {check.last.summary}</p>}
      {check?.health && ['NOT_CONNECTED', 'NEVER_RAN', 'STALLED'].includes(check.health.state) && <p className="lw-error">{check.health.say}</p>}
      <div className="lw-mf-row lw-mf-wrap">
        <Button gold disabled={!!working} onClick={() => team('check', () => api(`/labels/${labelId}/catalog/check`, {}))}>{working === 'check' ? 'Asking your team…' : `Check all ${summary.songs} songs for me`}</Button>
        <Button disabled={!!working} onClick={() => setWritersOpen(!writersOpen)}>Who wrote these (one form for all)</Button>
        {role === 'owner' && <Button disabled={!!working} onClick={() => team('approve', () => api(`/labels/${labelId}/catalog/register-all`, {}))}>{working === 'approve' ? 'Approving…' : 'Register all missing songs (approve once)'}</Button>}
      </div>
      {writersOpen && <form className="lw-mf-writers" onSubmit={saveWriters}>
        <p>Saves "I wrote it 100%" on every song credited to you alone. Features and collabs keep their own splits (your team checks those).</p>
        <div className="lw-form-two"><label>Your legal name (as on {check?.pro ?? 'ASCAP'})<input name="legalName" maxLength={120} defaultValue={profile?.legalName ?? ''} placeholder="Mason Brown"/></label><label>Your IPI (optional; your agent can read it while logged in)<input name="ipi" maxLength={20} defaultValue={profile?.ipi ?? ''}/></label></div>
        <label>Publisher (leave blank if you have none)<input name="publisherName" maxLength={120} placeholder="Leave blank: no publisher"/></label>
        <Button gold type="submit" disabled={!!working}>{working === 'writers' ? 'Saving…' : 'Save for all my songs'}</Button>
      </form>}
      {teamMsg && <p className={teamMsg.bad ? 'lw-error' : 'lw-mf-note'} role="status">{teamMsg.text}</p>}
    </section>}
    {editable && picked2.length > 0 && <div className="lw-mf-bulk" role="toolbar" aria-label="Change selected songs"><b>{picked2.length} selected</b>
      <Button disabled={!!working} onClick={() => bulk({proStatus: 'REGISTERED'})}>Registered</Button><Button disabled={!!working} onClick={() => bulk({proStatus: 'NOT_REGISTERED'})}>Not registered</Button><Button disabled={!!working} onClick={() => bulk({proStatus: 'NOT_MINE', sxStatus: 'NOT_MINE'})}>Not my song</Button><Button disabled={!!working} onClick={() => bulk({sxStatus: 'CLAIMED'})}>Claimed at SoundExchange</Button><Button disabled={!!working} onClick={() => setSel({})}>Clear</Button></div>}
    {reg && <RegisterSong labelId={labelId} trackId={reg} editable={editable} notify={notify} onClose={() => { setReg(null); load(); onChange() }} onAsk={onAsk}/>}
    {tracks.length > 0 && <div className="lw-table-wrap"><table className="lw-mf-table"><thead><tr>{editable && <th><input type="checkbox" aria-label="Select all songs" checked={tracks.length > 0 && picked2.length === tracks.length} onChange={e => setSel(e.target.checked ? Object.fromEntries(tracks.map(t => [t.id, true])) : {})}/></th>}<th>Song</th><th>Credit</th><th>Released</th><th>PRO</th><th>SoundExchange</th></tr></thead><tbody>{tracks.map(t => <tr key={t.id} className={t.pro_status === 'NOT_MINE' ? 'muted' : ''}>{editable && <td><input type="checkbox" aria-label={`Select ${t.title}`} checked={!!sel[t.id]} onChange={e => setSel({...sel, [t.id]: e.target.checked})}/></td>}<td>{t.link ? <a href={t.link} target="_blank" rel="noopener noreferrer">{t.title}</a> : t.title}<small>{t.album}{t.isrc ? ' · ' + t.isrc : ''}</small>{t.pro_status !== 'REGISTERED' && t.pro_status !== 'NOT_MINE' && <button className="lw-link-btn" onClick={() => setReg(t.id)}>Register with {check?.pro ?? 'ASCAP'}</button>}</td><td>{t.artist_credit}</td><td>{t.release_date ?? '—'}</td>
      <td><select aria-label={`PRO status for ${t.title}`} value={t.pro_status} disabled={!editable} onChange={e => mark(t.id, {proStatus: e.target.value})}><option value="UNKNOWN">Not checked</option><option value="REGISTERED">Registered</option><option value="NOT_REGISTERED">Not registered</option><option value="NOT_MINE">Not my song</option></select></td>
      <td><select aria-label={`SoundExchange status for ${t.title}`} value={t.sx_status} disabled={!editable} onChange={e => mark(t.id, {sxStatus: e.target.value})}><option value="UNKNOWN">Not checked</option><option value="CLAIMED">Claimed</option><option value="NOT_CLAIMED">Not claimed</option><option value="NOT_MINE">Not my song</option></select></td></tr>)}</tbody></table></div>}
    {!tracks.length && <div className="lw-mf-empty"><Icon name="music" size={34}/><p>No songs yet. Search your artist name above and pick the profiles that are you.</p></div>}
  </div>
}
