import { useEffect, useRef, useState } from 'react'
import { supabase } from './lib/supabaseClient'
import './semester.css'

type Semester = {
  id: string; name: string; deadline: string; estimate_min: number; estimate_max: number
  invoice: number | null; phase: 'open' | 'closed' | 'approved' | 'settled'
}
type Entry = {
  player_id: string; answer: 'yes' | 'no' | null; visited_at: string | null
  fee: number | null; payment: 'unpaid' | 'reported' | 'paid' | 'review' | null
}
type FeeOverview = Pick<Semester, 'name' | 'deadline' | 'estimate_min' | 'estimate_max' | 'phase'>
type Player = { id: string; name: string }

const amount = (cents: number) => (cents / 100).toLocaleString('sv-SE', { maximumFractionDigits: 2 })
const kr = (cents: number) => amount(cents) + ' kr'
const estimate = (term: FeeOverview) => term.estimate_min === term.estimate_max
  ? kr(term.estimate_max) : `${amount(term.estimate_min)}–${kr(term.estimate_max)}`
const date = (value: string) => new Date(value + 'T12:00:00').toLocaleDateString('sv-SE', { day: 'numeric', month: 'long' })
const stockholmToday = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' })
const paymentText = { unpaid: 'Ej betald', paid: 'Betald', reported: 'Inväntar bekräftelse', review: 'Inväntar bekräftelse' }

function FeeHelp() {
  return <details>
    <summary>Så fungerar terminsavgiften</summary>
    <p>När anmälan stänger delar vi hallkostnaden mellan anmälda spelare. Din avgift visas här. Betala med Swish så bekräftar Kansliet betalningen när den kommit in.</p>
  </details>
}

