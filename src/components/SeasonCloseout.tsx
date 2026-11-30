import { useCallback, useEffect, useMemo, useState } from 'react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import BracketWinnersAdmin from '@/components/BracketWinnersAdmin'
import { SeasonStatusBadge } from '@/components/SeasonRecapView'
import { useAuth } from '@/hooks/useAuth'
import {
  loadCloseout, setLastWeek, finalizeSeason, reopenSeason, setAppealsClose, markPaidOut,
  buildRecap, saveRecapNote, publishRecap, getSeasonRecap, listRecapPlayers,
  queueSeasonRecapTest, queueSeasonRecapEmails, isNotDeployed,
  statusOf, formatDay, formatStamp, ordinal, num, tidyRecord,
  type Closeout, type RecapPlayerRef,
} from '@/services/seasonService'
import { buildSeasonRecapEmail } from '@/templates/seasonRecap'
import { EmailService } from '@/services/emailService'

/**
 * Closing out the season, as the last steps of the last week.
 *
 * Shown inside Week Review when the week on screen is the season's last week,
 * so finishing Week 13 and finishing the year are one sitting. Also on the
 * Season & Winners tab, for coming back to mark the season paid out.
 *
 * The season moves through three states and each has one button:
 *   in progress  ->  final, pending payout  ->  paid out
 * "Final, pending payout" is the appeal period. Nothing is official until the
 * commissioner marks it paid out.
 */

interface SeasonCloseoutProps {
  season: number
  /** Set when this sits in Week Review: lets step 1 point at the button above. */
  inWeekReview?: boolean
  /** Changes when something outside this card may have changed its facts. */
  refreshKey?: unknown
}

type StepState = 'done' | 'todo' | 'blocked'

function Step({ n, state, title, children }: {
  n: number; state: StepState; title: string; children: React.ReactNode
}) {
  const ring = state === 'done'
    ? 'bg-[#1f7a44] text-white border-[#1f7a44]'
    : state === 'todo' ? 'bg-white text-[#4B3621] border-[#C9A04E]' : 'bg-[#f3efe8] text-charcoal-400 border-[#e0d8cb]'
  return (
    <div className="flex gap-3">
      <div className={`shrink-0 w-7 h-7 rounded-full border-2 flex items-center justify-center text-sm font-bold ${ring}`}>
        {state === 'done' ? '✓' : n}
      </div>
      <div className="min-w-0 flex-1 pb-5">
        <div className={`font-semibold ${state === 'blocked' ? 'text-charcoal-400' : 'text-[#4B3621]'}`}>{title}</div>
        <div className="mt-1.5 text-sm text-charcoal-700 space-y-2">{children}</div>
      </div>
    </div>
  )
}

/** The appeal period the league gives after results go final. An admin can change the date. */
const APPEAL_DAYS = 14

/** Today in league time plus `days`, as YYYY-MM-DD. */
function centralDay(days = 0): string {
  const now = new Date(Date.now() + days * 86_400_000)
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(now)
}

