# Muster — Progress Tracker

The single place to check **what is built, what is in progress and what is left**.
Requirement IDs (FR-x.y, BR-x, PER-x …) refer to `Muster_Scope_Document.docx`.
Rules and decisions: [IMPORTANT_NOTES.md](IMPORTANT_NOTES.md).

Status legend: ✅ done · 🟡 in progress · ⬜ not started · ⏸ deferred (reason given)

_Last updated: 2026-12-06_

---

## Current focus

Modules 1–5 are built and tested. **Next: Module 6 — bug reports (switches on the open-bug gate and the Bug Fix stage).**

## Phases

| Phase | Scope | Status |
|---|---|---|
| 0. Foundation | Monorepo, DB + migrations, auth, organizations, invitations | ✅ (deploy to Oracle VM pending, done at pilot time) |
| 1. Tasks and Time | Modules 2, 3, 4, 5, 6, 7 (v1), 12 (basic) | 🟡 Modules 2–5 done |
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
| 3 | Projects and Task Management | ✅ core (attachments, bulk actions, Ctrl+K deferred) |
| 4 | Workflow Pipeline Engine | ✅ (open-bug gate switches on with Module 6) |
| 5 | Time Tracking | ✅ (disconnect pause → Module 9, day-end stop → Module 10) |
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
`organizations`, `users`, `auth_sessions`, `memberships`, `invitations`, `email_tokens` — see `apps/api/src/db/schema.ts`. Migration `0001_session_persistent.sql` adds `auth_sessions.persistent`; `0002_teams_audit.sql` adds `teams`, `team_members`, `invitations.team_id`, `activity_log`; `0003_projects_tasks.sql` adds pipelines, stages, projects, sections, tasks, task_assignments, task_comments.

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

---

## Module 3 detail

