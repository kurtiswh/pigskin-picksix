# Pigskin Pick Six Pro - Claude Context

## Project Overview

Pigskin Pick Six Pro is a modern, mobile-first college football pick 'em contest platform. Players select 6 games against the spread each week, with one "Lock" pick for double points. The platform features live scoring, season-long leaderboards, and comprehensive admin tools.

**Key Features:**
- Smart pick system (6 games ATS + 1 Lock pick)
- Live scoring with 20/10/0 point system
- Season-long + "Best Finish" (weeks 11-14) championships
- Admin tools for game selection and league management
- LeagueSafe integration for payment tracking
- AI-powered weekly insights

## Technology Stack

- **Frontend**: React 18 + TypeScript + Vite
- **Styling**: Tailwind CSS with custom Pigskin Pick Six branding
- **UI Components**: shadcn/ui with sports theming
- **Backend**: Supabase (PostgreSQL + Auth + Realtime)
- **External APIs**: CollegeFootballData.com (free tier)
- **Deployment**: Cloudflare Workers (auto-deploys on push to `main`; `npm run deploy` for manual)
- **Local Development**: Supabase CLI with local database

## Development Commands

```bash
# Start development server (http://localhost:5173)
npm run dev

# Production build
npm run build

# Preview production build
npm run preview

# Run ESLint
npm run lint

# Local Supabase development (if configured)
npx supabase start
npx supabase stop
npx supabase status
```

## Environment Setup

### Required Environment Variables
```env
VITE_SUPABASE_URL=your_supabase_project_url
VITE_SUPABASE_ANON_KEY=your_supabase_anon_key
VITE_CFBD_API_KEY=your_cfbd_api_key_here
```

### Database Setup
1. Create Supabase project
2. Run schema from `database/schema.sql`
3. Apply migrations from `database/migrations/` in order
4. Enable RLS policies (already included in schema)

### Local Development
- Supabase CLI configured in `supabase/config.toml`
- Local dev runs on port 54321 (API), 54322 (DB), 54323 (Studio)
- Uses PostgreSQL 17

## Project Structure

```
src/
├── components/          # Reusable UI components
│   ├── ui/             # shadcn/ui base components
│   ├── GameCard.tsx    # Individual game display
│   ├── LeaderboardTable.tsx
│   ├── UserManagement.tsx
│   └── ...
├── pages/              # Route components
│   ├── HomePage.tsx
│   ├── PickSheetPage.tsx
│   ├── LeaderboardPage.tsx
│   ├── AdminDashboard.tsx
│   └── ...
├── services/           # Business logic
│   ├── collegeFootballApi.ts  # CFBD API integration
│   ├── leaderboardService.ts  # Scoring calculations
│   ├── scoreCalculation.ts    # Point calculations
│   └── ...
├── hooks/              # Custom React hooks
│   └── useAuth.tsx     # Authentication logic
├── lib/                # Utilities and config
│   ├── supabase.ts     # Supabase client + types
│   ├── env.ts          # Environment variables
│   └── utils.ts        # General utilities
└── types/              # TypeScript definitions
    └── index.ts        # Core types
```

## Database Schema

### Core Tables
- **users**: User profiles (extends Supabase auth.users)
- **games**: Weekly game slate with spreads and scores
- **picks**: User selections with Lock picks and results
- **anonymous_picks**: System for handling picks before user assignment
- **week_settings**: Admin controls for each week
- **leaguesafe_payments**: Payment tracking integration
- **blog_posts**: Content management for weekly insights

### Key Features
- Row Level Security (RLS) enabled on all tables
- Automatic user profile creation via database triggers
- Real-time subscriptions for live updates
- Performance indexes for leaderboard queries

## Common Development Tasks

### Adding New Features
1. Check existing patterns in similar components
2. Update TypeScript types in `src/types/`
3. Follow existing naming conventions (camelCase for variables, PascalCase for components)
4. Use existing UI components from `src/components/ui/`
5. Implement proper error handling and loading states

### Database Changes
1. Create migration file in `database/migrations/`
2. Test locally with Supabase CLI
3. Update TypeScript types in `src/lib/supabase.ts`
4. Apply to production Supabase project

### Authentication Flow
- Uses Supabase Auth with email/password
- User profiles auto-created via database trigger
- Admin permissions controlled via `is_admin` flag
- Magic links supported for password reset

### Weekly Reconciliation

Each week, after scoring and before Approve & Publish, reconcile the entry register against
the picks being scored: paid entries that are not being scored, scored entries with no
payment, duplicate pick sheets, untied anonymous entries. Runbook:
[`docs/WEEKLY_RECONCILIATION.md`](docs/WEEKLY_RECONCILIATION.md).

Anything that turns an email address into an account must call
`find_user_id_for_email(email, season)` rather than querying `users` directly — it reads
`user_emails` and prior payments and skips merged tombstones. Querying `users.email` /
`users.leaguesafe_email` alone is what split 23 players into a paid account and a playing
account in 2026.

### Closing Out a Season

The year-end steps are the last steps of the last week: Week Review shows a "Close out the
season" card when the week on screen is the season's last week, and the same card is on
Admin > Season & Winners. Database side: migrations 266 (closeout, recap snapshot) and 267
(recap email).

