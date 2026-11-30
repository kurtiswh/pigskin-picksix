import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { SeasonRecap, PlayerRecap, SeasonLeague, SeasonStatus, TeamLine, PlayerWeek } from '@/services/seasonService'
import { describeSeasonStatus, ordinal, num, tidyRecord, recordOf } from '@/services/seasonService'
import { RECAP_BAR } from '@/templates/seasonRecap'

/**
 * The season recap as a player sees it: their own season on top, then how the
 * league finished. Shared by the recap page and the admin's preview, so the
 * draft an admin approves is the page players get.
 *
 * No dollar amounts: who won is public, what they were paid is not shown here.
 */

const BROWN = '#4B3621'
const GOLD = '#C9A04E'
/** Bar color. Checked for lightness, chroma and 3:1 contrast on a white card. */
const BAR = RECAP_BAR

export function SeasonStatusBadge({ status, season, withDetail = false }: {
  status: SeasonStatus | null | undefined
  season: number
  withDetail?: boolean
}) {
  const wording = describeSeasonStatus(status, season)
  const tone = {
    open: 'bg-[#f3efe8] text-[#6b5d4d] border-[#e0d8cb]',
    pending: 'bg-[#fdf3d7] text-[#7a5a0c] border-[#ecd596]',
    official: 'bg-[#e6f4ea] text-[#1f7a44] border-[#bfe3cc]',
  }[wording.tone]
  const glyph = { open: '⏳', pending: '⚖️', official: '✅' }[wording.tone]
  return (
    <div className={withDetail ? 'space-y-1.5' : undefined}>
      <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold uppercase tracking-wide ${tone}`}>
        <span aria-hidden>{glyph}</span>{wording.label}
      </span>
      {withDetail && <p className="text-sm text-charcoal-600">{wording.detail}</p>}
    </div>
  )
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="text-xl font-extrabold tracking-wide uppercase pb-2 mb-4 border-b-2"
      style={{ color: BROWN, borderColor: GOLD }}>
      {children}
    </h2>
  )
}

function Tile({ label, value, sub }: { label: string; value: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-[#e7e2da] bg-white p-3">
      <div className="text-[11px] uppercase tracking-wide text-charcoal-500">{label}</div>
      <div className="text-lg font-bold leading-tight tabular-nums" style={{ color: BROWN }}>{value}</div>
      {sub && <div className="text-xs text-charcoal-500 mt-0.5">{sub}</div>}
    </div>
  )
}

const bigRecord = (wins: number | null, losses: number | null, pushes: number | null) =>
  `${num(wins ?? 0)}-${num(losses ?? 0)}${pushes ? `-${num(pushes)}` : ''}`

const teamSub = (t: TeamLine) => `${num(t.picks)} pick${t.picks === 1 ? '' : 's'}, ${bigRecord(t.wins, t.losses, t.pushes)}`

/**
 * Points by week. One series, so no legend: the heading names it. The best
 * week is the one emphasised bar and carries its own label, so it is never
 * told apart by color alone. Every week's numbers are in the readout on
 * hover or tap, and in the table underneath.
 */
function WeeklyChart({ me }: { me: PlayerRecap }) {
  const weeks = me.weekly
  const [active, setActive] = useState<number | null>(null)
  const [showTable, setShowTable] = useState(false)
  if (weeks.length === 0) return null

  const max = Math.max(...weeks.map(w => w.points), 1)
  const bestWeek = me.best_week?.week
  const worstWeek = me.worst_week?.week !== bestWeek ? me.worst_week?.week : undefined
  const shown: PlayerWeek | undefined = weeks.find(w => w.week === active)

  const W = 640, H = 190, padTop = 24, padBottom = 26, padX = 8
  const band = (W - padX * 2) / weeks.length
  const barW = Math.min(24, band - 2)
  const plotH = H - padTop - padBottom
  const baseline = H - padBottom

  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 flex-wrap mb-1">
        <h3 className="text-sm font-bold uppercase tracking-wide text-charcoal-600">Your points, week by week</h3>
        <button type="button" onClick={() => setShowTable(s => !s)}
          className="text-xs underline text-charcoal-500 hover:text-charcoal-800">
          {showTable ? 'Hide the table' : 'Show as a table'}
        </button>
      </div>

      {/* Readout: fixed height so the chart does not jump as the pointer moves. */}
      <div className="h-5 text-sm text-charcoal-700 tabular-nums" aria-live="polite">
        {shown
          ? shown.played
            ? <>Week {shown.week}: <b>{shown.points} points</b>, {tidyRecord(shown.record)}, {ordinal(shown.rank ?? 0)} that week. {ordinal(shown.season_rank)} overall after it.</>
            : <>Week {shown.week}: sat out. {ordinal(shown.season_rank)} overall after it.</>
          : <span className="text-charcoal-400">Hover or tap a week for its numbers.</span>}
      </div>

      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img"
        aria-label={`Points in each of ${weeks.length} weeks. Best: Week ${bestWeek}, ${me.best_week?.points} points.`}
        onMouseLeave={() => setActive(null)}>
        {/* Recessive guide at the league's per-week average would need another
            series; a single baseline is all this chart carries. */}
        <line x1={padX} x2={W - padX} y1={baseline} y2={baseline} stroke="#d9d2c5" strokeWidth={1} />
        {weeks.map((w, i) => {
          const cx = padX + band * i + band / 2
          const h = w.played ? Math.max(3, (w.points / max) * plotH) : 0
          const y = baseline - h
          const isBest = w.week === bestWeek
          const labelled = w.played && (isBest || w.week === worstWeek)
          const r = Math.min(4, barW / 2, h)
          return (
            <g key={w.week}>
              {w.played ? (
                <path
                  d={`M${cx - barW / 2},${baseline} V${y + r} Q${cx - barW / 2},${y} ${cx - barW / 2 + r},${y} H${cx + barW / 2 - r} Q${cx + barW / 2},${y} ${cx + barW / 2},${y + r} V${baseline} Z`}
                  fill={isBest ? BROWN : BAR}
                  opacity={active != null && active !== w.week ? 0.55 : 1}
                />
              ) : (
                <line x1={cx - 5} x2={cx + 5} y1={baseline - 6} y2={baseline - 6} stroke="#b8ad9c" strokeWidth={2} strokeLinecap="round" />
              )}
              {labelled && (
                <text x={cx} y={y - 6} textAnchor="middle" fontSize={12} fontWeight={700} fill="#2A2118">
                  {w.points}
                </text>
              )}
              <text x={cx} y={H - 8} textAnchor="middle" fontSize={11} fill="#7A6E60">{w.week}</text>
              {/* Hit target: the whole column, far bigger than the bar. */}
              <rect x={cx - band / 2} y={0} width={band} height={H} fill="transparent"
                tabIndex={0} role="button"
                aria-label={w.played ? `Week ${w.week}: ${w.points} points, ${w.record}` : `Week ${w.week}: sat out`}
                onMouseEnter={() => setActive(w.week)} onFocus={() => setActive(w.week)}
                onClick={() => setActive(w.week)} style={{ cursor: 'pointer', outline: 'none' }} />
            </g>
          )
        })}
      </svg>
      <div className="flex items-center gap-4 text-xs text-charcoal-500 mt-1">
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block w-3 h-3 rounded-sm" style={{ background: BROWN }} /> Your best week
        </span>
        {weeks.some(w => !w.played) && (
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-3 h-0.5 rounded" style={{ background: '#b8ad9c' }} /> Sat out
          </span>
        )}
      </div>

      {showTable && (
        <div className="overflow-x-auto mt-3">
          <table className="w-full text-sm tabular-nums">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wide text-charcoal-500 border-b border-[#e7e2da]">
                <th className="py-1.5 pr-3">Week</th>
                <th className="py-1.5 pr-3 text-right">Points</th>
                <th className="py-1.5 pr-3 text-right">Record</th>
                <th className="py-1.5 pr-3 text-right">Rank that week</th>
                <th className="py-1.5 text-right">Overall after</th>
              </tr>
            </thead>
            <tbody>
              {weeks.map(w => (
                <tr key={w.week} className="border-b border-[#f0ebe2]">
                  <td className="py-1.5 pr-3">Week {w.week}</td>
                  <td className="py-1.5 pr-3 text-right">{w.played ? w.points : 'sat out'}</td>
                  <td className="py-1.5 pr-3 text-right">{w.played ? tidyRecord(w.record) : ''}</td>
                  <td className="py-1.5 pr-3 text-right">{w.rank != null ? ordinal(w.rank) : ''}</td>
                  <td className="py-1.5 text-right">{ordinal(w.season_rank)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function PersonalSection({ me, season, signedIn }: { me: PlayerRecap | null | undefined; season: number; signedIn: boolean }) {
  if (!me) {
    return (
      <div className="rounded-xl border border-dashed border-[#c9bca6] bg-[#f7f4ee] p-6 text-center">
        <div className="text-lg font-bold" style={{ color: BROWN }}>Your {season} season</div>
        {signedIn ? (
          <p className="text-charcoal-600 mt-1">There is no {season} entry tied to this account, so there is no personal recap to show. The league results are below.</p>
        ) : (
          <p className="text-charcoal-600 mt-1">
            <Link to="/login" className="underline font-semibold" style={{ color: BROWN }}>Sign in</Link> to see how your own season went. The league results are below.
          </p>
        )}
      </div>
    )
  }

  if (!me.played || me.rank == null) {
    return (
      <div className="rounded-xl border border-dashed border-[#c9bca6] bg-[#f7f4ee] p-6 text-center">
        <div className="text-xs font-bold uppercase tracking-widest text-charcoal-500">Your {season} season</div>
        <div className="text-2xl font-extrabold mt-1 text-charcoal-500">No picks on the board</div>
        <p className="text-charcoal-600 mt-2 max-w-xl mx-auto">
          {me.display_name}, you were in for {season} but none of your picks made it onto the board this year.
          Here is how the season finished. We would love to have you back for the next one.
        </p>
      </div>
    )
  }

  const diff = me.points != null && me.league_avg_points != null ? Math.round(me.points - me.league_avg_points) : null

  return (
    <div className="rounded-xl border border-[#ead9ae] bg-white overflow-hidden">
      <div className="bg-[#fbf3dc] px-6 py-6 text-center">
        <div className="text-xs font-bold uppercase tracking-widest text-[#8a6d1f]">{me.display_name} · {season} season</div>
        <div className="mt-1 leading-none" style={{ color: BROWN }}>
          <span className="text-6xl font-extrabold tabular-nums">{ordinal(me.rank)}</span>
          <span className="text-xl font-semibold text-[#8a6d1f]"> of {num(me.entrants)}</span>
        </div>
        {me.top_pct != null && <div className="text-sm text-[#8a6d1f] mt-2">Top {me.top_pct}% of the league</div>}
        {me.prizes.length > 0 && (
          <div className="flex flex-wrap justify-center gap-2 mt-4">
            {me.prizes.map(prize => (
              <span key={prize} className="inline-flex items-center gap-1.5 rounded-full bg-white border border-[#bfe3cc] px-3 py-1 text-sm font-semibold text-[#1f7a44]">
                <span aria-hidden>🏆</span>{prize}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="p-5 space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Tile label="Points" value={num(me.points)}
            sub={diff == null ? undefined : diff === 0 ? 'Right on the league average' : `${num(Math.abs(diff))} ${diff > 0 ? 'above' : 'below'} the league average`} />
          <Tile label="Record against the spread" value={recordOf(me.wins, me.losses, me.pushes)}
            sub={me.win_pct != null ? `${me.win_pct}% of decided picks` : undefined} />
          {me.lock && (
            <Tile label="Lock of the Week" value={recordOf(me.lock.wins, me.lock.losses, me.lock.pushes)}
              sub={`${ordinal(me.lock.rank)} in the league`} />
          )}
        </div>

        <WeeklyChart me={me} />

        <div>
          <h3 className="text-sm font-bold uppercase tracking-wide text-charcoal-600 mb-2">Highlights</h3>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {me.best_week && (
              <Tile label="Best week" value={`Week ${me.best_week.week}`}
                sub={`${me.best_week.points} points, ${tidyRecord(me.best_week.record)}, ${ordinal(me.best_week.rank)} that week`} />
            )}
            {me.worst_week && me.worst_week.week !== me.best_week?.week && (
              <Tile label="Toughest week" value={`Week ${me.worst_week.week}`}
                sub={`${me.worst_week.points} points, ${tidyRecord(me.worst_week.record)}`} />
            )}
            {me.peak && (
              <Tile label="Highest you climbed" value={ordinal(me.peak.rank)} sub={`After Week ${me.peak.week}`} />
            )}
            {me.best_finish && (
              <Tile label="Best Finish" value={ordinal(me.best_finish.rank)}
                sub={`${num(me.best_finish.points)} points, ${tidyRecord(me.best_finish.record)}`} />
            )}
            {me.perfect_weeks > 0 && (
              <Tile label="Perfect weeks" value={me.perfect_weeks} sub="Every pick a winner" />
            )}
            {me.favorite_team && (
              <Tile label="Team you rode most" value={me.favorite_team.team} sub={teamSub(me.favorite_team)} />
            )}
            {me.best_team && me.best_team.team !== me.favorite_team?.team && (
              <Tile label="Team that paid you back" value={me.best_team.team} sub={teamSub(me.best_team)} />
            )}
            {me.nemesis_team && (
              <Tile label="Team that burned you" value={me.nemesis_team.team} sub={teamSub(me.nemesis_team)} />
            )}
            {me.weeks_played < me.last_week && (
              <Tile label="Weeks played" value={`${me.weeks_played} of ${me.last_week}`} />
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

function LeagueSection({ league, myUserId }: { league: SeasonLeague; myUserId?: string | null }) {
  const r = league.results
  const s = league.stats
  const champ = r.points[0]
  const weeks = r.best_finish_weeks

  return (
    <div className="space-y-8">
      {champ && (
        <div className="rounded-xl px-6 py-7 text-center" style={{ background: BROWN }}>
          <div className="text-xs font-bold uppercase tracking-widest" style={{ color: GOLD }}>{league.season} champion</div>
          <div className="text-3xl font-extrabold text-white mt-1">{champ.display_name}</div>
          <div className="text-sm text-[#e9dfc9] mt-1 tabular-nums">{num(champ.points)} points · {tidyRecord(champ.record)}</div>
        </div>
      )}

      <div>
        <SectionTitle>Final standings</SectionTitle>
        <div className="overflow-x-auto rounded-lg border border-[#e7e2da] bg-white">
          <table className="w-full text-sm tabular-nums">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wide text-charcoal-500 bg-[#faf8f4] border-b border-[#e7e2da]">
                <th className="py-2 px-3 w-16">Place</th>
                <th className="py-2 px-3">Player</th>
                <th className="py-2 px-3 text-right">Points</th>
                <th className="py-2 px-3 text-right">Record</th>
                <th className="py-2 px-3 text-right hidden sm:table-cell">Locks</th>
              </tr>
            </thead>
            <tbody>
              {r.points.map(p => {
                const mine = !!myUserId && p.user_id === myUserId
                return (
                  <tr key={p.user_id} className={`border-b border-[#f0ebe2] last:border-0 ${mine ? 'bg-[#fbf3dc]' : ''}`}>
                    <td className="py-2 px-3 text-charcoal-500">{ordinal(p.place)}</td>
                    <td className={`py-2 px-3 ${p.place <= 3 || mine ? 'font-bold' : 'font-medium'}`} style={{ color: BROWN }}>
                      {p.display_name}{mine && <span className="ml-2 text-xs font-semibold text-[#8a6d1f]">you</span>}
                    </td>
                    <td className="py-2 px-3 text-right font-semibold">{num(p.points)}</td>
                    <td className="py-2 px-3 text-right text-charcoal-600">{tidyRecord(p.record)}</td>
                    <td className="py-2 px-3 text-right text-charcoal-600 hidden sm:table-cell">{tidyRecord(p.lock_record)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-charcoal-500 mt-2">
          The top {r.points.length} of {num(r.entrants)} players. The full standings are on the{' '}
          <Link to="/leaderboard" className="underline">leaderboard</Link>.
        </p>
      </div>

      <div>
        <SectionTitle>Awards</SectionTitle>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {r.lock.map(l => (
            <Tile key={l.user_id} label={l.place === 1 ? 'Lock of the Week champion' : 'Lock of the Week runner-up'}
              value={l.display_name} sub={`${tidyRecord(l.record)} on Locks`} />
          ))}
          {r.best_finish.map(b => (
            <Tile key={b.user_id}
              label={weeks.length > 0 ? `Best Finish, Weeks ${weeks[0]}-${weeks[weeks.length - 1]}` : 'Best Finish'}
              value={b.display_name} sub={`${num(b.points)} points, ${tidyRecord(b.record)}`} />
          ))}
          <Tile label="Bracket champion" value={r.bracket.winner?.display_name ?? 'To be entered'} />
          <Tile label="Bracket runner-up" value={r.bracket.second?.display_name ?? 'To be entered'} />
        </div>
      </div>

      <div>
        <SectionTitle>Weekly winners</SectionTitle>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {r.weekly.map(w => (
            <Tile key={w.week} label={`Week ${w.week}`}
              value={w.winners.length > 0 ? w.winners.map(x => x.display_name).join(', ') : 'No winner yet'}
              sub={w.winners.length > 0
                ? `${num(w.winners[0].points)} points, ${tidyRecord(w.winners[0].record)}${w.winners.length > 1 ? ' (shared)' : ''}`
                : undefined} />
          ))}
        </div>
      </div>

      <div>
        <SectionTitle>The season in numbers</SectionTitle>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <Tile label="Players" value={num(s.entrants)} />
          <Tile label="Picks made" value={num(s.total_picks)} />
          <Tile label="League against the spread" value={s.win_pct != null ? `${s.win_pct}%` : ''}
            sub={bigRecord(s.wins, s.losses, s.pushes)} />
          <Tile label="Locks" value={s.lock_win_pct != null ? `${s.lock_win_pct}%` : ''}
            sub={bigRecord(s.lock_wins, s.lock_losses, s.lock_pushes)} />
          <Tile label="Average season" value={`${num(s.avg_points)} points`} />
          <Tile label="Perfect weeks" value={num(s.perfect_weeks)} />
          {s.high_week && (
            <Tile label="High score of the year" value={`${num(s.high_week.points)} points`}
              sub={`${s.high_week.display_name}, Week ${s.high_week.week}`} />
          )}
          {s.most_picked_team && (
            <Tile label="The league's favorite team" value={s.most_picked_team.team} sub={teamSub(s.most_picked_team)} />
          )}
        </div>
      </div>
    </div>
  )
}

export default function SeasonRecapView({ recap, myUserId, signedIn }: {
  recap: SeasonRecap
  /** Highlights this player's row in the standings. */
  myUserId?: string | null
  signedIn: boolean
}) {
  if (!recap.league) return null
  const note = (recap.note || '').trim()

  return (
    <div className="space-y-10">
      {/* What "final, pending payout" means, before the numbers: during the
          appeal period this is the one thing a player may need to act on. */}
      {recap.status.state !== 'in_progress' && (
        <p className="-mt-4 text-center text-sm text-charcoal-600 max-w-2xl mx-auto">
          {describeSeasonStatus(recap.status, recap.season).detail}
        </p>
      )}

      <PersonalSection me={recap.me} season={recap.season} signedIn={signedIn} />

      <div>
        <h2 className="text-2xl font-extrabold tracking-wide uppercase mb-4" style={{ color: BROWN }}>How the league finished</h2>
        <LeagueSection league={recap.league} myUserId={myUserId} />
      </div>

      {note && (
        <div>
          <SectionTitle>From the commissioner</SectionTitle>
          <div className="space-y-3 text-charcoal-700 leading-relaxed">
            {note.split(/\n\s*\n/).map((para, i) => <p key={i} className="whitespace-pre-line">{para.trim()}</p>)}
          </div>
        </div>
      )}
    </div>
  )
}
