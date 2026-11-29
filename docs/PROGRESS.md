# Muster — Progress Tracker

The single place to check **what is built, what is in progress and what is left**.
Requirement IDs (FR-x.y, BR-x, PER-x …) refer to `Muster_Scope_Document.docx`.
Rules and decisions: [IMPORTANT_NOTES.md](IMPORTANT_NOTES.md).

Status legend: ✅ done · 🟡 in progress · ⬜ not started · ⏸ deferred (reason given)

_Last updated: 2026-11-29_

---

## Current focus

Modules 1 and 2 are built and tested. **Next: Modules 3 + 4 together — projects, tasks and the pipeline engine.**

## Phases

| Phase | Scope | Status |
|---|---|---|
| 0. Foundation | Monorepo, DB + migrations, auth, organizations, invitations | ✅ (deploy to Oracle VM pending, done at pilot time) |
| 1. Tasks and Time | Modules 2, 3, 4, 5, 6, 7 (v1), 12 (basic) | 🟡 Module 2 done |
| Pilot 1 | Own team, one project | ⬜ |
| 2. Presence | Modules 8, 9, 10, 12 | ⬜ |
| 3. Meetings | Module 11 (LiveKit) | ⬜ |
| 4. Insights and Import | Modules 7 (full), 13, 14 (part) | ⬜ |
| 5. Launch | Security review, billing, landing page | ⬜ |
| 6. Mobile and Integrations | Expo app, webhooks, Slack | ⬜ |

## Modules

| # | Module | Status |
|---|---|---|
| 1 | Organization, Authentication and Onboarding | ✅ (Google sign-in ⏸) |
| 2 | Roles, Teams and Hierarchy | ✅ (role-change notifications wait for Module 12) |
| 3 | Projects and Task Management | ⬜ |
| 4 | Workflow Pipeline Engine | ⬜ |
| 5 | Time Tracking | ⬜ |
| 6 | Bug Reports (BTR) | ⬜ |
| 7 | Supervisor Dashboard and Live Board | ⬜ |
| 8 | Rooms and Access Control | ⬜ |
| 9 | Presence and Status | ⬜ |
| 10 | Roll Call and Attendance | ⬜ |
| 11 | Meetings | ⬜ |
| 12 | Notifications and Activity | ⬜ |
| 13 | Performance Insights and Reports | ⬜ |
| 14 | Administration, Audit and Data Import | ⬜ |

---

## Module 1 detail

| FR | Requirement | Status | Where (API / UI) |
|---|---|---|---|
| FR-1.1 | Sign up + email verification | ✅ email · ⏸ Google | `POST /auth/signup`, `/auth/verify-email`, `/auth/resend-verification` · `SignupPage`, `VerifyEmailPage`, banner in `AppShell` |
| FR-1.2 | Create organization → Owner | ✅ | `POST /orgs`, `GET /orgs/slug-available` · `CreateOrgPage` (`/onboarding`) |
| FR-1.3 | Setup checklist | ✅ (team/project/task steps show "Coming soon" until Modules 2–3) | `GET /o/:slug` (checklist), `PATCH /o/:slug/checklist` · `HomePage` (admins/supervisors only) |
| FR-1.4 | Invite by email or link with role | ✅ | `GET/POST/DELETE /o/:slug/invitations` · `InviteDialog`, `MembersPage` |
| FR-1.5 | Accept invitation | ✅ | `GET /invitations/:token`, `POST /invitations/:token/accept` · `InvitePage` (`/invite/:token`) |
| FR-1.6 | Sign in/out, 15-min access + rotating refresh, lockout | ✅ | `POST /auth/login`, `/auth/refresh`, `/auth/logout` · `LoginPage`, `lib/api.ts` (silent refresh, cross-tab lock) |
| FR-1.7 | Password reset | ✅ | `POST /auth/forgot-password`, `/auth/reset-password` · `ForgotPasswordPage`, `ResetPasswordPage` |
| FR-1.8 | Devices and sessions | ✅ | `GET /me/sessions`, `DELETE /me/sessions/:id`, `POST /me/sessions/revoke-others` · `AccountPage` |
| FR-1.9 | Organization switcher | ✅ | `GET /me` (organizations) · `OrgSwitcher` in `AppShell`, last org remembered |

### Marketing site (added 2026-11-28)

| Item | Status | Where |
|---|---|---|
| Landing page at `/` (hero mosaic, ticker, scramble labels, block-wipe headings, dithered portals, split cards, footer) | ✅ | `pages/landing/LandingPage.tsx`, `pages/landing/effects.tsx`, `styles/marketing.css` |
| Split-screen auth screens (login, sign-up, reset, verify, invite, 404) | ✅ | `components/AuthLayout.tsx` |
| "Keep me signed in" (session cookie when unticked) | ✅ | `loginSchema.remember`, `auth_sessions.persistent` (migration `0001`) |
| Signed-in users: landing shows "Open Muster"; `/app` routes to the last workspace | ✅ | `router.tsx` |

Design language adapted from the reference site the owner chose (layout, type scale, motion); all copy, colours and visuals are Muster's own.

Also built: `GET /o/:slug/members` + Members page (read-only list; role changes are Module 2), `PATCH /me` (profile name), dev mailbox (`GET /api/v1/dev/mailbox`, page `/dev/mailbox`, disabled in production).

