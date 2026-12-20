import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from './lib/supabaseClient'
import './kansliet.css'

type Phase = 'open' | 'closed' | 'approved' | 'settled'
type Term = { id: string; name: string; phase: Phase; deadline: string; estimate_min: number; estimate_max: number; invoice: number | null; swish_number: string | null }
type Player = { id: string; name: string; archived_at: string | null }
type Entry = { semester_id: string; player_id: string; answer: 'yes' | 'no' | null; fee: number | null; payment: 'unpaid' | 'reported' | 'review' | 'paid' | null; paid_amount: number }
type Event = { id: number; semester_id: string; player_id: string | null; actor: string | null; happened_at: string; kind: string; detail: { answer?: string; amount?: number; payment?: string; phase?: Phase; deadline?: string } }
type Note = { semester_id: string; player_id: string; note: string }
type Attendance = { player_id: string; attended: number; last_date: string | null; session_count: number; term_label: string; terms: number }
type Data = { terms: Term[]; players: Player[]; entries: Entry[]; notes: Note[]; events: Event[]; attendance: Attendance[]; visible: boolean }
type Row = { player: Player; entry?: Entry; note?: string }
type View = 'overview' | 'players' | 'archive' | 'review'
type Filter = 'all' | 'report' | 'unpaid' | 'missing' | 'yes' | 'no'
type Modal = 'create' | 'approve' | 'deadline' | 'reopen' | 'settle' | 'swish'

const localEmail = import.meta.env.DEV ? import.meta.env.VITE_KANSLIET_EMAIL?.trim() : undefined
const money = (cents: number) => `${(cents / 100).toLocaleString('sv-SE', { maximumFractionDigits: 2 })} kr`
const day = (value: string, year = false) => new Date(value.length === 10 ? `${value}T12:00:00` : value)
  .toLocaleDateString('sv-SE', { day: 'numeric', month: year ? 'long' : 'short', year: year ? 'numeric' : undefined, timeZone: 'Europe/Stockholm' })
const estimate = (term: Term) => term.estimate_min === term.estimate_max ? money(term.estimate_max)
  : `${(term.estimate_min / 100).toLocaleString('sv-SE')}–${money(term.estimate_max)}`
const phaseLabels = { open: 'Anmälan öppen', closed: 'Anmälan stängd', approved: 'Betalningar pågår', settled: 'Avslutad' }
const answerLabels = { yes: 'Med', no: 'Avstår' }

function payment(entry?: Entry) {
  if (entry?.payment === 'paid') return { label: 'Betald', tone: 'paid' }
  if (entry?.payment === 'review') return { label: 'Utreds', tone: 'danger' }
  if (entry?.payment === 'reported') return { label: 'Rapporterad', tone: 'warn' }
  if (entry?.paid_amount) return { label: 'Delbetald', tone: 'warn' }
  if (entry?.payment === 'unpaid') return { label: 'Obetald', tone: 'outline' }
}

function Badge({ tone = 'neutral', children }: { tone?: string; children: ReactNode }) {
  return <span className="kl-badge" data-tone={tone}>{children}</span>
}

