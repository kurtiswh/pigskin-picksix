import { supabase } from '@/lib/supabase'
import { REGULAR_SEASON_WEEKS, RULES_SEASON } from '@/lib/league'
import type {
  PlayerRecap, SeasonLeague, SeasonResults, SeasonState, SeasonStatus,
} from '@/templates/seasonRecap'

export type {
  PlayerRecap, SeasonLeague, SeasonResults, SeasonState, SeasonStatus,
  PointPlace, LockPlace, WeeklyResult, ResultNote, TeamLine, PlayerWeek, LeagueStats,
} from '@/templates/seasonRecap'
export {
  describeSeasonStatus, formatDay, formatStamp, ordinal, num, tidyRecord, recordOf,
} from '@/templates/seasonRecap'

/**
 * Season-level settings and the closeout (migration 266).
 *
 * The last week of a season lives in season_settings so an admin can set it and
 * the database can read it. It used to be a constant, which is why the admin
 * pages rolled on to a Week 14 that 2026 does not have.
 */

export interface SeasonSettings {
  season: number
  last_week: number
  finalized_at: string | null
  appeals_close_on: string | null
  paid_out_at: string | null
}

/** What a season plays when nobody has said otherwise. Mirrors season_last_week() in SQL. */
export function defaultLastWeek(season: number): number {
  if (season === RULES_SEASON) return REGULAR_SEASON_WEEKS
  return season >= 2026 ? 13 : 14
}

const settingsCache = new Map<number, Promise<SeasonSettings | null>>()

/** Fired on `window` after an admin changes a season's settings or state. */
export const SEASON_SETTINGS_CHANGED = 'pp6:season-settings-changed'

export function clearSeasonSettingsCache(season?: number) {
  if (season == null) settingsCache.clear()
  else settingsCache.delete(season)
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(SEASON_SETTINGS_CHANGED))
}

export function getSeasonSettings(season: number): Promise<SeasonSettings | null> {
  let hit = settingsCache.get(season)
  if (!hit) {
    hit = (async () => {
      const { data, error } = await supabase
        .from('season_settings')
        .select('season, last_week, finalized_at, appeals_close_on, paid_out_at')
        .eq('season', season)
        .maybeSingle()
      if (error) throw error
      return (data as SeasonSettings | null) ?? null
    })()
    // A failed read must not be remembered as the answer.
    hit.catch(() => settingsCache.delete(season))
    settingsCache.set(season, hit)
  }
  return hit
}

/** The season's last week. Falls back to the default rather than failing a page over it. */
export async function getLastWeek(season: number): Promise<number> {
  try {
    const settings = await getSeasonSettings(season)
    return settings?.last_week ?? defaultLastWeek(season)
  } catch (err) {
    console.warn('[season] last week unavailable, using the default:', err)
    return defaultLastWeek(season)
  }
}

export function statusOf(settings: SeasonSettings | null): SeasonStatus {
  const state: SeasonState = settings?.paid_out_at
    ? 'paid_out'
    : settings?.finalized_at ? 'final_pending_payout' : 'in_progress'
  return {
    state,
    finalized_at: settings?.finalized_at ?? null,
    appeals_close_on: settings?.finalized_at ? settings?.appeals_close_on ?? null : null,
    paid_out_at: settings?.paid_out_at ?? null,
  }
}

// ── Closeout (admin) ────────────────────────────────────────────────────────

export interface CloseoutWeek {
  week: number
  games_selected: boolean
  published: boolean
}

export interface Closeout {
  season: number
  last_week: number
  last_week_is_set: boolean
  state: SeasonState
  settings: SeasonSettings | null
  weeks: CloseoutWeek[]
  results: SeasonResults
  recap: {
    built_at: string | null
    published_at: string | null
    email_queued_at: string | null
    note: string | null
    players: number
  } | null
}

async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw error
  return data as T
}

export const loadCloseout = (season: number) =>
  call<Closeout>('season_closeout', { p_season: season })

export async function setLastWeek(season: number, lastWeek: number): Promise<void> {
  await call('set_season_last_week', { p_season: season, p_last_week: lastWeek })
  clearSeasonSettingsCache(season)
}

export async function finalizeSeason(season: number, appealsCloseOn: string | null): Promise<void> {
  await call('finalize_season', { p_season: season, p_appeals_close_on: appealsCloseOn })
  clearSeasonSettingsCache(season)
}

export async function reopenSeason(season: number): Promise<void> {
  await call('reopen_season', { p_season: season })
  clearSeasonSettingsCache(season)
}

export async function setAppealsClose(season: number, day: string | null): Promise<void> {
  await call('set_season_appeals_close', { p_season: season, p_appeals_close_on: day })
  clearSeasonSettingsCache(season)
}

export async function markPaidOut(season: number, paid: boolean): Promise<void> {
  await call('mark_season_paid_out', { p_season: season, p_paid: paid })
  clearSeasonSettingsCache(season)
}

export const buildRecap = (season: number) =>
  call<{ players: number; built_at: string }>('build_season_recap', { p_season: season })

export const saveRecapNote = (season: number, note: string) =>
  call('save_season_recap_note', { p_season: season, p_note: note })

export const publishRecap = (season: number, publish: boolean) =>
  call('publish_season_recap', { p_season: season, p_publish: publish })

// ── Recap ───────────────────────────────────────────────────────────────────

export interface SeasonRecap {
  available: boolean
  season: number
  status: SeasonStatus
  published?: boolean
  built_at?: string
  league?: SeasonLeague
  note?: string | null
  me?: PlayerRecap | null
  viewer_is_admin?: boolean
}

/** A player's recap. `asUserId` is honoured for admins only; the database checks. */
export const getSeasonRecap = (season: number, asUserId?: string | null) =>
  call<SeasonRecap>('get_season_recap', { p_season: season, p_user_id: asUserId ?? null })

export interface RecapPlayerRef {
  user_id: string
  display_name: string
  played: boolean
}

/** Everyone with a recap, for the admin's "view as" picker. Admins only, by row security. */
export async function listRecapPlayers(season: number): Promise<RecapPlayerRef[]> {
  const { data, error } = await supabase
    .from('season_recap_players')
    .select('user_id, display_name:summary->>display_name, played:summary->played')
    .eq('season', season)
    .order('user_id')
    .range(0, 4999)
  if (error) throw error
  return ((data ?? []) as unknown as { user_id: string; display_name: string | null; played: boolean | null }[])
    .map(row => ({ user_id: row.user_id, display_name: row.display_name || '(no name)', played: row.played !== false }))
    .sort((a, b) => a.display_name.localeCompare(b.display_name, undefined, { sensitivity: 'base' }))
}

// ── Recap email (migration 267; not switched on until it is approved) ───────

/** PostgREST's "no such function" codes: the email half has not been deployed yet. */
export function isNotDeployed(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null
  return e?.code === 'PGRST202' || e?.code === '42883' ||
    /could not find the function|does not exist/i.test(e?.message || '')
}

export const queueSeasonRecapTest = (season: number, toEmail: string, asUserId: string | null) =>
  call<{ job_id: string; send_token: string }>('queue_season_recap_test', {
    p_season: season, p_to_email: toEmail, p_user_id: asUserId,
  })

export const queueSeasonRecapEmails = (season: number) =>
  call<{ queued: number }>('queue_season_recap_emails', { p_season: season })

export const seasonRecapSendProgress = (season: number) =>
  call<{ sent: number; failed: number; pending: number; total: number }>('season_recap_send_progress', { p_season: season })
