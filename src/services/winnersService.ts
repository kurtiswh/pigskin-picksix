import { supabase } from '@/lib/supabase'
import { SeasonWinners, POINT_PLACES, getPayoutStructure } from '@/types/winners'
import { getLastWeek } from '@/services/seasonService'

/**
 * Point places that actually pay in a given season (10 before 2026, 15 from
 * 2026 on) — drives both how deep we read the leaderboard and which
 * season_winners columns we write.
 */
function paidPointPlaces(season: number) {
  const structure = getPayoutStructure(season)
  return POINT_PLACES.filter(p => structure[p.key] != null)
}

/** Map leaderboard rows (in rank order) onto the season_winners point columns. */
function pointWinnerColumns(
  season: number,
  ranked: { user_id: string }[] | null | undefined
): Record<string, string | null> {
  const update: Record<string, string | null> = {}
  paidPointPlaces(season).forEach((place, index) => {
    update[place.column] = ranked?.[index]?.user_id || null
  })
  return update
}

interface LockStanding {
  user_id: string
  display_name: string
  lock_points: number
  lock_wins: number
  lock_pushes: number
  total_points: number
}

/**
 * Season Lock standings, best first. A Lock win is 1 unit and a push is half.
 *
 * Equal Lock records are ordered by season points, which is the tiebreak the
 * Rules page publishes. Before this the order among equal records was whatever
 * order the rows happened to come back in, so with two players level for second
 * the runner-up prize could show either of them.
 */
async function loadLockStandings(season: number): Promise<LockStanding[]> {
  const { data, error } = await supabase
    .from('season_leaderboard')
    .select('user_id, display_name, lock_wins, lock_pushes, total_points')
    .eq('season', season)
    .order('lock_wins', { ascending: false })
    .order('total_points', { ascending: false })
    // Deep enough that a player with fewer wins but several pushes is not cut off.
    .limit(100)

  if (error) throw error

  return (data || [])
    .map(user => ({
      user_id: user.user_id,
      display_name: user.display_name,
      lock_wins: user.lock_wins || 0,
      lock_pushes: user.lock_pushes || 0,
      lock_points: (user.lock_wins || 0) + (user.lock_pushes || 0) * 0.5,
      total_points: user.total_points || 0,
    }))
    .sort((a, b) => b.lock_points - a.lock_points || b.total_points - a.total_points)
}

export class WinnersService {
  /**
   * Get season winners for a given season
   */
  static async getSeasonWinners(season: number): Promise<SeasonWinners | null> {
    const { data, error } = await supabase
      .from('season_winners')
      .select('*')
      .eq('season', season)
      .maybeSingle()

    // No row yet is the normal state of a season in progress, not an error.
    if (error) throw error

    return data
  }

  /**
   * Update bracket winners (admin only)
   */
  static async updateBracketWinners(
    season: number,
    bracketWinnerId: string | null,
    bracketSecondId: string | null
  ): Promise<void> {
    console.log('🏆 [updateBracketWinners] Starting update for season', season)
    console.log('🏆 [updateBracketWinners] Winner:', bracketWinnerId)
    console.log('🏆 [updateBracketWinners] Second:', bracketSecondId)

    // Use SECURITY DEFINER function to bypass RLS
    const { data, error } = await supabase
      .rpc('update_bracket_winners', {
        p_season: season,
        p_winner_id: bracketWinnerId,
        p_second_id: bracketSecondId
      })

    if (error) {
      console.error('❌ [updateBracketWinners] RPC error:', error)
      throw error
    }

    console.log('✅ [updateBracketWinners] Update successful:', data)
  }

