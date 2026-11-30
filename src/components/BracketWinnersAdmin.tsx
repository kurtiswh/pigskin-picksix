import { useState, useEffect, useMemo, useCallback } from 'react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Input } from '@/components/ui/input'
import { Trophy, Save, X, Check } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { WinnersService } from '@/services/winnersService'
import { getPayoutStructure } from '@/types/winners'

interface BracketWinnersAdminProps {
  season: number
  /** Called after a successful save, so a screen that embeds this can refresh. */
  onSaved?: () => void
}

interface Player {
  id: string
  display_name: string
}

const PAGE_SIZE = 1000

/**
 * Every player marked Paid for the season, by name.
 *
 * Read through the payment's own foreign key, one request per 1,000 rows. This
 * used to fetch the paid ids and then ask for `users?id=in.(...)` with every id
 * in the web address. At 663 players that address was 25,951 characters, the
 * API answered 400, and both lists came up empty. A list of ids in a URL grows
 * with the league; a join does not.
 */
async function loadPaidPlayers(season: number): Promise<Player[]> {
  const byId = new Map<string, string>()

  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from('leaguesafe_payments')
      .select('user_id, users!leaguesafe_payments_user_id_fkey!inner(id, display_name)')
      .eq('season', season)
      .eq('status', 'Paid')
      .order('id')
      .range(from, from + PAGE_SIZE - 1)

    if (error) throw error

    for (const row of data ?? []) {
      // A payment belongs to one player, so this arrives as an object. The
      // generated types call it an array; accept either.
      const joined = (row as { users: Player | Player[] | null }).users
      const player = Array.isArray(joined) ? joined[0] : joined
      if (player?.id) byId.set(player.id, player.display_name || '(no name)')
    }

    if (!data || data.length < PAGE_SIZE) break
  }

  return [...byId]
    .map(([id, display_name]) => ({ id, display_name }))
    .sort((a, b) => a.display_name.localeCompare(b.display_name, undefined, { sensitivity: 'base' }))
}

/** A saved winner who is not in the paid list still has to show by name. */
async function loadPlayersById(ids: string[]): Promise<Player[]> {
  if (ids.length === 0) return []
  const { data, error } = await supabase
    .from('public_user_profiles')
    .select('id, display_name')
    .in('id', ids)
  if (error) throw error
  return (data ?? []).map(u => ({ id: u.id, display_name: u.display_name || '(no name)' }))
}

interface PlayerPickerProps {
  label: string
  players: Player[]
  value: string
  /** The player chosen in the other slot, who cannot be chosen here as well. */
  taken: string
  disabled: boolean
  onChange: (id: string) => void
}

