// GENERATED FILE — DO NOT EDIT.
// Source: src/templates/seasonRecap.ts
// Regenerate: node scripts/sync-shared-templates.mjs

/**
 * Season recap: the shapes the database hands back, and the recap email.
 *
 * Pure: no Supabase client, no `window`. The Edge Function renders the email
 * from a queued job with this same file (scripts/sync-shared-templates.mjs
 * keeps the shared copy in step), and the admin's "Preview email" runs it in
 * the browser, so what an admin approves is what goes out.
 *
 * The data is built once by build_season_recap() (migration 266) and stored:
 * one summary per paid player, one set of league results. The page and the
 * email both read that snapshot.
 *
 * No dollar amounts appear anywhere in the recap. Who won is public; what they
 * were paid is between the commissioner and the winner.
 */

import { emailShell, emailButton, emailPanel, esc, EMAIL } from './emailShell.ts'

// ── What the database returns ───────────────────────────────────────────────

export type SeasonState = 'in_progress' | 'final_pending_payout' | 'paid_out'

export interface SeasonStatus {
  state: SeasonState
  finalized_at: string | null
  /** A calendar date, YYYY-MM-DD, with no time and no zone. */
  appeals_close_on: string | null
  paid_out_at: string | null
}

export interface ResultPlayer {
  user_id: string
  display_name: string
}

export interface PointPlace extends ResultPlayer {
  place: number
  points: number
  record: string
  lock_record: string
  leaderboard_rank: number
}

export interface LockPlace extends ResultPlayer {
  place: number
  units: number
  record: string
  points: number
}

export interface BestFinishWinner extends ResultPlayer {
  points: number
  record: string
  lock_record: string
}

export interface WeeklyResult {
  week: number
  published: boolean
  winners: (ResultPlayer & { points: number; record: string })[]
}

/** A tie that touched a prize, and how it came out. */
export interface ResultNote {
  kind: string
  /** True when the published tiebreaks do not settle it. */
  unbroken: boolean
  text: string
}

export interface SeasonResults {
  season: number
  last_week: number
  entrants: number
  point_places: number
  points: PointPlace[]
  lock: LockPlace[]
  best_finish: BestFinishWinner[]
  best_finish_weeks: number[]
  weekly: WeeklyResult[]
  bracket: { winner: ResultPlayer | null; second: ResultPlayer | null }
  notes: ResultNote[]
}

export interface TeamLine {
  team: string
  picks: number
  wins: number
  losses: number
  pushes: number
}

export interface WeekLine {
  week: number
  points: number
  rank: number
  record: string
}

export interface PlayerWeek {
  week: number
  played: boolean
  points: number
  /** Rank for that week alone; null for a week sat out. */
  rank: number | null
  record: string | null
  /** Season rank once that week was in. */
  season_rank: number
}

export interface PlayerRecap {
  display_name: string
  season: number
  last_week: number
  /** False for a paid entrant with no scored picks all season. */
  played: boolean
  entrants: number
  rank: number | null
  top_pct: number | null
  points: number | null
  wins: number | null
  losses: number | null
  pushes: number | null
  win_pct: number | null
  league_avg_points: number | null
  lock: { wins: number; losses: number; pushes: number; units: number; rank: number } | null
  weeks_played: number
  perfect_weeks: number
  weekly: PlayerWeek[]
  best_week: WeekLine | null
  worst_week: WeekLine | null
  peak: { rank: number; week: number } | null
  best_finish: { rank: number; points: number; record: string } | null
  favorite_team: TeamLine | null
  best_team: TeamLine | null
  nemesis_team: TeamLine | null
  /** Labels only, e.g. "4th place overall", "Week 7 winner". */
  prizes: string[]
}

export interface LeagueStats {
  entrants: number
  paid: number
  avg_points: number | null
  total_picks: number | null
  wins: number | null
  losses: number | null
  pushes: number | null
  win_pct: number | null
  lock_wins: number | null
  lock_losses: number | null
  lock_pushes: number | null
  lock_win_pct: number | null
  perfect_weeks: number | null
  high_week: { display_name: string; week: number; points: number; record: string } | null
  most_picked_team: TeamLine | null
}

export interface SeasonLeague {
  season: number
  last_week: number
  results: SeasonResults
  stats: LeagueStats
}

// ── Wording shared by the page, the admin screens and the email ─────────────

export const num = (n: number | null | undefined): string =>
  n == null ? '' : Number(n).toLocaleString('en-US')

/** "46-31-1" reads better as "46-31" when there are no pushes. */
export const tidyRecord = (record: string | null | undefined): string =>
  (record || '').replace(/-0$/, '')

