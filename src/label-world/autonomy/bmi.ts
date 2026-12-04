// BMI work registration, built to match applications.bmi.com "New Work" screen by screen
// (layout confirmed from the owner's screenshots, 2026-12-03):
//   Step 1 of 5  WORK INFO
//     "The new musical work will be created using the following account: <NAME> - <number>"
//     Select the type of work you are registering: ( ) Classical  ( ) All Other Genres   [Next]
//     "Add Basic Work Info" pop-up: Work Title*, Duration (Optional) Minutes / Seconds,
//       Work Content*, Language* (English), [+ Add Alternate Title]   [Next]
//   Step 2 of 5  OTHER WORKS  (both required: "Please answer all questions.")
//     Public domain arrangement or foreign lyric version (translation)?  Yes / No
//     Does this work contain samples or medleys?                          Yes / No
//   Step 3 of 5  PUBLISHERS & WRITERS
//     Are there any publishers on this work?  Yes / No ("For works without a publishing company, select no")
//     "Add Writer" pop-up: ( ) Pick a writer [dropdown]  OR  ( ) Enter a new writer name: LAST NAME, FIRST NAME
//       ROLE*, IP NAME #, AFFILIATION*, WRITER SHARE*    [Save & Add Another Writer] [Next]
//       "For works without publishers, total writer share(s) must equal 200%."
//   That is the whole data-entry workflow (confirmed by the owner 2026-12-03). The remaining
//   step counter screens are review + submit: the agent checks the summary matches what it
//   typed and never presses Submit without an approved SUBMIT checkpoint.
// BMI's 200% basis: writer shares total 100% and publisher shares total 100%. When no writer
// has a publisher, BMI's form wants the writer shares to total 200% (each split doubled).
import { ServiceError, memberRole } from './service'
import { hms, type Intake, type Writer } from './intake'
import { scaleShares, trackRow, workOf, identity, enrichWriters, isFeaturedOnly, checkMetadata, type Item } from './ascap'

export const BMI_FORM_VERSION = '2026-12-03'
// BMI "ROLE" dropdown. The screenshot shows the dropdown closed, so the agent picks the matching
// wording on screen (BMI lists Composer/Author style roles).
const ROLE: Record<string, string> = { writer: 'Composer/Author', writer_producer: 'Composer/Author', composer: 'Composer', lyricist: 'Author', arranger: 'Arranger', adapter: 'Adapter', translator: 'Translator' }
const AFFIL: Record<string, string> = { ASCAP: 'ASCAP', BMI: 'BMI', SESAC: 'SESAC', GMR: 'GMR', SOCAN: 'SOCAN', PRS: 'PRS', NONE: 'None / Not affiliated' }
const norm = (s = '') => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim()
/** "Mason Brown" -> { last: 'Brown', first: 'Mason' }. */
export function splitName(n: string) { const p = n.trim().split(/\s+/); return p.length < 2 ? { last: p[0] ?? '', first: '' } : { last: p[p.length - 1], first: p.slice(0, -1).join(' ') } }

export type BmiInput = {
  title: string; artistCredit?: string | null; releaseDate?: string | null; isrc?: string | null; durationSec?: number | null
  intake: Intake; released: boolean; featuredOnly?: boolean
  account: { legalName: string | null; ipi: string | null }
}

