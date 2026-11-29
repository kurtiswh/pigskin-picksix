// GENERATED FILE — DO NOT EDIT.
// Source: src/templates/picksUnsubmitted.ts
// Regenerate: node scripts/sync-shared-templates.mjs

import type { BaseTemplateData } from './types.ts'
import { emailShell, emailButton, emailPanel, p, bullets } from './emailShell.ts'

export interface UnsubmittedPickItem {
  team: string
  spread: number
  isLock: boolean
  matchup: string
  /** Already entered. Older queued jobs do not carry this; absent means no. */
  submitted?: boolean
  /** Its game has locked. */
  locked?: boolean
  /** When its game locks, as the raw timestamp the database wrote. */
  lockAt?: string
}

export interface PicksUnsubmittedData extends BaseTemplateData {
  deadlineStr: string
  /**
   * complete = 6 picks + Lock; no_lock = 6 picks, no Lock; partial = fewer than 6;
   * replace = holds a pick that was not submitted when its game locked, which
   * can never be entered and has to be swapped; early_lock = sent ahead of a
   * game that locks before the deadline, to someone with an unsubmitted pick on it.
   */
  tier: 'complete' | 'no_lock' | 'partial' | 'replace' | 'early_lock'
  pickCount: number
  picks: UnsubmittedPickItem[]
  /** early_lock only: the lock this email is about, raw and formatted. */
  earlyLockAt?: string
  earlyLockStr?: string
  unsubscribeUrl?: string
}

const entered = (d: PicksUnsubmittedData) => d.picks.filter(i => i.submitted)
const notEntered = (d: PicksUnsubmittedData) => d.picks.filter(i => !i.submitted)
/** Not submitted when its game locked. */
const stalePicks = (d: PicksUnsubmittedData) => d.picks.filter(i => !i.submitted && i.locked)
/** The unsubmitted picks on the game(s) this early-lock email is about. */
const lockingSoon = (d: PicksUnsubmittedData) => {
  const at = d.earlyLockAt ? new Date(d.earlyLockAt).getTime() : NaN
  return d.picks.filter(i => !i.submitted && i.lockAt && new Date(i.lockAt).getTime() === at)
}

/**
 * "Your picks are saved but NOT submitted."
 *
 * Separate from pick_reminder on purpose: that template is written for an
 * empty sheet ("select 6 games, choose a Lock, submit"), so someone looking
 * at six saved picks and a Lock reads it, concludes it does not apply, and
 * deletes it. Payment is deliberately never mentioned -- picks count during
 * the grace period, and mixing the two muddies both messages.
 */
export function getPicksUnsubmittedSubject(d: PicksUnsubmittedData): string {
  if (d.tier === 'early_lock') {
    const n = lockingSoon(d).length
    return `⏰ ${n === 1 ? 'A' : n} Week ${d.week} pick${n === 1 ? '' : 's'} of yours lock${n === 1 ? 's' : ''} ${d.earlyLockStr || 'soon'} and ${n === 1 ? "isn't" : "aren't"} submitted`
  }
  if (d.tier === 'replace') {
    const n = stalePicks(d).length
    return `⚠️ Week ${d.week}: ${n === 1 ? 'a pick of yours' : `${n} of your picks`} locked before you submitted`
  }
  if (d.tier === 'complete' && entered(d).length > 0) {
    const out = notEntered(d).length
    return `⚠️ ${out} of your Week ${d.week} picks ${out === 1 ? 'is' : 'are'} NOT submitted`
  }
  if (d.tier === 'complete') return `⚠️ Your Week ${d.week} picks are saved — but NOT submitted`
  if (d.tier === 'no_lock') return `One thing missing: your Week ${d.week} Lock`
  const short = 6 - d.pickCount
  return `You're ${short} pick${short === 1 ? '' : 's'} away — Week ${d.week} closes soon`
}

const fmt = (i: UnsubmittedPickItem) => {
  const s = i.spread > 0 ? `+${i.spread}` : `${i.spread}`
  return `${i.team} ${s}${i.isLock ? ' 🔒 <strong>Lock</strong>' : ''}`
}