**Tests:** `apps/api/test/*.test.ts` — 22 integration tests (sign-up, keep-me-signed-in, verification, lockout, refresh rotation + theft detection, logout revocation, reset, sessions, org creation, slug rules, non-member isolation, email/link invites, role caps BR-14, checklist).
**Bundle:** entry chunk 117 KB gzipped (target ≤ 200 KB); every page is a lazy chunk of 1–5 KB.

### Database (migration `apps/api/drizzle/0000_init.sql`)
`organizations`, `users`, `auth_sessions`, `memberships`, `invitations`, `email_tokens` — see `apps/api/src/db/schema.ts`. Migration `0001_session_persistent.sql` adds `auth_sessions.persistent`; `0002_teams_audit.sql` adds `teams`, `team_members`, `invitations.team_id`, `activity_log`.

---

## Module 2 detail

| FR | Requirement | Status | Where (API / UI) |
|---|---|---|---|
| FR-2.1 | Four roles, one Owner, ownership transfer to an Admin | ✅ | `POST /o/:slug/members/transfer-ownership` · Members → manage menu |
| FR-2.2 | Owner/Admin change roles; Admins never change Owner/Admins; audited | ✅ (member notification ⏸ Module 12) | `PATCH /o/:slug/members/:id` · `MemberMenu` |
| FR-2.3 | Teams with a lead; Admins manage all, leads manage their members | ✅ | `GET/POST/PATCH/DELETE /o/:slug/teams`, `POST/DELETE /teams/:id/members` · `TeamsPage` |
| FR-2.4 | Reporting line; manager must be Supervisor+; no loops | ✅ | `PATCH /members/:id {reportsToId}` (recursive cycle check) · "Set manager…" |
| FR-2.5 | Supervisor scope = reporting subtree + teams led, server-side | ✅ | `modules/members/scope.ts` (`scopeOf`) · `inScope` flag in members list |
| FR-2.6 | Org chart; members see it but not others' stats | ✅ | Members → "Org chart" tab |
| FR-2.7 | Suspend / restore / remove; history kept | ✅ (timer stop + assignment hand-over arrive with Modules 3–5) | `POST /members/:id/suspend|restore`, `DELETE /members/:id` |

Also: invitations can target a team (`invitations.team_id`); supervisors must invite into a team they lead. `activity_log` audit table + `lib/audit.ts` (viewer comes with Module 14). Checklist "Create your first team" is live.
**Tests:** `apps/api/test/teams.test.ts` — 15 tests (37 total).

## Code map

```
apps/api/src/
  index.ts            server start (migrations run on start)
  app.ts              route tree (/api/v1/…), error handler
  context.ts          Deps (db, config, mailer, rate limiters), Hono context types
  env.ts              config from env vars (all have dev defaults)
  db/schema.ts        Drizzle schema   db/client.ts  PGlite or Postgres   db/migrate.ts
  middleware/auth.ts  requireAuth (JWT, no DB hit), requireMember (org + role), clientIp
  modules/auth|account|orgs|invitations|members|teams|dev/   routes (+ service.ts, members/scope.ts)
  lib/                ids (uuidv7), crypto, password (argon2id), errors, validate, rate-limit, mailer
apps/web/src/
  main.tsx, router.tsx (lazy routes + guards)
  lib/api.ts          typed Hono RPC client, in-memory access token, silent refresh
  lib/queries.ts      TanStack Query keys/options, session
  components/         ui.tsx (Button, Input, Field, Card, Badge, Notice, Avatar…), overlays.tsx (Menu, Dialog), brand.tsx, InviteDialog.tsx
  pages/auth/*        login, signup, forgot/reset, verify, invite
  pages/app/*         AppShell, HomePage, MembersPage, AccountPage, CreateOrgPage
packages/shared/src   roles, Zod schemas (index), zod-free browser entry (client.ts)
```

## How to run (dev)

```powershell
pnpm install          # once
pnpm dev              # API on :8787 and web on :5180 (web proxies /api to the API)
pnpm test             # API integration tests (in-memory PGlite)
pnpm typecheck        # all packages
pnpm --filter @muster/web build   # production build + bundle sizes
pnpm db:generate      # after changing apps/api/src/db/schema.ts → new SQL migration
```

- No database install needed: data lives in `apps/api/.data/pglite`. Delete that folder to start fresh.
- To use the local PostgreSQL 18 instead: create a `muster` role + database, copy `apps/api/.env.example` to `.env`, set `DATABASE_URL`.
- Emails are not sent in development: open **http://localhost:5180/dev/mailbox** for verification, reset and invite links.
- Local test accounts are listed in `apps/api/.data/test-accounts.txt` (git-ignored).

## Next steps

1. **Modules 3 + 4 — projects, sections, tasks and the pipeline engine** (pipelines + stages with rules, task assignments per stage, pass / send back, transitions log). Use `scopeOf` for "Supervisors assign within scope".
2. Module 5 (timers) and Module 6 (bug reports), then the live board (Module 7 v1) — the pilot needs all of Phase 1.
3. When Modules 3–5 exist, extend suspend/remove (FR-2.7) to stop running timers and list open assignments.
4. Before the pilot: real email provider, Google sign-in, deploy to the Oracle Always Free VM.