export const recordOf = (wins: number | null, losses: number | null, pushes: number | null): string =>
  `${wins ?? 0}-${losses ?? 0}${pushes ? `-${pushes}` : ''}`

export function ordinal(n: number): string {
  const tens = n % 100
  if (tens >= 11 && tens <= 13) return `${n}th`
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`
}

/** "2026-12-06" as "Sunday, December 6". Built from the parts so no zone can move the day. */
export function formatDay(day: string | null | undefined): string {
  if (!day) return ''
  const [y, m, d] = day.slice(0, 10).split('-').map(Number)
  if (!y || !m || !d) return ''
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC',
  })
}

/** A timestamp as a league-time date, "December 9, 2026". */
export function formatStamp(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', {
    month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/Chicago',
  })
}

export interface StatusWording {
  /** Short, for a badge. */
  label: string
  /** One or two sentences, for under the badge and in the email. */
  detail: string
  tone: 'open' | 'pending' | 'official'
}

/**
 * The three states a season moves through. "Final, pending payout" is the
 * appeal period: the results are not expected to change, but a player who
 * thinks something is wrong can still say so. "Paid out" is official.
 */
export function describeSeasonStatus(status: SeasonStatus | null | undefined, season: number): StatusWording {
  const state = status?.state ?? 'in_progress'
  if (state === 'paid_out') {
    const on = formatStamp(status?.paid_out_at)
    return {
      label: 'Official, paid out',
      detail: `The ${season} results are official and winnings have been paid${on ? ` (${on})` : ''}.`,
      tone: 'official',
    }
  }
  if (state === 'final_pending_payout') {
    const by = formatDay(status?.appeals_close_on)
    return {
      label: 'Final, pending payout',
      detail: by
        ? `The ${season} results are final, pending payout. If you think something is wrong, tell the commissioner by ${by}. Winnings are paid after that.`
        : `The ${season} results are final, pending payout. If you think something is wrong, tell the commissioner before winnings are paid.`,
      tone: 'pending',
    }
  }
  return {
    label: 'Not final',
    detail: `The ${season} season is still being scored. These results can change.`,
    tone: 'open',
  }
}

// ── The email ───────────────────────────────────────────────────────────────

export interface SeasonRecapEmailData {
  season: number
  displayName: string
  me: PlayerRecap | null
  league: SeasonLeague
  status: SeasonStatus
  /** The commissioner's note, plain text. Blank lines separate paragraphs. */
  note?: string | null
  isTest?: boolean
}

export const SEASON_RECAP_SITE_URL = 'https://pigskinpicksix.com'

export function getSeasonRecapSubject(d: Pick<SeasonRecapEmailData, 'season' | 'me' | 'isTest'>): string {
  const base = d.me?.played && d.me.rank
    ? `Your ${d.season} Pigskin Pick Six season: ${ordinal(d.me.rank)} of ${num(d.me.entrants)} 🏈`
    : `The ${d.season} Pigskin Pick Six season is in the books 🏈`
  return d.isTest ? `[TEST] ${base}` : base
}

const cell = 'padding:7px 8px;border-bottom:1px solid #EDE7DC;font-size:14px;'

/** Bar color for the week-by-week chart, on the page and in the email. */
export const RECAP_BAR = '#B07A3E'

function statRows(rows: [string, string][]): string {
  if (rows.length === 0) return ''
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:14px 0 4px">` +
    rows.map(([label, value]) =>
      `<tr><td style="${cell}color:${EMAIL.muted};width:44%">${label}</td>` +
      `<td style="${cell}color:${EMAIL.ink};font-weight:600">${value}</td></tr>`).join('') +
    `</table>`
}

/** Thirteen bars, one per week. Tables and fixed heights only, so mail clients draw it. */
function weekBars(me: PlayerRecap): string {
  const weeks = me.weekly || []
  if (weeks.length === 0) return ''
  const max = Math.max(...weeks.map(w => w.points), 1)
  const bestWeek = me.best_week?.week
  const bars = weeks.map(w => {
    const h = w.played ? Math.max(4, Math.round((w.points / max) * 56)) : 2
    const color = !w.played ? '#D9D2C5' : w.week === bestWeek ? EMAIL.brown : RECAP_BAR
    return `<td align="center" valign="bottom" style="padding:0 2px;height:74px">` +
      `<div style="font-size:10px;color:${EMAIL.muted};line-height:14px">${w.played ? w.points : ''}</div>` +
      `<div style="height:${h}px;background:${color};border-radius:3px 3px 0 0;font-size:0;line-height:0">&nbsp;</div></td>`
  }).join('')
  const labels = weeks.map(w =>
    `<td align="center" style="padding:3px 2px 0;font-size:10px;color:${EMAIL.muted}">${w.week}</td>`).join('')
  return `<div style="margin:16px 0 4px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;font-weight:800;color:${EMAIL.muted}">Your points, week by week</div>` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;table-layout:fixed">` +
    `<tr>${bars}</tr><tr>${labels}</tr></table>` +
    (bestWeek ? `<div style="font-size:11px;color:${EMAIL.muted};margin-top:4px">The dark bar is your best week.</div>` : '')
}