export function getPicksUnsubmittedHtml(d: PicksUnsubmittedData): string {
  const cta = emailButton(
    d.tier === 'complete' ? `Submit My Week ${d.week} Picks →` : 'Finish My Picks →',
    `${d.baseUrl}/picks`
  )

  const staleNote = p(
    `<span style="font-size:13px;color:#6b6252">If the pick sheet has been open in a tab for a while, ` +
    `<strong>refresh it first</strong> (⌘⇧R or Ctrl+F5) — a stale page can fail to submit. ` +
    `You'll get a confirmation email the moment your picks are in; if it doesn't arrive, they didn't go through.</span>`
  )

  // Ahead of a game that locks before the deadline. A pick has to be submitted
  // before ITS game locks (migration 264), so this is the last chance for it.
  if (d.tier === 'early_lock') {
    const soon = lockingSoon(d)
    const one = soon.length === 1
    return emailShell({
      subtitle: 'Pick About To Lock',
      heading: `Hi ${d.userDisplayName},`,
      preheader: `${one ? 'A pick of yours' : `${soon.length} of your picks`} lock${one ? 's' : ''} ${d.earlyLockStr} and your sheet isn't submitted`,
      unsubscribeUrl: d.unsubscribeUrl,
      bodyHtml:
        p(`${one ? 'One of your Week ' + d.week + ' picks is' : `${soon.length} of your Week ${d.week} picks are`} on ${one ? 'a game that locks' : 'games that lock'} <strong>${d.earlyLockStr}</strong>, before the rest of the week, and your sheet is not submitted:`) +
        bullets(soon.map(i => `${fmt(i)} <span style="color:#6b6252">(${i.matchup})</span>`)) +
        emailPanel(
          `<strong>A pick has to be submitted before its game locks.</strong><br>` +
          `If your sheet isn't submitted by ${d.earlyLockStr}, ${one ? 'this pick' : 'these picks'} can't be entered, and you'll have to replace ${one ? 'it' : 'them'} with ${one ? 'a game' : 'games'} that ${one ? "hasn't" : "haven't"} locked.`,
          'red') +
        (d.pickCount === 6
          ? p(`Open your pick sheet and hit <strong>Submit Picks</strong>. You can still change your other picks afterward.`)
          : p(`You have ${d.pickCount} of 6 picks saved. A sheet needs all six and a Lock before it can be submitted, so finish it and hit <strong>Submit Picks</strong>.`)) +
        cta + staleNote,
    })
  }

  // Holding a pick that was not submitted when its game locked.
  if (d.tier === 'replace') {
    const gone = stalePicks(d)
    const one = gone.length === 1
    const others = d.picks.filter(i => !gone.includes(i))
    return emailShell({
      subtitle: 'Pick Needs Replacing',
      heading: `Hi ${d.userDisplayName},`,
      preheader: `${one ? 'One of your picks' : `${gone.length} of your picks`} locked before you submitted and can't be entered`,
      unsubscribeUrl: d.unsubscribeUrl,
      bodyHtml:
        p(`${one ? 'One of your Week ' + d.week + ' picks' : `${gone.length} of your Week ${d.week} picks`} locked before your sheet was submitted. A pick has to be submitted before its game locks, so ${one ? 'this one' : 'these'} <strong>can't be entered</strong>:`) +
        bullets(gone.map(i => `${fmt(i)} <span style="color:#6b6252">(${i.matchup})</span>`)) +
        emailPanel(
          `On your pick sheet, <strong>remove ${one ? 'it' : 'them'}</strong> and choose ${one ? 'a game' : 'games'} that ${one ? "hasn't" : "haven't"} locked yet. Then hit <strong>Submit Picks</strong>.<br><br>Deadline: <strong>${d.deadlineStr}</strong>`,
          'gold') +
        (others.length > 0 ? p('Your other saved picks:') + bullets(others.map(fmt)) : '') +
        emailButton('Fix My Picks →', `${d.baseUrl}/picks`) + staleNote,
    })
  }

  if (d.tier === 'complete') {
    const inCount = entered(d).length
    const out = notEntered(d)
    return emailShell({
      subtitle: 'Picks Not Submitted',
      heading: `Hi ${d.userDisplayName},`,
      preheader: `Your Week ${d.week} picks are saved but not entered — one click to fix`,
      unsubscribeUrl: d.unsubscribeUrl,
      bodyHtml:
        (inCount > 0
          // Part of the sheet is in (frozen on a game that already locked) and
          // the rest is not: "never submitted" would be wrong.
          ? p(`${out.length} of your six Week ${d.week} picks ${out.length === 1 ? 'is' : 'are'} saved but <strong>not submitted</strong>, so ${out.length === 1 ? "it won't" : "they won't"} count. Your other ${inCount === 1 ? 'pick is' : `${inCount} picks are`} already locked in.`)
          : p(`You've got all six Week ${d.week} picks made and your Lock set — but they were never submitted, so <strong>they won't count.</strong>`)) +
        emailPanel(`<strong>${inCount > 0 ? `${out.length} of your picks ${out.length === 1 ? 'is' : 'are'}` : 'Your picks are'} not entered yet.</strong><br>Deadline: <strong>${d.deadlineStr}</strong>`, 'red') +
        p(inCount > 0 ? 'Not submitted:' : 'Your saved picks:') +
        bullets((inCount > 0 ? out : d.picks).map(fmt)) +
        p(`Open your pick sheet and hit <strong>Submit Picks</strong>. That's it — one click.`) +
        cta + staleNote,
    })
  }

  if (d.tier === 'no_lock') {
    return emailShell({
      subtitle: 'Lock Not Set',
      heading: `Hi ${d.userDisplayName},`,
      preheader: `All six Week ${d.week} picks are saved — you just need a Lock`,
      unsubscribeUrl: d.unsubscribeUrl,
      bodyHtml:
        p(`All six of your Week ${d.week} picks are saved — you just haven't set your <strong>Lock</strong>, so the sheet can't be submitted and nothing is entered yet.`) +
        emailPanel(`Pick the one game you're most confident in as your Lock — it doubles the margin bonus. Then hit <strong>Submit Picks</strong>.<br><br>Deadline: <strong>${d.deadlineStr}</strong>`, 'gold') +
        p('Your saved picks:') +
        bullets(d.picks.map(fmt)) +
        cta + staleNote,
    })
  }

  const short = 6 - d.pickCount
  return emailShell({
    subtitle: 'Picks Incomplete',
    heading: `Hi ${d.userDisplayName},`,
    preheader: `${d.pickCount} of 6 Week ${d.week} picks saved — not entered yet`,
    unsubscribeUrl: d.unsubscribeUrl,
    bodyHtml:
      p(`You've started your Week ${d.week} sheet — <strong>${d.pickCount} of 6 picks</strong> saved — but it isn't complete, so nothing is entered yet.`) +
      emailPanel(
        `<strong>To be entered you need:</strong>` +
        bullets([
          `${short} more pick${short === 1 ? '' : 's'} (6 total)`,
          '1 Lock selected',
          'Then hit <strong>Submit Picks</strong>',
        ]),
        'gold'
      ) +
      p(`Deadline is <strong>${d.deadlineStr}</strong>.`) +
      cta,
  })
}

