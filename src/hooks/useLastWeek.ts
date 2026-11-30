import { useEffect, useState } from 'react'
import { defaultLastWeek, getLastWeek, SEASON_SETTINGS_CHANGED } from '@/services/seasonService'

/**
 * The last week of a season, as set in Admin > Season & Winners.
 *
 * Starts on the default so a week picker has something sensible to draw on the
 * first render, then settles on the stored value.
 */
export function useLastWeek(season: number): number {
  const [lastWeek, setLastWeek] = useState(() => defaultLastWeek(season))

  useEffect(() => {
    let stale = false
    setLastWeek(defaultLastWeek(season))
    const load = () => getLastWeek(season).then(value => { if (!stale) setLastWeek(value) })
    load()
    // The closeout card announces a change so every week picker on the page follows it.
    window.addEventListener(SEASON_SETTINGS_CHANGED, load)
    return () => {
      stale = true
      window.removeEventListener(SEASON_SETTINGS_CHANGED, load)
    }
  }, [season])

  return lastWeek
}
