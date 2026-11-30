import { useState, useEffect } from 'react'
import { useAuth } from '@/hooks/useAuth'
import { useCurrentSeason } from '@/hooks/useCurrentSeason'
import { Navigate, Link } from 'react-router-dom'
import { supabase } from '@/lib/supabase'
import { isDefaultBestFinishWeek } from '@/lib/league'
import { getLastWeek } from '@/services/seasonService'
import SeasonCloseout from '@/components/SeasonCloseout'
import { centralParts, saturdayDeadlineFor } from '@/lib/centralTime'
import { getWeekDataDirect, unsaveGamesDirect } from '@/lib/supabase-direct'
import { WeekSettings } from '@/types'
import { getGamesWithSpreads, CFBGame } from '@/services/collegeFootballApi'
import { getActiveWeek, clearWeekCache } from '@/services/weekService'
import { ENV } from '@/lib/env'
import { getRestHeaders } from '@/lib/restHeaders'
import AdminGameSelector, { sameMatchup } from '@/components/AdminGameSelector'
import WeekControls from '@/components/WeekControls'
import SeasonSettingsAdmin from '@/components/SeasonSettingsAdmin'
import UserManagement from '@/components/UserManagement'
import ApiStatusWidget from '@/components/ApiStatusWidget'
import ApiQuotaWidget from '@/components/ApiQuotaWidget'
import LiveDashboard from '@/components/LiveDashboard'
import WeekReview from '@/components/WeekReview'
import AdminNotifications from '@/components/AdminNotifications'
import PreseasonSequence from '@/components/PreseasonSequence'
import EmailDesigns from '@/components/EmailDesigns'
import PickManagement from '@/components/PickManagement'
import BestFinishConfig from '@/components/BestFinishConfig'
import BracketWinnersAdmin from '@/components/BracketWinnersAdmin'
import SeasonWinnersAdmin from '@/components/SeasonWinnersAdmin'
import '@/utils/emailTesting' // Load email testing utilities for console access
import { registerGlobalEmailTesting } from '@/utils/emailTesting'
import Layout from '@/components/Layout'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'

// CFBGame interface is now imported from the API service