export default function SeasonCloseout({ season, inWeekReview = false, refreshKey }: SeasonCloseoutProps) {
  const { user } = useAuth()
  const [data, setData] = useState<Closeout | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const [lastWeekDraft, setLastWeekDraft] = useState<number | null>(null)
  const [appealsDay, setAppealsDay] = useState(centralDay(APPEAL_DAYS))
  const [showBracket, setShowBracket] = useState(false)
  const [showResults, setShowResults] = useState(false)
  const [note, setNote] = useState('')
  const [players, setPlayers] = useState<RecapPlayerRef[]>([])
  const [previewPlayer, setPreviewPlayer] = useState('')
  const [emailHtml, setEmailHtml] = useState('')
  const [emailSubject, setEmailSubject] = useState('')
  const [testTo, setTestTo] = useState('')

  const load = useCallback(async () => {
    try {
      setError('')
      const closeout = await loadCloseout(season)
      setData(closeout)
      setNote(closeout.recap?.note ?? '')
      setLastWeekDraft(closeout.last_week)
      if (closeout.settings?.appeals_close_on) setAppealsDay(closeout.settings.appeals_close_on)
    } catch (err: any) {
      setError(err?.message || 'Could not load the season closeout')
    } finally {
      setLoading(false)
    }
  }, [season])

  useEffect(() => { load() }, [load, refreshKey])
  useEffect(() => { if (user?.email && !testTo) setTestTo(user.email) }, [user?.email, testTo])

  const recapBuilt = !!data?.recap?.built_at
  useEffect(() => {
    if (!recapBuilt) return
    let stale = false
    listRecapPlayers(season).then(list => { if (!stale) setPlayers(list) }).catch(() => {})
    return () => { stale = true }
  }, [recapBuilt, season, data?.recap?.built_at])

  /** Run one action, then reload the facts this card shows. */
  const run = async (key: string, action: () => Promise<unknown>, done?: string) => {
    setBusy(key); setError(''); setNotice('')
    try {
      await action()
      await load()
      if (done) setNotice(done)
    } catch (err: any) {
      setError(err?.message || 'That did not work')
    } finally {
      setBusy('')
    }
  }

  const status = useMemo(() => statusOf(data?.settings ?? null), [data?.settings])

  if (loading) {
    return <Card><CardContent className="p-6 text-charcoal-500 text-sm">Loading the season closeout...</CardContent></Card>
  }
  if (!data) {
    return (
      <Card className="border-[#f2c9d1] bg-[#fbe9ec]">
        <CardContent className="p-4 text-[#d1495b] text-sm">
          ⚠️ {error || 'Could not load the season closeout'}
          <Button variant="outline" size="sm" className="ml-3" onClick={load}>Try again</Button>
        </CardContent>
      </Card>
    )
  }

  const r = data.results
  const openWeeks = data.weeks.filter(w => !w.published).map(w => w.week)
  const weeksDone = openWeeks.length === 0
  const bracketDone = !!r.bracket.winner && !!r.bracket.second
  const isFinal = data.state !== 'in_progress'
  const isPaid = data.state === 'paid_out'
  const unbroken = r.notes.filter(n => n.unbroken)
  const recap = data.recap
  const published = !!recap?.published_at
  const noteDirty = note !== (recap?.note ?? '')

  const previewEmail = async () => {
    setBusy('preview'); setError('')
    try {
      const asUser = previewPlayer || null
      const full = await getSeasonRecap(season, asUser)
      if (!full.available || !full.league) throw new Error('Build the recap draft first.')
      const email = buildSeasonRecapEmail({
        season,
        displayName: full.me?.display_name || 'there',
        me: full.me ?? null,
        league: full.league,
        status: full.status,
        note: full.note,
      }, window.location.origin, asUser || user?.id)
      setEmailHtml(email.html)
      setEmailSubject(email.subject)
    } catch (err: any) {
      setError(err?.message || 'Could not build the email preview')
    } finally {
      setBusy('')
    }
  }

  const emailNotSwitchedOn =
    'Sending is not switched on yet. It is turned on when this change is approved and deployed. The preview is exactly what will be sent.'

  const sendTest = async () => {
    setBusy('test'); setError(''); setNotice('')
    try {
      const job = await queueSeasonRecapTest(season, testTo.trim(), previewPlayer || null)
      const sent = await EmailService.sendQueuedJob(job.job_id, job.send_token)
      if (!sent) throw new Error('The test was queued but the send did not go through.')
      setNotice(`Test sent to ${testTo.trim()}.`)
    } catch (err: any) {
      setError(isNotDeployed(err) ? emailNotSwitchedOn : err?.message || 'Could not queue the test')
    } finally {
      setBusy('')
    }
  }

  const sendAll = async () => {
    if (!window.confirm(`Email the ${season} season recap to every paid player now? This cannot be unsent.`)) return
    setBusy('send'); setError(''); setNotice('')
    try {
      const res = await queueSeasonRecapEmails(season)
      await load()
      setNotice(`Queued ${res.queued} emails. They go out over the next few minutes.`)
    } catch (err: any) {
      setError(isNotDeployed(err) ? emailNotSwitchedOn : err?.message || 'Could not queue the emails')
    } finally {
      setBusy('')
    }
  }

  return (
    <Card className="border-[#C9A04E]">
      <CardHeader className="bg-[#fbf3dc]/60">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <CardTitle className="text-lg text-[#4B3621]">🏁 Close out the {season} season</CardTitle>
          <SeasonStatusBadge status={status} season={season} />
        </div>
        <p className="text-sm text-charcoal-600 mt-1">
          {inWeekReview
            ? `Week ${data.last_week} is the last week of the season, so the year-end steps are part of this week's review.`
            : 'The year-end steps. They also appear in Week Review on the last week of the season.'}
        </p>
      </CardHeader>
      <CardContent className="p-5">
        {error && <div className="mb-4 rounded-md border border-[#f2c9d1] bg-[#fbe9ec] p-3 text-sm text-[#d1495b]">⚠️ {error}</div>}
        {notice && <div className="mb-4 rounded-md border border-[#bfe3cc] bg-[#e6f4ea] p-3 text-sm text-[#1f7a44]">{notice}</div>}

        {/* The last week of the season */}
        <div className="mb-5 rounded-lg border border-[#e7e2da] bg-[#faf8f4] p-3 flex flex-wrap items-center gap-3 text-sm">
          <span className="font-semibold text-[#4B3621]">Last week of the {season} season</span>
          <select
            value={lastWeekDraft ?? data.last_week}
            onChange={e => setLastWeekDraft(Number(e.target.value))}
            disabled={isFinal || !!busy}
            className="border border-[#e7e2da] rounded-md px-2 py-1 bg-white text-charcoal-800 disabled:opacity-60"
            aria-label="Last week of the season"
          >
            {Array.from({ length: 16 }, (_, i) => i + 1).map(w => <option key={w} value={w}>Week {w}</option>)}
          </select>
          {lastWeekDraft != null && lastWeekDraft !== data.last_week && (
            <Button size="sm" disabled={!!busy}
              onClick={() => run('lastweek', () => setLastWeek(season, lastWeekDraft), `The ${season} season now ends at Week ${lastWeekDraft}.`)}
              className="bg-pigskin-600 hover:bg-pigskin-700 text-white">
              {busy === 'lastweek' ? 'Saving...' : 'Save'}
            </Button>
          )}
          <span className="text-charcoal-500">
            {isFinal
              ? 'Locked while the season is final.'
              : 'The admin pages stop here, and the year-end steps attach to this week.'}
          </span>
        </div>

        <Step n={1} state={weeksDone ? 'done' : 'todo'} title="Every week is scored and published">
          {weeksDone
            ? <div>All {data.last_week} weeks are published.</div>
            : (
              <div>
                Still open: {openWeeks.map(w => `Week ${w}`).join(', ')}.{' '}
                {inWeekReview && openWeeks.length === 1 && openWeeks[0] === data.last_week
                  ? `Approve and publish Week ${data.last_week} above, then carry on here.`
                  : 'Publish each one in Week Review first.'}
              </div>
            )}
        </Step>

        <Step n={2} state={bracketDone ? 'done' : 'todo'} title="Bracket winners are entered">
          <div>
            {bracketDone
              ? <>Champion: <b>{r.bracket.winner?.display_name}</b>. Runner-up: <b>{r.bracket.second?.display_name}</b>.</>
              : 'The bracket is run outside the site, so its champion and runner-up are entered by hand.'}{' '}
            {!isFinal && (
              <button type="button" className="underline font-semibold text-[#4B3621]" onClick={() => setShowBracket(s => !s)}>
                {showBracket ? 'Hide' : bracketDone ? 'Change' : 'Enter them'}
              </button>
            )}
          </div>
          {showBracket && !isFinal && <BracketWinnersAdmin season={season} onSaved={load} />}
        </Step>

        <Step n={3} state={isFinal ? 'done' : weeksDone && bracketDone ? 'todo' : 'blocked'} title="Check the final results">
          <div>
            Champion: <b>{r.points[0]?.display_name ?? 'none yet'}</b>
            {r.points[0] && <> with {num(r.points[0].points)} points</>}.
            {' '}Lock: <b>{r.lock[0]?.display_name ?? 'none yet'}</b>.
            {' '}Best Finish: <b>{r.best_finish[0]?.display_name ?? 'none yet'}</b>.{' '}
            <button type="button" className="underline font-semibold text-[#4B3621]" onClick={() => setShowResults(s => !s)}>
              {showResults ? 'Hide the full list' : 'See every prize'}
            </button>
          </div>

          {r.notes.length > 0 && (
            <div className={`rounded-md border p-3 ${unbroken.length > 0 ? 'border-[#f2c9d1] bg-[#fbe9ec]' : 'border-[#ecd596] bg-[#fdf3d7]'}`}>
              <div className="font-semibold text-[#4B3621] mb-1">
                {unbroken.length > 0 ? 'Ties that need your decision' : 'Ties that touched a prize, and how they came out'}
              </div>
              <ul className="space-y-1.5 list-disc ml-5">
                {r.notes.map((n, i) => <li key={i} className={n.unbroken ? 'font-semibold' : undefined}>{n.text}</li>)}
              </ul>
            </div>
          )}

          {showResults && (
            <div className="grid md:grid-cols-2 gap-4">
              <div className="rounded-md border border-[#e7e2da] bg-white overflow-hidden">
                <div className="px-3 py-2 text-[11px] font-bold uppercase tracking-wide text-charcoal-500 bg-[#faf8f4]">Season points</div>
                <table className="w-full text-sm tabular-nums">
                  <tbody>
                    {r.points.map(p => (
                      <tr key={p.user_id} className="border-t border-[#f0ebe2]">
                        <td className="px-3 py-1.5 w-12 text-charcoal-500">{ordinal(p.place)}</td>
                        <td className="px-3 py-1.5 font-medium text-[#4B3621]">{p.display_name}</td>
                        <td className="px-3 py-1.5 text-right">{num(p.points)}</td>
                        <td className="px-3 py-1.5 text-right text-charcoal-500">{tidyRecord(p.record)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="space-y-4">
                <div className="rounded-md border border-[#e7e2da] bg-white overflow-hidden">
                  <div className="px-3 py-2 text-[11px] font-bold uppercase tracking-wide text-charcoal-500 bg-[#faf8f4]">Awards</div>
                  <table className="w-full text-sm">
                    <tbody>
                      {r.lock.map(l => (
                        <tr key={l.user_id} className="border-t border-[#f0ebe2]">
                          <td className="px-3 py-1.5 text-charcoal-500">{l.place === 1 ? 'Lock champion' : 'Lock runner-up'}</td>
                          <td className="px-3 py-1.5 font-medium text-[#4B3621]">{l.display_name} ({tidyRecord(l.record)})</td>
                        </tr>
                      ))}
                      {r.best_finish.map(b => (
                        <tr key={b.user_id} className="border-t border-[#f0ebe2]">
                          <td className="px-3 py-1.5 text-charcoal-500">Best Finish</td>
                          <td className="px-3 py-1.5 font-medium text-[#4B3621]">{b.display_name} ({num(b.points)} points)</td>
                        </tr>
                      ))}
                      <tr className="border-t border-[#f0ebe2]">
                        <td className="px-3 py-1.5 text-charcoal-500">Bracket champion</td>
                        <td className="px-3 py-1.5 font-medium text-[#4B3621]">{r.bracket.winner?.display_name ?? 'not entered'}</td>
                      </tr>
                      <tr className="border-t border-[#f0ebe2]">
                        <td className="px-3 py-1.5 text-charcoal-500">Bracket runner-up</td>
                        <td className="px-3 py-1.5 font-medium text-[#4B3621]">{r.bracket.second?.display_name ?? 'not entered'}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <div className="rounded-md border border-[#e7e2da] bg-white overflow-hidden">
                  <div className="px-3 py-2 text-[11px] font-bold uppercase tracking-wide text-charcoal-500 bg-[#faf8f4]">Weekly winners</div>
                  <table className="w-full text-sm tabular-nums">
                    <tbody>
                      {r.weekly.map(w => (
                        <tr key={w.week} className="border-t border-[#f0ebe2]">
                          <td className="px-3 py-1.5 w-20 text-charcoal-500">Week {w.week}</td>
                          <td className="px-3 py-1.5 font-medium text-[#4B3621]">
                            {w.winners.length > 0 ? w.winners.map(x => x.display_name).join(', ') : 'none yet'}
                            {!w.published && <span className="ml-2 text-xs font-normal text-[#b06a1a]">not published</span>}
                          </td>
                          <td className="px-3 py-1.5 text-right text-charcoal-500">{w.winners[0] ? num(w.winners[0].points) : ''}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </Step>

        <Step n={4} state={isFinal ? 'done' : weeksDone && bracketDone ? 'todo' : 'blocked'} title="Mark the season final">
          {!isFinal ? (
            <>
              <div>
                This stores the winners, so a later correction cannot quietly change who won, and starts the
                appeal period. Players see <b>Final, pending payout</b>. You can still reopen it until it is paid out.
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="appeals-day" className="text-charcoal-600">Appeals close on</label>
                <Input id="appeals-day" type="date" value={appealsDay} min={centralDay()}
                  onChange={e => setAppealsDay(e.target.value)} className="w-44" />
                <Button
                  disabled={!weeksDone || !bracketDone || !!busy}
                  onClick={() => run('final', () => finalizeSeason(season, appealsDay || null),
                    `The ${season} season is final, pending payout. The recap draft was rebuilt from the final numbers.`)}
                  className="bg-[#1f7a44] hover:bg-[#186237] text-white">
                  {busy === 'final' ? 'Working...' : `Mark ${season} final`}
                </Button>
              </div>
              {(!weeksDone || !bracketDone) && (
                <div className="text-charcoal-500">Finish {!weeksDone && !bracketDone ? 'steps 1 and 2' : !weeksDone ? 'step 1' : 'step 2'} first.</div>
              )}
            </>
          ) : (
            <>
              <div>
                Final since {formatStamp(data.settings?.finalized_at)}.{' '}
                {data.settings?.appeals_close_on
                  ? <>Appeals close <b>{formatDay(data.settings.appeals_close_on)}</b>.</>
                  : 'No appeal deadline is set.'}
              </div>
              {!isPaid && (
                <div className="flex flex-wrap items-center gap-2">
                  <Input type="date" value={appealsDay} onChange={e => setAppealsDay(e.target.value)} className="w-44"
                    aria-label="Appeals close on" />
                  <Button variant="outline" size="sm" disabled={!!busy || appealsDay === (data.settings?.appeals_close_on ?? '')}
                    onClick={() => run('appeals', () => setAppealsClose(season, appealsDay || null), 'Appeal deadline updated.')}>
                    {busy === 'appeals' ? 'Saving...' : 'Change the deadline'}
                  </Button>
                  <Button variant="outline" size="sm" disabled={!!busy}
                    onClick={() => {
                      if (window.confirm(`Reopen the ${season} results? The stored winners are cleared, the recap is unpublished, and the season goes back to "not final".`)) {
                        run('reopen', () => reopenSeason(season), `The ${season} results are open again.`)
                      }
                    }}>
                    {busy === 'reopen' ? 'Reopening...' : 'Reopen the results'}
                  </Button>
                </div>
              )}
            </>
          )}
        </Step>

        <Step n={5} state={published ? 'done' : recapBuilt ? 'todo' : 'blocked'} title="Season recap: each player's season, then the league results">
          <div>
            {recapBuilt
              ? <>Draft built {formatStamp(recap?.built_at)} for {num(recap?.players)} players.{' '}
                  {published ? <b>Published.</b> : 'Not published: only admins can see it.'}</>
              : 'No draft yet. You can build one now to see how it reads, before anything is final.'}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" disabled={!!busy}
              onClick={() => run('build', () => buildRecap(season), 'Recap draft rebuilt from the current numbers.')}>
              {busy === 'build' ? 'Building...' : recapBuilt ? 'Rebuild the draft' : 'Build the draft'}
            </Button>
            {recapBuilt && (
              <a href={`/season-recap/${season}${previewPlayer ? `?player=${previewPlayer}` : ''}`} target="_blank" rel="noreferrer"
                className="inline-flex items-center h-8 px-3 text-sm rounded-md border border-[#e7e2da] bg-white hover:bg-[#faf8f4] text-[#4B3621] font-medium">
                Preview the page ↗
              </a>
            )}
            {recapBuilt && (
              <Button variant="outline" size="sm" disabled={!!busy} onClick={previewEmail}>
                {busy === 'preview' ? 'Building...' : 'Preview the email'}
              </Button>
            )}
          </div>

          {recapBuilt && (
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="preview-as" className="text-charcoal-600">Preview as</label>
              <select id="preview-as" value={previewPlayer} onChange={e => { setPreviewPlayer(e.target.value); setEmailHtml('') }}
                className="border border-[#e7e2da] rounded-md px-2 py-1 bg-white text-charcoal-800 max-w-xs">
                <option value="">Me</option>
                {players.map(p => (
                  <option key={p.user_id} value={p.user_id}>{p.display_name}{p.played ? '' : ' (no picks)'}</option>
                ))}
              </select>
            </div>
          )}

          {emailHtml && (
            <div className="rounded-md border border-[#e7e2da] overflow-hidden">
              <div className="px-3 py-2 bg-[#faf8f4] text-sm flex items-center justify-between gap-2">
                <span className="truncate"><span className="text-charcoal-500">Subject:</span> <b>{emailSubject}</b></span>
                <button type="button" className="underline text-charcoal-500 shrink-0" onClick={() => setEmailHtml('')}>Close</button>
              </div>
              <iframe title="Season recap email preview" srcDoc={emailHtml} sandbox="" className="w-full bg-white" style={{ height: 720 }} />
            </div>
          )}

          <div>
            <label htmlFor="recap-note" className="block text-charcoal-600 mb-1">A note from you (optional). It appears under the results on the page and in the email.</label>
            <textarea id="recap-note" value={note} onChange={e => setNote(e.target.value)} rows={4}
              placeholder="Thanks for playing, how payouts will go out, when next season opens..."
              className="w-full rounded-md border border-[#e7e2da] p-2 text-sm text-charcoal-800" />
            <Button variant="outline" size="sm" className="mt-1" disabled={!noteDirty || !!busy}
              onClick={() => run('note', () => saveRecapNote(season, note), 'Note saved.')}>
              {busy === 'note' ? 'Saving...' : 'Save the note'}
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button size="sm" disabled={!isFinal || !recapBuilt || !!busy}
              onClick={() => run('publish', () => publishRecap(season, !published),
                published ? 'Recap unpublished. Only admins can see it now.' : 'Recap published. Players can see their own at /season-recap.')}
              className={published ? '' : 'bg-pigskin-600 hover:bg-pigskin-700 text-white'}
              variant={published ? 'outline' : undefined}>
              {busy === 'publish' ? 'Working...' : published ? 'Unpublish the recap page' : 'Publish the recap page'}
            </Button>
            {!isFinal && <span className="text-charcoal-500">The page can be published once the season is final.</span>}
          </div>

          <div className="rounded-md border border-[#e7e2da] bg-[#faf8f4] p-3 space-y-2">
            <div className="font-semibold text-[#4B3621]">Email it</div>
            <div className="flex flex-wrap items-center gap-2">
              <Input type="email" value={testTo} onChange={e => setTestTo(e.target.value)} placeholder="you@example.com"
                className="w-64" aria-label="Send the test to" />
              <Button variant="outline" size="sm" disabled={!recapBuilt || !testTo.trim() || !!busy} onClick={sendTest}>
                {busy === 'test' ? 'Queuing...' : 'Send me a test'}
              </Button>
              <Button size="sm" disabled={!published || !!busy || !!recap?.email_queued_at} onClick={sendAll}
                className="bg-[#1f7a44] hover:bg-[#186237] text-white">
                {busy === 'send' ? 'Queuing...' : recap?.email_queued_at ? 'Emailed ✓' : 'Email every paid player'}
              </Button>
            </div>
            <div className="text-charcoal-500">
              {recap?.email_queued_at
                ? `Queued ${formatStamp(recap.email_queued_at)}.`
                : published
                  ? 'The test uses the player chosen in "Preview as". The full send goes to every paid player once and cannot be unsent.'
                  : 'The test uses the player chosen in "Preview as". Publish the page before the full send, since the email links to it.'}
            </div>
          </div>
        </Step>

        <Step n={6} state={isPaid ? 'done' : isFinal ? 'todo' : 'blocked'} title="Mark it paid out">
          {isPaid ? (
            <>
              <div>Paid out {formatStamp(data.settings?.paid_out_at)}. The {season} season is official.</div>
              <button type="button" className="underline text-charcoal-500" disabled={!!busy}
                onClick={() => {
                  if (window.confirm('Undo "paid out"? The season goes back to "final, pending payout".')) {
                    run('paid', () => markPaidOut(season, false), 'Back to final, pending payout.')
                  }
                }}>
                Undo
              </button>
            </>
          ) : (
            <>
              <div>
                When the winnings have gone out, mark the season paid out. That is the point it becomes official,
                and players see <b>Official, paid out</b> in place of <b>Final, pending payout</b>.
              </div>
              <Button disabled={!isFinal || !!busy}
                onClick={() => {
                  if (window.confirm(`Mark the ${season} season paid out? This makes the results official.`)) {
                    run('paid', () => markPaidOut(season, true), `The ${season} season is official.`)
                  }
                }}
                className="bg-[#1f7a44] hover:bg-[#186237] text-white">
                {busy === 'paid' ? 'Working...' : `Mark ${season} paid out`}
              </Button>
              {!isFinal && <div className="text-charcoal-500">Available once the season is final.</div>}
            </>
          )}
        </Step>
      </CardContent>
    </Card>
  )
}
