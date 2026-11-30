import { useEffect, useMemo, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import Layout from '@/components/Layout'
import SeasonRecapView, { SeasonStatusBadge } from '@/components/SeasonRecapView'
import { useAuth } from '@/hooks/useAuth'
import { useCurrentSeason } from '@/hooks/useCurrentSeason'
import {
  getSeasonRecap, listRecapPlayers,
  type SeasonRecap, type RecapPlayerRef,
} from '@/services/seasonService'

/**
 * /season-recap and /season-recap/:season
 *
 * A player's own season on top, the league's final results underneath. Players
 * see it once an admin publishes it. An admin sees the draft as soon as it is
 * built and can look at it as any player (?player=<id>), which is how the
 * commissioner checks it before it goes out.
 */
export default function SeasonRecapPage() {
  const { season: seasonParam } = useParams()
  const [params, setParams] = useSearchParams()
  const { user, loading: authLoading } = useAuth()
  const { activeSeason, loading: seasonLoading } = useCurrentSeason()

  const season = seasonParam && /^\d{4}$/.test(seasonParam) ? Number(seasonParam) : activeSeason
  const viewAs = params.get('player')

  const [recap, setRecap] = useState<SeasonRecap | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [players, setPlayers] = useState<RecapPlayerRef[]>([])
  const [search, setSearch] = useState('')

  useEffect(() => {
    // Wait for the real season and the session: asking as "nobody" first would
    // flash the signed-out version at a signed-in player.
    if (authLoading || (!seasonParam && seasonLoading)) return
    let stale = false
    setLoading(true)
    setError('')
    getSeasonRecap(season, viewAs)
      .then(data => { if (!stale) setRecap(data) })
      .catch(err => { if (!stale) setError(err?.message || 'Could not load the season recap') })
      .finally(() => { if (!stale) setLoading(false) })
    return () => { stale = true }
  }, [season, viewAs, user?.id, authLoading, seasonLoading, seasonParam])

  const isAdmin = !!recap?.viewer_is_admin
  useEffect(() => {
    if (!isAdmin) return
    let stale = false
    listRecapPlayers(season)
      .then(list => { if (!stale) setPlayers(list) })
      .catch(err => console.warn('[SeasonRecapPage] player list unavailable:', err))
    return () => { stale = true }
  }, [isAdmin, season])

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return []
    return players.filter(p => p.display_name.toLowerCase().includes(q)).slice(0, 8)
  }, [players, search])

  const viewingName = viewAs ? players.find(p => p.user_id === viewAs)?.display_name : null
  // Whose row to mark in the standings: the player being looked at.
  const highlightId = viewAs || user?.id || null

  return (
    <Layout>
      <div className="container mx-auto px-4 py-8 max-w-4xl">
        <div className="text-center mb-8">
          <div className="text-4xl mb-2">🏆</div>
          <h1 className="text-4xl font-extrabold tracking-wide text-pigskin-900 uppercase">{season} Season Recap</h1>
          {recap && (
            <div className="mt-3 flex justify-center">
              <SeasonStatusBadge status={recap.status} season={season} />
            </div>
          )}
        </div>

        {loading && <div className="text-center text-charcoal-500 py-16">Loading the recap...</div>}

        {!loading && error && (
          <div className="rounded-lg border border-[#f2c9d1] bg-[#fbe9ec] p-4 text-[#d1495b] text-sm">⚠️ {error}</div>
        )}

        {!loading && !error && recap && !recap.available && (
          <div className="rounded-xl border border-[#e7e2da] bg-white p-8 text-center">
            <div className="text-lg font-bold text-pigskin-900">The {season} recap is not posted yet</div>
            <p className="text-charcoal-600 mt-2">
              {recap.status.state === 'in_progress'
                ? 'The season is still being scored. The recap goes up once the results are final.'
                : 'The results are final and the recap is on its way.'}
            </p>
            <Link to="/leaderboard" className="inline-block mt-4 underline font-semibold text-pigskin-700">See the leaderboard</Link>
          </div>
        )}

        {!loading && !error && recap?.available && (
          <>
            {isAdmin && (
              <div className="rounded-lg border border-[#ecd596] bg-[#fdf3d7] p-4 mb-6 text-sm text-[#5c4508]">
                <div className="font-bold">
                  {recap.published
                    ? 'Admin view. This recap is published: players can see their own.'
                    : 'Draft. Only admins can see this until the recap is published.'}
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span>See it as another player:</span>
                  <div className="relative">
                    <input type="search" value={search} onChange={e => setSearch(e.target.value)}
                      placeholder="Search by name..."
                      className="border border-[#d9c587] rounded-md px-2 py-1 bg-white text-charcoal-800 w-56" />
                    {matches.length > 0 && (
                      <div className="absolute z-10 mt-1 w-72 rounded-md border border-[#e7e2da] bg-white shadow-lg">
                        {matches.map(p => (
                          <button key={p.user_id} type="button"
                            onClick={() => { setParams({ player: p.user_id }); setSearch('') }}
                            className="block w-full text-left px-3 py-1.5 hover:bg-[#faf8f4] text-charcoal-800">
                            {p.display_name}{!p.played && <span className="text-charcoal-400"> (no picks)</span>}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  {viewAs && (
                    <>
                      <span>Showing <b>{viewingName || 'another player'}</b>.</span>
                      <button type="button" onClick={() => setParams({})} className="underline font-semibold">Back to mine</button>
                    </>
                  )}
                </div>
              </div>
            )}
            <SeasonRecapView recap={recap} myUserId={highlightId} signedIn={!!user} />
          </>
        )}
      </div>
    </Layout>
  )
}
