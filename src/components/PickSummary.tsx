import { useState, useEffect } from 'react'
import { sheetState } from '@/lib/pickSheetState'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { Game, Pick } from '@/types'

interface PickSummaryProps {
  picks: Pick[]
  games: Game[]
  onRemovePick: (gameId: string) => void
  onSubmitPicks: () => void
  deadline: Date | null
  isSubmitting?: boolean
  disabled?: boolean
}



export default function PickSummary({ 
  picks, 
  games, 
  onRemovePick, 
  onSubmitPicks, 
  deadline,
  isSubmitting = false,
  disabled = false 
}: PickSummaryProps) {
  const [currentTime, setCurrentTime] = useState(new Date())
  
  // Everything below is worked out from every pick on the sheet, not from
  // whether any one of them is submitted. See src/lib/pickSheetState.ts.
  const sheet = sheetState(picks, games, deadline, currentTime)
  const live = sheet.live
  const hasLock = live.some(p => p.is_lock)
  const allSubmitted = sheet.status === 'submitted'
  const someSubmitted = sheet.submitted.length > 0
  const notSubmittedCount = sheet.unsubmitted.length
  const staleIds = new Set(sheet.stale.map(p => p.id))
  const canSubmit = live.length === 6 && hasLock && !disabled

  // Update time every second
  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentTime(new Date())
    }, 1000)

    return () => clearInterval(timer)
  }, [])

  const getGameInfo = (gameId: string) => {
    return games.find(g => g.id === gameId)
  }

  const getSpreadDisplay = (pick: Pick) => {
    const game = getGameInfo(pick.game_id)
    if (!game) return ''
    
    if (pick.selected_team === game.home_team) {
      return game.spread > 0 ? `+${game.spread}` : `${game.spread}`
    } else {
      return game.spread > 0 ? `${-game.spread}` : `+${-game.spread}`
    }
  }

  const getTimeUntilDeadline = () => {
    if (!deadline) return null
    
    const diff = deadline.getTime() - currentTime.getTime()
    
    if (diff <= 0) return 'Deadline passed'
    
    const days = Math.floor(diff / (1000 * 60 * 60 * 24))
    const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60))
    const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60))
    const seconds = Math.floor((diff % (1000 * 60)) / 1000)
    
    if (days > 0) return `${days}d ${hours}h ${minutes}m ${seconds}s`
    if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`
    if (minutes > 0) return `${minutes}m ${seconds}s`
    return `${seconds}s`
  }

  const isDeadlinePassed = deadline && currentTime > deadline
  const timeRemaining = deadline ? deadline.getTime() - currentTime.getTime() : 0
  const isCritical = timeRemaining <= 5 * 60 * 1000 && timeRemaining > 0 // Last 5 minutes

  // Only entered picks score. A sheet with nothing submitted still shows what
  // its picks would have earned, as it always has, under the "not submitted"
  // warning; a partly submitted one shows what actually counts.
  const scoring = someSubmitted ? sheet.submitted : live
  const totalPoints = scoring.reduce((n, p) => n + (p.points_earned || 0), 0)
  const anyScored = scoring.some(p => p.result)
  const deadlineText = getTimeUntilDeadline()

  const resultChip = (p: Pick) => {
    if (!p.result) return null
    const cls = p.result === 'win' ? 'bg-[#e6f4ea] text-[#1f7a44]'
      : p.result === 'loss' ? 'bg-[#fbe9ec] text-[#d1495b]'
      : 'bg-[#fff5e2] text-[#b06a1a]'
    const L = p.result === 'win' ? 'W' : p.result === 'loss' ? 'L' : 'P'
    return <span className={`text-xs px-1.5 py-0.5 rounded-md font-semibold tabular-nums ${cls}`}>{L} +{p.points_earned || 0}</span>
  }

  return (
    <div className="sticky top-4">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center justify-between text-base text-[#4B3621]">
            <span>Your Picks · {live.length}/6</span>
            {hasLock && <span className="text-gold-500">🔒</span>}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 pt-0">
          {deadline && (
            <div className={cn(
              'inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold',
              (isDeadlinePassed || isCritical) ? 'bg-[#fbe9ec] text-[#d1495b]' : 'bg-[#fff5e2] text-[#8a6a1f]'
            )}>
              {isDeadlinePassed ? '🔒 Picks closed' : `⏱ ${deadlineText}`}
            </div>
          )}

          {live.length === 0 ? (
            <div className="text-sm text-charcoal-400 py-2">No picks yet — tap teams to add them.</div>
          ) : (
            <div className="divide-y divide-[#f0ece5]">
              {live.map(p => {
                const locked = sheet.isLocked(p)
                const stale = staleIds.has(p.id)
                return (
                  <div key={p.game_id} className={cn('py-1.5 text-sm', stale && 'bg-[#fbe9ec] -mx-2 px-2 rounded')}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 min-w-0">
                        {p.is_lock && <span className="text-gold-500 shrink-0">🔒</span>}
                        <span className={cn('font-medium truncate', stale ? 'text-[#d1495b] line-through' : 'text-charcoal-800')}>{p.selected_team}</span>
                        <span className="text-charcoal-500 tabular-nums shrink-0">{getSpreadDisplay(p)}</span>
                      </span>
                      <span className="flex items-center gap-2 shrink-0">
                        {resultChip(p)}
                        {/* Per-pick state is only worth showing once the sheet is mixed. */}
                        {!allSubmitted && someSubmitted && p.submitted && (
                          <span
                            className="text-[10px] font-semibold text-[#1f7a44] whitespace-nowrap"
                            title={locked ? "Submitted before its game locked. It counts and can't be changed." : 'Submitted.'}
                          >{locked ? '✓ locked in' : '✓ in'}</span>
                        )}
                        {/* Gated on THIS game's lock, not just the week deadline:
                            four players once removed a pick on a finished
                            Thursday game from this list and replaced it. A
                            submitted pick still goes through the edit dialog on
                            its game card, as before. */}
                        {!isDeadlinePassed && !p.submitted && !locked && (
                          <button onClick={() => onRemovePick(p.game_id)} className="text-charcoal-300 hover:text-[#d1495b] text-base leading-none" title="Remove">×</button>
                        )}
                      </span>
                    </div>
                    {/* The one pick on a locked game that CAN be removed: it was
                        never submitted, so it was never entered and never can
                        be. Taking it off frees the slot for a game still open. */}
                    {stale && !isDeadlinePassed && (
                      <div className="flex items-center justify-between gap-2 mt-1">
                        <span className="text-[11px] text-[#d1495b] leading-tight">Locked before you submitted, so it can't be entered.</span>
                        <button
                          onClick={() => onRemovePick(p.game_id)}
                          className="shrink-0 text-[11px] font-semibold text-white bg-[#d1495b] hover:bg-[#b93a4b] rounded px-2 py-0.5"
                        >Remove</button>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}

          {!canSubmit && !isDeadlinePassed && (
            <div className="text-xs text-charcoal-500 flex items-center gap-4">
              <span className={live.length === 6 ? 'text-[#1f7a44] font-medium' : ''}>{live.length === 6 ? '✓' : '○'} 6 games ({live.length}/6)</span>
              <span className={hasLock ? 'text-[#1f7a44] font-medium' : ''}>{hasLock ? '✓' : '○'} 1 Lock</span>
            </div>
          )}

          <div className="rounded-lg bg-[#faf8f4] border border-[#f0ece5] px-3 py-2">
            {/* This is the sum of points_earned, not a forecast. Before any game
                is scored it is necessarily 0, and labelling that "Projected"
                read as a prediction that the entry would score nothing. */}
            <div className="text-xs text-charcoal-500">Points earned</div>
            {anyScored ? (
              <div className="text-xl font-bold text-[#4B3621] tabular-nums">{totalPoints} pts</div>
            ) : (
              <div className="text-xl font-bold text-charcoal-400 tabular-nums">
                &mdash;<span className="text-xs font-normal text-charcoal-500 ml-2">scored after kickoff</span>
              </div>
            )}
          </div>

          {sheet.stale.length > 0 && !isDeadlinePassed && (
            <div className="rounded-lg bg-[#fbe9ec] border border-[#f2c9d1] px-3 py-2 text-xs text-[#b93a4b]">
              <strong>{sheet.stale.length === 1 ? 'One pick' : `${sheet.stale.length} picks`} locked before you submitted.</strong>{' '}
              Remove {sheet.stale.length === 1 ? 'it' : 'them'} and choose {sheet.stale.length === 1 ? 'a game' : 'games'} that
              {sheet.stale.length === 1 ? " hasn't" : " haven't"} locked, then submit.
            </div>
          )}

          <Button
            onClick={onSubmitPicks}
            disabled={!canSubmit || isSubmitting || !!isDeadlinePassed || allSubmitted}
            className={cn(
              'w-full font-bold',
              canSubmit && !allSubmitted && !isDeadlinePassed && 'bg-[#C9A04E] hover:bg-[#b8903e] text-[#4B3621]'
            )}
            size="lg"
            variant={allSubmitted ? 'outline' : 'default'}
          >
            {isSubmitting ? 'Submitting…'
              : isDeadlinePassed
                ? (allSubmitted ? '✅ Submitted (Closed)'
                  : someSubmitted ? `⚠️ ${sheet.submitted.length} of ${live.length} entered`
                  : '❌ Not submitted')
              : !canSubmit ? `Need ${Math.max(6 - live.length, 0)} more${!hasLock ? ' + Lock' : ''}`
              : allSubmitted ? '✅ Picks Submitted'
              : someSubmitted ? 'Submit changes'
              : 'Submit picks'}
          </Button>

          {allSubmitted && !isDeadlinePassed && (
            <div className="text-xs text-center text-[#1f7a44]">Submitted — edit any pick to re-submit.</div>
          )}
          {/* The state that used to read "Picks Submitted": part of the sheet is
              in and part is not. Say so, and leave Submit live. */}
          {!allSubmitted && someSubmitted && !isDeadlinePassed && (
            <div className="text-xs text-center text-[#d1495b] font-medium">
              ⚠️ {notSubmittedCount} of your {live.length} picks {notSubmittedCount === 1 ? 'is' : 'are'} NOT submitted.
              {sheet.lockedIn.length > 0 && ` ${sheet.lockedIn.length} already locked in.`}
            </div>
          )}
          {isDeadlinePassed && !allSubmitted && (
            <div className="text-xs text-center text-[#d1495b]">
              {someSubmitted
                ? `⚠️ ${notSubmittedCount} of these picks ${notSubmittedCount === 1 ? 'was' : 'were'} not submitted and won't count.`
                : "⚠️ These picks were not submitted and won't count."}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
