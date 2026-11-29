import { gamePickLockTime } from '@/lib/centralTime'
import type { Game, Pick } from '@/types'

/**
 * Where a pick sheet stands, worked out from EVERY pick.
 *
 * The sheet used to ask `picks.some(p => p.submitted)`. That was the same
 * question as "is the sheet submitted" only while a sheet moved as one piece.
 * It stops being true the first week a game locks early: a submitted pick on a
 * locked game is frozen, an edit unsubmits only the picks still open, and a
 * sheet with one frozen pick and five unsubmitted ones answered "submitted".
 * In week 13 of 2026 that showed eleven players "Picks Submitted" with the
 * Submit button disabled while most of their sheet was not entered.
 *
 * The rule (migration 264): a pick is entered only if it was submitted when its
 * game locked. After that a submitted pick cannot change, and an unsubmitted
 * one can never be submitted. It has to be swapped for a game still open.
 */
export type SheetStatus = 'empty' | 'not_submitted' | 'partly_submitted' | 'submitted'

export interface SheetState {
  /** Picks that are on the sheet: everything except picks the commissioner dropped. */
  live: Pick[]
  submitted: Pick[]
  unsubmitted: Pick[]
  /** Submitted, and their game has locked: frozen, and counting. */
  lockedIn: Pick[]
  /** NOT submitted, and their game has locked: can never be entered. Swap them. */
  stale: Pick[]
  /** Submitted on a game still open: an edit will unsubmit these. */
  openSubmitted: Pick[]
  status: SheetStatus
  isLocked: (pick: Pick) => boolean
}

export function sheetState(
  picks: Pick[],
  games: Game[],
  deadline: Date | null,
  now: Date = new Date()
): SheetState {
  const byId = new Map(games.map(g => [g.id, g]))
  const isLocked = (pick: Pick) => {
    const game = byId.get(pick.game_id)
    // No game row means nothing to compare against; the week deadline decides.
    if (!game) return deadline ? now >= deadline : false
    return now >= gamePickLockTime(game, deadline)
  }

  const live = picks.filter(p => !p.disqualified)
  const submitted = live.filter(p => p.submitted)
  const unsubmitted = live.filter(p => !p.submitted)

  const status: SheetStatus =
    live.length === 0 ? 'empty'
      : unsubmitted.length === 0 ? 'submitted'
        : submitted.length === 0 ? 'not_submitted'
          : 'partly_submitted'

  return {
    live,
    submitted,
    unsubmitted,
    lockedIn: submitted.filter(isLocked),
    stale: unsubmitted.filter(isLocked),
    openSubmitted: submitted.filter(p => !isLocked(p)),
    status,
    isLocked,
  }
}
