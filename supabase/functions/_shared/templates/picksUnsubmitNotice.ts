// GENERATED FILE — DO NOT EDIT.
// Source: src/templates/picksUnsubmitNotice.ts
// Regenerate: node scripts/sync-shared-templates.mjs

import type { BaseTemplateData } from './types.ts'
import { emailShell, emailButton, emailPanel, p, bullets, esc } from './emailShell.ts'

export interface UnsubmitNoticePickItem {
  team: string
  spread: number
  isLock: boolean
  matchup: string
  /** Still entered: submitted before its game locked, so the edit could not touch it. */
  submitted?: boolean
  /** Its game has locked. */
  locked?: boolean
}

export interface PicksUnsubmitNoticeData extends BaseTemplateData {
  deadlineStr: string
  /** When the sheet stopped being fully submitted, formatted in league time. */
  unsubmittedStr: string
  pickCount: number
  hasLock: boolean
  picks: UnsubmitNoticePickItem[]
}

/**
 * "Your picks were just unsubmitted."
 *
 * Sent the moment a submitted sheet stops being fully submitted, which is what
 * editing a submitted pick does. The pick sheet says so twice on screen, but a
 * dialog leaves nothing behind: a player who edits on Saturday morning and
 * walks away has a "Picks Confirmed" email from Friday as the last word in
 * their inbox. This is the record that the confirmation no longer holds.
 *
 * Two shapes. Before any of the player's games has locked, an edit unsubmits
 * the whole sheet. After one has, that pick is frozen and stays entered, and
 * only the rest are unsubmitted: the email has to say which is which, because
 * "your picks are not entered" is not true of that sheet and "you're submitted"
 * is not either.
 *
 * Separate from picks_unsubmitted on purpose. That one says the picks "were
 * never submitted", which is wrong here and reads as an accusation to someone
 * who did submit.
 */
export function getPicksUnsubmitNoticeSubject(d: PicksUnsubmitNoticeData): string {
  const out = notEntered(d).length
  return lockedIn(d).length > 0
    ? `⚠️ ${out} of your Week ${d.week} picks ${out === 1 ? 'is' : 'are'} no longer submitted`
    : `⚠️ Your Week ${d.week} picks are no longer submitted`
}

const lockedIn = (d: PicksUnsubmitNoticeData) => d.picks.filter(i => i.submitted)
const notEntered = (d: PicksUnsubmitNoticeData) => d.picks.filter(i => !i.submitted)
/** Not submitted when its game locked: it can never be entered and has to be swapped. */
const stale = (d: PicksUnsubmitNoticeData) => d.picks.filter(i => !i.submitted && i.locked)

const line = (i: UnsubmitNoticePickItem) => {
  const s = i.spread > 0 ? `+${i.spread}` : `${i.spread}`
  return `${esc(i.team)} ${s}${i.isLock ? ' 🔒 <strong>Lock</strong>' : ''}`
}
const textLine = (i: UnsubmitNoticePickItem) =>
  `  - ${i.team} ${i.spread > 0 ? '+' : ''}${i.spread}${i.isLock ? ' (LOCK)' : ''}`

/** What still has to happen before the sheet can be submitted again. */
function missing(d: PicksUnsubmitNoticeData): string[] {
  const out: string[] = []
  const gone = stale(d).length
  if (gone > 0) out.push(`Replace the ${gone === 1 ? 'pick' : `${gone} picks`} that locked before you submitted`)
  const short = 6 - d.pickCount
  if (short > 0) out.push(`${short} more pick${short === 1 ? '' : 's'} (6 total)`)
  if (!d.hasLock) out.push('1 Lock selected')
  return out
}

