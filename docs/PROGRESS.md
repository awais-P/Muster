# Muster — Progress Tracker

The single place to check **what is built, what is in progress and what is left**.
Requirement IDs (FR-x.y, BR-x, PER-x …) refer to `Muster_Scope_Document.docx`.
Rules and decisions: [IMPORTANT_NOTES.md](IMPORTANT_NOTES.md).

Status legend: ✅ done · 🟡 in progress · ⬜ not started · ⏸ deferred (reason given)

_Last updated: 2026-12-19_

---

## Current focus

Modules 1–10 and 12–14 are built and tested; only Module 11 (meetings) is left. A cross-module bug audit was done on 2026-12-19 (see "Audit 2026-12-19"). **Next: the pilot checklist, then Module 11.**

## Phases

| Phase | Scope | Status |
|---|---|---|
| 0. Foundation | Monorepo, DB + migrations, auth, organizations, invitations | ✅ (deploy to Oracle VM pending, done at pilot time) |
| 1. Tasks and Time | Modules 2, 3, 4, 5, 6, 7 (v1), 12 (basic) | 🟡 Modules 2–7 (v1) done; 12 (basic) left |
| Pilot 1 | Own team, one project | ⬜ |
| 2. Presence | Modules 8, 9, 10, 12 | 🟡 Modules 8–10 done (built ahead of the pilot); 12 left |
| 3. Meetings | Module 11 (LiveKit) | ⬜ |
| 4. Insights and Import | Modules 7 (full), 13, 14 (part) | ⬜ |
| 5. Launch | Security review, billing, landing page | ⬜ |
| 6. Mobile and Integrations | Expo app, webhooks, Slack | ⬜ |

## Modules

| # | Module | Status |
|---|---|---|
| 1 | Organization, Authentication and Onboarding | ✅ (Google sign-in ⏸) |
| 2 | Roles, Teams and Hierarchy | ✅ |
| 3 | Projects and Task Management | ✅ core (attachments, bulk actions, Ctrl+K deferred) |
| 4 | Workflow Pipeline Engine | ✅ |
| 5 | Time Tracking | ✅ (disconnect pause and day-end stop now wired) |
| 6 | Bug Reports (BTR) | ✅ (attachments wait for object storage) |
| 7 | Supervisor Dashboard and Live Board | ✅ v1 + presence, clock-in, late alerts, socket push (date-range metrics in Phase 4) |
| 8 | Rooms and Access Control | ✅ (voice/video in rooms waits for Module 11) |
| 9 | Presence and Status | ✅ ("In a meeting" waits for Module 11; presence state is in memory — Redis when we run more than one API process) |
| 10 | Roll Call and Attendance | ✅ (leave/time-off requests not in scope v1) |
| 11 | Meetings | ⬜ |
| 12 | Notifications and Activity | ✅ basic: bell, inbox, preferences, DND hold (email digest, push and activity feed deferred) |
| 13 | Performance Insights and Reports | ✅ scorecards, rankings, team reports, CSV + print-to-PDF |
| 14 | Administration, Audit and Data Import | ✅ settings, audit log (append-only), CSV import, export, retention, erase (billing is Phase 5) |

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
| FR-2.2 | Owner/Admin change roles; Admins never change Owner/Admins; audited | ✅ (the member is notified) | `PATCH /o/:slug/members/:id` · `MemberMenu` |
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
| FR-3.9 | Comments (+ attachments, @mentions) | ✅ comments · ✅ @mention notifications · ⏸ attachments (needs storage) | `POST/DELETE /tasks/:id/comments` |
| FR-3.10 | Bulk actions | ⏸ later | — |
| FR-3.11 | Ctrl/Cmd + K command menu, single-key actions | ⏸ later | — |

Who manages a project: Owner/Admin always; a Supervisor when the project has no team, its team is one they lead, or they created it (`canManageProject`). Everyone in the org can view projects and tasks.
**Tests:** `apps/api/test/tasks.test.ts` — 16 tests.

---

## Audit 2026-12-19 (all 10 modules)

Four independent reviews (Modules 1–2, 3–6, 7–10, web app) plus browser checks. **46 bugs found, all fixed**; regression tests in `apps/api/test/audit.test.ts` (10 tests). Full suite: 11 files, 103 tests.