function Dialog({ title, children, close, drawer = false }: {
  title: string; children: ReactNode; close: () => void; drawer?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  return <dialog ref={ref} className={`kl-dialog ${drawer ? 'kl-drawer' : ''}`} aria-label={title} onClose={close}>
    <header className="kl-dialog-heading"><h2>{title}</h2><button type="button" className="kl-dismiss" aria-label="Stäng" onClick={close}>×</button></header>
    {children}
  </dialog>
}

function eventText(event: Event) {
  const actor = event.actor ? 'Kansliet' : 'Spelaren'
  switch (event.kind) {
    case 'answer': return `${actor} ändrade svaret till ${event.detail.answer === 'yes' ? 'Med' : event.detail.answer === 'no' ? 'Avstår' : 'Ej svarat'}`
    case 'fee': return event.detail.amount == null ? 'Avgiften togs bort' : `Kansliet satte avgiften till ${money(event.detail.amount)}`
    case 'note': return 'Kansliet uppdaterade anteckningen'
    case 'payment':
      if (event.detail.payment === 'reported') return 'Spelaren rapporterade en Swishbetalning'
      if (event.detail.payment === 'review') return 'Kansliet markerade betalningen för utredning'
      return `Kansliet registrerade ${money(event.detail.amount ?? 0)} som bekräftat inbetalt`
    default: return event.detail.phase ? phaseLabels[event.detail.phase] : 'Terminen uppdaterades'
  }
}

function exportTerm(term: Term, rows: Row[]) {
  const cell = (value: string | number) => {
    const text = String(value)
    const safeText = /^[\s]*[=+@-]|^[\t\r\n]/.test(text) ? "'" + text : text
    return '"' + safeText.replaceAll('"', '""') + '"'
  }
  const lines = [
    ['Spelare', 'Svar', 'Avgift (kr)', 'Bekräftat inbetalt (kr)', 'Betalning', 'Anteckning'],
    ...rows.map(({ player, entry, note }) => [
      player.name, entry?.answer ? answerLabels[entry.answer] : 'Ej svarat',
      entry?.fee == null ? '' : (entry.fee / 100).toLocaleString('sv-SE'),
      ((entry?.paid_amount ?? 0) / 100).toLocaleString('sv-SE'), payment(entry)?.label ?? '', note ?? '',
    ]),
  ]
  const url = URL.createObjectURL(new Blob(['\uFEFF', lines.map(row => row.map(cell).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `${term.name.replace(/[^\p{L}\p{N}-]+/gu, '-').toLocaleLowerCase('sv-SE')}.csv`
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export default function Kansliet({ groupId, onRosterChange, openPlayerView }: {
  groupId: string; onRosterChange: () => Promise<void>; openPlayerView: () => void
}) {
  const [session, setSession] = useState<Session | null>(null)
  const [authReady, setAuthReady] = useState(false)
  const [loaded, setLoaded] = useState<{ userId: string; groupId: string; data: Data } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [view, setView] = useState<View>('overview')
  const [showHiddenPlayers, setShowHiddenPlayers] = useState(false)
  const [rosterNotice, setRosterNotice] = useState('')
  const [selectedTerm, setSelectedTerm] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [search, setSearch] = useState('')
  const [showAllArchive, setShowAllArchive] = useState(false)
  const [reviewDone, setReviewDone] = useState(0)
  const [playerId, setPlayerId] = useState('')
  const [modal, setModal] = useState<Modal | null>(null)
  const [invoice, setInvoice] = useState('')
  const tableRef = useRef<HTMLElement>(null)

  useEffect(() => {
    const listener = supabase?.auth.onAuthStateChange((_event, next) => {
      setSession(next)
      setAuthReady(true)
    })
    return () => listener?.data.subscription.unsubscribe()
  }, [])

  const userId = session?.user.id
  useEffect(() => {
    const client = supabase
    if (!client || !userId) return
    let cancelled = false
    async function load() {
      if (!client || !userId) return
      const access = await client.rpc('is_kansliet', { target_group: groupId })
      if (cancelled) return
      if (access.error || access.data !== true) {
        setError(access.error?.message ?? 'Kontot har inte tillgång till Kansliet för den här gruppen.')
        return
      }
      const [terms, roster, settings, attendance] = await Promise.all([
        client.from('semester_registration').select('*').eq('group_id', groupId).order('created_at', { ascending: false }),
        client.from('players').select('id,name,archived_at').eq('group_id', groupId).order('name'),
        client.from('kansliet_settings').select('visible').eq('group_id', groupId).maybeSingle(),
        client.rpc('kansliet_attendance', { target_group: groupId }),
      ])
      const firstError = terms.error ?? roster.error ?? settings.error ?? attendance.error
      if (cancelled) return
      if (firstError) {
        setError(firstError.message)
        return
      }
      const ids = (terms.data as Term[]).map(term => term.id)
      const [entries, notes, events] = ids.length ? await Promise.all([
        client.from('semester_player').select('semester_id,player_id,answer,fee,payment,paid_amount').in('semester_id', ids),
        client.from('kansliet_notes').select('*').in('semester_id', ids),
        client.from('kansliet_events').select('*').in('semester_id', ids).order('happened_at', { ascending: false }).order('id', { ascending: false }),
      ]) : [{ data: [], error: null }, { data: [], error: null }, { data: [], error: null }]
      if (cancelled) return
      const secondError = entries.error ?? notes.error ?? events.error
      if (secondError) {
        setError(secondError.message)
        return
      }
      setLoaded({ userId, groupId, data: {
        terms: terms.data as Term[], players: roster.data as Player[], visible: settings.data?.visible ?? false,
        entries: entries.data as Entry[], notes: notes.data as Note[], events: events.data as Event[],
        attendance: (attendance.data ?? []) as Attendance[],
      } })
    }
    void load()
    return () => { cancelled = true }
  }, [groupId, userId, refresh])

  const data = loaded?.userId === userId && loaded?.groupId === groupId ? loaded.data : null
  const active = data?.terms.find(term => term.phase !== 'settled')
  const term = data?.terms.find(term => term.id === selectedTerm) ?? active ?? data?.terms[0]

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase || busy) return
    const password = String(new FormData(event.currentTarget).get('password'))
    setError('')
    setBusy(true)
    try {
      if (localEmail) {
        const { error } = await supabase.auth.signInWithPassword({ email: localEmail, password })
        if (error) throw error
      } else {
        const { data, error } = await supabase.functions.invoke<{ access_token: string; refresh_token: string }>(
          'kansliet-login', { body: { password } },
        )
        if (error || !data) throw error ?? new Error('Missing session')
        const { error: sessionError } = await supabase.auth.setSession(data)
        if (sessionError) throw sessionError
      }
    } catch {
      setError('Det gick inte att logga in. Kontrollera lösenordet och försök igen.')
    } finally {
      setBusy(false)
    }
  }

  async function action(name: string, payload: Record<string, string | number | boolean | null> = {}) {
    if (!supabase || busy) return false
    setBusy(true)
    setError('')
    try {
      const result = name === 'approve' || name === 'swish'
        ? await supabase.rpc('kansliet_set_swish', {
          target_group: groupId, semester: term?.id, swish: payload.swish,
          final_invoice: name === 'approve' ? payload.invoice : undefined,
        })
        : await supabase.rpc('kansliet_action', { target_group: groupId, action: name, semester: term?.id, payload })
      if (result.error) throw result.error
      if (name === 'create') {
        setSelectedTerm('')
        setView('overview')
      }
      setRefresh(value => value + 1)
      if (name === 'archive_player' || name === 'restore_player') await onRosterChange()
      return true
    } catch (failure) {
      setError((failure as { message?: string }).message ?? 'Åtgärden kunde inte sparas.')
      return false
    } finally {
      setBusy(false)
    }
  }

  async function addPlayer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const name = String(new FormData(form).get('name')).trim()
    if (!supabase || !name || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await supabase.from('players').insert({ group_id: groupId, name })
      if (result.error) throw result.error
      form.reset()
      setRefresh(value => value + 1)
      await onRosterChange()
    } catch (failure) {
      setError((failure as { message?: string }).message ?? 'Spelaren kunde inte läggas till.')
    } finally {
      setBusy(false)
    }
  }

  const logout = <button type="button" onClick={() => {
    setLoaded(null)
    setError('')
    void supabase?.auth.signOut()
  }}>Logga ut</button>
  if (!authReady) return <p role="status">Laddar Kansliet …</p>
  if (!session) return <section className="card kl-login">
    <h2>Kansliet</h2>
    <form onSubmit={signIn}>
      <label htmlFor="kansliet-password">Lösenord</label>
      <input id="kansliet-password" name="password" type="password" required autoComplete="current-password" />
      {error && <p className="error-banner" role="alert">{error}</p>}
      <button className="kl-primary" disabled={busy}>Logga in</button>
    </form>
  </section>
  if (!data) return <section className="card kl-login">
    <h2>Kansliet</h2><p role={error ? 'alert' : 'status'}>{error || 'Laddar Kansliet …'}</p>{logout}
  </section>

  const roster = data.players.filter(player => !player.archived_at)
  const hiddenPlayers = data.players.filter(player => player.archived_at)
  function termRows(id?: string, historical = false): Row[] {
    const entries = new Map(data!.entries.filter(entry => entry.semester_id === id).map(entry => [entry.player_id, entry]))
    const notes = new Map(data!.notes.filter(note => note.semester_id === id).map(note => [note.player_id, note.note]))
    return data!.players.filter(player => entries.has(player.id) || (!historical && !player.archived_at))
      .map(player => ({ player, entry: entries.get(player.id), note: notes.get(player.id) }))
  }
  const rows = termRows(term?.id, term?.phase === 'settled')
  const termEvents = data.events.filter(event => event.semester_id === term?.id)
  const confirmed = rows.filter(row => row.entry?.answer === 'yes')
  const missing = rows.filter(row => !row.entry?.answer)
  const review = rows.filter(row => row.entry?.payment === 'reported' || row.entry?.payment === 'review')
  const deadlineDays = term ? Math.round((Date.parse(term.deadline)
    - Date.parse(new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' }))) / 86400000) : 0
  const reviewQueue = review.filter(row => row.entry?.payment === 'reported')
  const unpaid = rows.filter(row => row.entry?.payment === 'unpaid')
  const assigned = rows.filter(row => row.entry?.fee != null)
  const paid = assigned.filter(row => row.entry?.payment === 'paid')
  const paidTotal = assigned.reduce((sum, row) => sum + (row.entry?.paid_amount ?? 0), 0)
  const total = assigned.reduce((sum, row) => sum + (row.entry?.fee ?? 0), 0)
  const readyToClose = term?.phase === 'approved' && paid.length === assigned.length
  const details = rows.find(row => row.player.id === playerId)
  const canEdit = term?.phase !== 'settled'
  const counts: Record<Filter, number> = { all: rows.length, report: review.length, unpaid: unpaid.length,
    missing: missing.length, yes: confirmed.length, no: rows.filter(row => row.entry?.answer === 'no').length }
  const filters: [Filter, string][] = [['all', 'Alla'],
    ...(term?.phase === 'approved' ? [['report', 'Att stämma av'], ['unpaid', 'Obetalt']] as [Filter, string][] : []),
    ['missing', 'Ej svarat'], ['yes', 'Med'], ['no', 'Avstår']]
  const displayed = rows.filter(row => row.player.name.toLocaleLowerCase('sv-SE').includes(search.trim().toLocaleLowerCase('sv-SE')))
    .filter(row => {
      switch (filter) {
        case 'report': return review.includes(row)
        case 'unpaid': return unpaid.includes(row)
        case 'missing': return !row.entry?.answer
        case 'yes':
        case 'no': return row.entry?.answer === filter
        default: return true
      }
    })
  const selectTerm = (id: string) => {
    setSelectedTerm(id)
    setFilter('all')
    setSearch('')
    setShowAllArchive(false)
    setPlayerId('')
  }
  const openTable = (next: Filter) => {
    setFilter(next)
    setSearch('')
    tableRef.current?.scrollIntoView({ block: 'start' })
    tableRef.current?.focus({ preventScroll: true })
  }
  const openModal = (next: Modal) => {
    setError('')
    setInvoice('')
    setModal(next)
  }
  const stage = term?.phase === 'open' ? 0 : term?.phase === 'closed' ? 1 : term?.phase === 'approved' ? 3 : 4
  const stageNames = ['Anmälan öppen', 'Anmälan stängd', 'Avgift fastställd', 'Betalningar', 'Avslutad']
  const paymentActions = (row: Row, onDone?: () => void) => {
    const status = row.entry?.payment
    if (term?.phase !== 'approved' || !status || status === 'paid') return null
    return <div className="kl-actions">
      <button className="kl-primary" disabled={busy} onClick={async () => {
        if (await action('confirm', { player: row.player.id })) onDone?.()
      }}>{row.entry?.paid_amount ? 'Bekräfta resten' : status === 'unpaid' ? 'Bekräfta Swish' : 'Bekräfta'}</button>
      {status === 'reported' && <button className="kl-warning" disabled={busy}
        onClick={async () => { if (await action('review', { player: row.player.id })) onDone?.() }}>Utred</button>}
    </div>
  }
  const progress = <div className="kl-progress">
    <div><span>Inbetalt och bekräftat</span><strong>{money(paidTotal)} <small>av {money(total)}</small></strong></div>
    <progress aria-label="Bekräftat inbetalt" value={paidTotal} max={total || 1} />
    <small>{paid.length} av {assigned.length} har betalat{term?.invoice != null && ` · Hallfaktura ${money(term.invoice)}`}</small>
  </div>
  const answerBadge = (entry?: Entry) => <Badge tone={entry?.answer === 'yes' ? 'green' : entry?.answer === 'no' ? 'neutral' : 'missing'}>
    {entry?.answer ? answerLabels[entry.answer] : 'Ej svarat'}
  </Badge>
  const errorBlock = error && <p className="error-banner" role="alert">{error}</p>
  const setPlayerVisibility = async (player: Player, visible: boolean) => {
    setRosterNotice('')
    if (await action(visible ? 'restore_player' : 'archive_player', { player: player.id })) {
      setRosterNotice(visible ? `${player.name} visas igen.` : `${player.name} är dold. Du hittar spelaren under Dolda.`)
    }
  }

  return <div className="kl">
    {view !== 'review' && <header className="kl-top">
      <nav aria-label="Kansliet">
        {([['overview', 'Översikt'], ['players', 'Spelarlista'], ['archive', 'Terminsarkiv']] as const).map(([id, label]) =>
          <button key={id} type="button" aria-current={view === id ? 'page' : undefined} onClick={() => {
            setView(id)
            if (id === 'archive' && term?.phase !== 'settled') selectTerm(data.terms.find(t => t.phase === 'settled')?.id ?? '')
          }}>{label}</button>)}
      </nav>
      <div className="kl-top-controls">
        {view === 'overview' && term && <label>Termin
          <span className="kl-term-select">
            <select value={term.id} onChange={event => selectTerm(event.target.value)}>
              {data.terms.map(item => <option key={item.id} value={item.id}>{item.name} · {item.phase === 'settled' ? 'avslutad' : 'pågår'}</option>)}
            </select>
            <span className="design-chevron" aria-hidden="true" />
          </span>
        </label>}
        {logout}
      </div>
    </header>}
    {!modal && !details && errorBlock}

    {view === 'overview' && <>
      {term ? <>
        <section className="card kl-hero">
          <div className="kl-heading"><h2>{term.name}</h2><Badge tone={readyToClose ? 'paid' : term.phase === 'approved' ? 'warn' : 'green'}>
            {readyToClose ? 'Alla har betalat' : phaseLabels[term.phase]}
          </Badge></div>
          <ol className="kl-stages" aria-label="Terminens steg">
            {stageNames.map((name, index) => <li key={name} data-complete={index < stage}
              aria-current={index === stage ? 'step' : undefined}><span aria-hidden="true">{index < stage ? '✓' : index + 1}</span>{name}</li>)}
          </ol>
        </section>
        <div className="kl-overview-grid">
          <section className="card">
            <p className="kl-eyebrow">Nästa steg</p>
            {term.phase === 'open' && <>
              <h3>{missing.length === 0 ? 'Alla spelare har svarat' : missing.length === 1 ? 'En spelare har inte svarat' : `${missing.length} spelare har inte svarat`}</h3>
              <p>{deadlineDays < 0 ? 'Sista svarsdag har passerat.' : deadlineDays === 0 ? 'Anmälan stänger i dag.' : `Anmälan stänger ${day(term.deadline).replace(/\.$/, '')}, om ${deadlineDays} ${deadlineDays === 1 ? 'dag' : 'dagar'}.`}{missing.length > 0 && ' Följ upp med dem som saknar svar.'}</p>
              <div className="kl-actions">
                {missing.length > 0 && <button className="kl-primary" onClick={() => openTable('missing')}>Visa de som inte svarat</button>}
                <button disabled={busy} onClick={() => void action('close')}>Stäng anmälan nu</button>
              </div>
              <footer className="kl-card-footer">Sista svarsdag <strong>{day(term.deadline, true)}</strong>
                <button className="kl-link" onClick={() => openModal('deadline')}>Ändra datum</button>
              </footer>
            </>}
            {term.phase === 'closed' && <>
              <h3>Fastställ avgiften</h3><p>{confirmed.length} anmälda. Ange hallfakturans belopp för att räkna ut avgiften.</p>
              <div className="kl-actions"><button className="kl-primary" disabled={!confirmed.length} onClick={() => openModal('approve')}>Fastställ avgift</button>
                <button onClick={() => openModal('reopen')}>Öppna anmälan igen</button></div>
            </>}
            {term.phase === 'approved' && <>
              <h3>{readyToClose ? `Alla ${paid.length} har betalat` : review.length > 0 ? `${review.length} ${review.length === 1 ? 'betalning' : 'betalningar'} att stämma av` : `${unpaid.length} ${unpaid.length === 1 ? 'avgift' : 'avgifter'} återstår att betala`}</h3>
              <p>{readyToClose ? 'Avsluta terminen så sparas den i arkivet och nästa anmälan kan öppnas.'
                : 'Jämför med Swish och bekräfta eller utred betalningen på spelarens rad.'}</p>
              {progress}
              <div className="kl-actions">{readyToClose ? <button className="kl-primary" onClick={() => openModal('settle')}>Avsluta {term.name}</button> : <>
                <button className="kl-primary" onClick={() => {
                  setReviewDone(0)
                  setView('review')
                }}>Visa att stämma av</button>
                <button onClick={() => openTable('unpaid')}>Visa obetalda ({unpaid.length})</button>
              </>}</div>
            </>}
            {term.phase === 'settled' && <>
              <h3>Terminen är avslutad</h3><p>Anmälningar och betalningar finns i terminsarkivet.</p>
              <div className="kl-actions">{!active && <button className="kl-primary" onClick={() => openModal('create')}>Öppna ny termin</button>}
                <button onClick={() => setView('archive')}>Öppna terminsarkiv</button></div>
            </>}
          </section>
          <section className="card kl-visibility">
            <p className="kl-eyebrow">Vad spelarna ser</p>
            <div className="kl-switch-row"><div><strong id="kl-visibility-label">Visa terminsdelen för spelare</strong>
              <p>Gäller oavsett om anmälan är öppen eller stängd.</p></div>
              <button type="button" className="kl-switch" role="switch" aria-labelledby="kl-visibility-label"
                aria-checked={data.visible} disabled={busy} onClick={() => void action('visibility', { visible: !data.visible })}><span /></button>
            </div>
            <div className="kl-preview"><p className="kl-eyebrow">I spelarvyn just nu</p>
              {!data.visible ? <strong>Terminsdelen är dold</strong> : active?.phase === 'open' ? <>
                <strong>Anmälan till {active.name}</strong><p>Sista svarsdag {day(active.deadline).replace(/\.$/, '')} · Beräknad avgift {estimate(active)}</p>
              </> : active?.phase === 'closed' ? <><strong>Anmälan är stängd</strong><p>Avgiften visas när den har fastställts.</p></>
                : <><strong>Individuell avgift och betalningsstatus</strong><p>Spelaren ser sin egen avgift och betalningsstatus.</p></>}
            </div>
            {term.phase === 'approved' && <div>
              <p>Swishnummer: <strong>{term.swish_number ?? 'Saknas'}</strong></p>
              <button type="button" className="kl-link" onClick={() => openModal('swish')}>
                {term.swish_number ? 'Ändra Swishnummer' : 'Lägg till Swishnummer'}
              </button>
            </div>}
            <button type="button" className="kl-link" onClick={openPlayerView}>Öppna spelarvyn</button>
          </section>
        </div>
        <section className="card kl-table-card" ref={tableRef} tabIndex={-1} aria-labelledby="kl-registration">
          <header className="kl-table-heading"><h3 id="kl-registration">Anmälan och betalning</h3>
            <label>Sök <input type="search" value={search} placeholder="Spelarens namn" onChange={event => setSearch(event.target.value)} /></label>
          </header>
          <div className="kl-filters" aria-label="Filtrera spelare">{filters.map(([id, label]) =>
            <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label} <span>{counts[id]}</span></button>)}</div>
          <div className="kl-table-scroll"><table>
            <thead><tr>{['Spelare', 'Svar', 'Avgift', 'Betalning', 'Nästa steg'].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
            <tbody>{displayed.map(row => {
              const { player, entry, note } = row
              const status = payment(entry)
              const reported = termEvents.find(event => event.player_id === player.id && event.kind === 'payment' && event.detail.payment === 'reported')
              return <tr key={player.id} data-attention={entry?.payment === 'reported' || entry?.payment === 'review'}>
                <td data-label="Spelare"><button className="kl-link kl-player-name" onClick={() => { setError(''); setPlayerId(player.id) }}>{player.name}</button>{note && <small>{note}</small>}</td>
                <td data-label="Svar">{answerBadge(entry)}</td>
                <td data-label="Avgift">{entry?.fee != null ? money(entry.fee) : entry?.answer === 'yes' && term.phase === 'open' ? estimate(term) : '–'}</td>
                <td data-label="Betalning">{status ? <Badge tone={status.tone}>{status.label}</Badge> : '–'}
                  {entry?.payment === 'reported' && reported && <small>Rapporterade {day(reported.happened_at)}</small>}
                  {entry?.payment === 'review' && <small>Kontakta {player.name}</small>}
                  {entry?.paid_amount && entry.payment !== 'paid' ? <small>{money(entry.paid_amount)} av {money(entry.fee ?? 0)}</small> : null}
                </td>
                <td data-label="Nästa steg">{paymentActions(row) ?? (
                  entry?.payment === 'paid' ? <strong className="kl-done">Klar</strong>
                  : !entry?.answer && term.phase === 'open' ? <button className="kl-link kl-follow" onClick={() => setPlayerId(player.id)}>Följ upp</button>
                  : entry?.answer === 'yes' && entry.fee == null ? 'Väntar på avgift'
                  : !entry?.answer && term.phase !== 'open' ? 'Räknas inte med' : '–')}</td>
              </tr>
            })}</tbody>
          </table></div>
          {!displayed.length && <p className="kl-empty">Inga spelare matchar urvalet.</p>}
        </section>
      </> : <section className="card"><h2>Terminsanmälan</h2><p>Ingen termin har öppnats ännu.</p>
        <button className="kl-primary" onClick={() => openModal('create')}>Öppna ny termin</button></section>}
    </>}

    {view === 'players' && <section className="card">
        <h2>Spelarlista</h2>
        <p>Dolda spelare försvinner från spelarvyn. Du kan visa dem igen när som helst. Historiken sparas i Kansliet.</p>
        <form className="kl-add-player" onSubmit={addPlayer}>
          <div><label htmlFor="kl-new-player">Lägg till spelare</label><input id="kl-new-player" name="name" required placeholder="Spelarens namn" /></div>
          <button className="kl-primary" disabled={busy}>Lägg till</button>
        </form>
        <div className="kl-heading">
          <div className="kl-filters" role="group" aria-label="Spelarnas synlighet">
            <button type="button" aria-pressed={!showHiddenPlayers} onClick={() => setShowHiddenPlayers(false)}>Synliga <span>{roster.length}</span></button>
            <button type="button" aria-pressed={showHiddenPlayers} onClick={() => setShowHiddenPlayers(true)}>Dolda <span>{hiddenPlayers.length}</span></button>
          </div>
          {!showHiddenPlayers && <small>{data.attendance[0]?.session_count ? `Närvaro räknas på ${data.attendance[0].session_count} träningar (${data.attendance[0].term_label})` : 'Ingen stängd träning registrerad'}</small>}
        </div>
        <div role="status">{rosterNotice && <p>{rosterNotice}</p>}</div>
        {!showHiddenPlayers && (roster.length ? <div className="kl-table-scroll"><table>
          <thead><tr>{['Spelare', 'Närvaro', 'Senast på träning', active?.name ?? 'Terminsanmälan', 'Åtgärd'].map(label => <th key={label}>{label}</th>)}</tr></thead>
          <tbody>{roster.map(player => {
            const record = data.attendance.find(item => item.player_id === player.id)
            const inactive = record?.last_date && Date.now() - Date.parse(record.last_date) > 183 * 86400000
            const lowAttendance = record && record.session_count >= 5 && record.attended / record.session_count <= 0.2
            return <tr key={player.id}><td data-label="Spelare"><strong>{player.name}</strong></td>
              <td data-label="Närvaro"><span>{record?.session_count ? `${record.attended} av ${record.session_count}` : '–'}</span>
                {lowAttendance && <small className="kl-follow">{record.attended === 0 ? 'Ingen närvaro under perioden' : 'Sällan på träning'}</small>}</td>
              <td data-label="Senast på träning"><span>{record?.last_date ? day(record.last_date) : '–'}</span>
                {inactive && <small className="kl-follow">Över 6 månader sedan</small>}</td>
              <td data-label="Terminsanmälan">{active ? answerBadge(data.entries.find(entry => entry.semester_id === active.id && entry.player_id === player.id)) : '–'}</td>
              <td data-label="Åtgärd"><button type="button" aria-label={`Dölj ${player.name}`} disabled={busy} onClick={() => void setPlayerVisibility(player, false)}>Dölj</button></td></tr>
          })}</tbody>
        </table></div> : <p className="kl-empty">Inga synliga spelare.</p>)}
        {showHiddenPlayers && (hiddenPlayers.length ? <div className="kl-table-scroll"><table>
          <thead><tr><th>Spelare</th><th>Dold sedan</th><th>Historik</th><th>Åtgärd</th></tr></thead>
          <tbody>{hiddenPlayers.map(player => <tr key={player.id}>
            <td data-label="Spelare"><strong>{player.name}</strong></td>
            <td data-label="Dold sedan">{day(player.archived_at!, true)}</td>
            <td data-label="Historik">{data.attendance.find(item => item.player_id === player.id)?.terms ?? 0} terminer</td>
            <td data-label="Åtgärd"><button type="button" aria-label={`Visa ${player.name}`} disabled={busy} onClick={() => void setPlayerVisibility(player, true)}>Visa igen</button></td>
          </tr>)}</tbody>
        </table></div> : <p className="kl-empty">Inga dolda spelare.</p>)}
      </section>}

    {view === 'archive' && <div className="kl-archive">
      <aside className="card"><h3>Terminer</h3>
        {data.terms.map(item => {
          const ended = data.events.find(event => event.semester_id === item.id && event.kind === 'term' && event.detail.phase === 'settled')
          const participants = data.entries.filter(entry => entry.semester_id === item.id && entry.answer === 'yes').length
          return <button key={item.id} aria-pressed={term?.id === item.id} onClick={() => selectTerm(item.id)}>
            <strong>{item.name}</strong><small>{item.phase === 'settled' ? `Avslutad${ended ? ' ' + day(ended.happened_at) : ''}` : 'Pågår'} · {participants} anmälda</small>
          </button>
        })}
      </aside>
      <section className="card">
        {term ? <>
          <div className="kl-heading"><h2>{term.name}</h2><Badge tone={term.phase === 'settled' ? 'neutral' : 'green'}>{phaseLabels[term.phase]}</Badge></div>
          <p>{termEvents.filter(event => event.kind === 'term' && ['closed', 'approved', 'settled'].includes(event.detail.phase ?? ''))
            .slice().reverse().map(event => `${eventText(event)} ${day(event.happened_at)}`).join(' · ') || `Sista svarsdag ${day(term.deadline, true)}`}</p>
          {term.swish_number && <p>Swishnummer: <strong>{term.swish_number}</strong></p>}
          <button type="button" onClick={() => exportTerm(term, rows)}>↓ Exportera CSV</button>
          <dl className="kl-metrics">
            <div><dt>Anmälda</dt><dd>{confirmed.length}</dd></div><div><dt>Hallfaktura</dt><dd>{term.invoice == null ? '–' : money(term.invoice)}</dd></div>
            <div><dt>Avgift per spelare</dt><dd>{assigned.length ? new Set(assigned.map(row => row.entry?.fee)).size === 1 ? money(assigned[0].entry?.fee ?? 0) : 'Varierar' : '–'}</dd></div>
            <div><dt>Bekräftat inbetalt</dt><dd>{money(paidTotal)}</dd></div>
          </dl>
          <div className="kl-heading"><h3>Anmälda och betalningar</h3><small>{counts.no} avstod · {counts.missing} svarade inte</small></div>
          <div className="kl-table-scroll"><table><thead><tr>{['Spelare', 'Avgift', 'Betalt', 'Status', 'Bekräftad'].map(label => <th key={label}>{label}</th>)}</tr></thead>
            <tbody>{(showAllArchive ? rows : confirmed).map(row => {
              const status = payment(row.entry)
              const confirmation = termEvents.find(event => event.player_id === row.player.id && event.kind === 'payment' && event.detail.payment === 'paid')
              return <tr key={row.player.id}><td data-label="Spelare"><strong>{row.player.name}</strong>{row.note && <small>{row.note}</small>}</td>
                <td data-label="Avgift">{row.entry?.fee == null ? '–' : money(row.entry.fee)}</td>
                <td data-label="Betalt">{row.entry?.fee == null ? '–' : money(row.entry.paid_amount)}</td>
                <td data-label="Status">{status ? <Badge tone={status.tone}>{status.label === 'Betald' ? 'Bekräftad' : status.label}</Badge> : answerBadge(row.entry)}</td>
                <td data-label="Bekräftad">{row.entry?.payment === 'paid' && confirmation ? `${day(confirmation.happened_at)} · Kansliet` : '–'}</td></tr>
            })}</tbody>
            <tfoot><tr><th>Totalt {confirmed.length} spelare</th><td>{money(total)}</td><td>{money(paidTotal)}</td><td colSpan={2} /></tr></tfoot>
          </table></div>
          {rows.length > confirmed.length && <button className="kl-link" aria-expanded={showAllArchive} onClick={() => setShowAllArchive(value => !value)}>
            {showAllArchive ? 'Visa bara anmälda' : 'Visa även de som avstod eller inte svarade'}</button>}
        </> : <p className="kl-empty">Det finns inga terminer ännu.</p>}
      </section>
    </div>}

    {view === 'review' && <section className="kl-review">
      <header className="kl-heading"><button className="kl-link" onClick={() => setView('overview')}>‹ Kansliet</button><span>{term?.name}</span></header>
      <h2>Att stämma av</h2><p>Öppna Swish och leta efter namn och belopp. Bekräfta när du hittat betalningen.</p>
      <div className="kl-review-count"><strong>{reviewQueue.length} kvar att stämma av</strong><span>{reviewDone} klara</span></div>
      {reviewQueue.map(row => {
        const reported = termEvents.find(event => event.player_id === row.player.id && event.kind === 'payment' && event.detail.payment === 'reported')
        return <article className="card" key={row.player.id}>
          <div className="kl-heading"><h3>{row.player.name}</h3><strong>{money((row.entry?.fee ?? 0) - (row.entry?.paid_amount ?? 0))}</strong></div>
          <p>{row.entry?.payment === 'review' ? 'Utreds' : reported ? `Rapporterade ${day(reported.happened_at)}` : 'Rapporterad betalning'}</p>
          {paymentActions(row, () => setReviewDone(value => value + 1))}
        </article>
      })}
      {!reviewQueue.length && <p className="kl-empty">Inga betalningar att stämma av just nu.</p>}
    </section>}

    {modal && <Dialog title={{ create: 'Öppna ny termin', approve: 'Fastställ avgiften', deadline: 'Ändra sista svarsdag', reopen: 'Öppna anmälan igen', settle: 'Avsluta terminen', swish: 'Ändra Swishnummer' }[modal]}
      close={() => { setModal(null); setError('') }}>
      {term && modal !== 'create' && <p className="kl-modal-subtitle">{term.name}{modal === 'approve' && ` · ${confirmed.length} anmälda`}</p>}
      <form className="kl-form" onSubmit={async event => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        const deadline = String(form.get('deadline'))
        const toCents = (key: string) => Math.round(Number(form.get(key)) * 100)
        const payload = modal === 'create'
          ? { name: String(form.get('name')).trim(), deadline, min: toCents('min'), max: toCents('max') }
          : modal === 'approve' ? { invoice: toCents('invoice'), swish: String(form.get('swish')) }
          : modal === 'swish' ? { swish: String(form.get('swish')) }
          : modal === 'settle' ? {} : { deadline }
        if (modal === 'create' && (!payload.name || toCents('min') > toCents('max'))) {
          setError('Ange ett terminsnamn och ett giltigt avgiftsintervall.')
          return
        }
        if (await action(modal, payload as Record<string, string | number>)) setModal(null)
      }}>
        {modal === 'create' && <><label>Termin<input name="name" required maxLength={100} placeholder="Höstterminen" /></label>
          <fieldset className="kl-fee-estimate" aria-describedby="kl-estimate-help">
            <legend>Uppskattad avgift per spelare</legend>
            <p id="kl-estimate-help">Spelarna ser intervallet när de anmäler sig, till exempel 1 400–1 600 kr. Den slutliga avgiften räknas ut från hallfakturan efter anmälan.</p>
            <div className="kl-fields">
              <label>Från (kr)<input type="number" step="0.01" min="0" name="min" placeholder="1 400" required /></label>
              <label>Till (kr)<input type="number" step="0.01" min="0" name="max" placeholder="1 600" required /></label>
            </div>
          </fieldset></>}
        {['create', 'deadline', 'reopen'].includes(modal) && <label>Sista svarsdag<input name="deadline" type="date" defaultValue={modal === 'create' ? undefined : term?.deadline} required /></label>}
        {modal === 'approve' && <>
          <label>Hallfakturans belopp (kr)<input name="invoice" type="number" min="0" step="0.01" value={invoice} required onChange={event => setInvoice(event.target.value)} /></label>
          {invoice && confirmed.length > 0 && <div className="kl-progress"><span>Avgift per spelare</span>
            <strong className="kl-metric-large">{money(Math.round(Number(invoice) * 100 / confirmed.length))}</strong>
            <small>{money(Math.round(Number(invoice) * 100))} delat på {confirmed.length} spelare. Vid avrundning kan avgifterna skilja ett öre.</small></div>}
          {!!missing.length && <p className="kl-callout">{missing.length} har inte svarat och räknas inte med. Lägg till sena svar i listan före fastställandet.</p>}
        </>}
        {(modal === 'approve' || modal === 'swish') && <label>Swishnummer
          <input name="swish" type="tel" autoComplete="off" maxLength={24} required defaultValue={term?.swish_number ?? ''} />
          <small>Spelarna får numret när avgiften är fastställd.</small>
        </label>}
        {modal === 'settle' && <p>Terminen sparas i arkivet med sina anmälningar och betalningar. Därefter kan nästa anmälan öppnas.</p>}
        {errorBlock}
        <footer className="kl-actions kl-dialog-actions"><button type="button" onClick={() => setModal(null)}>Avbryt</button>
          <button className="kl-primary" disabled={busy || (modal === 'approve' && !confirmed.length)}>
            {{ create: 'Öppna anmälan', approve: 'Fastställ avgiften', deadline: 'Spara datum', reopen: 'Öppna igen', settle: 'Avsluta terminen', swish: 'Spara Swishnummer' }[modal]}
          </button></footer>
      </form>
    </Dialog>}

    {details && term && <Dialog key={details.player.id} title={details.player.name} drawer close={() => { setPlayerId(''); setError('') }}>
      <p className="kl-eyebrow">{term.name}</p>
      {errorBlock}
      <section className="kl-drawer-payment">
        <div className="kl-heading"><h3>Betalning</h3>
          {payment(details.entry) && <Badge tone={payment(details.entry)?.tone}>{payment(details.entry)?.label}</Badge>}</div>
        <dl className="kl-metrics">
          <div><dt>Avgift</dt><dd>{details.entry?.fee == null ? '–' : money(details.entry.fee)}</dd></div>
          <div><dt>Bekräftat inbetalt</dt><dd>{money(details.entry?.paid_amount ?? 0)}</dd></div>
        </dl>
        {details.entry?.payment === 'reported' && <p>Spelaren har rapporterat en Swishbetalning. Leta efter beloppet i Swish innan du bekräftar.</p>}
        {paymentActions(details)}
        {term.phase === 'approved' && details.entry?.fee != null && <details>
          <summary>{details.entry.payment === 'paid' ? 'Rätta bekräftad betalning' : 'Registrera delbetalning'}</summary>
          <form className="kl-inline-form" onSubmit={event => {
            event.preventDefault()
            const amount = Math.round(Number(new FormData(event.currentTarget).get('paid')) * 100)
            void action('payment', { player: details.player.id, amount })
          }}><label>Totalt bekräftat (kr)<input name="paid" type="number" step="0.01" min="0" max={details.entry.fee / 100}
            defaultValue={details.entry.paid_amount / 100} required /></label><button disabled={busy}>Spara</button></form>
        </details>}
      </section>
      <section><h3>Anmälan</h3>
        <div className="kl-segments" aria-label="Anmälningssvar">{(['yes', 'no', null] as const).map(answer => <button key={answer ?? 'missing'}
          aria-pressed={(details.entry?.answer ?? null) === answer} disabled={busy || !canEdit || (term.phase === 'approved' && answer === 'yes' && details.entry?.fee == null)}
          onClick={() => void action('answer', { player: details.player.id, answer })}>{answer ? answerLabels[answer] : 'Ej svarat'}</button>)}</div>
        {canEdit && <p>Rättelser sparas i historiken.</p>}
      </section>
      {term.phase === 'approved' && (details.entry?.fee == null || (details.entry.payment === 'unpaid' && !details.entry.paid_amount)) && <section>
        <h3>{details.entry?.fee == null ? 'Lägg till sen anmälan' : 'Justera avgift'}</h3>
        <form className="kl-inline-form" key={details.entry?.fee ?? 'late'} onSubmit={event => {
          event.preventDefault()
          const fee = Math.round(Number(new FormData(event.currentTarget).get('fee')) * 100)
          void action(details.entry?.fee == null ? 'late' : 'adjust', { player: details.player.id, fee })
        }}>
          <label>Avgift (kr)<input name="fee" type="number" step="0.01" min="0" defaultValue={details.entry?.fee == null ? undefined : details.entry.fee / 100} required /></label>
          <button disabled={busy}>Spara</button>
        </form></section>}
      <section><h3>Anteckning</h3>
        <form className="kl-form" onSubmit={event => {
          event.preventDefault()
          void action('note', { player: details.player.id, note: String(new FormData(event.currentTarget).get('note')) })
        }}>
          <textarea name="note" aria-label="Anteckning" placeholder="T.ex. betalar resten i mars" rows={3}
            maxLength={2000} defaultValue={details.note} readOnly={!canEdit} />
          {canEdit && <button disabled={busy}>Spara anteckning</button>}
        </form>
      </section>
      <section><h3>Historik</h3>
        <ul className="kl-history">{termEvents.filter(event => event.player_id === details.player.id).map(event =>
          <li key={event.id}><time dateTime={event.happened_at}>{day(event.happened_at)}</time><span>{eventText(event)}</span></li>)}</ul>
        {!termEvents.some(event => event.player_id === details.player.id) && <p>Ingen historik registrerad ännu.</p>}
      </section>
    </Dialog>}
  </div>
}
