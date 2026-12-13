import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from './lib/supabaseClient'
import './semester.css'

type Account = { group_id: string; player_id: string | null; is_admin: boolean }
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
const preview = import.meta.env.DEV && import.meta.env.VITE_SEMESTER_TEST_ACCOUNTS === 'true'

function FeeHelp() {
  return <details>
    <summary>Så fungerar terminsavgiften</summary>
    <p>När anmälan stänger delar vi hallkostnaden mellan anmälda spelare. Din avgift visas här. Betala med Swish så bekräftar Kansliet betalningen när den kommit in.</p>
  </details>
}

export function PlayerSemesterPanel({ player }: { player: Player }) {
  type PlayerTerm = FeeOverview & Pick<Entry, 'answer' | 'fee' | 'payment'> & { id: string }
  const [term, setTerm] = useState<PlayerTerm | null>(null)
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(false)
  const [paymentDetails, setPaymentDetails] = useState(false)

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
      setEditing(false)
      setPaymentDetails(false)
    }
    setBusy(false)
  }

  if (!term) return <section className="card semester-panel">
    <h2>Terminsavgift</h2>
    <p role="status">{notice || (loading ? 'Hämtar terminsavgiften …' : 'Kansliet har ännu inte öppnat någon terminsanmälan.')}</p>
  </section>

  const own = term
  const open = term.phase === 'open' && stockholmToday() <= term.deadline
  const summary = own.fee != null && own.payment
    ? `Terminsavgift · ${kr(own.fee)} · ${paymentText[own.payment]}`
    : own.answer === 'yes' ? 'Anmäld · Avgift ej fastställd' : own.answer === 'no' ? 'Avstår'
    : open ? 'Svara på terminsfrågan' : 'Anmälan stängd'
  return <section className="card semester-panel">
    <h2>Terminsavgift</h2>
    <p className="muted">{term.name} · {summary}</p>
    {own.fee == null && <p>Beräknad avgift {estimate(term)}.</p>}
    {own.fee != null ? <>
      <h3>Terminsavgift</h3>
      <p>{kr(own.fee)} · {own.payment && paymentText[own.payment]}</p>
      {own.payment === 'unpaid' && <>
        <div className="actions">
          <button type="button" aria-expanded={paymentDetails} onClick={() => setPaymentDetails(!paymentDetails)}>Betala med Swish</button>
          <button type="button" disabled={busy} onClick={() => void act('report')}>Jag har betalat</button>
        </div>
        {paymentDetails && <p>{import.meta.env.VITE_SEMESTER_SWISH_NUMBER
          ? `Swisha ${kr(own.fee)} till ${import.meta.env.VITE_SEMESTER_SWISH_NUMBER}. Skriv ${term.name} – ${player.name} som meddelande.`
          : `Belopp: ${kr(own.fee)}. Swishnummer har inte lagts in. Kontakta Kansliet för betalningsuppgifter.`}</p>}
      </>}
      {(own.payment === 'reported' || own.payment === 'review') && <p>Kansliet kontrollerar betalningen.</p>}
      <FeeHelp />
    </> : <>
      {own.answer === 'yes' && !editing && <div className="semester-empty">
        <h3>Terminsavgift</h3><p>Avgiften är inte fastställd. Beloppet visas här när Kansliet har räknat ut vad var och en ska betala.</p>
      </div>}
      {open && (own.answer && !editing ? <>
        {own.answer === 'no' && <p>Du avstår den här terminen.</p>}
        <p>Du kan ändra ditt svar senast {date(term.deadline)}.</p>
        <button onClick={() => setEditing(true)}>Ändra ditt svar</button>
      </> : <>
        <h3>Spelar du {term.name.toLocaleLowerCase('sv-SE')}?</h3>
        <p>Svara senast {date(term.deadline)}. Kostnaden fördelas mellan alla anmälda spelare.</p>
        <div className="actions">
          <button className="yes" disabled={busy} onClick={() => void act('answer', { answer: 'yes' })}>Ja, jag är med</button>
          <button disabled={busy} onClick={() => void act('answer', { answer: 'no' })}>Nej, inte den här terminen</button>
          {editing && <button onClick={() => setEditing(false)}>Behåll mitt svar</button>}
        </div>
      </>)}
      {!open && own.answer !== 'yes' && <p>Anmälan är stängd.</p>}
      <FeeHelp />
    </>}
    {notice && <p role="status">{notice}</p>}
  </section>
}