- **The last week is a setting, not a constant.** `season_settings.last_week`, changed in the
  closeout card and read through `getLastWeek(season)` / `useLastWeek(season)` in the client and
  `season_last_week(season)` in SQL. `REGULAR_SEASON_WEEKS` in `src/lib/league.ts` is only the
  fallback for a season nobody has configured.
- **A season has three states**, each set by one button: in progress, then **final, pending
  payout** (`finalize_season`: stores the winners in `season_winners` and starts the appeal
  period), then **paid out** (`mark_season_paid_out`: official). `reopen_season` undoes "final"
  until the season is paid out.
- **`season_results(season)` is the one place prizes are worked out**, by the tiebreaks on the
  Rules page, with a note for every tie that touched a prize. The closeout card, the stored
  winners and the recap all come from it. One exception: until a season is final, the public
  Winners tab still works its winners out in the client (`winnersService`), so a tiebreak
  changed in one has to be changed in the other.
- **The recap is a snapshot.** `build_season_recap` writes one row per paid player
  (`season_recap_players`) and the league results (`season_recaps`) from the leaderboard views.
  The page (`/season-recap`) and the email both read the snapshot, so they cannot disagree.
  Players see it only once it is published. No dollar amounts appear in either.

### Testing
- No formal test framework currently configured
- Test manually with development server
- Use Supabase local development for testing database changes
- Performance testing scripts in `scripts/`

## Brand Guidelines

**Colors:**
- Primary (Pigskin Brown): `#4B3621`
- Accent (Goal-Post Gold): `#C9A04E`
- Background: `#F8F7F3`
- Cards: Dark charcoal for contrast

**Tone:** Energetic, sporty, professional

## Security Notes

- All tables use Row Level Security (RLS)
- Users can only access their own picks before deadlines
- Admin-only access for game management and scoring
- API keys properly scoped (CFBD is read-only)
- No sensitive data in client-side code

## Performance Considerations

- Database indexes on frequently queried columns (week, season, user_id)
- Supabase Realtime limited to 10 events/second
- Image optimization for team logos
- Lazy loading for large leaderboard tables

## Deployment

**Cloudflare Workers** (`wrangler.toml`, worker `pigskin-pick-six`, serving `dist` as an
assets-only Worker with SPA fallback):
- **Pushing to `main` deploys.** `.github/workflows/deploy.yml` builds and runs
  `wrangler deploy` on every push to `main`, and can also be run by hand from the Actions
  tab (`workflow_dispatch`). It needs five repository secrets: `CLOUDFLARE_API_TOKEN`,
  `CLOUDFLARE_ACCOUNT_ID`, and the three `VITE_*` values.
- `npm run deploy` = `vite build && wrangler deploy` still works from a laptop and ships the
  same thing. Use it when CI is unavailable; otherwise prefer the workflow, which cannot
  forget the env vars.
- **The Cloudflare token needs TWO policies**, and this is not obvious. `wrangler deploy`
  reads `/accounts/{id}/workers/subdomain`, an account-level setting, so a token scoped only
  to the `pigskin-pick-six` Worker fails with `Authentication error [code: 10000]` even
  though it can write the Worker itself. The token (an account-owned one, under Manage
  Account > Account API Tokens, NOT the user tokens under /profile/api-tokens) carries:
  - Specified Workers > `pigskin-pick-six` > **Editor** (the write access)
  - Entire Account > Workers > **Metadata Read-only** (the account-level read)
  Editing a token's policies does not change its value, so the `CLOUDFLARE_API_TOKEN` secret
  does not need updating when you adjust its permissions.
- **Rotating a `VITE_*` secret does not deploy anything.** Those values are compiled into the
  bundle at build time, and changing a secret is not a push, so nothing rebuilds. Run the
  workflow by hand from the Actions tab to bake a rotated value in.
- The workflow refuses to ship a bundle with no injected `VITE_SUPABASE_URL` value. `env.ts`
  has no fallbacks, so a build without the vars produces a site that loads and talks to
  nowhere. Note that several components hardcode the project's `supabase.co` host, so the
  presence of that host proves nothing about the build — check for the inlined value.
- Verify a deploy by comparing the `assets/index-<hash>.js` in local `dist/index.html`
  against the hash served by pigskinpicksix.com. Allow a minute for the Cloudflare edge to
  revalidate the root HTML before concluding it failed; the workflow does this for you.
- `VITE_*` variables are baked in at build time (from `.env` locally, from repository
  secrets in CI), so the build needs them present.

**Environment Variables for Production:**
- Set all VITE_ prefixed variables in deployment platform
- Supabase production URLs and keys
- CFBD API key for live data

## Troubleshooting

### Common Issues
- **RLS Policy Errors**: Check user authentication and table policies
- **API Rate Limits**: CFBD has generous limits, monitor usage
- **Build Errors**: Usually TypeScript type mismatches
- **Auth Issues**: Check Supabase project settings and redirect URLs

### Debug Tools
- Supabase Studio for database inspection
- Browser dev tools for client-side debugging
- Network tab for API call monitoring
- Authentication debugger component available

## AI Context Notes

This is a sports betting/fantasy sports application built for entertainment purposes. The platform handles:
- Game predictions (not real money betting)
- League management and administration
- User-generated content (picks and preferences)
- Payment tracking via LeagueSafe (third-party escrow)
- Automated scoring and leaderboards

The codebase follows React best practices with TypeScript for type safety and Supabase for backend services.