export function bmiForm(w: BmiInput) {
  const i = w.intake, items: Item[] = [], writers: Writer[] = i.writers ?? []
  const add = (section: string, label: string, value: string | null, action: Item['action'], note?: string, key?: string) => items.push({ section, label, value, action, ...(note ? { note } : {}), ...(key ? { key } : {}) })
  const ask = (section: string, label: string, key: string, question: string) => add(section, label, null, 'ASK', question, key)

  // ---- Step 1 of 5: WORK INFO
  const S1 = 'Step 1 of 5 · Work Info'
  add(S1, 'Account line', w.account.legalName ? `${w.account.legalName.toUpperCase()}${w.account.ipi ? ` - ${w.account.ipi}` : ''}` : null, 'FILL',
    w.account.legalName ? `Check only: the account shown must be ${w.account.legalName}. If BMI shows someone else's account, STOP and ask the owner which account to use. Never switch accounts yourself.` : 'Check only: tell the owner whose account BMI shows before going on.')
  const classical = /classical|orchestral|chamber|opera/i.test(i.genre ?? '')
  add(S1, 'Select the type of work you are registering', classical ? 'Classical' : 'All Other Genres', 'FILL', 'Tick the radio button, then Next.')
  add(S1, 'Add Basic Work Info · Work Title*', w.title, 'FILL', 'Exact title as released. No "feat.", no "prod. by".')
  const dur = i.durationSec ?? w.durationSec ?? null
  if (dur) { add(S1, 'Duration · Minutes', `${Math.floor(dur / 60)} Minutes`, 'FILL', `Song length ${hms(dur)}.`); add(S1, 'Duration · Seconds', `${dur % 60} Seconds`, 'FILL') }
  else add(S1, 'Duration (Optional)', null, 'SKIP', 'Leave at 0 if unknown.')
  add(S1, 'Work Content*', i.instrumental ? 'Music Only (instrumental)' : 'Music and Lyrics', 'FILL', 'Pick the option that matches this wording in the dropdown. If none matches, stop and ask the owner; do not guess.')
  add(S1, 'Language*', i.instrumental ? 'English (leave the default)' : (i.language ?? 'English'), 'FILL')
  for (const t of i.alternateTitles ?? []) add(S1, '+ Add Alternate Title', t, 'FILL', 'Click "Add Alternate Title" for each.')

  // ---- Step 2 of 5: OTHER WORKS (BMI refuses Next until both are answered)
  const S2 = 'Step 2 of 5 · Other Works'
  add(S2, 'Public domain arrangement or foreign lyric version?', i.publicDomain ? 'Yes' : 'No', 'FILL', i.publicDomain ? `It uses public-domain ${i.publicDomain}. Answer the follow-up questions BMI shows from what the owner told you; ask if unsure.` : 'New original work = No.')
  const samples = i.samples ?? []
  if (samples.some(s => !s.cleared)) add(S2, 'Does this work contain samples or medleys?', 'Yes', 'STOP', 'A sample is not cleared. Registering it confirms you have permission. Clear it (and agree splits with the sampled writers/publishers) first.', 'samples')
  else if (samples.length) add(S2, 'Does this work contain samples or medleys?', 'Yes', 'FILL', `Then enter each cleared sample: ${samples.map(s => `${s.workTitle ?? s.description}${s.writers?.length ? ` (writers: ${s.writers.map(x => x.name).join(', ')})` : ''}`).join('; ')}. If BMI asks for something not listed here, ask the owner.`)
  else if (i.containsThirdPartyAudio) ask(S2, 'Does this work contain samples or medleys?', 'samples', 'The release says it contains outside audio. Is it a sample of another song? Which song, who wrote it, and was it cleared?')
  else add(S2, 'Does this work contain samples or medleys?', 'No', 'FILL', 'No samples on file = No.')

  // ---- Step 3 of 5: PUBLISHERS & WRITERS
  const S3 = 'Step 3 of 5 · Publishers & Writers'
  const total = Math.round(writers.reduce((a, x) => a + x.split, 0) * 100) / 100
  if (!writers.length) ask(S3, 'Writers', 'writers', w.featuredOnly
    ? 'You are featured on this song. Did you write your part, and what share did everyone agree on? The main artist may have registered it already, so we check BMI first.'
    : 'Who wrote this song (lyrics and music), and what percent did each person write? Producers count only if they helped write it. Please send a split sheet if you have one.')
  else if (total !== 100) add(S3, 'Writer splits', `${total}%`, 'STOP', `Writer splits add up to ${total}%, not 100%. Fix the split (or sign a split sheet) before registering.`, 'writers')
  if (writers.length && total === 100) {
    const unknownPub = writers.filter(x => !x.publisherName && !x.noPublisher)
    const anyPub = writers.some(x => x.publisherName)
    if (unknownPub.length) for (const x of unknownPub) ask(S3, `${x.legalName} · Publisher`, 'writers', `Does ${x.legalName} have a publisher or their own publishing company at BMI? If not, we answer "No" to "Are there any publishers on this work?".`)
    else {
      add(S3, 'Are there any publishers on this work?', anyPub ? 'Yes' : 'No', 'FILL', anyPub ? 'Add each publisher BMI asks for with the shares below.' : 'No publishing company on this work = No.')
      // No publishers: BMI wants writer shares to total 200%. With publishers: writers 100% + publishers 100%.
      const shares = scaleShares(writers.map(x => x.split), anyPub ? 100 : 200)
      writers.forEach((x, n) => {
        const who = `Writer ${n + 1}: ${x.legalName}`, nm = splitName(x.legalName)
        const isAccount = w.account.legalName && norm(w.account.legalName) === norm(x.legalName)
        if (isAccount) add(S3, `${who} · Pick a writer`, x.legalName.toUpperCase(), 'FILL', 'Choose "Pick a writer" and select the account holder from the dropdown.')
        else {
          add(S3, `${who} · Enter a new writer name · LAST NAME`, nm.last, 'FILL', 'Choose "Enter a new writer name" unless this exact person is already in the "Pick a writer" list.')
          add(S3, `${who} · FIRST NAME`, nm.first || null, nm.first ? 'FILL' : 'ASK', nm.first ? undefined : `What is ${x.legalName}'s first name (legal name)?`, 'writers')
        }
        add(S3, `${who} · ROLE*`, ROLE[x.role] ?? 'Composer/Author', 'FILL', 'Pick the matching role in the dropdown. Composer = music only, Author = lyrics only, Composer/Author = both.')
        add(S3, `${who} · IP NAME #`, x.ipi ?? null, x.ipi ? 'FILL' : 'SKIP', x.ipi ? 'Type the IPI / CAE number.' : 'Optional on BMI. Leave blank if unknown (BMI matches by name).')
        const affil = x.pro ? AFFIL[x.pro] ?? x.pro : null
        if (affil) add(S3, `${who} · AFFILIATION*`, affil, 'FILL', x.pro && x.pro !== 'BMI' ? `List ${x.legalName} with their own PRO; BMI still needs their share on the work.` : undefined)
        else ask(S3, `${who} · AFFILIATION*`, 'writers', `What PRO is ${x.legalName} with (BMI, ASCAP, SESAC, or none)?`)
        add(S3, `${who} · WRITER SHARE*`, String(shares[n]), 'FILL', anyPub ? `${x.split}% of the song = ${shares[n]}% writer share (writers total 100%; publishers get their own 100%).` : `${x.split}% of the song = ${shares[n]}% (no publishers: BMI wants writer shares to total 200%).`)
        if (x.publisherName) add(S3, `${who} · Publisher`, x.publisherIpi ? `${x.publisherName} (IPI ${x.publisherIpi})` : x.publisherName, 'FILL', `Publisher share ${scaleShares(writers.map(y => y.split), 100)[n]}%. Search the publisher and confirm the right company appears.`)
        add(S3, n < writers.length - 1 ? 'Save & Add Another Writer' : 'Next', null, 'FILL', n < writers.length - 1 ? 'Click "Save & Add Another Writer" for the next person.' : 'Click Next. If BMI says the totals are wrong, STOP and tell the owner; never change splits yourself.')
      })
    }
  }

  // ---- Steps 4 and 5: review + submit (no new data entry, confirmed by the owner)
  const S4 = 'Steps 4-5 · Review and Submit'
  add(S4, 'Review screen', null, 'FILL', 'Check the summary shows exactly what you typed (title, duration, work content, language, both Other Works answers, every writer, role, affiliation and share). If anything differs, go Back and fix it. If BMI unexpectedly asks for something new, ask the owner instead of guessing. Never tick terms or attestations for the owner.')
  if (w.released || w.isrc || i.isrc) {
    if (w.artistCredit) add(S4, 'If asked · Performing / recording artist', w.artistCredit, 'FILL')
    const isrc = i.isrc ?? w.isrc ?? null; if (isrc) add(S4, 'If asked · ISRC', isrc, 'FILL', 'No dashes.')
    const rd = i.releaseDate ?? w.releaseDate ?? null; if (rd) add(S4, 'If asked · Release date', rd, 'FILL', 'Use the date format BMI shows.')
  }
  add('Submit', 'Press SUBMIT', null, 'HUMAN', 'Submitting confirms the information is accurate. Ask a SUBMIT checkpoint first and only press it after the owner approves.')

  const asks = items.filter(x => x.action === 'ASK'), stops = items.filter(x => x.action === 'STOP')
  return {
    formVersion: BMI_FORM_VERSION, pro: 'BMI' as const, url: 'https://applications.bmi.com (Works Registration > New Work)',
    status: stops.length ? 'BLOCKED' : asks.length ? 'NEEDS_INFO' : 'READY' as 'BLOCKED' | 'NEEDS_INFO' | 'READY',
    items, asks, stops,
    say: asks.length ? `To register "${w.title}" with BMI I need: ${[...new Set(asks.map(a => a.note))].join(' ')}` : stops.length ? `I can't register "${w.title}" yet: ${stops.map(s => s.note).join(' ')}` : `"${w.title}" is ready. I'll fill BMI's New Work steps and stop on Submit for you.`
  }
}