export function getPicksUnsubmitNoticeHtml(d: PicksUnsubmitNoticeData): string {
  const need = missing(d)
  const ready = need.length === 0
  const inPicks = lockedIn(d)
  const outPicks = notEntered(d)
  const mixed = inPicks.length > 0

  const intro = mixed
    ? p(`Your Week ${d.week} pick sheet was changed on <strong>${d.unsubmittedStr}</strong>. ` +
        `${inPicks.length === 1 ? 'One of your picks is' : `${inPicks.length} of your picks are`} on ` +
        `${inPicks.length === 1 ? 'a game that has' : 'games that have'} already locked, so ` +
        `${inPicks.length === 1 ? 'it stays' : 'they stay'} entered. The rest were unsubmitted by the change.`)
    : p(`Your Week ${d.week} picks were unsubmitted on <strong>${d.unsubmittedStr}</strong>. That happens whenever a submitted pick sheet is changed.`)

  const panel = mixed
    ? emailPanel(
        `<strong>${outPicks.length} of your ${d.pickCount} picks ${outPicks.length === 1 ? 'is' : 'are'} not entered right now.</strong><br>` +
        `${outPicks.length === 1 ? 'It' : 'They'} will not count unless you submit again before <strong>${d.deadlineStr}</strong>.`,
        'red')
    : emailPanel(
        `<strong>Your picks are not entered right now.</strong><br>` +
        `They will not count unless you submit again before <strong>${d.deadlineStr}</strong>.`,
        'red')

  const list = d.picks.length === 0
    ? p('You have no picks saved for this week.')
    : mixed
      ? p('Not entered:') + bullets(outPicks.map(line)) +
        p('Still entered (locked, can\'t be changed):') + bullets(inPicks.map(line))
      : p(`Your saved picks (${d.pickCount} of 6):`) + bullets(d.picks.map(line))

  return emailShell({
    subtitle: 'Picks Unsubmitted',
    heading: `Hi ${esc(d.userDisplayName)},`,
    preheader: mixed
      ? `${outPicks.length} of your Week ${d.week} picks are not entered right now. Submit again before the deadline.`
      : `Your Week ${d.week} picks are not entered right now. Submit again before the deadline.`,
    bodyHtml:
      intro + panel + list +
      (ready
        ? p(`Open your pick sheet and hit <strong>Submit Picks</strong>. You'll get a confirmation email once they are in.`)
        : p('Before you can submit you still need:') + bullets([...need, 'Then hit <strong>Submit Picks</strong>'])) +
      emailButton(ready ? `Submit My Week ${d.week} Picks →` : 'Finish My Picks →', `${d.baseUrl}/picks`) +
      p(
        `<span style="font-size:13px;color:#6b6252">Already submitted again? Then you have a newer ` +
        `"Picks Confirmed" email and you're set. Whichever of the two emails is most recent is where things stand. ` +
        `If you did not change your picks, reply to this email.</span>`
      ),
  })
}

export function getPicksUnsubmitNoticeText(d: PicksUnsubmitNoticeData): string {
  const need = missing(d)
  const inPicks = lockedIn(d)
  const outPicks = notEntered(d)
  const mixed = inPicks.length > 0

  const intro = mixed
    ? `Your Week ${d.week} pick sheet was changed on ${d.unsubmittedStr}.
${inPicks.length === 1 ? 'One of your picks is' : `${inPicks.length} of your picks are`} on ${inPicks.length === 1 ? 'a game that has' : 'games that have'} already locked, so
${inPicks.length === 1 ? 'it stays' : 'they stay'} entered. The rest were unsubmitted by the change.

${outPicks.length} OF YOUR ${d.pickCount} PICKS ${outPicks.length === 1 ? 'IS' : 'ARE'} NOT ENTERED RIGHT NOW.
${outPicks.length === 1 ? 'It' : 'They'} will not count unless you submit again before ${d.deadlineStr}.`
    : `Your Week ${d.week} picks were unsubmitted on ${d.unsubmittedStr}. That happens
whenever a submitted pick sheet is changed.

YOUR PICKS ARE NOT ENTERED RIGHT NOW.
They will not count unless you submit again before ${d.deadlineStr}.`

  const list = d.picks.length === 0
    ? 'You have no picks saved for this week.'
    : mixed
      ? `Not entered:\n${outPicks.map(textLine).join('\n')}\n\nStill entered (locked, can't be changed):\n${inPicks.map(textLine).join('\n')}`
      : `Your saved picks (${d.pickCount} of 6):\n${d.picks.map(textLine).join('\n')}`

  return `PIGSKIN PICK SIX - PICKS UNSUBMITTED

Hi ${d.userDisplayName},

${intro}

${list}

${need.length === 0
    ? 'Open your pick sheet and hit "Submit Picks".'
    : `Before you can submit you still need: ${need.join(', ')}. Then hit "Submit Picks".`}
${d.baseUrl}/picks

Already submitted again? Then you have a newer "Picks Confirmed" email and
you're set. Whichever of the two emails is most recent is where things stand.
If you did not change your picks, reply to this email.
`
}