  /**
   * Calculate and update point/lock/best finish winners from leaderboard data
   * This should be run after the season is complete
   */
  static async calculateAndUpdateWinners(season: number): Promise<void> {
    // Get season leaderboard, as deep as this season's structure pays
    const placesPaid = paidPointPlaces(season).length
    const { data: seasonData, error: seasonError } = await supabase
      .from('season_leaderboard')
      .select('user_id, display_name, total_points')
      .eq('season', season)
      .order('season_rank', { ascending: true })
      .limit(placesPaid)

    if (seasonError) throw seasonError

    // Lock standings, ties already ordered by season points
    const lockLeaderboard = await loadLockStandings(season)

    // Find highest points and who has them
    const highestPoints = lockLeaderboard[0]?.lock_points
    const winnersWithHighest = lockLeaderboard.filter(user => user.lock_points === highestPoints)

    // Determine winner and second based on ties
    let lockWinner = lockLeaderboard[0]
    let lockSecond = lockLeaderboard[1]

    // If there's a tie at the top, both get winner/second designation
    if (winnersWithHighest.length >= 2) {
      lockWinner = winnersWithHighest[0]
      lockSecond = winnersWithHighest[1]
    }

    // Get Best Finish winner
    const { data: bestFinishData, error: bestFinishError } = await supabase
      .from('best_finish_leaderboard')
      .select('user_id')
      .eq('season', season)
      .order('rank', { ascending: true })
      .limit(1)
      .single()

    if (bestFinishError && bestFinishError.code !== 'PGRST116') {
      throw bestFinishError
    }

    // Ensure row exists
    const { error: rpcError } = await supabase
      .rpc('get_or_create_season_winners', { p_season: season })

    if (rpcError) throw rpcError

    // Update all calculated winners
    const { error } = await supabase
      .from('season_winners')
      .update({
        ...pointWinnerColumns(season, seasonData),
        lock_winner_user_id: lockWinner?.user_id || null,
        lock_second_user_id: lockSecond?.user_id || null,
        best_finish_user_id: bestFinishData?.user_id || null
      })
      .eq('season', season)

    if (error) throw error
  }

  /**
   * Update weekly winners as each week completes
   */
  static async updateWeeklyWinners(season: number): Promise<void> {
    console.log('🏆 Starting updateWeeklyWinners for season', season)

    // Get all weekly winners from weekly_leaderboard
    const { data: weeklyData, error: weeklyError } = await supabase
      .from('weekly_leaderboard')
      .select('week, user_id')
      .eq('season', season)
      .eq('weekly_rank', 1)
      .order('week', { ascending: true })

    if (weeklyError) {
      console.error('❌ Error fetching weekly winners:', weeklyError)
      throw weeklyError
    }

    console.log(`✅ Found ${weeklyData?.length || 0} weekly winners`)
    console.log('Weekly data:', weeklyData)

    // Ensure row exists
    console.log('📝 Ensuring season_winners row exists...')
    const { data: rpcData, error: rpcError } = await supabase
      .rpc('get_or_create_season_winners', { p_season: season })

    if (rpcError) {
      console.error('❌ RPC error:', rpcError)
      throw rpcError
    }

    console.log('✅ Season winners row ID:', rpcData)

    // Format weekly winners
    const weeklyWinners = weeklyData?.map(w => ({
      week: w.week,
      user_id: w.user_id
    })) || []

    console.log('📝 Updating with weekly winners:', weeklyWinners)

    // Update weekly winners
    const { data: updateData, error } = await supabase
      .from('season_winners')
      .update({ weekly_winners: weeklyWinners })
      .eq('season', season)
      .select()

    if (error) {
      console.error('❌ Update error:', error)
      throw error
    }

    console.log('✅ Weekly winners updated successfully!')
    console.log('Updated data:', updateData)
  }

  /**
   * Set total pot for season (used to calculate dollar amounts)
   */
  static async setTotalPot(season: number, totalPot: number): Promise<void> {
    // Ensure row exists
    const { error: rpcError } = await supabase
      .rpc('get_or_create_season_winners', { p_season: season })

    if (rpcError) throw rpcError

    const { error } = await supabase
      .from('season_winners')
      .update({ total_pot: totalPot })
      .eq('season', season)

    if (error) throw error
  }

  /**
   * Finalize winners (lock them in)
   */
  static async finalizeWinners(season: number): Promise<void> {
    const { error } = await supabase
      .from('season_winners')
      .update({ is_finalized: true })
      .eq('season', season)

    if (error) throw error
  }

  /**
   * Calculate payout amount for a given percentage and total pot
   */
  static calculatePayout(percentage: number, totalPot: number, weeklyTotal: number): number {
    const adjustedPot = totalPot - weeklyTotal
    return (adjustedPot * percentage) / 100
  }