| FR | Requirement | Status | Where (API / UI) |
|---|---|---|---|
| FR-3.1 | Projects with key, team, pipeline | ✅ | `GET/POST /o/:slug/projects`, `GET/PATCH /projects/:key` · `ProjectsPage` |
| FR-3.2 | Sections (sheet group rows) | ✅ | `POST/PATCH/DELETE /projects/:key/sections` · "Section" button |
| FR-3.3 | Create tasks (Supervisor+), numbered ERP-1… atomically | ✅ | `POST /projects/:key/tasks` · `NewTaskDialog` |
| FR-3.4 | Assign per stage; Supervisors within scope (BR-1) | ✅ | `PUT /tasks/:id/stages/:stageId/assignees` · task panel "Assignees by stage" |
| FR-3.5 | Sheet-like list view | ✅ | `ProjectPage` → `ListView` |
| FR-3.6 | Board + My tasks | ✅ | `BoardView`, `GET /my-tasks` · `MyTasksPage` |
| FR-3.7 | Search (words, ERP-42, CRF #) + filters | ✅ | `GET /projects/:key/tasks?q&stageId&assigneeId&priority…` (GIN tsvector) |
| FR-3.8 | Task detail | ✅ | `GET/PATCH /tasks/:id` (optimistic `version`) · `TaskPanel` |
| FR-3.9 | Comments (+ attachments, @mentions) | ✅ comments · ⏸ attachments (needs storage) · ⏸ mention notifications (Module 12) | `POST/DELETE /tasks/:id/comments` |
| FR-3.10 | Bulk actions | ⏸ later | — |
| FR-3.11 | Ctrl/Cmd + K command menu, single-key actions | ⏸ later | — |

Who manages a project: Owner/Admin always; a Supervisor when the project has no team, its team is one they lead, or they created it (`canManageProject`). Everyone in the org can view projects and tasks.
**Tests:** `apps/api/test/tasks.test.ts` — 16 tests.

---

## Module 5 detail

| FR | Requirement | Status | Where (API / UI) |
|---|---|---|---|
| FR-5.1 | One-tap start on my current assignment | ✅ | `POST /o/:slug/time/timer/start` · play button in My tasks and the task panel |
| FR-5.2 | Pause / resume | ✅ | `POST /time/timer/pause`; resume = start again (new entry) · pause in the sidebar pill |
| FR-5.3 | One running timer per person; starting another switches | ✅ | partial unique index + `switch_task` end reason |
| FR-5.4 | Timers stop when the work moves on | ✅ | engine: pass (`stop`), send back / skip / cancel / manager pass (`supervisor`); unassign and suspend/remove (`supervisor`) |
| FR-5.5 | Server clock, no overlaps | ✅ | `now()` everywhere; `EXCLUDE USING gist` on (member, tstzrange) |
| FR-5.6 | "Still working?" check-in; max-hours stop | ✅ | `runTimerJobs()` every 60 s (`index.ts`); unanswered for 10 min → ends at the moment asked; `max_timer_hours` cap · pill prompt |
| FR-5.7 | Totals per assignment and task | ✅ | `tracked_seconds` updated in the same transaction as each stop/edit |
| FR-5.8 | Forgotten-time requests with approval | ✅ | `POST/GET/DELETE /time/requests`, `POST /requests/:id/decide` (≤14 days back, ≤16 h, not self, no overlap) · Request time dialog, Approvals tab |
| FR-5.9 | Supervisor corrections with reason (audited) | ✅ | `PATCH/DELETE /time/entries/:id` · pencil / bin on entries |
| FR-5.10 | Weekly timesheet, submit / approve / reject, locked once approved | ✅ | `GET /time/timesheet`, `POST /timesheet/submit|decide|reopen` (reopen = Admin) · `TimePage` |
| — | Disconnect auto-pause, end-of-day stop | ⏸ | Module 9 (presence) and Module 10 (attendance) |

Per-person tracked time on a task is shown only to that person and the project's managers; the task total is visible to all.
Migration: `0005_time_tracking.sql` (`time_entries`, `time_requests`, `timesheets`; needs the `btree_gist` extension, loaded in PGlite via `@electric-sql/pglite/contrib/btree_gist`).
**Tests:** `apps/api/test/time.test.ts` — 6 tests (69 total).

---

## Module 4 detail

| FR | Requirement | Status | Where (API / UI) |
|---|---|---|---|
| FR-4.1 | Pipelines from templates / copies | ✅ | `GET/POST /o/:slug/pipelines` · `PipelinesPage` (New pipeline = copy) |
| FR-4.2 | Stage settings (kind, passes, send back, default assignee, rules) | ✅ | `PUT /pipelines/:id/stages` · stage editor |
| FR-4.3 | Pass a stage; advance when required passes are met | ✅ | `POST /tasks/:id/pass` · "Pass {stage}" / "Pass stage for the team" |
| FR-4.4 | Send back with a reason; new round with the same people | ✅ | `POST /tasks/:id/send-back` · Send back dialog |
| FR-4.5 | Open-bug gate | 🟡 wired; `openBugCount()` returns 0 until Module 6 | `modules/tasks/engine.ts` |
| FR-4.6 | Separation of duties, override with logged reason | ✅ | assignees PUT → `SEPARATION_OF_DUTIES` / `overrideReason` |
| FR-4.7 | Auto-skip Bug Fix; supervisor skip with reason | ✅ | `skip_when_no_bugs` stage flag · `POST /tasks/:id/skip` |
| FR-4.8 | Timeline of every stage change | ✅ | `task_transitions` · task panel "Timeline" |
| FR-4.9 | Change a live pipeline; remove a stage only when empty | ✅ | `PUT /pipelines/:id/stages` (409 when tasks are in it) |

Also: cancel and reopen with reasons (`POST /tasks/:id/cancel|reopen`), make default / archive pipelines.
Migrations: `0003_projects_tasks.sql` (pipelines, stages, projects, sections, tasks, assignments, comments), `0004_pipeline_engine.sql` (`task_transitions`, `skip_when_no_bugs`).
**Tests:** `apps/api/test/pipeline.test.ts` — 10 tests (63 total).

## Code map

```
apps/api/src/
  index.ts            server start (migrations run on start)
  app.ts              route tree (/api/v1/…), error handler
  context.ts          Deps (db, config, mailer, rate limiters), Hono context types
  env.ts              config from env vars (all have dev defaults)
  db/schema.ts        Drizzle schema   db/client.ts  PGlite or Postgres   db/migrate.ts
  middleware/auth.ts  requireAuth (JWT, no DB hit), requireMember (org + role), clientIp
  modules/auth|account|orgs|invitations|members|teams|projects|tasks|time|dev/   routes (+ service.ts, members/scope.ts, projects/pipelines.ts, tasks/engine.ts, time/service.ts)
  lib/                ids (uuidv7), crypto, password (argon2id), errors, validate, rate-limit, mailer
apps/web/src/
  main.tsx, router.tsx (lazy routes + guards)
  lib/api.ts          typed Hono RPC client, in-memory access token, silent refresh
  lib/queries.ts      TanStack Query keys/options, session
  components/         ui.tsx (Button, Input, Field, Card, Badge, Notice, Avatar…), overlays.tsx (Menu, Dialog), brand.tsx, InviteDialog.tsx
  pages/auth/*        login, signup, forgot/reset, verify, invite
  components/work.tsx PriorityBadge, StageChip, AvatarStack, DueDate
  components/timer.tsx timerQuery, TimerPill (sidebar / mobile header), TimerButton (play/pause)
  pages/app/*         AppShell, HomePage, MembersPage, TeamsPage, AccountPage, CreateOrgPage,
                      ProjectsPage, ProjectPage (list/board), TaskPanel + TaskActions (pass/send back/timeline),
                      MyTasksPage, PipelinesPage, TimePage (week grid, entries, requests, approvals)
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

1. **Module 6 — bug reports (BTR):** report bugs against a task, severity, fix/verify loop; switches on the open-bug gate and the Bug Fix stage (`openBugCount()` in `modules/tasks/engine.ts`).
2. Then the live board (Module 7 v1) and basic notifications (Module 12): time requests and submitted weeks should notify the reviewer.
3. Deferred from Module 3: attachments (needs object storage), bulk actions, Ctrl+K menu, @mention notifications.
4. Deferred from Module 5: auto-pause on disconnect (Module 9), stop at end of day (Module 10), org settings page for check-in interval / max hours / manual time (Settings).
5. Before the pilot: real email provider, Google sign-in, deploy to the Oracle Always Free VM.