export default function SemesterPanel({ players }: { players: Player[] }) {
  const [session, setSession] = useState<Session | null>(null)
  const [membership, setMembership] = useState<{ userId: string; account: Account | null } | null>(null)
  const [term, setTerm] = useState<Semester | null>(null)
  const [entries, setEntries] = useState<Entry[]>([])
  const [initialized, setInitialized] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [showDigest, setShowDigest] = useState(false)
  const [invoice, setInvoice] = useState('')
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    const listener = supabase?.auth.onAuthStateChange((_event, next) => setSession(next))
    return () => listener?.data.subscription.unsubscribe()
  }, [])

  const userId = session?.user.id
  const account = membership?.userId === userId ? membership?.account : null
  useEffect(() => {
    const client = supabase
    let disposed = false
    async function load() {
      if (!client || !userId) return
      const { data: membership, error: accountError } = await client.from('semester_accounts')
        .select('group_id, player_id, is_admin').eq('user_id', userId).maybeSingle()
      if (disposed) return
      if (accountError) { setNotice(accountError.message); return }
      setMembership({ userId, account: membership })
      setInitialized(true)
      if (!membership || !membership.is_admin) return
      const { data: current, error: termError } = await client.from('semester_registration')
        .select('*').eq('group_id', membership.group_id).order('created_at', { ascending: false }).limit(1).maybeSingle()
      if (disposed) return
      if (termError) { setNotice(termError.message); return }
      setTerm(current)
      if (!current) return
      const { data, error } = await client.from('semester_player')
        .select('player_id, answer, visited_at, fee, payment').eq('semester_id', current.id)
      if (disposed) return
      if (error) setNotice(error.message)
      else setEntries(data)
    }
    void load()
    return () => { disposed = true }
  }, [userId, refresh])

  async function act(action: string, payload: Record<string, string | number> = {}) {
    if (!supabase || busy) return
    setBusy(true)
    setNotice('')
    const { error } = await supabase.rpc('semester_action', { action, semester: term?.id, payload })
    if (error) setNotice(error.message)
    else setRefresh(value => value + 1)
    setBusy(false)
  }

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase) return
    const form = new FormData(event.currentTarget)
    const email = String(form.get('email')).trim()
    setNotice('')
    const { error } = preview
      ? await supabase.auth.signInWithPassword({ email, password: String(form.get('password')) })
      : await supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo: window.location.href.split(/[?#]/)[0] } })
    setNotice(error?.message ?? (preview ? '' : 'Kolla din e-post för att logga in.'))
  }

  async function signOut() {
    await supabase?.auth.signOut()
    setInitialized(false)
    setMembership(null)
    setTerm(null)
    setEntries([])
    setNotice('')
  }

  const title = 'Kansliet'
  const login = <form className="semester-stack" onSubmit={signIn}>
      <p>Logga in för att hantera terminen.</p>
      <label>E-post<input required name="email" type="email" autoComplete="email" /></label>
      {preview && <label>Lösenord<input required name="password" type="password" autoComplete="current-password" /></label>}
      <button>{preview ? 'Logga in' : 'Skicka inloggningslänk'}</button>
      {notice && <p role="status">{notice}</p>}
    </form>

  if (!session) return <details className="card semester-panel" open>
    <summary>{title}</summary>
    {login}
  </details>

  const toolbar = <div className="semester-toolbar"><small>{session.user.email}</small><button onClick={() => void signOut()}>Logga ut</button></div>
  if (!account || !account.is_admin) return <section className="card semester-panel">
    <h2>{title}</h2>
    <p>{notice || (initialized ? 'Kontot har inte tillgång till den här vyn.' : 'Hämtar terminen …')}</p>{toolbar}
  </section>

  const confirmed = entries.filter(entry => entry.answer === 'yes')
  const collected = entries.reduce((sum, entry) => sum + (entry.payment === 'paid' ? entry.fee ?? 0 : 0), 0)
  const due = entries.reduce((sum, entry) => sum + (entry.payment !== 'paid' ? entry.fee ?? 0 : 0), 0)
  const review = entries.filter(entry => entry.payment === 'reported' || entry.payment === 'review')
  const name = (id: string) => players.find(player => player.id === id)?.name ?? 'Spelare'
  const cents = (form: FormData, key: string) => Math.round(Number(form.get(key)) * 100)
  return <section className="card semester-panel">
    <h2>Kansliet · Terminsanmälan</h2>{toolbar}
    {notice && <p role="status">{notice}</p>}
    {(!term || term.phase === 'settled') && <form className="semester-stack" onSubmit={event => {
      event.preventDefault()
      const form = new FormData(event.currentTarget)
      void act('create', { name: String(form.get('name')).trim(), deadline: String(form.get('deadline')), min: cents(form, 'min'), max: cents(form, 'max') })
    }}>
      <label>Termin<input name="name" required /></label>
      <label>Sista svarsdag<input name="deadline" type="date" required /></label>
      <label>Lägsta beräknade avgift (kr)<input type="number" step="0.01" min="0" name="min" required /></label>
      <label>Högsta beräknade avgift (kr)<input type="number" step="0.01" min="0" name="max" required /></label>
      <button disabled={busy}>Öppna anmälan</button>
    </form>}
    {term && <>
      <h3>{term.name}</h3>
      <p>{confirmed.length} anmälda · Sista svarsdag {date(term.deadline)}</p>
      {term.invoice != null && <p>Hallfaktura {kr(term.invoice)} · {kr(collected)} bekräftat · {kr(due)} återstår</p>}
      {term.phase === 'open' && <button disabled={busy} onClick={() => void act('close')}>Stäng anmälan</button>}
      {term.phase === 'closed' && <>
        <form className="semester-stack" onSubmit={event => {
          event.preventDefault()
          void act('approve', { invoice: cents(new FormData(event.currentTarget), 'invoice') })
        }}>
          <label>Fakturabelopp (kr)<input name="invoice" value={invoice} onChange={event => setInvoice(event.target.value)} type="number" min="0" step="0.01" required /></label>
          {invoice && confirmed.length > 0 && <p>Cirka {kr(Math.round(Number(invoice) * 100 / confirmed.length))} per spelare.</p>}
          <button disabled={busy || !confirmed.length}>Godkänn avgift</button>
        </form>
        <form className="semester-stack" onSubmit={event => {
          event.preventDefault()
          void act('reopen', { deadline: String(new FormData(event.currentTarget).get('deadline')) })
        }}>
          <label>Sista svarsdag<input name="deadline" defaultValue={term.deadline} type="date" required /></label>
          <button disabled={busy}>Öppna anmälan igen</button>
        </form>
      </>}
      <h3>Behöver uppmärksamhet</h3>
      {review.map(entry => <div className="semester-row" key={entry.player_id}>
        <span>{name(entry.player_id)} · {entry.payment === 'review' ? 'Betalning behöver utredas' : 'Har rapporterat betalning'} · {kr(entry.fee ?? 0)}</span>
        <button disabled={busy} onClick={() => void act('confirm', { player: entry.player_id })}>Bekräfta</button>
        {entry.payment === 'reported' && <button disabled={busy} onClick={() => void act('review', { player: entry.player_id })}>Utred</button>}
      </div>)}
      {!review.length && <p>Inga betalningar att granska just nu.</p>}
      <button aria-expanded={showDigest} onClick={() => setShowDigest(!showDigest)}>Förhandsgranska Kansliets e-post</button>
      {showDigest && <div className="semester-empty">
        <h3>E-postsammandrag · förhandsgranskning</h3>
        <p>{review.length ? `${review.length} ${review.length === 1 ? 'betalning' : 'betalningar'} att stämma av eller utreda.` : term.phase === 'closed' ? 'Granska terminsavgiften.' : 'Inget att hantera idag.'}</p>
      </div>}
      <details>
        <summary>Registrering och betalningar</summary>
        {players.map(player => {
          const entry = entries.find(item => item.player_id === player.id)
          return <div className="semester-row" key={player.id}>
            <span>{player.name} · {entry?.answer === 'yes' ? 'Anmäld' : entry?.answer === 'no' ? 'Avstår' : 'Ej svarat'}
              {term.phase === 'open' && !entry?.visited_at ? ' · Har inte besökt sedan anmälan öppnade' : ''}
              {entry?.fee != null ? ` · ${kr(entry.fee)} · ${entry.payment && paymentText[entry.payment]}` : ''}</span>
            {term.phase === 'approved' && entry?.payment === 'unpaid' && <button disabled={busy} onClick={() => void act('confirm', { player: player.id })}>Bekräfta Swish</button>}
            {term.phase === 'approved' && (entry?.fee == null || entry.payment === 'unpaid') && <form className="semester-inline" onSubmit={event => {
              event.preventDefault()
              void act(entry?.fee == null ? 'late' : 'adjust', { player: player.id, fee: cents(new FormData(event.currentTarget), 'fee') })
            }}>
              <label>Avgift (kr)<input name="fee" type="number" step="0.01" min="0" defaultValue={entry?.fee != null ? entry.fee / 100 : undefined} required /></label>
              <button disabled={busy}>{entry?.fee == null ? 'Lägg till sent' : 'Justera avgift'}</button>
            </form>}
          </div>
        })}
      </details>
      {term.phase === 'approved' && entries.every(entry => entry.fee == null || entry.payment === 'paid') && <button disabled={busy} onClick={() => void act('settle')}>Avsluta terminen</button>}
    </>}
  </section>
}