function PlayerPicker({ label, players, value, taken, disabled, onChange }: PlayerPickerProps) {
  const [query, setQuery] = useState('')
  const selected = players.find(p => p.id === value)

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase()
    return players.filter(p => p.id !== taken && (!q || p.display_name.toLowerCase().includes(q)))
  }, [players, query, taken])

  return (
    <div>
      <div className="block text-sm font-medium text-charcoal-700 mb-2">{label}</div>

      {/* What will be saved, shown apart from the list so a search can't hide it. */}
      <div
        className={`flex items-center justify-between gap-2 rounded-md border px-3 py-2 mb-2 ${
          selected ? 'border-pigskin-300 bg-pigskin-50' : 'border-dashed border-gray-300 bg-gray-50'
        }`}
      >
        <span className={selected ? 'font-semibold text-pigskin-900' : 'text-charcoal-500'}>
          {selected ? selected.display_name : 'No one selected'}
        </span>
        {selected && (
          <button
            type="button"
            onClick={() => onChange('')}
            disabled={disabled}
            className="text-charcoal-500 hover:text-red-600 disabled:opacity-50"
            aria-label={`Clear ${label}`}
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <Input
        type="search"
        placeholder="Search by name..."
        value={query}
        onChange={e => setQuery(e.target.value)}
        disabled={disabled}
        className="mb-2"
      />

      <div
        role="listbox"
        aria-label={label}
        className="h-56 overflow-y-auto rounded-md border border-gray-300 bg-white"
      >
        {matches.length === 0 ? (
          <div className="p-3 text-sm text-charcoal-500">
            {players.length === 0 ? 'No paid players found for this season.' : 'No player matches that search.'}
          </div>
        ) : (
          matches.map(player => {
            const isSelected = player.id === value
            return (
              <button
                key={player.id}
                type="button"
                role="option"
                aria-selected={isSelected}
                disabled={disabled}
                onClick={() => onChange(player.id)}
                className={`flex w-full items-center justify-between px-3 py-1.5 text-left text-sm disabled:opacity-50 ${
                  isSelected ? 'bg-pigskin-600 text-white' : 'hover:bg-pigskin-50 text-charcoal-800'
                }`}
              >
                <span>{player.display_name}</span>
                {isSelected && <Check className="w-4 h-4 flex-shrink-0" />}
              </button>
            )
          })
        )}
      </div>

      <div className="mt-1 text-xs text-charcoal-500">
        {query.trim() ? `${matches.length} of ${players.length} players` : `${players.length} paid players`}
      </div>
    </div>
  )
}

export default function BracketWinnersAdmin({ season, onSaved }: BracketWinnersAdminProps) {
  const payouts = getPayoutStructure(season)
  const [players, setPlayers] = useState<Player[]>([])
  const [bracketWinner, setBracketWinner] = useState('')
  const [bracketSecond, setBracketSecond] = useState('')
  // What the database holds, to tell an unsaved change from a saved one.
  const [saved, setSaved] = useState({ winner: '', second: '' })
  const [loading, setLoading] = useState(true)
  // Saving while the load has failed would write two blanks over real winners.
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const loadData = useCallback(async () => {
    try {
      setLoading(true)
      setLoaded(false)
      setError('')

      const [paid, winners] = await Promise.all([
        loadPaidPlayers(season),
        WinnersService.getSeasonWinners(season),
      ])

      const winner = winners?.bracket_winner_user_id || ''
      const second = winners?.bracket_second_user_id || ''

      const known = new Set(paid.map(p => p.id))
      const missing = [winner, second].filter(id => id && !known.has(id))
      const extra = await loadPlayersById(missing)

      setPlayers(
        [...paid, ...extra].sort((a, b) =>
          a.display_name.localeCompare(b.display_name, undefined, { sensitivity: 'base' })
        )
      )
      setBracketWinner(winner)
      setBracketSecond(second)
      setSaved({ winner, second })
      setLoaded(true)
    } catch (err: any) {
      console.error('[BracketWinnersAdmin] Failed to load:', err)
      setError(`Could not load the player list: ${err?.message || 'unknown error'}`)
    } finally {
      setLoading(false)
    }
  }, [season])

  useEffect(() => {
    loadData()
  }, [loadData])

  const dirty = bracketWinner !== saved.winner || bracketSecond !== saved.second

  const handleSave = async () => {
    if (bracketWinner && bracketWinner === bracketSecond) {
      setError('The winner and the runner-up cannot be the same player.')
      return
    }
    try {
      setSaving(true)
      setMessage('')
      setError('')

      await WinnersService.updateBracketWinners(season, bracketWinner || null, bracketSecond || null)

      // Read it back rather than assume: the message below claims it is saved.
      const winners = await WinnersService.getSeasonWinners(season)
      const winner = winners?.bracket_winner_user_id || ''
      const second = winners?.bracket_second_user_id || ''
      setSaved({ winner, second })
      setBracketWinner(winner)
      setBracketSecond(second)

      setMessage('Bracket winners saved. They now show on the Winners tab.')
      setTimeout(() => setMessage(''), 5000)
      onSaved?.()
    } catch (err: any) {
      console.error('[BracketWinnersAdmin] Failed to save:', err)
      setError(`Not saved: ${err?.message || 'unknown error'}`)
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <Card>
        <CardContent className="p-8 text-center">
          <div className="text-charcoal-600">Loading...</div>
        </CardContent>
      </Card>
    )
  }

  return (
    <Card className="border-orange-200">
      <CardHeader className="bg-orange-50/50">
        <div className="flex items-center gap-2">
          <Trophy className="w-5 h-5 text-orange-600" />
          <CardTitle className="text-lg">Bracket Winners - Season {season}</CardTitle>
        </div>
      </CardHeader>
      <CardContent className="p-6 space-y-4">
        {message && (
          <Alert className="bg-green-50 border-green-200">
            <AlertDescription className="text-green-800">{message}</AlertDescription>
          </Alert>
        )}

        {error && (
          <Alert className="bg-red-50 border-red-200">
            <AlertDescription className="text-red-800">
              {error}
              {!loaded && (
                <Button onClick={loadData} variant="outline" size="sm" className="ml-3">
                  Try again
                </Button>
              )}
            </AlertDescription>
          </Alert>
        )}

        {loaded && (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <PlayerPicker
                label={`Bracket Winner (1st place, ${payouts.bracket_winner}%)`}
                players={players}
                value={bracketWinner}
                taken={bracketSecond}
                disabled={saving}
                onChange={setBracketWinner}
              />
              <PlayerPicker
                label={`Bracket Runner-up (2nd place, ${payouts.bracket_second}%)`}
                players={players}
                value={bracketSecond}
                taken={bracketWinner}
                disabled={saving}
                onChange={setBracketSecond}
              />
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-4 border-t">
              <Button
                onClick={handleSave}
                disabled={saving || !dirty}
                className="bg-pigskin-600 hover:bg-pigskin-700"
              >
                <Save className="w-4 h-4 mr-2" />
                {saving ? 'Saving...' : 'Save Bracket Winners'}
              </Button>

              {dirty && (
                <>
                  <Button
                    onClick={() => {
                      setBracketWinner(saved.winner)
                      setBracketSecond(saved.second)
                    }}
                    variant="outline"
                    disabled={saving}
                  >
                    Undo changes
                  </Button>
                  <span className="text-sm font-medium text-orange-700">Not saved yet</span>
                </>
              )}
            </div>

            <div className="mt-4 p-3 bg-yellow-50 border border-yellow-200 rounded-lg">
              <div className="text-sm text-yellow-800">
                <div className="font-semibold mb-1">Note:</div>
                <div>• The bracket is run outside the site, so its two winners are entered here by hand</div>
                <div>• Point, Lock, Best Finish and weekly winners are calculated automatically</div>
                <div>• Nothing changes until you press Save. Saved winners show on the Winners tab</div>
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}
