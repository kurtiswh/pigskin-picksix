import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '@/hooks/useAuth'
import { useCurrentSeason } from '@/hooks/useCurrentSeason'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { supabase } from '@/lib/supabase'
import { getActiveWeekSettings } from '@/services/weekService'
import { LeaderboardEntry, Pick } from '@/types'
import { LeaderboardService } from '@/services/leaderboardService'
import Layout from '@/components/Layout'
import LeagueSafeEmailPrompt from '@/components/LeagueSafeEmailPrompt'
import {
  ENTRY_DEADLINE_LABEL,
  ENTRY_FEE,
  ENTRY_FEE_WITH_FEES,
  LEAGUESAFE_JOIN_URL,
  LEAGUESAFE_PAY_URL,
} from '@/lib/league'
import { formatRecord } from '@/lib/records'

export default function HomePage() {
  const { user } = useAuth()
  const navigate = useNavigate()
  
  console.log('🏠 HomePage - User state:', user)
  const { activeSeason: currentSeason, loading: seasonLoading } = useCurrentSeason()
  const [currentWeek, setCurrentWeek] = useState(1)
  const [deadline, setDeadline] = useState<Date | null>(null)
  const [topPlayers, setTopPlayers] = useState<LeaderboardEntry[]>([])
  const [userPicks, setUserPicks] = useState<Pick[]>([])
  const [loading, setLoading] = useState(true)
  const [leaderboardError, setLeaderboardError] = useState<string | null>(null)
  // Season phase: 'inseason' while a week is live/upcoming, 'offseason' between seasons.
  // Auto-detected so the homepage flips itself back to in-season content when Week 1 nears.
  const [phase, setPhase] = useState<'inseason' | 'offseason'>('inseason')
  // Offseason flavor: true when the ACTIVE season hasn't started yet (no games
  // loaded), i.e. we're in that season's preseason — signups target the active
  // season, not the year after it.
  const [seasonUpcoming, setSeasonUpcoming] = useState(false)
  const nextSeason = currentSeason + 1
  // The season people should sign up for right now.
  const signupSeason = seasonUpcoming ? currentSeason : nextSeason
  const lastPlayedSeason = seasonUpcoming ? currentSeason - 1 : currentSeason

  // Check for password recovery tokens and redirect to reset password page
  useEffect(() => {
    const hashParams = new URLSearchParams(window.location.hash.substring(1))
    const accessToken = hashParams.get('access_token')
    const refreshToken = hashParams.get('refresh_token')
    const type = hashParams.get('type')
    
    console.log('🏠 [RECOVERY-CHECK] HomePage checking for recovery tokens:', {
      hasAccessToken: !!accessToken,
      hasRefreshToken: !!refreshToken,
      type: type,
      fullHash: window.location.hash
    })
    
    // If we have recovery tokens on the homepage, redirect to reset password page
    if (type === 'recovery' && accessToken && refreshToken) {
      console.log('🔄 [RECOVERY-REDIRECT] Password recovery tokens detected on homepage, redirecting to reset password page')
      
      // Use navigate to preserve hash parameters better
      console.log('🔄 [RECOVERY-REDIRECT] Navigating to reset password page with tokens')
      
      // Use React Router navigate with replace to preserve hash
      navigate(`/reset-password${window.location.hash}`, { replace: true })
      return
    }
    
    // Wait for the real active season — querying the fallback would race it.
    if (seasonLoading) return
    fetchHomePageData()
  }, [currentSeason, seasonLoading])

  useEffect(() => {
    if (user) {
      fetchUserPicks()
    }
  }, [user, currentWeek])

  const fetchHomePageData = async () => {
    console.log('🏠 Fetching real homepage data from database')
    
    try {
      // Get active week settings (stays on current week until next week opens)
      const weekSettingsData = await getActiveWeekSettings(currentSeason)
      
      if (!weekSettingsData) {
        console.warn('⚠️ Could not fetch week settings')
        // Fallback to week 1 and mock deadline
        setCurrentWeek(1)
        setDeadline(new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)) // 1 week from now
      } else {
        console.log('✅ Loaded active week settings:', weekSettingsData)
        setCurrentWeek(weekSettingsData.week)
        setDeadline(new Date(weekSettingsData.deadline))
      }

      // Determine season phase from TIME-BASED signals only. We deliberately do
      // NOT use week_settings.picks_open — that flag is often left true after a
      // week ends, which would keep us "in season" forever. Instead we're in
      // season if: the active week's deadline is still ahead, a game is live,
      // there's an upcoming game, or a game kicked off within the last few days
      // (covers a game weekend where the deadline has already passed).
      const now = new Date()
      const nowIso = now.toISOString()
      let inSeason = false

      if (weekSettingsData?.deadline && new Date(weekSettingsData.deadline) > now) {
        inSeason = true
      }

      if (!inSeason) {
        // Live right now, or scheduled to kick off in the future
        const { data: liveGames } = await supabase
          .from('games')
          .select('id')
          .eq('season', currentSeason)
          .eq('status', 'in_progress')
          .limit(1)
        const { data: upcomingGames } = await supabase
          .from('games')
          .select('id')
          .eq('season', currentSeason)
          .gt('kickoff_time', nowIso)
          .limit(1)
        if ((liveGames && liveGames.length > 0) || (upcomingGames && upcomingGames.length > 0)) {
          inSeason = true
        }
      }

      if (!inSeason) {
        // A game kicked off within the last 4 days → season still actively underway
        const recentCutoff = new Date(now.getTime() - 4 * 24 * 60 * 60 * 1000).toISOString()
        const { data: recentGames } = await supabase
          .from('games')
          .select('id')
          .eq('season', currentSeason)
          .gt('kickoff_time', recentCutoff)
          .lte('kickoff_time', nowIso)
          .limit(1)
        if (recentGames && recentGames.length > 0) inSeason = true
      }

      setPhase(inSeason ? 'inseason' : 'offseason')
      console.log(`🗓️ Season phase: ${inSeason ? 'in-season' : 'offseason'}`)

      // Offseason comes in two flavors: after a completed season, or before an
      // upcoming one. If the active season has no games loaded at all, it
      // hasn't started — we're in ITS preseason, and signups target it.
      let upcoming = false
      if (!inSeason) {
        const { data: anyGames } = await supabase
          .from('games')
          .select('id')
          .eq('season', currentSeason)
          .limit(1)
        upcoming = !anyGames || anyGames.length === 0
      }
      setSeasonUpcoming(upcoming)
      // In preseason the active season has no standings yet — preview the last
      // completed season's final standings instead.
      const previewSeason = upcoming ? currentSeason - 1 : currentSeason
      
      // Get real leaderboard data (top 5 season leaders) using LeaderboardService
      try {
        console.log('🏆 Fetching season leaderboard preview for homepage')
        setLeaderboardError(null) // Clear any previous errors
        // Only the top 5 (with points, if anyone has scored): the full board is ~650 rows
        const topPlayersSlice = await LeaderboardService.getSeasonTopPlayers(previewSeason, 5)
        
        if (topPlayersSlice.length > 0) {
          setTopPlayers(topPlayersSlice)
          console.log('✅ Season leaderboard preview loaded:', topPlayersSlice.length, 'players')
          console.log('📊 Top player data:', topPlayersSlice[0])
        } else {
          console.warn('⚠️ No leaderboard data returned')
          setTopPlayers([])
        }
      } catch (leaderboardException: any) {
        console.warn('⚠️ Exception fetching season leaderboard:', leaderboardException)
        setLeaderboardError(leaderboardException.message || 'Failed to load leaderboard')
        setTopPlayers([])
        
        // Fallback: try direct database query if service fails
        try {
          console.log('🔄 Attempting fallback leaderboard query')
          const { data: fallbackData } = await supabase
            .from('season_leaderboard')
            .select('user_id, display_name, total_points, season_rank, total_wins, total_losses, total_pushes')
            .eq('season', currentSeason)
            .order('season_rank', { ascending: true })
            .limit(5)
          
          if (fallbackData && fallbackData.length > 0) {
            const transformedFallback: LeaderboardEntry[] = fallbackData.map(player => ({
              user_id: player.user_id,
              display_name: player.display_name,
              season_record: `${player.total_wins || 0}-${player.total_losses || 0}-${player.total_pushes || 0}`,
              lock_record: '0-0', // Simplified for fallback
              season_points: player.total_points || 0,
              season_rank: player.season_rank || 999,
              total_picks: 0,
              total_wins: player.total_wins || 0,
              total_losses: player.total_losses || 0,
              total_pushes: player.total_pushes || 0,
              lock_wins: 0,
              lock_losses: 0,
              lock_pushes: 0
            }))
            setTopPlayers(transformedFallback)
            setLeaderboardError(null) // Clear error if fallback works
            console.log('✅ Fallback leaderboard data loaded:', transformedFallback.length, 'players')
          } else {
            setLeaderboardError('No leaderboard data available')
          }
        } catch (fallbackError: any) {
          console.error('❌ Fallback leaderboard fetch failed:', fallbackError)
          setLeaderboardError('Failed to load leaderboard data')
        }
      }
      
    } catch (error) {
      console.error('Error loading homepage data:', error)
    } finally {
      setLoading(false)
    }
  }

  const fetchUserPicks = async () => {
    if (!user) return
    
    try {
      const { data: picksData } = await supabase
        .from('picks')
        .select('*')
        .eq('user_id', user.id)
        .eq('week', currentWeek)
        .eq('season', currentSeason)

      if (picksData) {
        setUserPicks(picksData)
      }
    } catch (error) {
      console.error('Error fetching user picks:', error)
    }
  }

  const getTimeUntilDeadline = () => {
    if (!deadline) return null
    
    const now = new Date()
    const diff = deadline.getTime() - now.getTime()
    
    if (diff <= 0) return 'Picks are closed'
    
    const days = Math.floor(diff / (1000 * 60 * 60 * 24))
    const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60))
    const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60))
    
    if (days > 0) return `${days}d ${hours}h ${minutes}m`
    if (hours > 0) return `${hours}h ${minutes}m`
    return `${minutes}m`
  }

  return (
    <Layout>

      {/* Asked here because this is where signing up ends: the confirmation
          link lands on /login?confirmed=true, which redirects straight here. */}
      <LeagueSafeEmailPrompt />

      {/* Hero Section */}
      <section className="bg-gradient-to-br from-pigskin-600 to-pigskin-800 text-white py-20">
        <div className="container mx-auto px-4 text-center">
          <h1 className="text-3xl sm:text-4xl md:text-6xl font-bold mb-4">
            Where meaningless games become meaningful
          </h1>
          <p className="text-xl md:text-2xl text-pigskin-100 mb-8">
            {phase === 'offseason'
              ? seasonUpcoming
                ? `The ${currentSeason} season is coming — get your entry in before kickoff`
                : `The ${currentSeason} season is in the books — lock in your spot for ${nextSeason}`
              : "Join the ultimate college football pick 'em experience"}
          </p>
          {phase === 'offseason' ? (
            user ? (
              <div className="flex flex-col sm:flex-row gap-4 justify-center">
                {seasonUpcoming ? (
                  <Link to="/rules">
                    <Button size="lg" className="bg-gold-500 hover:bg-gold-600 text-pigskin-900">
                      Read the Official Rules
                    </Button>
                  </Link>
                ) : (
                  <Link to="/leaderboard">
                    <Button size="lg" className="bg-gold-500 hover:bg-gold-600 text-pigskin-900">
                      View Final Standings
                    </Button>
                  </Link>
                )}
                <Link to="/history">
                  <Button size="lg" variant="outline" className="border-white text-white hover:bg-white hover:text-pigskin-500">
                    Hall of Champions
                  </Button>
                </Link>
              </div>
            ) : (
              <div className="flex flex-col sm:flex-row gap-4 justify-center">
                <Link to="/register">
                  <Button size="lg" className="bg-gold-500 hover:bg-gold-600 text-pigskin-900">
                    Sign Up for {signupSeason}
                  </Button>
                </Link>
                {seasonUpcoming ? (
                  <Link to="/rules">
                    <Button size="lg" variant="outline" className="border-white text-white hover:bg-white hover:text-pigskin-500">
                      Read the Official Rules
                    </Button>
                  </Link>
                ) : (
                  <Link to="/leaderboard">
                    <Button size="lg" variant="outline" className="border-white text-white hover:bg-white hover:text-pigskin-500">
                      See {currentSeason} Results
                    </Button>
                  </Link>
                )}
              </div>
            )
          ) : user ? (
            <div className="flex flex-col sm:flex-row gap-4 justify-center">
              <Link to="/picks">
                <Button size="lg" className="bg-gold-500 hover:bg-gold-600 text-pigskin-900">
                  Make Your Picks
                </Button>
              </Link>
              <Link to="/leaderboard">
                <Button size="lg" variant="outline" className="border-white text-white hover:bg-white hover:text-pigskin-500">
                  View Leaderboard
                </Button>
              </Link>
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row gap-4 justify-center">
              <Link to="/register">
                <Button size="lg" className="bg-gold-500 hover:bg-gold-600 text-pigskin-900">
                  Join the League
                </Button>
              </Link>
              <Link to="/anonymous-picks">
                <Button size="lg" variant="outline" className="border-white text-white hover:bg-white hover:text-pigskin-500">
                  Try Without Account
                </Button>
              </Link>
            </div>
          )}
        </div>
      </section>

      {/* Main Content */}
      <main className="container mx-auto px-4 py-12">
        {phase === 'inseason' ? (
        <div className="grid md:grid-cols-2 gap-8">
          {/* Current Week Info */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center justify-between">
                <span>Week {currentWeek} Status</span>
                <div className="text-2xl">🏈</div>
              </CardTitle>
            </CardHeader>
            <CardContent>
              {loading ? (
                <div className="animate-pulse">
                  <div className="h-4 bg-stone-200 rounded mb-2"></div>
                  <div className="h-4 bg-stone-200 rounded mb-2"></div>
                  <div className="h-4 bg-stone-200 rounded mb-2"></div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="flex justify-between items-center">
                    <span className="text-charcoal-600">Pick Deadline:</span>
                    <span className="font-semibold">
                      {deadline ? deadline.toLocaleDateString('en-US', {
                        weekday: 'short',
                        month: 'short',
                        day: 'numeric',
                        hour: 'numeric',
                        minute: '2-digit'
                      }) : 'TBD'}
                    </span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-charcoal-600">Time Remaining:</span>
                    <span className={`font-semibold ${getTimeUntilDeadline()?.includes('closed') ? 'text-red-600' : 'text-green-600'}`}>
                      {getTimeUntilDeadline() || 'TBD'}
                    </span>
                  </div>
                  {user && (
                    <>
                      <div className="flex justify-between items-center">
                        <span className="text-charcoal-600">Your Picks:</span>
                        <span className="font-semibold">
                          {userPicks.length}/6 made
                          {userPicks.some(p => p.is_lock) && ' (🔒)'}
                        </span>
                      </div>
                      {userPicks.some(p => p.submitted) && (
                        <div className="flex justify-between items-center">
                          <span className="text-charcoal-600">Status:</span>
                          <span className="font-semibold text-green-600">✅ Submitted</span>
                        </div>
                      )}
                      <Link to="/picks" className="block">
                        <Button className="w-full mt-4" variant={userPicks.some(p => p.submitted) ? "secondary" : "default"}>
                          {getTimeUntilDeadline()?.includes('closed') 
                            ? 'View Your Picks' 
                            : userPicks.some(p => p.submitted)
                            ? 'Edit Submitted Picks'
                            : 'Make Your Picks'
                          }
                        </Button>
                      </Link>
                    </>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Season Leaderboard Snapshot */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center justify-between">
                <span>Season Leaders</span>
                <div className="text-2xl">🏆</div>
              </CardTitle>
            </CardHeader>
            <CardContent>
              {loading ? (
                <div className="animate-pulse space-y-3">
                  {[...Array(5)].map((_, i) => (
                    <div key={i} className="flex justify-between items-center">
                      <div className="h-4 bg-stone-200 rounded w-1/2"></div>
                      <div className="h-4 bg-stone-200 rounded w-1/4"></div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="space-y-3">
                  {topPlayers.map((player, index) => (
                    <div key={player.user_id} className="flex justify-between items-center gap-2">
                      <div className="flex items-center gap-3 min-w-0">
                        <span className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold shrink-0 tabular-nums ${
                          index === 0 ? 'bg-[#C9A04E] text-white' :
                          index === 1 ? 'bg-[#9aa4b2] text-white' :
                          index === 2 ? 'bg-[#c2703d] text-white' : 'bg-stone-200 text-charcoal-700'
                        }`}>
                          {player.season_rank || (index + 1)}
                        </span>
                        <span className="font-medium text-gray-900 truncate">{player.display_name}</span>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="font-extrabold text-[#4B3621] tabular-nums">
                          {player.season_points || 0} <span className="text-xs font-semibold text-gray-400">pts</span>
                        </div>
                        <div className="text-xs text-gray-500 tabular-nums">
                          {formatRecord(player.season_record || `${player.total_wins || 0}-${player.total_losses || 0}-${player.total_pushes || 0}`)}
                        </div>
                      </div>
                    </div>
                  ))}
                  {topPlayers.length === 0 && !leaderboardError && (
                    <div className="text-center text-charcoal-500 py-4">
                      <div className="text-lg mb-2">🏈</div>
                      <p>Season hasn't started yet</p>
                      <p className="text-sm">Check back after Week 1 games are completed</p>
                    </div>
                  )}
                  {leaderboardError && (
                    <div className="text-center text-red-500 py-4">
                      <div className="text-lg mb-2">⚠️</div>
                      <p className="text-sm mb-2">{leaderboardError}</p>
                      <Button 
                        variant="outline" 
                        size="sm" 
                        onClick={() => {
                          setLoading(true)
                          fetchHomePageData()
                        }}
                        className="text-xs"
                      >
                        Try Again
                      </Button>
                    </div>
                  )}
                  <Link to="/leaderboard" className="block">
                    <Button variant="outline" className="w-full mt-4">
                      View Full Leaderboard
                    </Button>
                  </Link>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
        ) : (
        /* Offseason: final results + prompt to sign up for next season */
        <div className="grid md:grid-cols-2 gap-8">
          {/* Final Standings */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center justify-between">
                <span>{lastPlayedSeason} Final Standings</span>
                <div className="text-2xl">🏆</div>
              </CardTitle>
            </CardHeader>
            <CardContent>
              {loading ? (
                <div className="animate-pulse space-y-3">
                  {[...Array(5)].map((_, i) => (
                    <div key={i} className="h-4 bg-stone-200 rounded"></div>
                  ))}
                </div>
              ) : topPlayers.length > 0 ? (
                <div className="space-y-3">
                  {/* Champion callout */}
                  <div className="rounded-lg bg-[#C9A04E]/[0.12] border border-[#C9A04E]/40 px-4 py-3 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold uppercase tracking-wide text-[#8a6a1f]">🏆 Champion</div>
                      <div className="font-extrabold text-[#4B3621] truncate">{topPlayers[0].display_name}</div>
                    </div>
                    <div className="font-extrabold text-[#4B3621] tabular-nums shrink-0">
                      {topPlayers[0].season_points || 0} <span className="text-xs font-semibold text-gray-400">pts</span>
                    </div>
                  </div>
                  {/* Runners-up */}
                  {topPlayers.slice(1).map((player, index) => (
                    <div key={player.user_id} className="flex justify-between items-center gap-2">
                      <div className="flex items-center gap-3 min-w-0">
                        <span className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold shrink-0 tabular-nums ${
                          index === 0 ? 'bg-[#9aa4b2] text-white' :
                          index === 1 ? 'bg-[#c2703d] text-white' : 'bg-stone-200 text-charcoal-700'
                        }`}>
                          {player.season_rank || (index + 2)}
                        </span>
                        <span className="font-medium text-gray-900 truncate">{player.display_name}</span>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="font-extrabold text-[#4B3621] tabular-nums">
                          {player.season_points || 0} <span className="text-xs font-semibold text-gray-400">pts</span>
                        </div>
                        <div className="text-xs text-gray-500 tabular-nums">
                          {formatRecord(player.season_record || `${player.total_wins || 0}-${player.total_losses || 0}-${player.total_pushes || 0}`)}
                        </div>
                      </div>
                    </div>
                  ))}
                  <Link to={seasonUpcoming ? '/history' : '/leaderboard'} className="block">
                    <Button variant="outline" className="w-full mt-4">View Full Standings</Button>
                  </Link>
                  {/* Everything backward-looking sits together; the 2026 card
                      beside it is purely forward-looking. */}
                  <Link to="/history" className="block">
                    <Button variant="outline" className="w-full">Explore the Hall of Champions</Button>
                  </Link>
                  {user && (
                    <Link to="/profile?tab=stats" className="block">
                      <Button variant="outline" className="w-full">Your Career Stats</Button>
                    </Link>
                  )}
                </div>
              ) : (
                <div className="text-center text-charcoal-500 py-4">
                  <div className="text-lg mb-2">🏈</div>
                  <p>Final standings will appear here.</p>
                  <Link to={seasonUpcoming ? '/history' : '/leaderboard'} className="block mt-4">
                    <Button variant="outline" className="w-full">
                      {seasonUpcoming ? 'View Past Seasons' : 'View Leaderboard'}
                    </Button>
                  </Link>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Forward-looking card. When a season is still taking entries this
              carries the payment itself — one 2026 card, not a CTA card plus a
              separate entry banner saying half the same things. */}
          {seasonUpcoming ? (
            <Card className="border-[#f0dcb0] bg-[#fff8ea]">
              <CardHeader>
                <CardTitle className="flex items-center justify-between">
                  <span>{currentSeason} kickoff is coming</span>
                  <div className="text-2xl">🏈</div>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-4">
                  <p className="text-charcoal-700">
                    Entry is <b>${ENTRY_FEE}</b> (${ENTRY_FEE_WITH_FEES.toFixed(2)} with LeagueSafe's
                    4% processing fee), due by <b>{ENTRY_DEADLINE_LABEL}</b>. The whole pot sits in
                    LeagueSafe escrow until payouts.
                    {user
                      ? " We'll let you know the moment Week 1 picks open."
                      : ` Create your account too, so you're ready the second Week 1 kicks off.`}
                  </p>

                  <div className="space-y-2">
                    <a href={LEAGUESAFE_JOIN_URL} target="_blank" rel="noopener noreferrer" className="block">
                      <Button className="w-full bg-gold-500 hover:bg-gold-600 text-pigskin-900">
                        Pay your ${ENTRY_FEE} entry on LeagueSafe
                      </Button>
                    </a>
                    {!user && (
                      <Link to="/register" className="block">
                        <Button variant="outline" className="w-full">Sign Up for {signupSeason}</Button>
                      </Link>
                    )}
                    <Link to="/rules" className="block">
                      <Button variant="outline" className="w-full">Read the Official Rules</Button>
                    </Link>
                    {/* Secondary path, deliberately a text link rather than a
                        third button competing with the one everybody needs. */}
                    <p className="text-xs text-charcoal-600 text-center pt-1">
                      Already joined the league on LeagueSafe?{' '}
                      <a
                        href={LEAGUESAFE_PAY_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline font-semibold text-pigskin-700"
                      >
                        Make your payment here
                      </a>
                    </p>
                  </div>

                  <div className="rounded-lg border border-[#e7d3a8] bg-white p-3 text-sm">
                    <div className="font-bold text-pigskin-900 mb-1">⚠️ Use the same email in both places</div>
                    <p className="text-charcoal-700">
                      We match payments to accounts <b>by email</b>. If your LeagueSafe address is
                      different, add it on your{' '}
                      <Link to="/profile" className="underline font-semibold text-pigskin-700">profile</Link>{' '}
                      so your payment lines up with your picks.
                    </p>
                  </div>
                </div>
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center justify-between">
                  <span>See you in {nextSeason}</span>
                  <div className="text-2xl">🏈</div>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-4">
                  <p className="text-charcoal-600">
                    That's a wrap on {lastPlayedSeason} — we're in the offseason, so there are no
                    games this week.{' '}
                    {user
                      ? "We'll let you know the moment Week 1 picks open."
                      : `Create your account now so you're ready the second Week 1 of ${signupSeason} kicks off.`}
                  </p>
                  <div className="space-y-2">
                    {!user && (
                      <Link to="/register" className="block">
                        <Button className="w-full">Sign Up for {signupSeason}</Button>
                      </Link>
                    )}
                    <Link to="/leaderboard" className="block">
                      <Button variant="outline" className="w-full">Review the {currentSeason} Season</Button>
                    </Link>
                    {/* The page says so itself if the recap is not posted yet. */}
                    <Link to={`/season-recap/${lastPlayedSeason}`} className="block">
                      <Button variant="outline" className="w-full">Your {lastPlayedSeason} Season Recap</Button>
                    </Link>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}
        </div>
        )}

        {/* Features Section */}
        <section className="mt-16">
          <h3 className="text-3xl font-bold text-center mb-12 text-pigskin-900">
            Built for the Ultimate Pick 'Em Experience
          </h3>
          <div className="grid md:grid-cols-3 gap-8">
            <Card>
              <CardHeader>
                <CardTitle className="text-center">
                  <div className="w-14 h-14 rounded-full bg-gold-100 flex items-center justify-center mx-auto mb-3 text-2xl">🎯</div>
                  Smart Scoring
                </CardTitle>
              </CardHeader>
              <CardContent className="text-center">
                <p className="text-charcoal-600">
                  20 points for wins, 10 for pushes, double bonus points on your Lock pick.
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-center">
                  <div className="w-14 h-14 rounded-full bg-gold-100 flex items-center justify-center mx-auto mb-3 text-2xl">⚡</div>
                  Live Updates
                </CardTitle>
              </CardHeader>
              <CardContent className="text-center">
                <p className="text-charcoal-600">
                  Real-time scoring as games finish. Watch the leaderboard 
                  change throughout the weekend.
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-center">
                  <div className="w-14 h-14 rounded-full bg-gold-100 flex items-center justify-center mx-auto mb-3 text-2xl">🏆</div>
                  Best Finish
                </CardTitle>
              </CardHeader>
              <CardContent className="text-center">
                <p className="text-charcoal-600">
                  The Best Finish Championship over the final four weeks means everyone has a
                  shot at glory and the season is never over.
                </p>
              </CardContent>
            </Card>
          </div>
        </section>

        {/* Yard Line Divider */}
        <div className="yard-line my-16"></div>

        {/* How It Works */}
        <section>
          <h3 className="text-3xl font-bold text-center mb-12 text-pigskin-900">
            How It Works
          </h3>
          <div className="grid md:grid-cols-2 lg:grid-cols-4 gap-6">
            <div className="text-center">
              <div className="w-16 h-16 bg-pigskin-500 text-white rounded-full flex items-center justify-center mx-auto mb-4 text-2xl font-bold">
                1
              </div>
              <h4 className="font-semibold mb-2">Pick 6 Games</h4>
              <p className="text-charcoal-600 text-sm">
                Choose any 6 games from the weekly slate against the spread
              </p>
            </div>
            <div className="text-center">
              <div className="w-16 h-16 bg-pigskin-500 text-white rounded-full flex items-center justify-center mx-auto mb-4 text-2xl font-bold">
                2
              </div>
              <h4 className="font-semibold mb-2">Lock One Pick</h4>
              <p className="text-charcoal-600 text-sm">
                Lock your most confident pick for double bonus points
              </p>
            </div>
            <div className="text-center">
              <div className="w-16 h-16 bg-pigskin-500 text-white rounded-full flex items-center justify-center mx-auto mb-4 text-2xl font-bold">
                3
              </div>
              <h4 className="font-semibold mb-2">Track Live Scores</h4>
              <p className="text-charcoal-600 text-sm">
                Watch your picks play out with real-time updates
              </p>
            </div>
            <div className="text-center">
              <div className="w-16 h-16 bg-pigskin-500 text-white rounded-full flex items-center justify-center mx-auto mb-4 text-2xl font-bold">
                4
              </div>
              <h4 className="font-semibold mb-2">Win Glory</h4>
              <p className="text-charcoal-600 text-sm">
                Compete for weekly and season-long championships
              </p>
            </div>
          </div>
        </section>
      </main>

    </Layout>
  )
}