export function getPicksUnsubmittedText(d: PicksUnsubmittedData): string {
  const textLine = (i: UnsubmittedPickItem) => `  - ${i.team} ${i.spread > 0 ? '+' : ''}${i.spread}${i.isLock ? ' (LOCK)' : ''}`
  const lines = d.picks.map(textLine)
  if (d.tier === 'early_lock') {
    const soon = lockingSoon(d)
    const one = soon.length === 1
    return `PIGSKIN PICK SIX - PICK ABOUT TO LOCK

Hi ${d.userDisplayName},

${one ? 'One of your Week ' + d.week + ' picks is' : `${soon.length} of your Week ${d.week} picks are`} on ${one ? 'a game that locks' : 'games that lock'} ${d.earlyLockStr},
before the rest of the week, and your sheet is not submitted:
${soon.map(i => `${textLine(i)} (${i.matchup})`).join('\n')}

A PICK HAS TO BE SUBMITTED BEFORE ITS GAME LOCKS.
If your sheet isn't submitted by then, ${one ? 'this pick' : 'these picks'} can't be entered, and you'll
have to replace ${one ? 'it' : 'them'} with ${one ? 'a game' : 'games'} that ${one ? "hasn't" : "haven't"} locked.

${d.pickCount === 6
      ? 'Open your pick sheet and hit "Submit Picks". You can still change your other picks afterward.'
      : `You have ${d.pickCount} of 6 picks saved. A sheet needs all six and a Lock before it can be submitted.`}
${d.baseUrl}/picks
`
  }
  if (d.tier === 'replace') {
    const gone = stalePicks(d)
    const one = gone.length === 1
    return `PIGSKIN PICK SIX - PICK NEEDS REPLACING

Hi ${d.userDisplayName},

${one ? 'One of your Week ' + d.week + ' picks' : `${gone.length} of your Week ${d.week} picks`} locked before your sheet was submitted.
A pick has to be submitted before its game locks, so ${one ? 'this one' : 'these'} CAN'T BE ENTERED:
${gone.map(i => `${textLine(i)} (${i.matchup})`).join('\n')}

On your pick sheet, remove ${one ? 'it' : 'them'} and choose ${one ? 'a game' : 'games'} that ${one ? "hasn't" : "haven't"} locked yet.
Then hit "Submit Picks".
Deadline: ${d.deadlineStr}

${d.baseUrl}/picks
`
  }
  if (d.tier === 'complete') {
    return `PIGSKIN PICK SIX - PICKS NOT SUBMITTED

Hi ${d.userDisplayName},

${entered(d).length > 0
      ? `${notEntered(d).length} of your six Week ${d.week} picks ${notEntered(d).length === 1 ? 'is' : 'are'} saved but NOT SUBMITTED, so ${notEntered(d).length === 1 ? "it won't" : "they won't"} count.
Your other ${entered(d).length === 1 ? 'pick is' : `${entered(d).length} picks are`} already locked in.

${notEntered(d).length} OF YOUR PICKS ${notEntered(d).length === 1 ? 'IS' : 'ARE'} NOT ENTERED YET.`
      : `You've got all six Week ${d.week} picks made and your Lock set - but they were
never submitted, so THEY WON'T COUNT.

YOUR PICKS ARE NOT ENTERED YET.`}
Deadline: ${d.deadlineStr}

${entered(d).length > 0 ? 'Not submitted' : 'Your saved picks'}:
${(entered(d).length > 0 ? notEntered(d) : d.picks).map(textLine).join('\n')}

Open your pick sheet and hit "Submit Picks" - one click:
${d.baseUrl}/picks

If the page has been open a while, refresh it first. You'll get a confirmation
email once your picks are in; if it doesn't arrive, they didn't go through.
`
  }
  if (d.tier === 'no_lock') {
    return `PIGSKIN PICK SIX - LOCK NOT SET

Hi ${d.userDisplayName},

All six Week ${d.week} picks are saved, but you haven't set your Lock - so the
sheet can't be submitted and nothing is entered yet.

Deadline: ${d.deadlineStr}

Your saved picks:
${lines.join('\n')}

Set your Lock and submit: ${d.baseUrl}/picks
`
  }
  const short = 6 - d.pickCount
  return `PIGSKIN PICK SIX - PICKS INCOMPLETE

Hi ${d.userDisplayName},

You've started your Week ${d.week} sheet (${d.pickCount} of 6 picks saved), but it
isn't complete, so nothing is entered yet.

You need: ${short} more pick(s), 1 Lock, then hit Submit Picks.
Deadline: ${d.deadlineStr}

Finish your picks: ${d.baseUrl}/picks
`
}