  /**
   * Get live winners calculated from leaderboards (no database writes needed)
   */
  static async getLiveWinnersFromLeaderboards(season: number) {
    const structure = getPayoutStructure(season)
    // Get point winners from season_leaderboard, as deep as this season pays
    const { data: pointWinners } = await supabase
      .from('season_leaderboard')
      .select('user_id, display_name, total_points, season_rank')
      .eq('season', season)
      .order('season_rank', { ascending: true })
      .limit(paidPointPlaces(season).length)

    // Lock standings, ties already ordered by season points. This view of the
    // winners has always shown what it could when a read failed, so keep that.
    const lockLeaderboard = await loadLockStandings(season).catch(err => {
      console.warn('[getLiveWinners] Lock standings unavailable:', err)
      return [] as LockStanding[]
    })

    console.log('🔒 Lock Leaderboard Top 10:', lockLeaderboard.slice(0, 10))

    // Find highest points and all users with that score
    const highestPoints = lockLeaderboard[0]?.lock_points
    const winnersWithHighest = lockLeaderboard.filter(user => user.lock_points === highestPoints)

    console.log('🔒 Highest Lock Points:', highestPoints)
    console.log('🔒 Users with Highest:', winnersWithHighest)

    // Determine winner and second based on ties
    // If there's a tie at the top, both tied players are winner and second
    const lockWinners = winnersWithHighest.length >= 2
      ? [[winnersWithHighest[0].user_id, winnersWithHighest[0].lock_points], [winnersWithHighest[1].user_id, winnersWithHighest[1].lock_points]]
      : [[lockLeaderboard[0]?.user_id, lockLeaderboard[0]?.lock_points], [lockLeaderboard[1]?.user_id, lockLeaderboard[1]?.lock_points]]

    console.log('🔒 Final Lock Winners:', lockWinners)

    // Get best finish winner
    const { data: bestFinishWinner } = await supabase
      .from('best_finish_leaderboard')
      .select('user_id, display_name')
      .eq('season', season)
      .order('rank', { ascending: true })
      .limit(1)
      .single()

    // Get weekly winners by fetching top players for each week of the season
    // This handles ties properly by finding max points and including all players with that score
    // As many weeks as the season plays, from Admin > Season & Winners.
    const lastWeek = await getLastWeek(season)
    const weeklyWinnersPromises = []
    for (let week = 1; week <= lastWeek; week++) {
      weeklyWinnersPromises.push(
        supabase
          .from('weekly_leaderboard')
          .select('week, user_id, display_name, total_points')
          .eq('season', season)
          .eq('week', week)
          .order('total_points', { ascending: false })
          .limit(10)  // Get top 10 to catch any ties at the top
      )
    }

    const weeklyResults = await Promise.all(weeklyWinnersPromises)

    // Find max points for each week and filter to only include winners
    const weeklyWinners: Array<{week: number, user_id: string, display_name: string, total_points: number}> = []
    weeklyResults.forEach(({ data }, _index) => {
      if (data && data.length > 0) {
        const maxPoints = data[0].total_points
        // Include all players with max points (handles ties)
        const winners = data.filter(row => row.total_points === maxPoints)
        weeklyWinners.push(...winners)
      }
    })

    console.log('🏆 Weekly winners (max points per week):', {
      count: weeklyWinners?.length,
      weeksCovered: [...new Set(weeklyWinners.map(w => w.week))].length,
      data: weeklyWinners
    })

    // Get bracket winners from database (admin-set)
    console.log('🔍 [getLiveWinners] Fetching bracket winners for season', season)
    const { data: seasonWinners, error: seasonWinnersError } = await supabase
      .from('season_winners')
      .select('bracket_winner_user_id, bracket_second_user_id, total_pot, weekly_payout, is_finalized')
      .eq('season', season)
      .maybeSingle()

    if (seasonWinnersError) {
      console.log('⚠️ [getLiveWinners] Error fetching season_winners:', seasonWinnersError)
    } else {
      console.log('✅ [getLiveWinners] Season winners data:', seasonWinners)
    }

    // Get user display names for lock winners
    const lockUserIds = lockWinners.map(([userId]) => userId)
    const { data: lockUsers } = await supabase
      .from('public_user_profiles')
      .select('id, display_name')
      .in('id', lockUserIds)

    const lockUserMap = new Map(lockUsers?.map(u => [u.id, u.display_name]) || [])

    // Build bracket winner map
    const bracketUserIds = [
      seasonWinners?.bracket_winner_user_id,
      seasonWinners?.bracket_second_user_id
    ].filter(Boolean) as string[]

    const { data: bracketUsers } = await supabase
      .from('public_user_profiles')
      .select('id, display_name')
      .in('id', bracketUserIds)

    const bracketUserMap = new Map(bracketUsers?.map(u => [u.id, u.display_name]) || [])

    // Build comprehensive user map
    const allUserMap = new Map<string, string>()

    // Add point winners
    pointWinners?.forEach(p => allUserMap.set(p.user_id, p.display_name))

    // Add lock winners
    lockUserMap.forEach((name, id) => allUserMap.set(id, name))

    // Add best finish
    if (bestFinishWinner) {
      allUserMap.set(bestFinishWinner.user_id, bestFinishWinner.display_name)
    }

    // Add weekly winners
    weeklyWinners?.forEach(w => allUserMap.set(w.user_id, w.display_name))

    // Add bracket winners
    bracketUserMap.forEach((name, id) => allUserMap.set(id, name))

    // Check if lock winners are tied (same points)
    const lockWinnerPoints = lockWinners[0]?.[1]
    const lockSecondPoints = lockWinners[1]?.[1]
    const lockIsTied = lockWinnerPoints === lockSecondPoints && lockWinnerPoints !== undefined

    // Build live winners object
    const liveWinners = {
      id: (seasonWinners as any)?.id || 'live',
      season,
      ...pointWinnerColumns(season, pointWinners),
      lock_winner_user_id: lockWinners[0]?.[0] || null,
      lock_second_user_id: lockWinners[1]?.[0] || null,
      lock_is_tied: lockIsTied,
      bracket_winner_user_id: seasonWinners?.bracket_winner_user_id || null,
      bracket_second_user_id: seasonWinners?.bracket_second_user_id || null,
      best_finish_user_id: bestFinishWinner?.user_id || null,
      weekly_winners: weeklyWinners?.map(w => ({
        week: w.week,
        user_id: w.user_id,
        display_name: w.display_name,
        total_points: w.total_points
      })) || [],
      total_pot: seasonWinners?.total_pot || null,
      weekly_payout: seasonWinners?.weekly_payout || structure.weekly_winner,
      is_finalized: seasonWinners?.is_finalized || false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    }

    return {
      winners: liveWinners,
      userMap: allUserMap,
      payoutStructure: { ...structure, weeks: lastWeek }
    }
  }