const teamLine = (t: TeamLine): string =>
  `${esc(t.team)} (${t.picks} pick${t.picks === 1 ? '' : 's'}, ${recordOf(t.wins, t.losses, t.pushes)})`

function personalSection(me: PlayerRecap | null, season: number, name: string): string {
  if (!me || !me.played || me.rank == null) {
    return `<div style="background:#F2EFE9;border:1px dashed #C9BCA6;border-radius:10px;padding:16px 18px;text-align:center">
      <div style="color:${EMAIL.muted};font-size:12px;letter-spacing:.1em;text-transform:uppercase;font-weight:800">Your ${season} season</div>
      <div style="font-size:24px;font-weight:800;margin-top:4px;color:${EMAIL.muted}">No picks on the board</div>
    </div>
    <p style="font-size:15px;color:${EMAIL.ink};margin:16px 0 8px">Hi ${name}, you were in for ${season} but none of your picks made it onto the board this year. Here is how the season finished. We would love to have you back for the next one.</p>`
  }

  const rows: [string, string][] = []
  if (me.lock) {
    rows.push(['Lock of the Week record',
      `${recordOf(me.lock.wins, me.lock.losses, me.lock.pushes)} <span style="color:${EMAIL.muted};font-weight:400">(${ordinal(me.lock.rank)} in the league)</span>`])
  }
  if (me.best_week) {
    rows.push(['Best week',
      `Week ${me.best_week.week}: ${me.best_week.points} points, ${tidyRecord(me.best_week.record)} <span style="color:${EMAIL.muted};font-weight:400">(${ordinal(me.best_week.rank)} that week)</span>`])
  }
  if (me.worst_week && me.worst_week.week !== me.best_week?.week) {
    rows.push(['Toughest week', `Week ${me.worst_week.week}: ${me.worst_week.points} points, ${tidyRecord(me.worst_week.record)}`])
  }
  if (me.peak && me.peak.rank !== me.rank) {
    rows.push(['Highest you climbed', `${ordinal(me.peak.rank)} after Week ${me.peak.week}`])
  }
  if (me.perfect_weeks > 0) {
    rows.push(['Perfect weeks', `${me.perfect_weeks}`])
  }
  if (me.best_finish) {
    rows.push(['Best Finish', `${ordinal(me.best_finish.rank)}, ${num(me.best_finish.points)} points (${tidyRecord(me.best_finish.record)})`])
  }
  if (me.favorite_team) rows.push(['Team you rode most', teamLine(me.favorite_team)])
  if (me.best_team && me.best_team.team !== me.favorite_team?.team) rows.push(['Team that paid you back', teamLine(me.best_team)])
  if (me.nemesis_team) rows.push(['Team that burned you', teamLine(me.nemesis_team)])
  if (me.weeks_played < me.last_week) {
    rows.push(['Weeks played', `${me.weeks_played} of ${me.last_week}`])
  }

  const vsLeague = me.league_avg_points != null && me.points != null
    ? (() => {
        const diff = Math.round(me.points - me.league_avg_points)
        return diff === 0
          ? 'right on the league average'
          : `${num(Math.abs(diff))} ${diff > 0 ? 'above' : 'below'} the league average`
      })()
    : ''

  const prizes = me.prizes.length > 0
    ? emailPanel(`<strong>🏆 You finished in the money:</strong> ${me.prizes.map(esc).join(', ')}.`, 'green')
    : ''

  return `<div style="background:#FBF3DC;border:1px solid #EAD9AE;border-radius:10px;padding:18px;text-align:center">
    <div style="color:#8a6d1f;font-size:12px;letter-spacing:.1em;text-transform:uppercase;font-weight:800">Your ${season} season</div>
    <div style="font-size:34px;font-weight:800;margin-top:4px;color:${EMAIL.brown};line-height:1.1">${ordinal(me.rank)} <span style="font-size:17px;font-weight:600;color:#8a6d1f">of ${num(me.entrants)}</span></div>
    <div style="font-size:16px;font-weight:700;margin-top:6px;color:${EMAIL.brown}">${num(me.points)} points · ${recordOf(me.wins, me.losses, me.pushes)}</div>
    <div style="font-size:13px;color:#8a6d1f;margin-top:4px">${me.top_pct != null ? `Top ${me.top_pct}% of the league` : ''}${vsLeague ? `${me.top_pct != null ? ' · ' : ''}${vsLeague}` : ''}</div>
  </div>` +
    prizes +
    `<p style="font-size:15px;color:${EMAIL.ink};margin:16px 0 0">Hi ${name}, here is your ${season} season in one place.</p>` +
    statRows(rows) +
    weekBars(me)
}