export function PlayerSemesterPanel({ player }: { player: Player }) {
  const compactDetails = useRef<HTMLDetailsElement>(null)
  const editDialog = useRef<HTMLDialogElement>(null)
  type PlayerTerm = FeeOverview & Pick<Entry, 'answer' | 'fee' | 'payment'> & { id: string }
  const [term, setTerm] = useState<PlayerTerm | null>(null)
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(false)
  const [paymentDetails, setPaymentDetails] = useState(false)
  const [swish, setSwish] = useState<{ number: string | null; failed: boolean } | null>(null)

  async function togglePaymentDetails() {
    if (paymentDetails) {
      setPaymentDetails(false)
      return
    }
    if (!supabase || !term) return
    setSwish(null)
    setPaymentDetails(true)
    const { data, error } = await supabase.rpc('semester_swish_number', {
      selected_player: player.id, semester: term.id,
    })
    setSwish({ number: data, failed: Boolean(error) })
  }

  useEffect(() => {
    let disposed = false
    void supabase?.rpc('semester_player_access', { selected_player: player.id, action: 'visit' })
      .maybeSingle<PlayerTerm>().then(({ data, error }) => {
        if (disposed) return
        setTerm(data)
        setNotice(error ? 'Det gick inte att hämta terminsavgiften.' : '')
        setLoading(false)
      })
    return () => { disposed = true }
  }, [player.id])

  async function act(action: 'answer' | 'report', payload: { answer?: 'yes' | 'no' } = {}) {
    if (!supabase || !term || busy) return
    setBusy(true)
    setNotice('')
    const { data, error } = await supabase.rpc('semester_player_access', {
      selected_player: player.id, action, expected_semester: term.id, response: payload.answer,
    }).maybeSingle<PlayerTerm>()
    if (error) setNotice(error.message)
    else {
      setTerm(data)
      if (compactDetails.current) compactDetails.current.open = false
      setEditing(false)
      setPaymentDetails(false)
    }
    setBusy(false)
  }

  const panelClass = "card semester-panel design-semester"

  if (!term && !loading && !notice) return null

  if (!term) return <section className={panelClass}>
    <h2>Terminsavgift</h2>
    <p role="status">{notice || (loading ? 'Hämtar terminsavgiften …' : 'Kansliet har ännu inte öppnat någon terminsanmälan.')}</p>
  </section>

  const open = term.phase === 'open' && stockholmToday() <= term.deadline
  const status = term.payment ? paymentText[term.payment]
    : term.answer === 'yes' ? 'Anmäld' : term.answer === 'no' ? 'Avstår'
    : open ? 'Inget svar' : 'Anmälan stängd'
  const awaitingFee = !open && term.answer === 'yes' && term.fee == null
  const label = term.fee == null ? (awaitingFee ? 'Uppskattad avgift' : 'Beräknad avgift') : 'Fastställd avgift'
  const compact = term.payment !== 'unpaid'
    && (term.answer !== null || term.payment !== null)
  const season = /^vårterminen/i.test(term.name) ? 'i vår'
    : /^höstterminen/i.test(term.name) ? 'i höst' : `under ${term.name.toLocaleLowerCase('sv-SE')}`
  const heading = <>
    <p className="design-eyebrow">{term.name}</p>
    <h2>{open && term.fee == null ? <><mark>{player.name}</mark>, är du med och betalar terminsavgiften?</> : 'Terminsavgift'}</h2>
    {!open && <span className="semester-status">{status}</span>}
  </>
  const confirmEdit = <dialog ref={editDialog} className="semester-edit-dialog" aria-labelledby="semester-edit-title">
    <h3 id="semester-edit-title">Vill du ändra ditt svar?</h3>
    <p>Ditt sparade svar gäller tills du väljer ett nytt.</p>
    <div className="actions">
      <button type="button" onClick={() => editDialog.current?.close()}>Avbryt</button>
      <button className="primary" type="button" onClick={() => {
        editDialog.current?.close()
        setEditing(true)
      }}>Ändra svar</button>
    </div>
  </dialog>
  const content = <>
    <dl className="semester-fee">
      <div><dt>{label}</dt><dd>{term.fee == null ? estimate(term) : kr(term.fee)}</dd></div>
      {open && <div className="design-fee-deadline"><dt>Svara senast</dt><dd>{date(term.deadline)}</dd></div>}
    </dl>
    {awaitingFee && <p className="semester-payment-wait">
      <strong>Vänta med att swisha.</strong> Kansliet räknar nu ut din avgift utifrån hallkostnaden och antalet anmälda. Slutbeloppet och Swish-uppgifterna visas här när avgiften är fastställd.
    </p>}
    {term.fee != null ? <>
      {term.payment === 'unpaid' && <>
        <div className="actions">
          <button className="primary" type="button" aria-expanded={paymentDetails} onClick={() => void togglePaymentDetails()}>Betala med Swish</button>
          <button type="button" disabled={busy} onClick={() => void act('report')}>Jag har betalat</button>
        </div>
        {paymentDetails && <p role="status">{!swish ? 'Hämtar Swishnumret …'
          : swish.failed ? 'Kunde inte hämta Swishnumret. Försök igen.'
          : swish.number ? `Swisha ${kr(term.fee)} till ${swish.number}. Skriv ${term.name} – ${player.name} som meddelande.`
          : 'Swishnummer har inte lagts in. Kontakta Kansliet för betalningsuppgifter.'}</p>}
      </>}
      {(term.payment === 'reported' || term.payment === 'review') && <p>Kansliet kontrollerar betalningen.</p>}
      <FeeHelp />
    </> : <>
      {open && <div className="actions">
        <button className="design-answer-yes" disabled={busy} onClick={() => void act('answer', { answer: 'yes' })}>Ja, jag är med</button>
        <button disabled={busy} onClick={() => void act('answer', { answer: 'no' })}>Nej</button>
      </div>}
      <FeeHelp />
    </>}
    {notice && <p role="status">{notice}</p>}
  </>

  if (open && term.answer && term.fee == null && !editing) {
    return <section className={panelClass}>
      <h2 className="design-eyebrow">{term.name}</h2>
      <div className="design-confirmation">
        <span aria-hidden="true">✓</span>
        <div>
          <strong>Du ({player.name}) {term.answer === 'yes' ? `är med ${season}` : 'avstår'}</strong>
          {term.answer === 'yes' && <p>Efter sista svarsdag räknar Kansliet ut avgiften. Swisha först när ditt belopp visas här.</p>}
        </div>
        <button type="button" onClick={() => editDialog.current?.showModal()}>Ändra</button>
      </div>
      {confirmEdit}
      <FeeHelp />
    </section>
  }

  if (compact && !editing) return <details ref={compactDetails} className={`${panelClass} semester-player semester-compact`}>
    <summary>
      <span className="semester-compact-label">
        <strong>Terminsavgift</strong>
        <span>{term.name} · {awaitingFee ? 'Avgiften beräknas' : term.fee == null ? estimate(term) : kr(term.fee)}</span>
        {awaitingFee && <span className="semester-wait-summary">Vänta med att swisha</span>}
      </span>
      <span className="semester-status" data-status={term.payment ?? term.answer} aria-live="polite">{status}</span>
    </summary>
    {content}
  </details>

  return <section className={`${panelClass} semester-player${open && term.fee == null ? ' semester-registration-open' : ''}`}>
    {heading}
    {content}
  </section>
}