  /**
   * Get display-friendly winner data with user names
   */
  static async getWinnersWithNames(season: number) {
    // Prefer the stored, finalized season_winners row (authoritative — this is
    // how historic seasons, incl. pre-2016 standings-only years, are recorded).
    // Fall back to live calculation for the in-progress season (not yet stored).
    const { data: stored } = await supabase
      .from('season_winners')
      .select('*')
      .eq('season', season)
      .maybeSingle()

    const populated = stored && (stored.point_winner_user_id || stored.is_finalized)
    if (!populated) {
      return this.getLiveWinnersFromLeaderboards(season)
    }

    const idFields = [
      ...POINT_PLACES.map(p => p.column as string),
      'lock_winner_user_id', 'lock_second_user_id',
      'bracket_winner_user_id', 'bracket_second_user_id', 'best_finish_user_id',
    ]
    const ids = new Set<string>()
    idFields.forEach(f => { if (stored[f]) ids.add(stored[f]) })
    ;(stored.weekly_winners || []).forEach((w: any) => { if (w?.user_id) ids.add(w.user_id) })

    const { data: users } = ids.size
      ? await supabase.from('public_user_profiles').select('id, display_name').in('id', [...ids])
      : { data: [] as any[] }
    const userMap = new Map((users || []).map((u: any) => [u.id, u.display_name]))

    return { winners: stored, userMap, payoutStructure: getPayoutStructure(season) }
  }
}