| # | Area | Bug | Fix |
|---|---|---|---|
| 1 | All | Malformed ids in URLs (tasks, bugs, time requests) returned 500 | Global handler: Postgres 22P02 → 404, 23505 → 409 |
| 2 | M1 | Removed/demoted inviter's invite links kept working (an ex-Admin could rejoin as Admin) | Accept re-checks the inviter: active, may grant that role, still leads the team |
| 3 | M1 | Parallel logins bypassed the 5-try lockout | Attempt counted before the password check |
| 4 | M1 | Refresh-token rotation not atomic (two tabs → random sign-out; replay undetected) | Compare-and-swap on the token hash |
| 5 | M1 | Revoked tokens worked again after an API restart; revoked set grew forever | Loaded from DB at start and every 5 min (last 16 min only) |
| 6 | M1 | Removed members could never be re-invited | Invite ignores `left`; accept reactivates the old row with the new role |
| 7 | M1 | Double-submitted sign-up / invite → 500 | Unique violations → 409 |
| 8 | M2 | A team lead could add the Owner/Admins to their team and so review their time | Leads add Members only; scope never includes Owners/Admins |
| 9 | M2 | Suspend/remove left people clocked in, in rooms and connected live | Workday closed, visits ended, sockets cut (also on role change) |
| 10 | M2 | Supervisor with only suspended reports could be demoted | Suspended reports count |
| 11 | M2 | Two crossing reporting-line edits could form a loop | Changes serialized per org (row lock) |
| 12 | M5 | Any org Owner could read another org's timesheet by member id | Member must belong to the org; org filter on the query |
| 13 | M5 | A running (or future) week could be approved, then timers changed the locked week | Approve only after the week ends; no submitting future weeks |
| 14 | M4 | After the required passes, other assignees' rows stayed "pending" forever (duplicates in My Tasks, wrong counts) | Rest of the round closed as skipped |
| 15 | M3 | Project team change unchecked (other org's team, 500, supervisor moving to foreign team) | Same checks as create; audited |
| 16 | M4 | Skipping Final Approval completed a task with open bugs | Gate applies to skip |
| 17 | M4 | Reopening into a gated stage bypassed the open-bug gate | Refused while bugs are open |
| 18 | M4 | Removing a used pipeline stage deleted its work history and tracked time | Refused once the stage has assignments |
| 19 | M4 | Assignee edits raced with passes (a passed row could be deleted) | Task row locked |
| 20 | M4 | Archived pipelines could be used for new projects or made default | Refused |
| 21 | M6 | A fixed bug could be reopened on a done task | Reopen the task first |
| 22 | M9 | Everyone showed "Away" 10 minutes after opening the app, however active | Server trusts the app's active flag (app applies the idle rule) |
| 23 | M9 | Live sockets kept receiving events after sign-out/suspension or losing room access | Revoked sessions swept every 30 s; room watchers re-checked on access changes |
| 24 | M10 | Room roll call showed colleagues' attendance to plain members (BR-17); supervisors saw people outside scope | Supervisors (their scope) and Admins only |
| 25 | M10 | Approving a fix for a still-open day closed it while the timer kept running | Fixes refused while that day is open |
| 26 | M10 | A pending fix for one day blocked the days either side | Matched on the org-local date |
| 27 | M10 | Timers could run during a break or after clock-out | Refused (`ON_BREAK`, `CLOCKED_OUT`); no clock-in at all is still allowed |
| 28 | M10 | Day-end stopped timers when the job ran, not at the cut-off | Stopped at the cut-off |
| 29 | M10 | Days before the org started using Muster counted as absences | `organizations.attendance_since` |
| 30 | M7 | No alert for people not clocked in after the late threshold | `notClockedIn` in overview, shown in "Late today" |
| 31 | M8 | Room capacity could be exceeded by simultaneous joins | Room row locked when it has a limit |
| 32 | M8 | Archived rooms could still be renamed, re-listed, pinned, messages deleted | Read-only (409) |
| 33 | M9 | Expired knocks/admissions never pruned from memory | Pruned every 30 s |
| 34 | Org | An invalid time zone broke every attendance/dashboard route | Validated as an IANA zone |
| 35 | Web | Endless token-refresh + socket reconnect loop on "Organization not found" / after removal | No connect without an org; one retry per failure streak |
| 36 | Web | Attendance fixes, roll-call window and Time entries used the browser's time zone, not the org's | `lib/tz.ts` `zonedInstant`; overnight shifts supported |
| 37 | Web | Task panel threw away unsaved edits when the task changed | Keyed by task id; refresh only when not mid-edit |
| 38 | Web | Mobile menu stayed open after picking a page | Closes on navigation |
| 39 | Web | Project filters/search carried over to another project | Page keyed by project |
| 40 | Web | Task and bug rows could not be opened from the keyboard | Title is a real button |
| 41 | Web | Room chat opened at the oldest messages | Scrolls to the newest; follows only when at the bottom |
| 42 | Web | Enter could send a chat message twice (and during IME input) | Guarded |
| 43 | Web | Reject/send-back dialog kept the previous reason | Reset on open |
| 44 | Web | Dialogs closed (losing input) when a text selection was dragged outside; focus lost on close | Close only on a real backdrop click; focus restored; labelled |
| 45 | Web | Expired knocks stayed in the host's list ("Let in" failed) | Refetch while knocks exist |
| 46 | Web | CSV exports open to formula injection (`=HYPERLINK…` names) | Cells starting with `= + - @` are neutralised |

Not done (follow-up): several mutations still invalidate the whole org cache (`TaskPanel` refresh, `ProjectPage`, `MembersPage`, `useTimer`) — correct but refetches more than needed.

## Module 12 detail — Notifications (basic, 2026-12-19)

| Req | What | Status | Where |
|---|---|---|---|
| FR-12.1 | Triggers: task ready for you (assigned, passed/skipped to your stage, gate released), sent back (with reason), reopened; @mention in a comment; bug assigned / fixed (to reporter) / verified or reopened (to fixer); time request or workday fix (to reviewers) and its decision; week submitted (to reviewers) and approved/rejected; role changed | ✅ (meeting started waits for Module 11) | `modules/notifications/service.ts` (`notify`, `notifyTurn`, `notifyAssigned`, `reviewersOf`, `mentionedIn`), called from tasks, bugs, time, attendance and members routes |
| FR-12.2 | In-app bell with unread badge and live push (`notification:new` socket event); inbox 30 per page; mark one or all read; removed after 90 days (hourly job) | ✅ | `GET /o/:slug/notifications`, `/unread`, `POST /read` · `components/notifications.tsx` (`NotificationBell`) in the sidebar and mobile header |
| FR-12.3 | Email digest at 09:00 org time (opt-in) | ⏸ preference column stored; sending needs the real email provider (pilot checklist) | `notification_prefs.email` |
| FR-12.4 | Per-type in-app/email preferences; assignment and send-back cannot be switched off in-app | ✅ | `GET/PUT /o/:slug/notifications/prefs` · `PrefsDialog` |
| FR-12.5 | Do not disturb holds notifications (`deliver_at` = DND end) except urgent task assignments and critical bugs; ending DND early releases them | ✅ | `notify()` · `PUT /presence/status` |
| FR-12.6 | Activity feed from the audit log | ⏸ Phase 2 | — |
| FR-12.7 | Mobile push | ⏸ Phase 2 | — |

- Schema: migration `0012_notifications.sql` (`notifications` with inbox + partial unread indexes, `notification_prefs`).
- Mentions: `@Full Name`, or `@First` when that first name is unique among active members; the author is never notified.
- Reviewers: the person's manager (`reports_to`) and the leads of their teams (Supervisor and above), else the Owner/Admins.
- Tests: `apps/api/test/notifications.test.ts` (7).

## Module 13 detail — Performance insights (2026-12-19)

| Req | What | Status | Where |
|---|---|---|---|
| FR-13.1 | Per-member scorecard over a rolling 30 days: output (passed stages sized by estimate, ½–16 h), first-pass yield, severity-weighted confirmed bugs per finished task, on-time rate, punctuality, estimate accuracy; tracked and attended hours as context only | ✅ | `modules/insights/service.ts` `scorecards()` · `GET /o/:slug/insights/scorecards` |
| FR-13.2 | Composite Muster Score = weighted sum of percentiles, always with its breakdown; weights from org settings; none below 5 passed stages (BR-16) | ✅ | `weightsOf()`, `MIN_PASSED_FOR_SCORE` |
| FR-13.3 | Ranking by score or any dimension inside comparison groups (same first team + same main stage kind), scope-limited; "top this week" = 7-day window | ✅ | `InsightsPage` → Ranking |
| FR-13.4 | Members see their own card only, identical to their Supervisor's view | ✅ | `me` in the scorecards response (tested for equality) |
| FR-13.5 | Team reports: weekly throughput and bugs, per-stage time in stage, rework rate (work sent back to the stage ÷ passed out of it) and send-backs raised | ✅ | `teamReport()` · `GET /insights/reports` (Supervisors: teams they lead; Admins: any or all) |
| FR-13.6 | CSV export of scorecards and reports; PDF via the browser's print dialog (print stylesheet) | ✅ | `saveCsv`, `@media print` in `styles/index.css` |

- Computed live from source tables (6 grouped queries, cached 60 s per org) instead of a `daily_member_stats` table; see decision log.
- Imported spreadsheet work has no completion time and its synthetic transitions are ignored, so imports never inflate scores or throughput.
- Tests: `apps/api/test/insights.test.ts` (8).

## Module 14 detail — Administration (2026-12-19)

| Req | What | Status | Where |
|---|---|---|---|
| FR-14.1 | Settings: name, time zone, work days/hours, grace, check-in interval, max timer hours, timer-only mode, disconnect auto-pause, score weights (sum 100), retention months; each change audited with from/to | ✅ (applies immediately) | `GET/PATCH /o/:slug/admin/settings` · Settings → General, Scoring, Data |
| FR-14.2 | Searchable audit log (text, action, actor, type, dates; 50 per page); append-only enforced by DB triggers (UPDATE/DELETE/TRUNCATE refused) | ✅ | `GET /admin/audit` · migration `0014_audit_append_only.sql` · Settings → Audit log |
| FR-14.3 | CSV import (file or paste; Google Sheets via Download → CSV): column mapping with Appendix A defaults, section rows, stage status columns, dry-run preview, manual matching of unknown names/stages/statuses, one transaction | ✅ | `POST /admin/import/:projectKey` · `components/admin/ImportWizard.tsx` |
| FR-14.4 | Owner export: all org data as JSON, or one table as CSV; never secrets | ✅ (direct download, 1/min) | `GET /admin/export` · Settings → Data |
| FR-14.5 | Hourly purge of work sessions/breaks and room attendance older than retention (default 12 months); erase a former member's personal data (typed-name confirm) | ✅ | `purgeRetention()`, `POST /admin/members/:id/erase` |
| FR-14.6 | Plans and billing | ⏸ Phase 5 | — |

- Migration `0013_retention_index.sql` adds `room_attendance(org_id, joined_at)` for the purge.
- Not imported: bug-report (BTR) columns. Tests: `apps/api/test/admin.test.ts` (14).

## Module 8 detail — Rooms

| Req | What | Status | Where |
|---|---|---|---|
| FR-8.1 | Create rooms: name, description, kind (team/project/meeting/social), team, capacity | ✅ | `POST /o/:slug/rooms` · `RoomsPage` `RoomDialog` |
| FR-8.2 | Access: open, restricted (visible, only the list enters), private (only the list sees it); hosts | ✅ | `rooms/access.ts` (`roomCtx`, `canSee`, `canEnter`) · `PUT /rooms/:id/members` · `ListDialog` |
| FR-8.3 | One room at a time; joining another leaves the first | ✅ | `POST /rooms/:id/join` (row lock on the membership, partial unique index on open visits) |
| FR-8.4 | Lock, knock (expires in 2 min), admit or decline, remove someone | ✅ | `/lock`, `/knock`, `/knocks/:memberId`, `/remove` · knocks panel on `RoomPage` |
| FR-8.5 | Room chat with threads, pinned announcements, delete own (hosts: any) | ✅ | `/rooms/:id/messages` (50 per page) · `RoomPage` chat + thread |
| FR-8.6 | Roll call for a window: present, late, absent, guests; CSV (Supervisors for their scope, Admins) | ✅ | `GET /rooms/:id/roll-call` · `RollCall` card |
| FR-8.7 | Archive (closes visits), archived list | ✅ | `POST /rooms/:id/archive` · Archived toggle |
| — | Voice/video in rooms | ⏸ | Module 11 (LiveKit) |

**Tests:** `apps/api/test/rooms.test.ts` — 7 tests.

## Module 9 detail — Presence

| Req | What | Status | Where |
|---|---|---|---|
| FR-9.1 | States: working (timer), in a room, available, away (10 min idle), do not disturb, offline | ✅ | `presence/service.ts` `presenceOf` (devices in memory + DB facts) |
| FR-9.2 | Live updates over WebSocket | ✅ | Socket.io in the API process (`realtime/socket.ts`, `hub.ts`); web `lib/realtime.ts` (lazy chunk) |
| FR-9.3 | Status message with expiry; DND with duration | ✅ | `PUT /presence/status` · `StatusMenu` in the sidebar |
| FR-9.4 | Disconnect: after 60 s grace, leave the room; pause the timer if the org enables it | ✅ | `sweepDisconnected` (every 30 s) |
| FR-9.6 | Presence shown on the members list, dashboard, rooms | ✅ | `PresenceAvatar`, `PresenceLabel` |
| — | "In a meeting" | ⏸ | Module 11 |

## Module 10 detail — Roll call and attendance

| Req | What | Status | Where |
|---|---|---|---|
| FR-10.1 | Clock in / out; breaks (pause the timer) | ✅ | `POST /attendance/clock-in`, `/clock-out`, `/breaks/start`, `/breaks/end` · `ClockWidget` |
| FR-10.2 | Late = minutes after start minus grace; early leave; holidays and days off never absent | ✅ | `attendance/service.ts` (`lateMinutesFor`, `attendanceReport`); `organizations.attendance_since` stops days before Muster counting as absences |
| FR-10.4 | Day end: unclosed days clocked out 4 h after work end, flagged for review; timer and room closed | ✅ | `runDayEnd` in the job loop |
| FR-10.7 | Corrections: request a fix for a day (14 days back), Supervisor approves in Time → Approvals | ✅ | `POST /attendance/corrections` (time_requests kind `clock_in`/`clock_out`) |
| FR-10.8 | Reports: me, a member, a team; any range up to 92 days; CSV | ✅ | `GET /attendance/report` · `AttendancePage` |
| FR-10.9 | Holiday calendar (Admins) | ✅ | `/attendance/holidays` · Holidays card |
| — | Dashboard: clock-in time, late badge, "Late today" alert, member week strip | ✅ | `dashboard/routes.ts` · `DashboardPage`, `MemberDashboardPage` |

**Tests:** `apps/api/test/attendance.test.ts` — 5 tests; audit regressions in `audit.test.ts` (103 total).

## Module 7 detail (v1)

| FR | Requirement | Status | Where (API / UI) |
|---|---|---|---|
| FR-7.1 | Live board: current task and stage, running timer, today's time, presence, clock-in | ✅ (socket push; 15 s polling kept as a safety net) | `GET /o/:slug/dashboard/board` · `DashboardPage` |
| FR-7.2 | Member page: open work by stage, week, bugs, send-backs, attendance this week | ✅ | `GET /dashboard/members/:id` · `MemberDashboardPage` (`/dashboard/m/:id`) |
| FR-7.3 | Tasks per stage per project; stuck and overdue tasks | ✅ | `GET /dashboard/overview`; `tasks.stage_entered_at`, `projects.stuck_after_days` (default 3 working days) |
| FR-7.4 | Search, team filter, sort every column (remembered) | ✅ · ⏸ date-range metrics (Phase 4) | client-side; sort saved in `localStorage` |
| FR-7.5 | Alerts: long timers, overdue, stuck, late today | ✅ | overview `stuck`, `overdue`, `timers`, `late` · alert cards link to the record |
| FR-7.6 | Supervisors / Admins / Owner only; members get 404, attempt logged | ✅ | `supervisorsOnly` middleware → `activity_log` `dashboard.denied` |
| FR-7.7 | CSV export of the board, scope only | ✅ | "Export CSV" (built in the browser from the scoped board data) |

Migrations: `0007_dashboard.sql` (`projects.stuck_after_days`, `tasks.stage_entered_at`), `0008_backfill_stage_entered_at.sql`.
**Tests:** `apps/api/test/dashboard.test.ts` — 6 tests (81 total).

---

## Module 6 detail

| FR | Requirement | Status | Where (API / UI) |
|---|---|---|---|
| FR-6.1 | Raise a bug (title, steps, severity), BTR-n per org, stage recorded | ✅ (attachments ⏸) | `POST /o/:slug/bugs` · task panel "Report bug" |
| FR-6.2 | Fixer defaults to the task's developer; Supervisor can change | ✅ | first work stage, latest round · fixer picker in the bug dialog |
| FR-6.3 | open → in progress → fixed → verified → closed, reopen | ✅ | `POST /bugs/:id/start|fix|verify|reopen` (fixer never verifies own fix) |
| FR-6.4 | Close reason required; duplicate links the original | ✅ | `POST /bugs/:id/close` (DB check constraints too) |
| FR-6.5 | Attribution with dispute; only confirmed counts | ✅ | `PUT /bugs/:id/attribution`, `POST /bugs/:id/dispute` · "Came from" box |
| FR-6.6 | QA with open bugs → Bug Fix (fixers assigned); gate before Final Approval | ✅ | `engine.ts` (`enterStage`, `passStage` 409 `OPEN_BUGS`, `releaseIfClear`) |
| FR-6.7 | Bug list with filters; open-bug counts on task rows | ✅ | `GET /bugs?status&severity&projectKey&assigneeId&q` · `BugsPage`, red bug badge on rows |

Open = open, in progress, fixed, reopened; verified and closed count as resolved. When the last open bug on a blocked task is verified or closed, the task moves on automatically.
Migration: `0006_bug_reports.sql` (`bug_reports`, `organizations.next_bug_number`).
**Tests:** `apps/api/test/bugs.test.ts` — 6 tests (75 total).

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
| — | Disconnect auto-pause, end-of-day stop | ✅ | `sweepDisconnected` (Module 9), `runDayEnd` (Module 10) |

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
| FR-4.5 | Open-bug gate | ✅ (with Module 6) | `openBugCount()` / `releaseIfClear()` in `modules/tasks/engine.ts` |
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
  modules/auth|account|orgs|invitations|members|teams|projects|tasks|time|bugs|dashboard|rooms|presence|attendance|notifications|insights|admin|dev/   routes (+ service.ts, members/scope.ts, projects/pipelines.ts, tasks/engine.ts, time/service.ts)
  lib/                ids (uuidv7), crypto, password (argon2id), errors, validate, rate-limit, mailer, tz (org time zone maths)
  realtime/           hub.ts (socket rooms, devices, knocks, debounced presence), socket.ts (Socket.io on the same HTTP server)
apps/web/src/
  main.tsx, router.tsx (lazy routes + guards)
  lib/api.ts          typed Hono RPC client, in-memory access token, silent refresh
  lib/queries.ts      TanStack Query keys/options, session
  components/         ui.tsx (Button, Input, Field, Card, Badge, Notice, Avatar…), overlays.tsx (Menu, Dialog), brand.tsx, InviteDialog.tsx
  pages/auth/*        login, signup, forgot/reset, verify, invite
  components/work.tsx PriorityBadge, StageChip, AvatarStack, DueDate
  components/timer.tsx timerQuery, TimerPill (sidebar / mobile header), TimerButton (play/pause)
  components/bugs.tsx  SeverityBadge, BugStatusBadge, BugCount, RaiseBugDialog, BugDialog
  components/presence.tsx  usePresence, PresenceDot/Avatar/Label, StatusMenu
  components/attendance.tsx ClockWidget (clock in/out, breaks)
  components/notifications.tsx NotificationBell (badge, inbox, PrefsDialog)
  components/admin/*  GeneralSettings, DataTab, ImportWizard, AuditLog, csv parser
  lib/realtime.ts     socket (lazy chunk), event → query invalidation, toasts, watchRoom
  pages/app/*         AppShell, HomePage, MembersPage, TeamsPage, AccountPage, CreateOrgPage,
                      ProjectsPage, ProjectPage (list/board), TaskPanel + TaskActions (pass/send back/timeline),
                      MyTasksPage, PipelinesPage, TimePage (week grid, entries, requests, approvals), BugsPage,
                      DashboardPage (alerts, live board, pipeline overview), MemberDashboardPage,
                      RoomsPage, RoomPage (chat, roll call, knocks), AttendancePage (reports, corrections, holidays),
                      InsightsPage (scorecards, ranking, team reports), SettingsPage (general, scoring, data, import, audit)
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

1. **Pilot checklist:** real email provider (then the FR-12.3 email digest), Google sign-in, deploy to the Oracle Always Free VM, seed the team's real project.
2. Then Module 11 (meetings, LiveKit), which also brings voice/video into rooms, the "In a meeting" presence state and the "meeting started" notification.
3. Deferred: attachments (needs object storage), bulk actions, Ctrl+K menu; notification activity feed and push (Phase 2); leave requests; billing (Phase 5); emailed export links and settings that apply from the next day (need the email provider / effective dating); Redis for presence when running more than one API process.