const sectionTitle = (text: string) =>
  `<div style="font-weight:800;color:${EMAIL.brown};font-size:15px;margin:22px 0 6px;padding-bottom:5px;border-bottom:2px solid ${EMAIL.gold}">${text}</div>`

function leagueSection(league: SeasonLeague, myId?: string): string {
  const r = league.results
  const s = league.stats
  const champ = r.points[0]

  const champion = champ
    ? `<div style="background:${EMAIL.brown};border-radius:10px;padding:16px 18px;text-align:center;margin:8px 0 4px">
        <div style="color:${EMAIL.gold};font-size:12px;letter-spacing:.1em;text-transform:uppercase;font-weight:800">${league.season} champion</div>
        <div style="font-size:24px;font-weight:800;margin-top:4px;color:#ffffff">${esc(champ.display_name)}</div>
        <div style="font-size:13px;color:#E9DFC9;margin-top:4px">${num(champ.points)} points · ${tidyRecord(champ.record)}</div>
      </div>`
    : ''

  const standings = r.points.length > 0
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">` +
      r.points.map(p => {
        const mine = myId && p.user_id === myId
        return `<tr style="${mine ? 'background:#FBF3DC;' : ''}">` +
          `<td style="${cell}width:44px;color:${EMAIL.muted}">${ordinal(p.place)}</td>` +
          `<td style="${cell}color:${EMAIL.ink};font-weight:${p.place <= 3 || mine ? 700 : 500}">${esc(p.display_name)}</td>` +
          `<td align="right" style="${cell}color:${EMAIL.ink};white-space:nowrap">${num(p.points)}</td>` +
          `<td align="right" style="${cell}color:${EMAIL.muted};white-space:nowrap;width:64px">${tidyRecord(p.record)}</td></tr>`
      }).join('') + `</table>`
    : ''

  const awards: [string, string][] = []
  r.lock.forEach(l => awards.push([
    l.place === 1 ? 'Lock of the Week champion' : 'Lock of the Week runner-up',
    `${esc(l.display_name)} <span style="color:${EMAIL.muted};font-weight:400">(${tidyRecord(l.record)})</span>`,
  ]))
  if (r.best_finish.length > 0) {
    const weeks = r.best_finish_weeks
    const span = weeks.length > 0 ? `, Weeks ${weeks[0]}-${weeks[weeks.length - 1]}` : ''
    awards.push([`Best Finish${span}`,
      r.best_finish.map(b => `${esc(b.display_name)} <span style="color:${EMAIL.muted};font-weight:400">(${num(b.points)} points)</span>`).join(', ')])
  }
  if (r.bracket.winner) awards.push(['Bracket champion', esc(r.bracket.winner.display_name)])
  if (r.bracket.second) awards.push(['Bracket runner-up', esc(r.bracket.second.display_name)])

  const weekly = r.weekly.filter(w => w.winners.length > 0)
  const weeklyTable = weekly.length > 0
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">` +
      weekly.map(w =>
        `<tr><td style="${cell}width:64px;color:${EMAIL.muted}">Week ${w.week}</td>` +
        `<td style="${cell}color:${EMAIL.ink};font-weight:600">${w.winners.map(x => esc(x.display_name)).join(', ')}</td>` +
        `<td align="right" style="${cell}color:${EMAIL.muted};white-space:nowrap">${num(w.winners[0].points)} pts</td></tr>`).join('') +
      `</table>`
    : ''

  const facts: string[] = []
  if (s.entrants && s.total_picks) {
    facts.push(`${num(s.entrants)} players made ${num(s.total_picks)} picks and hit ${s.win_pct ?? 0}% against the spread.`)
  }
  if (s.lock_win_pct != null) facts.push(`Locks came in at ${s.lock_win_pct}%.`)
  if (s.perfect_weeks) facts.push(`There were ${num(s.perfect_weeks)} perfect weeks.`)
  if (s.high_week) {
    facts.push(`The high score of the year was ${esc(s.high_week.display_name)}'s ${num(s.high_week.points)} in Week ${s.high_week.week}.`)
  }
  if (s.most_picked_team) {
    facts.push(`The league's favorite team was ${esc(s.most_picked_team.team)}: ${num(s.most_picked_team.picks)} picks, ${num(s.most_picked_team.wins)}-${num(s.most_picked_team.losses)}${s.most_picked_team.pushes ? `-${num(s.most_picked_team.pushes)}` : ''}.`)
  }

  return sectionTitle('How the league finished') +
    champion +
    (standings ? sectionTitle(`Final standings, top ${r.points.length}`) + standings : '') +
    (awards.length > 0 ? sectionTitle('Awards') + statRows(awards) : '') +
    (weeklyTable ? sectionTitle('Weekly winners') + weeklyTable : '') +
    (facts.length > 0
      ? sectionTitle('The season in numbers') +
        `<p style="font-size:14px;color:${EMAIL.ink};line-height:1.6;margin:8px 0 0">${facts.join(' ')}</p>`
      : '')
}