export default function AdminDashboard() {
  const { user } = useAuth()
  const [activeTab, setActiveTab] = useState<'setup' | 'weekreview' | 'scores' | 'winners' | 'users' | 'notifications'>('weekreview')
  const [cfbGames, setCfbGames] = useState<CFBGame[]>([])
  const [, setSavedGames] = useState<CFBGame[]>([]) // Games actually saved to database
  const [tempSelectedGames, setTempSelectedGames] = useState<CFBGame[]>([]) // UI-only selections
  const [weekSettings, setWeekSettings] = useState<WeekSettings | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  
  const { activeSeason: currentSeason, loading: seasonLoading } = useCurrentSeason()
  const [gameSelectionWeek, setGameSelectionWeek] = useState(0)
  // The week players are on (latest week with picks open). Week Review, Pick Management and
  // Live Scores start here; Week Setup starts on the next week once this one has locked.
  const [activeWeek, setActiveWeek] = useState(0)
  const [currentWeek, setCurrentWeek] = useState(0)
  const maxGames = 15


  // Register email testing utilities for console access.
  // NOTE: the fixIncorrectGames / fixIncompleteScores / checkWinnerConsistency
  // console scripts were removed here — the previous registration was missing
  // semicolons, which caused `fixIncorrectGames(window)` to actually RUN on
  // every admin page load (the auto-firing "Fix N incorrectly scored games?"
  // dialog). Those were competing client-side scorers; scoring is now handled
  // only by the canonical DB path.
  useEffect(() => {
    registerGlobalEmailTesting()
    console.log('🧪 Email testing utilities explicitly registered from AdminDashboard')
  }, [])


  // Initialize with database-based active week
  useEffect(() => {
    // Same race as the pick pages: wait for the real season and ignore a stale answer,
    // or the 2025 fallback's last week (14) can land after the real one.
    if (seasonLoading) return
    let stale = false
    getActiveWeek(currentSeason).then(async activeWeek => {
      if (stale) return
      // Once the active week's deadline has passed, the week to set up is the next one.
      // (The setup dropdown used to start on a calendar estimate that ran a week ahead,
      // while this page silently held the active week, so the two disagreed.)
      // ...unless the active week is the season's last. There is no next week to set
      // up then; this used to roll on to a Week 14 that 2026 does not have.
      let setupWeek = activeWeek
      const lastWeek = await getLastWeek(currentSeason)
      if (stale) return
      if (activeWeek < lastWeek) {
        const { data } = await supabase
          .from('week_settings')
          .select('deadline')
          .eq('season', currentSeason)
          .eq('week', activeWeek)
          .maybeSingle()
        if (data?.deadline && new Date(data.deadline) <= new Date()) setupWeek = activeWeek + 1
      }
      if (stale) return
      setActiveWeek(activeWeek)
      setGameSelectionWeek(setupWeek)
      setCurrentWeek(setupWeek)
    })
    return () => { stale = true }
  }, [currentSeason, seasonLoading])

  useEffect(() => {
    // Always use gameSelectionWeek as the source of truth for consistency
    setCurrentWeek(gameSelectionWeek)
  }, [gameSelectionWeek])

  useEffect(() => {
    if (user?.is_admin && currentWeek > 0) {
      // Clear stale data before loading new week
      setWeekSettings(null)
      setSavedGames([])
      setTempSelectedGames([])
      // Clear live update service cache to prevent stale week data
      import('@/services/liveUpdateService').then(({ liveUpdateService }) => {
        liveUpdateService.clearWeekCache()
      })
      loadWeekData()
    }
  }, [user, currentWeek]) // Reload when week changes

  const loadWeekData = async () => {
    try {
      setLoading(true)
      setError('')

      console.log(`📊 Loading week ${currentWeek} data with timeout...`)

      // Add timeout to prevent hanging (reduced since network tests show API works)
      const timeoutPromise = new Promise<never>((_, reject) => 
        setTimeout(() => reject(new Error('Week data loading timed out')), 10000)
      )

      try {
        // Try standard Supabase client first
        console.log('🔄 Trying standard Supabase client...')
        
        // Load week settings with timeout
        const settingsQuery = supabase
          .from('week_settings')
          .select('*')
          .eq('week', currentWeek)
          .eq('season', currentSeason)
          .single()

        const settingsResult = await Promise.race([settingsQuery, timeoutPromise])
        
        if (settingsResult.error && settingsResult.error.code !== 'PGRST116') {
          throw settingsResult.error
        }

        setWeekSettings(settingsResult.data)

        // Load saved games for this week with timeout
        const gamesQuery = supabase
          .from('games')
          .select('*')
          .eq('week', currentWeek)
          .eq('season', currentSeason)

        const gamesResult = await Promise.race([gamesQuery, timeoutPromise])
        if (gamesResult.error) throw gamesResult.error

        // Convert saved games to CFB format for the selector
        const cfbFormatGames: CFBGame[] = (gamesResult.data || []).map(game => ({
          id: parseInt(game.id.slice(-8), 16), // Convert UUID to number for display
          week: game.week,
          season: game.season,
          season_type: 'regular',
          start_date: game.kickoff_time,
          completed: game.status === 'completed',
          home_team: game.home_team,
          away_team: game.away_team,
          spread: game.spread,
          custom_lock_time: game.custom_lock_time, // Include custom lock time from database
          cfbd_game_id: game.cfbd_game_id ?? null
        }))
        
        console.log('📊 Loaded games with custom lock times:', cfbFormatGames.map(g => ({
          matchup: `${g.home_team} vs ${g.away_team}`,
          custom_lock_time: g.custom_lock_time
        })))

        setSavedGames(cfbFormatGames)
        setTempSelectedGames(cfbFormatGames) // Initialize temp selection with saved games
        console.log('✅ Week data loaded successfully via standard client')

      } catch (timeoutError) {
        console.log('⏰ Standard client timed out, trying direct API...')
        
        try {
          // Fallback to direct API calls
          const directData = await getWeekDataDirect(currentWeek, currentSeason)
          
          console.log('🔍 Direct API loaded week settings:', directData.weekSettings)
          console.log('🔍 Week settings games_selected flag:', directData.weekSettings?.games_selected)
          console.log('🔍 Week settings games_locked flag:', directData.weekSettings?.games_locked)
          
          setWeekSettings(directData.weekSettings)
          
          // Convert games to CFB format
          const cfbFormatGames: CFBGame[] = (directData.games || []).map((game: any) => ({
            id: parseInt(game.id.slice(-8), 16),
            week: game.week,
            season: game.season,
            season_type: 'regular',
            start_date: game.kickoff_time,
            completed: game.status === 'completed',
            home_team: game.home_team,
            away_team: game.away_team,
            spread: game.spread,
            custom_lock_time: game.custom_lock_time, // Include custom lock time from database
            cfbd_game_id: game.cfbd_game_id ?? null
          }))
          
          setSavedGames(cfbFormatGames)
          setTempSelectedGames(cfbFormatGames) // Initialize temp selection with saved games
          console.log('✅ Week data loaded successfully via direct API')
          
        } catch (directError) {
          console.log('❌ Both standard client and direct API failed')
          setWeekSettings(null)
          setSavedGames([])
          setTempSelectedGames([])
          setError('Both standard client and direct API failed. Check network connection.')
        }
      }

    } catch (err: any) {
      console.error('Error loading week data:', err)
      setError(err.message)
      // Set empty states
      setWeekSettings(null)
      setSavedGames([])
      setTempSelectedGames([])
    } finally {
      console.log('📊 Week data loading completed')
      setLoading(false)
    }
  }

  const fetchCFBGames = async () => {
    try {
      setLoading(true)
      setError('')
      
      console.log(`🏈 Fetching games for ${currentSeason} week ${currentWeek}`)
      console.log('🔧 Environment check:', {
        hasCfbKey: !!ENV.CFBD_API_KEY,
        cfbKeyPreview: ENV.CFBD_API_KEY ? ENV.CFBD_API_KEY.slice(0, 10) + '...' : 'MISSING'
      })
      
      // Try real API first, then show mock games as fallback after delay
      console.log('🔄 Attempting to load real games first...')
      
      // First attempt real API call
      if (ENV.CFBD_API_KEY) {
        try {
          console.log('🎯 Loading real games from CFBD API...')
          const realGames = await getGamesWithSpreads(currentSeason, currentWeek, 'regular')
          
          if (realGames && realGames.length > 0) {
            console.log(`✅ Successfully loaded ${realGames.length} real games`)
            setCfbGames(realGames)
            
            // Sync temp selected games with newly loaded available games to fix ID matching
            setTempSelectedGames(prev => {
              if (prev.length > 0) {
                const synced = syncSelectedGamesWithAvailable(prev, realGames)
                console.log(`🔄 Synced ${synced.length} temp selected games with available games`)
                return synced
              }
              return prev
            })
            
            setLoading(false)
            return
          } else {
            console.log('⚠️ Real API returned no games, will show mock games after delay...')
          }
        } catch (apiError: any) {
          console.log('⚠️ Real API failed, will show mock games after delay:', apiError.message)
        }
      } else {
        console.log('⚠️ No CFBD API key found, will show mock games after delay...')
      }
      
      // Wait 3 seconds before showing mock games to give real API preference
      console.log('⏱️ Waiting 3 seconds before showing sample games...')
      await new Promise(resolve => setTimeout(resolve, 3000))
      
      console.log('⚡ Now showing sample games for testing...')
      
      // Use mock data as delayed fallback
      const mockGames = [
          {
            id: 401520281,
            week: currentWeek,
            season: currentSeason,
            season_type: 'regular',
            start_date: '2024-09-07T19:00:00.000Z',
            completed: false,
            home_team: 'Alabama',
            away_team: 'Georgia',
            home_conference: 'SEC',
            away_conference: 'SEC',
            venue: 'Bryant-Denny Stadium',
            spread: -3.5
          },
          {
            id: 401520282,
            week: currentWeek,
            season: currentSeason,
            season_type: 'regular',
            start_date: '2024-09-07T15:30:00.000Z',
            completed: false,
            home_team: 'Ohio State',
            away_team: 'Michigan',
            home_conference: 'Big Ten',
            away_conference: 'Big Ten',
            venue: 'Ohio Stadium',
            spread: -7
          },
          {
            id: 401520283,
            week: currentWeek,
            season: currentSeason,
            season_type: 'regular',
            start_date: '2024-09-07T20:00:00.000Z',
            completed: false,
            home_team: 'Texas',
            away_team: 'Oklahoma',
            home_conference: 'SEC',
            away_conference: 'SEC',
            venue: 'Darrell K Royal Stadium',
            spread: -10.5
          },
          {
            id: 401520284,
            week: currentWeek,
            season: currentSeason,
            season_type: 'regular',
            start_date: '2024-09-07T17:00:00.000Z',
            completed: false,
            home_team: 'USC',
            away_team: 'Oregon',
            home_conference: 'Big Ten',
            away_conference: 'Big Ten',
            venue: 'Los Angeles Memorial Coliseum',
            spread: 2.5
          },
          {
            id: 401520285,
            week: currentWeek,
            season: currentSeason,
            season_type: 'regular',
            start_date: '2024-09-07T16:00:00.000Z',
            completed: false,
            home_team: 'Notre Dame',
            away_team: 'Navy',
            home_conference: 'Independent',
            away_conference: 'American Athletic',
            venue: 'Notre Dame Stadium',
            spread: -14
          }
        ]
        
        // Set mock games after delay
        setCfbGames(mockGames)
        
        // Sync selected games with mock games
        setTempSelectedGames(prev => {
          if (prev.length > 0) {
            const synced = syncSelectedGamesWithAvailable(prev, mockGames)
            console.log(`🔄 Synced ${synced.length} selected games with mock games`)
            return synced
          }
          return prev
        })
        
        setLoading(false)
        
        console.log(`✅ Loaded ${mockGames.length} sample games for admin testing`)
        setError('Using sample games for demonstration. The real API either failed or returned no games.')
        
        return

    } catch (err: any) {
      console.error('❌ Error in fetchCFBGames:', err)
      
      // Always ensure we show games even if there's an error
      const fallbackGames = [
        {
          id: 401520281,
          week: currentWeek,
          season: currentSeason,
          season_type: 'regular' as const,
          start_date: '2024-09-07T19:00:00.000Z',
          completed: false,
          home_team: 'Alabama',
          away_team: 'Georgia',
          home_conference: 'SEC',
          away_conference: 'SEC',
          venue: 'Bryant-Denny Stadium',
          spread: -3.5
        },
        {
          id: 401520282,
          week: currentWeek,
          season: currentSeason,
          season_type: 'regular' as const,
          start_date: '2024-09-07T15:30:00.000Z',
          completed: false,
          home_team: 'Ohio State',
          away_team: 'Michigan',
          home_conference: 'Big Ten',
          away_conference: 'Big Ten',
          venue: 'Ohio Stadium',
          spread: -7
        }
      ]
      
      setCfbGames(fallbackGames)
      
      // Sync selected games with fallback games
      setTempSelectedGames(prev => {
        if (prev.length > 0) {
          const synced = syncSelectedGamesWithAvailable(prev, fallbackGames)
          console.log(`🔄 Synced ${synced.length} selected games with fallback games`)
          return synced
        }
        return prev
      })
      
      setError(`Error loading games: ${err.message}. Using sample data for testing.`)
    } finally {
      console.log('🏁 fetchCFBGames completed')
      setLoading(false)
    }
  }

  // Helper function to sync selected games with available games after save/unsave
  const syncSelectedGamesWithAvailable = (selectedGames: CFBGame[], availableGames: CFBGame[]) => {
    console.log('🔄 Syncing selected games with available games...')
    console.log('📋 Selected games before sync:', selectedGames.map(g => `${g.home_team} vs ${g.away_team} (ID: ${g.id})`))
    console.log('📋 Available games:', availableGames.map(g => `${g.home_team} vs ${g.away_team} (ID: ${g.id})`))
    
    const synced = selectedGames.map(selected => {
      // Find matching game in available games by team names
      const matching = availableGames.find(available => 
        available.home_team === selected.home_team && 
        available.away_team === selected.away_team
      )
      
      if (matching) {
        console.log(`✅ Found match for ${selected.home_team} vs ${selected.away_team}: ${selected.id} → ${matching.id}`)
        // Preserve the selected game's data and only update essential fields from matching
        return {
          ...selected, // Keep all original data including rankings, venue, etc.
          id: matching.id, // Update ID to match available games
          start_date: matching.start_date || selected.start_date, // Update start time if available
          spread: selected.spread || matching.spread, // Keep manual spread edits
          // Don't overwrite: home_ranking, away_ranking, venue, neutral_site, etc.
        }
      } else {
        console.log(`❌ No match found for ${selected.home_team} vs ${selected.away_team}`)
      }
      
      return selected // Keep as is if no match found
    })
    
    console.log('📋 Selected games after sync:', synced.map(g => `${g.home_team} vs ${g.away_team} (ID: ${g.id})`))
    return synced
  }

  const handleGameToggle = (game: CFBGame) => {
    console.log('🎯 Game toggle clicked for:', game.home_team, 'vs', game.away_team, 'ID:', game.id)
    
    setTempSelectedGames(prev => {
      // Keyed on matchup, not id — see sameMatchup() in AdminGameSelector.
      const isSelected = prev.some(g => sameMatchup(g, game))
      console.log('🔍 Is selected:', isSelected, 'Temp selected games:', prev.map(g => `${g.home_team} vs ${g.away_team} (ID: ${g.id})`))
      
      if (isSelected) {
        console.log('➖ Removing game from temp selection')
        return prev.filter(g => !sameMatchup(g, game))
      } else if (prev.length < maxGames) {
        console.log('➕ Adding game to temp selection')
        return [...prev, game]
      } else {
        console.log('❌ Max games reached, cannot add more')
      }
      return prev
    })
  }


  const handleSaveGames = async () => {
    try {
      setLoading(true)
      setError('')

      console.log('💾 Starting to save games with direct API approach...')

      const supabaseUrl = ENV.SUPABASE_URL || 'https://zgdaqbnpgrabbnljmiqy.supabase.co'

      // Create week settings if doesn't exist
      if (!weekSettings) {
        console.log('📝 Creating new week settings...')
        
        // The week's real pick deadline, Saturday 11:00 AM Central, worked out
        // from the games being saved (the same rule WeekControls uses to fill
        // the deadline field). This used to be now + 7 days as a placeholder,
        // and the column is NOT NULL so the placeholder counted as "deadline
        // set": picks could be opened, and the reminders queued, against it.
        // That scheduled every reminder for four to five days after the real
        // deadline in seven of the first thirteen weeks of 2026.
        const anchorGame =
          tempSelectedGames.find(g => centralParts(new Date(g.start_date)).weekday === 6) ?? tempSelectedGames[0]
        const initialDeadline = anchorGame
          ? saturdayDeadlineFor(new Date(anchorGame.start_date))
          : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)

        const settingsData = {
          week: currentWeek,
          season: currentSeason,
          deadline: initialDeadline.toISOString(),
          games_selected: false,
          picks_open: false,
          games_locked: false,
          best_finish_eligible: isDefaultBestFinishWeek(currentSeason, currentWeek, await getLastWeek(currentSeason))
        }

        const settingsResponse = await fetch(`${supabaseUrl}/rest/v1/week_settings`, {
          method: 'POST',
          headers: await getRestHeaders({ 'Prefer': 'return=representation' }),
          body: JSON.stringify(settingsData)
        })

        if (!settingsResponse.ok) {
          const errorText = await settingsResponse.text()
          throw new Error(`Failed to create week settings: ${settingsResponse.status} - ${errorText}`)
        }

        const newSettings = await settingsResponse.json()
        setWeekSettings(newSettings[0])
        console.log('✅ Week settings created')
      }

      // Save games to database
      console.log(`🏈 Inserting ${tempSelectedGames.length} games...`)
      const gamesToInsert = tempSelectedGames.map(game => ({
        week: currentWeek,
        season: currentSeason,
        home_team: game.home_team,
        away_team: game.away_team,
        spread: game.spread || 0,
        kickoff_time: game.start_date,
        custom_lock_time: game.custom_lock_time || null,
        neutral_site: game.neutral_site || false,
        home_team_ranking: game.home_ranking || null,
        away_team_ranking: game.away_ranking || null,
        venue: game.venue || null,
        // Games reloaded from the DB carry cfbd_game_id (their id is synthetic);
        // games picked from the CFBD list carry the real CFBD id in game.id.
        cfbd_game_id: 'cfbd_game_id' in game ? (game.cfbd_game_id ?? null) : game.id,
        status: 'scheduled'
      }))
      
      console.log('📊 Games to insert:', gamesToInsert.map(g => ({ 
        matchup: `${g.home_team} vs ${g.away_team}`,
        spread: g.spread,
        custom_lock_time: g.custom_lock_time 
      })))

      const gamesResponse = await fetch(`${supabaseUrl}/rest/v1/games`, {
        method: 'POST',
        headers: await getRestHeaders(),
        body: JSON.stringify(gamesToInsert)
      })

      if (!gamesResponse.ok) {
        const errorText = await gamesResponse.text()
        
        // Check if this is a duplicate key error (games already exist)
        if (gamesResponse.status === 409 && errorText.includes('unique_game_week_teams')) {
          console.log('⚠️ Games already exist in database, updating existing games with new data...')
          
          // Update each game individually with custom lock times and spreads
          for (const gameData of gamesToInsert) {
            try {
              const updateResponse = await fetch(`${supabaseUrl}/rest/v1/games?week=eq.${gameData.week}&season=eq.${gameData.season}&home_team=eq.${encodeURIComponent(gameData.home_team)}&away_team=eq.${encodeURIComponent(gameData.away_team)}`, {
                method: 'PATCH',
                headers: await getRestHeaders(),
                body: JSON.stringify({
                  spread: gameData.spread,
                  custom_lock_time: gameData.custom_lock_time,
                  ...(gameData.cfbd_game_id != null ? { cfbd_game_id: gameData.cfbd_game_id } : {})
                })
              })
              
              if (!updateResponse.ok) {
                console.error(`❌ Failed to update game ${gameData.home_team} vs ${gameData.away_team}`)
              } else {
                console.log(`✅ Updated game ${gameData.home_team} vs ${gameData.away_team}`)
              }
            } catch (updateError) {
              console.error(`❌ Error updating game ${gameData.home_team} vs ${gameData.away_team}:`, updateError)
            }
          }
        } else {
          throw new Error(`Failed to save games: ${gamesResponse.status} - ${errorText}`)
        }
      } else {
        console.log('✅ Games inserted successfully')
      }

      // Update week settings
      console.log('📊 Updating week settings...')
      console.log(`📊 Updating settings for week ${currentWeek}, season ${currentSeason}`)
      
      // Declare updatedSettings at the proper scope
      let updatedSettings: any = null
      
      // First check if week settings exist
      const checkResponse = await fetch(`${supabaseUrl}/rest/v1/week_settings?week=eq.${currentWeek}&season=eq.${currentSeason}`, {
        method: 'GET',
        headers: await getRestHeaders()
      })
      
      const existingSettings = await checkResponse.json()
      console.log('📋 Existing week settings:', existingSettings)
      
      if (existingSettings && existingSettings.length > 0) {
        // Update the existing record
        const updateResponse = await fetch(`${supabaseUrl}/rest/v1/week_settings?week=eq.${currentWeek}&season=eq.${currentSeason}`, {
          method: 'PATCH',
          headers: await getRestHeaders({ 'Prefer': 'return=representation' }),
          body: JSON.stringify({ games_selected: true })
        })

        if (!updateResponse.ok) {
          const errorText = await updateResponse.text()
          console.error('❌ Week settings update failed:', errorText)
          throw new Error(`Failed to update week settings: ${updateResponse.status} - ${errorText}`)
        }

        clearWeekCache()
        updatedSettings = await updateResponse.json()
        console.log('✅ Week settings updated:', updatedSettings)
        console.log('🔍 Updated settings length:', updatedSettings.length)
        
        // If the update didn't work, there's likely an RLS policy issue
        if (updatedSettings.length === 0 && existingSettings.length > 0) {
          console.log('⚠️ PATCH returned empty array - likely RLS policy blocking update')
          console.log('🔍 Original settings:', existingSettings[0])
          console.log('⚠️ Database update failed, but we need to persist this change')
          
          // Try a more direct approach - use PUT instead of PATCH
          console.log('🔄 Trying PUT method instead of PATCH...')
          const putResponse = await fetch(`${supabaseUrl}/rest/v1/week_settings?week=eq.${currentWeek}&season=eq.${currentSeason}`, {
            method: 'PUT',
            headers: await getRestHeaders({ 'Prefer': 'return=representation' }),
            body: JSON.stringify({
              ...existingSettings[0],
              games_selected: true
            })
          })
          
          if (putResponse.ok) {
            const putResult = await putResponse.json()
            console.log('✅ PUT method worked:', putResult)
            updatedSettings = putResult
          } else {
            console.log('❌ PUT method also failed')
            // As last resort, just update local state
            const manualUpdate = { ...existingSettings[0], games_selected: true }
            setWeekSettings(manualUpdate)
            console.log('✅ Local state manually updated as fallback')
            return
          }
        }
      } else {
        console.log('⚠️ No existing week settings found, this should not happen')
      }
      
      // Update local state immediately to show UI changes
      if (updatedSettings && updatedSettings.length > 0) {
        setWeekSettings(updatedSettings[0])
        console.log('✅ Local week settings state updated')
      } else {
        // Ensure games_selected is true even if DB update unclear
        setWeekSettings(prev => prev ? { ...prev, games_selected: true } : null)
        console.log('✅ Local week settings forced to show games_selected: true')
      }

      // Update saved games state (temp selections are now saved)
      setSavedGames([...tempSelectedGames])
      console.log('✅ Temp selections moved to saved games')

      alert('Games saved successfully! 🏈')
      console.log('🎉 Save operation completed successfully')

    } catch (err: any) {
      console.error('Error saving games:', err)
      setError(`Save failed: ${err.message}`)
      console.log('❌ Games save failed, keeping current UI state')
    } finally {
      console.log('🏁 Save games operation finished')
      setLoading(false)
    }
  }

  const handleSpreadUpdate = (gameId: number, spread: number) => {
    setTempSelectedGames(prev => 
      prev.map(game => 
        game.id === gameId ? { ...game, spread } : game
      )
    )
    // Also update saved games if they exist (for games already saved)
    setSavedGames(prev => 
      prev.map(game => 
        game.id === gameId ? { ...game, spread } : game
      )
    )
  }

  const handleLockTimeUpdate = (gameId: number, lockTime: string) => {
    setTempSelectedGames(prev => 
      prev.map(game => 
        game.id === gameId ? { ...game, custom_lock_time: lockTime || undefined } : game
      )
    )
    // Also update saved games if they exist (for games already saved)
    setSavedGames(prev => 
      prev.map(game => 
        game.id === gameId ? { ...game, custom_lock_time: lockTime || undefined } : game
      )
    )
  }

  const handleUnsaveGames = async () => {
    try {
      setLoading(true)
      setError('')

      console.log('🗑️ Starting to unsave games with timeout protection...')

      try {
        // Check if deadline has passed
        if (weekSettings?.deadline && new Date() > new Date(weekSettings.deadline)) {
          throw new Error('Cannot unsave games after deadline has passed')
        }

        // Use direct API to unsave games (preserves games, only changes status)
        console.log('🔄 Unsaving games via direct API (preserving games and deadline)...')
        await unsaveGamesDirect(currentWeek, currentSeason)
        console.log('✅ Games unsaved successfully (games preserved)')

        // The direct API already updated the week settings, just update local state
        console.log('📊 Direct API already updated week settings')

        // Update local week settings state (preserve deadline)
        setWeekSettings(prev => prev ? { 
          ...prev, 
          games_selected: false,
          picks_open: false,
          games_locked: false
          // deadline is preserved by not updating it
        } : null)

        // Clear saved games from database (but keep temp selections for re-editing)
        setSavedGames([])
        console.log('✅ Cleared saved games - temp selections preserved for editing')

        // Sync temp selected games with available games to fix ID matching after unsave
        if (cfbGames.length > 0) {
          setTempSelectedGames(prev => {
            const synced = syncSelectedGamesWithAvailable(prev, cfbGames)
            console.log(`🔄 Post-unsave sync: Updated ${synced.length} temp selected games with correct IDs`)
            return synced
          })
        } else {
          console.log(`⚠️ No available games to sync with - keeping ${tempSelectedGames.length} temp selected games as-is`)
          // Keep tempSelectedGames as-is if no available games
        }

        alert('Games unsaved successfully! You can now make changes to your selection.')
        console.log('🎉 Unsave operation completed successfully - temp selections preserved for editing')

      } catch (error) {
        console.error('❌ Unsave operation failed:', error)
        throw error
      }

    } catch (err: any) {
      console.error('Error unsaving games:', err)
      setError(`Unsave failed: ${err.message}. Check if database indexes are applied.`)
    } finally {
      console.log('🏁 Unsave games operation finished')
      setLoading(false)
    }
  }

  const handleUpdateSettings = async (updates: Partial<WeekSettings>) => {
    try {
      setLoading(true)
      setError('')
      
      console.log('⚙️ Updating week settings via direct API...', updates)

      // Use direct API approach to avoid timeouts
      const supabaseUrl = ENV.SUPABASE_URL || 'https://zgdaqbnpgrabbnljmiqy.supabase.co'

      const updateResponse = await fetch(`${supabaseUrl}/rest/v1/week_settings?week=eq.${currentWeek}&season=eq.${currentSeason}`, {
        method: 'PATCH',
        headers: await getRestHeaders({ 'Prefer': 'return=representation' }),
        body: JSON.stringify(updates)
      })

      if (!updateResponse.ok) {
        const errorText = await updateResponse.text()
        console.error('❌ Settings update failed:', errorText)
        throw new Error(`Failed to update settings: ${updateResponse.status} - ${errorText}`)
      }

      clearWeekCache()
      const updatedSettings = await updateResponse.json()
      console.log('✅ Settings updated via direct API:', updatedSettings)

      // Update local state
      setWeekSettings(prev => prev ? { ...prev, ...updates } : null)
      console.log('✅ Local settings state updated')

    } catch (err: any) {
      console.error('❌ Error updating settings:', err)
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  console.log('🏛️ AdminDashboard - User state:', user)
  console.log('🏛️ AdminDashboard - User is admin:', user?.is_admin)

  if (!user) {
    console.log('❌ AdminDashboard - No user, redirecting to login')
    return <Navigate to="/login" replace />
  }

  if (!user.is_admin) {
    console.log('❌ AdminDashboard - User not admin, redirecting to home')
    return (
      <div className="min-h-screen bg-stone-50 flex items-center justify-center">
        <Card className="max-w-md">
          <CardContent className="p-6 text-center">
            <div className="text-4xl mb-4">🚫</div>
            <h3 className="text-lg font-semibold mb-2">Access Denied</h3>
            <p className="text-charcoal-600 mb-4">
              You need admin privileges to access this page.
            </p>
            <Link to="/">
              <Button>Back to Home</Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <Layout>
      {/* Page Header */}
      <div className="bg-pigskin-500 text-white py-6">
        <div className="container mx-auto px-4">
          <div className="text-center">
            <h1 className="text-2xl font-bold">Admin Dashboard</h1>
            <p className="text-pigskin-100">Week {currentWeek} • {currentSeason}</p>
          </div>
        </div>
      </div>

      <main className="container mx-auto px-4 py-8">
        {/* Navigation Tabs */}
        <div className="flex space-x-1 mb-8 bg-white p-1 rounded-lg shadow-sm">
          {([
            ['setup', '🏈 Week Setup'],
            ['weekreview', '✅ Week Review'],
            ['scores', '📡 Live Scores'],
            ['winners', '🏆 Season & Winners'],
            ['users', '👥 People'],
            ['notifications', '📧 Notifications'],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              onClick={() => setActiveTab(key)}
              className={`flex-1 px-4 py-2 text-sm font-medium rounded-md transition-colors ${
                activeTab === key
                  ? 'bg-pigskin-500 text-white'
                  : 'text-charcoal-600 hover:text-pigskin-700'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Error Display */}
        {error && (
          <Card className="mb-6 border-red-200">
            <CardContent className="p-4">
              <div className="flex items-center space-x-2 text-red-700">
                <span>⚠️</span>
                <span>{error}</span>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Tab Content */}
        {activeTab === 'setup' && (
          <div className="space-y-6">
            <h2 className="text-2xl font-bold text-pigskin-900">Week Setup</h2>

            {/* Season-level settings */}
            <SeasonSettingsAdmin />

            {/* Game selection */}
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold text-pigskin-900">Game Selection</h3>
              {cfbGames.length === 0 && (
                <Button onClick={fetchCFBGames} disabled={loading}>
                  {loading ? 'Loading...' : 'Load Available Games'}
                </Button>
              )}
            </div>

            {/* API Widgets */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <ApiStatusWidget
                season={currentSeason}
                week={gameSelectionWeek}
                onWeekChange={(week) => {
                  setGameSelectionWeek(week)
                  setCfbGames([])
                }}
              />
              <ApiQuotaWidget />
            </div>

            {cfbGames.some(g => (g as any).is_mock) && (
              <div className="p-4 bg-amber-50 border border-amber-300 text-amber-900 rounded-lg">
                <div className="font-semibold mb-1">⚠️ These are sample games, not the real slate</div>
                <div className="text-sm">
                  The CollegeFootballData API did not respond in time, so {cfbGames.length} placeholder
                  games are being shown. Do not save these — click "Load Available Games" again once the
                  API recovers. You need exactly {maxGames} real games to save a week.
                </div>
              </div>
            )}

            {cfbGames.length > 0 ? (
              <AdminGameSelector
                games={cfbGames}
                selectedGames={tempSelectedGames}
                onGameToggle={handleGameToggle}
                loading={loading}
                maxGames={maxGames}
              />
            ) : (
              <Card>
                <CardContent className="p-8 text-center">
                  <div className="text-4xl mb-4">🏈</div>
                  <h3 className="text-lg font-semibold mb-2">Load Games</h3>
                  <p className="text-charcoal-600 mb-4">
                    Click "Load Available Games" to fetch this week's college football games.
                  </p>
                </CardContent>
              </Card>
            )}

            {/* Week controls: deadline, open picks, lock times */}
            <WeekControls
              weekSettings={weekSettings}
              onUpdateSettings={handleUpdateSettings}
              onSaveGames={handleSaveGames}
              onUnsaveGames={handleUnsaveGames}
              onSpreadUpdate={handleSpreadUpdate}
              onLockTimeUpdate={handleLockTimeUpdate}
              selectedGames={tempSelectedGames}
              maxGames={maxGames}
              loading={loading}
              currentWeek={currentWeek}
              currentSeason={currentSeason}
            />
          </div>
        )}

        {activeTab === 'weekreview' && (
          <div className="space-y-6">
            <WeekReview season={currentSeason} initialWeek={activeWeek} seasonReady={!seasonLoading} />

            {/* Advanced pick tools (assign anon, duplicates, unsubmitted, hidden,
                pick-set management). Folded in from the old Pick Management tab;
                the common weekly actions live in the Week Review checklist above. */}
            <details className="bg-white border border-charcoal-100 rounded-lg">
              <summary className="cursor-pointer px-4 py-3 font-semibold text-pigskin-900">
                🛠️ Advanced pick tools — assign anonymous, duplicates, unsubmitted, hidden
              </summary>
              <div className="p-4 border-t border-charcoal-100">
                <PickManagement currentWeek={activeWeek || currentWeek} currentSeason={currentSeason} />
              </div>
            </details>
          </div>
        )}

        {activeTab === 'scores' && (
          <LiveDashboard season={currentSeason} initialWeek={activeWeek} />
        )}

        {activeTab === 'winners' && (
          <div className="space-y-6">
            <h2 className="text-2xl font-bold text-pigskin-900">Season &amp; Winners</h2>
            <SeasonCloseout season={currentSeason} />
            <BestFinishConfig season={currentSeason} />
            <SeasonWinnersAdmin season={currentSeason} />
            <BracketWinnersAdmin season={currentSeason} />
          </div>
        )}

        {activeTab === 'users' && (
          <div className="space-y-6">
            <h2 className="text-2xl font-bold text-pigskin-900">People</h2>
            <UserManagement />
          </div>
        )}

        {activeTab === 'notifications' && (
          <div className="space-y-6">
            <h2 className="text-2xl font-bold text-pigskin-900">Email Center</h2>
            <AdminNotifications
              currentWeek={currentWeek}
              currentSeason={currentSeason}
            />
            <PreseasonSequence season={currentSeason} />
            <div id="email-designs" className="scroll-mt-4">
              <EmailDesigns season={currentSeason} />
            </div>
          </div>
        )}
      </main>
    </Layout>
  )
}