export async function prepareBmi(db: any, label: string, actor: number, trackId: string, opts: { verify?: boolean; fetcher?: (url: string) => Promise<any> } = {}) {
  if (!await memberRole(db, label, actor)) throw new ServiceError('Label not found', 404)
  const t = await trackRow(db, label, trackId), id = await identity(db, label)
  const work = await enrichWriters(db, label, workOf(t), id)
  const form = bmiForm({ title: t.title, artistCredit: t.artist_credit, releaseDate: t.release_date, isrc: t.isrc, durationSec: t.duration_sec, intake: work, released: Boolean(t.release_date || t.isrc || t.link), featuredOnly: isFeaturedOnly(t, id), account: { legalName: id?.legal_name ?? null, ipi: id?.ipi ?? null } })
  const metadata = opts.verify ? await checkMetadata({ title: t.title, artistCredit: t.artist_credit, isrc: work.isrc ?? t.isrc, durationSec: work.durationSec ?? t.duration_sec, releaseDate: work.releaseDate ?? t.release_date }, opts.fetcher) : null
  const before = [
    'Search your BMI catalog (Works Registration / Catalog) and BMI Songview for this title first. If it is already registered with you on it, report ALREADY_REGISTERED instead of registering again. If a co-writer registered it without you, do not re-register: tell the owner so they can ask BMI to add them.',
    ...(metadata?.conflicts.length ? [`Metadata conflicts to resolve with the owner first: ${metadata.conflicts.join(' ')}`] : [])
  ]
  return { song: { id: t.id, title: t.title, artist: t.artist_credit, isrc: t.isrc, releaseDate: t.release_date, durationSec: t.duration_sec, link: t.link, proStatus: t.pro_status, submittedAt: t.pro_submitted_at, workId: t.pro_work_id }, before, ...form, metadata }
}

/** The right form for the label's PRO (or the PRO a task was queued for). */
export async function prepareRegistration(db: any, label: string, actor: number, trackId: string, opts: { verify?: boolean; pro?: string | null } = {}) {
  const pro = opts.pro ?? (await identity(db, label))?.pro
  if (pro === 'BMI') return prepareBmi(db, label, actor, trackId, { verify: opts.verify })
  const { prepareTrack } = await import('./ascap')
  return { pro: 'ASCAP' as const, ...(await prepareTrack(db, label, actor, trackId, { verify: opts.verify })) }
}