/** Plain text from the commissioner, kept as text. Blank lines become paragraphs. */
function noteHtml(note: string | null | undefined): string {
  const text = (note || '').trim()
  if (!text) return ''
  const paragraphs = text.split(/\n\s*\n/).map(para =>
    `<p style="font-size:15px;color:${EMAIL.ink};line-height:1.55;margin:0 0 12px">${esc(para.trim()).replace(/\n/g, '<br>')}</p>`)
  return sectionTitle('From the commissioner') + paragraphs.join('')
}

export function buildSeasonRecapEmail(
  d: SeasonRecapEmailData,
  siteUrl: string = SEASON_RECAP_SITE_URL,
  myUserId?: string
): { subject: string; html: string; text: string } {
  const name = esc(d.displayName || d.me?.display_name || 'there')
  const status = describeSeasonStatus(d.status, d.season)
  const recapUrl = `${siteUrl}/season-recap/${d.season}`
  const me = d.me

  const statusPanel = d.status.state === 'in_progress'
    ? ''
    : emailPanel(`<strong>${status.label}.</strong> ${esc(status.detail)}${d.status.state === 'final_pending_payout' ? ' Replying to this email reaches the commissioner.' : ''}`,
        d.status.state === 'paid_out' ? 'green' : 'info')

  const bodyHtml =
    personalSection(me, d.season, name) +
    leagueSection(d.league, myUserId) +
    noteHtml(d.note) +
    statusPanel +
    emailButton(`See your full ${d.season} recap →`, recapUrl)

  const preheader = me?.played && me.rank
    ? `You finished ${ordinal(me.rank)} of ${num(me.entrants)} with ${num(me.points)} points. Here is how the league finished.`
    : `Here is how the ${d.season} season finished.`

  const html = emailShell({
    subtitle: `${d.season} Season Recap`,
    bodyHtml,
    preheader,
  })

  const champ = d.league.results.points[0]
  const text = [
    `PIGSKIN PICK SIX - ${d.season} SEASON RECAP`,
    '',
    me?.played && me.rank
      ? `You finished ${ordinal(me.rank)} of ${num(me.entrants)}: ${num(me.points)} points, ${recordOf(me.wins, me.losses, me.pushes)}.`
      : `None of your picks made it onto the board in ${d.season}.`,
    me?.prizes.length ? `You finished in the money: ${me.prizes.join(', ')}.` : '',
    '',
    champ ? `${d.season} champion: ${champ.display_name}, ${num(champ.points)} points (${tidyRecord(champ.record)}).` : '',
    ...d.league.results.lock.map(l => `${l.place === 1 ? 'Lock of the Week champion' : 'Lock of the Week runner-up'}: ${l.display_name} (${tidyRecord(l.record)}).`),
    ...d.league.results.best_finish.map(b => `Best Finish: ${b.display_name} (${num(b.points)} points).`),
    d.league.results.bracket.winner ? `Bracket champion: ${d.league.results.bracket.winner.display_name}.` : '',
    d.league.results.bracket.second ? `Bracket runner-up: ${d.league.results.bracket.second.display_name}.` : '',
    '',
    d.status.state === 'in_progress' ? '' : status.detail,
    '',
    `Your full recap, the complete standings and every weekly winner: ${recapUrl}`,
  ].filter((line, i, all) => line !== '' || (i > 0 && all[i - 1] !== '')).join('\n')

  return { subject: getSeasonRecapSubject(d), html, text }
}
