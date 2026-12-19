# Muster — Important Notes

Rules and decisions that apply to **every** change. Read this before writing code.
When something important is decided, add it here (newest decisions at the bottom of
"Decision log"). For what is built and what is left, see [PROGRESS.md](PROGRESS.md).
For the full requirements and schema, see `Muster_Scope_Document.docx` in this folder.

---

## 1. Performance is a feature (owner's rule)

> Every piece of code must be written so the app stays as fast and light as possible:
> pages load instantly, actions feel instant, and the server does the least work needed.
> Speed is not something to fix later — check it on every change.

How to apply it:

**Front end**
- Initial JavaScript for the app shell ≤ **200 KB gzipped** (PER-4). Check `pnpm --filter web build` output on every UI change.
- Every page is a **lazy route** (code-split). Heavy features (meetings, charts, editors) load only when opened.
- Do not add a dependency without checking its size (bundlephobia / build output). Prefer a 30-line component over a 30 KB library.
- System font stack in the app. **Exception:** the landing and auth pages load three self-hosted variable fonts (Jost, Space Grotesk, Space Mono; Latin subset ≈ 65 KB) through `styles/marketing.css` — never import that file from app pages.
- **Optimistic UI** for frequent actions (timer start/pause, stage pass): update the screen first, reconcile after (PER-3: ≤ 100 ms on screen).
- Server state lives in TanStack Query; never duplicate it in local state. Use `select` to subscribe to only what a component needs. Avoid needless re-renders; memoize only when measured.
- Lists that can grow (tasks, logs) are paginated or virtualized.
- Images/icons: inline SVG icons (lucide-react, tree-shaken), no icon fonts.

**Back end**
- One request per screen where possible; never N+1 queries — use joins or batched `IN (...)` queries.
- Select only the columns needed. Every list query has a supporting index (see spec §3.9.7).
- Dashboards read **pre-aggregated** data (`daily_member_stats`), never sum raw logs on page load.
- Keep middleware cheap: no DB lookups that can be avoided; cache per-request (e.g. membership/scope) in the Hono context.
- Real-time: broadcast only after the DB transaction commits, and only to the socket rooms that need it.
- Responses: compress (gzip/br), static assets hashed + `Cache-Control: immutable`.
- Log any query slower than 100 ms in development.

**Targets** (spec §2.7.1): API p95 ≤ 200 ms · live updates ≤ 1 s · first load ≤ 2 s on 10 Mbps · search ≤ 300 ms on 10k tasks.

---

## 2. Budget: $0 until paying customers

- The owner has **no budget** until Muster has paying companies. Every infra choice needs a free path.
- Dev: local machine. DB: PGlite by default (no install), or the local PostgreSQL 18 via `DATABASE_URL`.
- Pilot hosting plan: Oracle Cloud **Always Free** Arm VM (4 OCPU / 24 GB / 10 TB egress) running API + Postgres (+ LiveKit later) with Docker Compose and Caddy.
- Meetings (Phase 3): LiveKit Cloud free tier first, then self-hosted LiveKit on the Oracle VM. Keep the meetings code behind a small provider interface.
- Email: dev uses a console/in-memory mailer (see `/dev/mailbox`). A real provider is added at deploy time (free tier).

---

## 3. Architecture rules

- Monorepo (pnpm): `apps/web` (React + Vite), `apps/api` (Hono + Socket.io later), `packages/shared` (Zod schemas, types, constants).
- **TypeScript strict** everywhere. Shared request/response shapes are Zod schemas in `packages/shared`.
- API is versioned under `/api/v1`. Organization-scoped routes are `/api/v1/o/:slug/...`.
- Modules live in `apps/api/src/modules/<module>/` (routes + service). Modules call each other's **services**, never each other's tables directly.
- Every org-owned table has `org_id`; every query filters by it. Never trust IDs from the client without checking org + scope.
- Business rules are enforced in the service **and**, where possible, in the database (constraints, partial unique indexes).
- Error shape: `{ "error": { "code": "SOME_CODE", "message": "Readable text", "fields"?: {...} } }`.
- IDs: UUID v7 generated **in the app** (`apps/api/src/lib/ids.ts`), so the client can know an id before insert and both PGlite (PG 17) and PostgreSQL 18 behave the same.

## 4. Security rules

- Passwords: Argon2id (`@node-rs/argon2`). Tokens (refresh, invite, email) are stored **only as SHA-256 hashes**.
- Access token: JWT HS256, 15 min, kept in memory on the client (never localStorage).
- Refresh token: random 32 bytes, httpOnly + SameSite=Strict cookie on `/api/v1/auth`, rotated on every use; reuse of an old token revokes the session (a ≤10 s race window returns `REFRESH_RACE` instead).
- Login lockout: 5 failures / 15 min per email+IP (in memory now; Redis when there is more than one API instance).
- Nobody grants a role higher than their own. Exactly one Owner per org.
- Never collect screenshots, keystrokes, mouse activity, URLs or location (CON-7).

## 5. UI rules — "Obsidian Black Purple" theme

- Dark only for now. Near-black backgrounds, layered surfaces, violet accent. Tokens are CSS variables in `apps/web/src/styles/index.css` (`--bg`, `--surface-1..3`, `--border`, `--text`, `--muted`, `--accent`, …) exposed to Tailwind v4 via `@theme`.
- Accent is used sparingly: primary buttons, active nav item, focus rings, links.
- Every interactive element has a visible focus ring (keyboard users) and works at 360 px width.
- Status is never shown by colour alone — pair with an icon or text.
- Statuses come from lists, never free text.

## 6. Implementation patterns (follow these)

- **Browser imports from `@muster/shared/client` only** (Zod-free). Importing `@muster/shared` in `apps/web` pulls ~25 KB gzipped of Zod into the bundle. The server uses `@muster/shared`.
- **Typed API calls:** `unwrap(api.<path>.$get(...))` from `apps/web/src/lib/api.ts`. Never hand-write fetch URLs; the Hono RPC types catch API changes at compile time.
- **New API module:** `apps/api/src/modules/<name>/routes.ts` exporting `xRoutes(deps)`, mount it in `app.ts`, protect with `requireAuth(deps)` / `requireMember(deps, minRole)`, validate input with `validate('json', schema)`.
- **Errors:** throw `AppError` helpers (`notFound`, `forbidden`, `conflict`, `badRequest`) — the global handler turns them into the standard error JSON. Out-of-org resources are always reported as **not found**, never forbidden.
- **New page:** add a lazy route in `router.tsx` (`...page(() => import(...))`); org pages go under `/o/:slug` and read `useShell()` for `{ org, session }`.
- **Dialogs:** use `Dialog` from `components/overlays.tsx` (native `<dialog>`); it focuses the first input on open.
- **Landing / auth visuals:** reuse `pages/landing/effects.tsx` (`InView`, `Scramble`, `Chip`, `Roll`, `Ticker`, `DitherCanvas`). Every animation must pause off-screen and respect `prefers-reduced-motion`.
- **Routes:** `/` is the public landing page; `/app` sends a signed-in user to their last workspace. Post-login redirects go to `/app`.
- **After changing the DB schema:** run `pnpm db:generate`. The API dev watcher restarts on new `.sql` files and applies them on start.
- **Raw SQL:** use ``db.execute(sql`…`)`` and wrap the result with `rowsOf()` (`lib/sql.ts`) — postgres.js and PGlite return different shapes.
- **Scope checks:** use `scopeOf(db, orgId, membership)` from `modules/members/scope.ts` whenever a Supervisor acts on other people (null = whole org for Admin/Owner).
- **Dev database:** PGlite is fine day to day but less robust than a real server. If it ever fails to start ("PGlite failed to initialize"), move `apps/api/.data/pglite` aside and restart; re-seed test accounts. For heavier use, point `DATABASE_URL` at the local PostgreSQL 18.
- **Vite "Found another Vite dev process" with nothing running:** a stale lock in `apps/web/node_modules/.vite/lock/` — delete the JSON file there.
- **Stage changes only through `modules/tasks/engine.ts`** (passStage, sendBack, skipStage, cancelTask, reopenTask), inside a transaction with the task row locked. Never update `tasks.current_stage_id` anywhere else.
- **Dialogs:** add `data-autofocus` to the field that should get the cursor when it is not the first one.
- **Editing docs with scripts:** every replace must assert its anchor exists (a silent no-op once dropped the Module 3 section of PROGRESS.md).
- **Timers stop only through `modules/time/service.ts`** (`stopEntries` and helpers), which also updates the totals; any code that moves a task or removes a person must call it in the same transaction.
- **Never append to a migration while the dev API is running:** `tsx watch` applies a new `.sql` file the moment it appears. Stop the API, or put follow-up SQL in a new migration.
- **Every new behaviour gets an API integration test** in `apps/api/test/` (they run against in-memory PGlite in ~1 s).

## 7. Conventions

- Commit messages: imperative, explain *why*. One logical change per commit.
- Work on the `awais` branch; push to `main` only when the owner asks.
- Keep `docs/PROGRESS.md` up to date at the end of every working session.
- When implementation deviates from the scope document, record it in the Decision log below and in PROGRESS.md.

---

## Decision log

| Date | Decision | Why |
|---|---|---|
| 2026-11-21 | Meetings via LiveKit (prebuilt React UI), not Google Meet | Meet cannot be embedded (X-Frame-Options); LiveKit can be self-hosted for $0 |
| 2026-11-21 | "Still working?" check-in instead of idle detection | Idle tracking misfires for developers; no monitoring |
| 2026-11-28 | Default DB is PGlite (embedded Postgres) in dev; real Postgres via `DATABASE_URL` | Zero setup on the dev machine; same SQL |
| 2026-11-28 | UUID v7 generated in the app instead of `uuidv7()` DB default | PGlite is PG 17 (no `uuidv7()`); lets the client know ids early |
| 2026-11-28 | Emails stored lower-cased with a unique index instead of `citext` | Works on both PGlite and PG 18 without extensions |
| 2026-11-28 | New table `email_tokens` (verify email, reset password) | Needed by FR-1.1 / FR-1.7; not listed in the spec's data dictionary |
| 2026-11-28 | Invitations: `email` nullable (link invites), `max_uses` + `use_count`; link invites are multi-use until expiry/revoke | FR-1.4 allows invite links; single-use per email invite |
| 2026-11-28 | `auth_sessions.prev_token_hash` + `rotated_at` | Refresh-token reuse detection with a short race window |
| 2026-11-28 | Google sign-in deferred | Needs a Google OAuth client; added before launch |
| 2026-11-28 | Web dev server fixed on port 5180 (`strictPort`) | 5173/5174 are used by another local project; email links must point at Muster |
| 2026-11-28 | Landing page design language adapted from the reference site (nextartai.co.kr): layout, type scale, motion — not its copy, art or brand | Owner's chosen reference; Muster keeps its own identity |
| 2026-11-28 | Web fonts allowed on landing/auth only (self-hosted, Latin subset) | The reference design depends on them; the app stays on system fonts for speed |
| 2026-11-28 | "Keep me signed in": `auth_sessions.persistent`, cookie without Max-Age when false | Matches the reference login; shared computers |
| 2026-11-29 | `activity_log` created in Module 2 (spec lists it under Module 14) | FR-2.2 requires role changes to be audited; one helper (`lib/audit.ts`) used everywhere from now on |
| 2026-11-29 | Supervisors must pick a team they lead when inviting | FR-1.4 business rule became enforceable once teams existed |
| 2026-11-29 | A Supervisor with active reports or led teams cannot be demoted to Member (409) | Avoids orphaned hierarchy; the admin reassigns first |
| 2026-11-29 | Removing a member unlinks their reports and team leads, deletes their team memberships, keeps the membership row (`status = left`) | History stays; nobody reports to a departed person |
| 2026-11-29 | PGlite: CHECKPOINT after migrations, every 30 s and on shutdown; broken dev DB moved to `.data/pglite-broken-2026-11-29` | A hard kill on Windows corrupted the dev DB; with checkpoints it now recovers cleanly |
| 2026-12-05 | Pipeline tables + templates built in Module 3 (spec: Module 4) | Tasks need a current stage; Module 4 adds the transition engine and editor on the same tables |
| 2026-12-05 | Every member can view all projects and tasks; only managers edit | Same transparency as the shared sheet; time and scores stay private (BR-17) |
| 2026-12-05 | Task numbers come from `projects.next_number` bumped with UPDATE … RETURNING | Atomic under concurrency without a sequence per project |
| 2026-12-05 | Search = prefix `to_tsquery('simple')` on a generated tsvector (title + CRF) + number / CRF prefix match | Search-as-you-type, GIN-indexed, no extension needed (works on PGlite and PG 18) |
| 2026-12-06 | Required passes are strict (QA "needs 2" waits for two people even if one is assigned) | That is the point of the two-tester rule; a supervisor can pass the stage for the team |
| 2026-12-06 | A supervisor passing a stage marks the remaining open assignments `skipped`, not `passed` | Keeps first-pass / quality metrics honest |
| 2026-12-06 | Rounds: entering a stage whose last round was worked on starts round n+1 with the same people | "The previous people get it back"; old passes never count again |
| 2026-12-06 | New `pipeline_stages.skip_when_no_bugs` flag (Bug Fix stage) | The spec described the behaviour but had no column for it |
| 2026-12-06 | Supervisors may create pipelines (as copies) and edit their own; templates and the default are Admin-only | FR-4.1 "Supervisors for their teams" without team-owned pipelines |
| 2026-12-06 | Timeline ordered by `created_at`, then id (UUID v7) | Rows written in one transaction share `now()` |
| 2026-12-05 | Timer stops add to `tracked_seconds` on the assignment and task in the same transaction | Dashboards read totals, never re-sum raw entries |
| 2026-12-05 | Overlaps refused by the database (`EXCLUDE USING gist`, needs `btree_gist`); API maps error 23P01 to 409 | Cannot be bypassed by a race or a new code path |
| 2026-12-05 | A missed check-in ends the entry at the moment the question was asked, not when the job noticed | Unconfirmed time is not counted; the member can request it back |
| 2026-12-05 | Forgotten-time requests: at most 14 days back and 16 hours each, on a task you were assigned to | Spec gives no limits; keeps requests reviewable |
| 2026-12-05 | Timesheet days follow the org time zone; an entry counts on the day it started | Simple and stable; night shifts crossing midnight are rare for the pilot |
| 2026-12-05 | Only approved weeks are locked; submitted weeks can still be corrected by a supervisor | Lets a reviewer fix a mistake before approving |
| 2026-12-05 | Per-person tracked time on a task is hidden from non-managers (task total stays visible) | Avoids peer comparison; supervisors still see everything in scope |
| 2026-12-19 | Bugs in `fixed` still count as open; only `verified` / `closed` resolve them | Spec §3.4.3: "verified counts as resolved for gates" |
| 2026-12-19 | Passing a stage with `block_on_open_bugs` (Final Approval) is refused while bugs are open (409 `OPEN_BUGS`) | A bug raised inside Final Approval must not slip through |
| 2026-12-19 | A blocked task moves on automatically when its last open bug is verified or closed (actor recorded as none) | Nobody has to remember to re-pass the Bug Fix stage |
| 2026-12-19 | Entering Bug Fix assigns the fixers of the open bugs (new round if the last one was worked) | FR-6.6 "time logged on fixes counts toward that stage" needs an assignment to time |
| 2026-12-19 | The fixer can never verify their own fix; testers who did not raise the bug can | Same separation-of-duties idea as FR-4.6 |
| 2026-12-19 | Bug attachments deferred until object storage exists | $0 budget; no file storage yet |
| 2026-12-19 | Dashboard v1 polls (board 15 s, overview 60 s) instead of sockets | Sockets arrive with presence (Module 9); polling one grouped query per tick is cheap |
| 2026-12-19 | `tasks.stage_entered_at` set by the engine's `touch()` on every stage change | Stuck-task checks read one indexed column instead of scanning transitions |
| 2026-12-19 | "Stuck" counts working days (org work days and time zone); calendar days pre-filter in SQL | Matches spec's "3 working days"; pre-filter is a safe upper bound |
| 2026-12-19 | Timer alerts: unanswered "Still working?" or within 2 hours of the max-hours stop | The job already stops timers at the limit, so "longer than max hours" never shows |
| 2026-12-19 | CSV export is built in the browser from the scoped board data | No extra endpoint; contains exactly what the requester can see |
| 2026-12-19 | Member page bug counts include only bugs attributed to that person, not ones they are fixing | Fairness: fixing a bug is not causing it |
| 2026-12-19 | Socket.io runs inside the API process; one `Hub` emits to rooms `org:`, `user:`, `room:`; tests use a hub without a server | $0: no separate realtime service; the same code path in tests |
| 2026-12-19 | Device presence (online/away) lives in memory; working / in a room come from the DB | Fast and free; move device state to Redis only when there is more than one API process |
| 2026-12-19 | Disconnect handling is a 30 s sweep with a 60 s grace (closes the visit as `disconnected`, pauses the timer only if the org enables it) | Survives flaky Wi-Fi and page reloads; no timers per socket |
| 2026-12-19 | Presence broadcasts are debounced (150 ms) and only changed rows are sent | One event per burst instead of one per action |
| 2026-12-19 | Web socket client is a lazy chunk; polling stays as a safety net | First page load is unaffected; a dropped socket never leaves stale data for long |
| 2026-12-19 | Clock-out stops the running timer and leaves the room; a break pauses the timer | Time on tasks cannot exceed time at work |
| 2026-12-19 | Day-end cut-off = max(work end, clock-in) + 4 h; the session is closed as `auto_day_end` and flagged `needs_review` | Spec gives no number; 4 h covers overtime without leaving days open forever |
| 2026-12-19 | Workday corrections reuse `time_requests` (kind `clock_in`/`clock_out`, no task) and the Time → Approvals queue | One approval inbox for supervisors |
| 2026-12-19 | Roll call "expected" = the room's list, else its team (team leads count) | A team room without a list should still produce a roll call |
| 2026-12-19 | Archiving a room closes open visits with reason `removed` | Nobody stays "in" a room that no longer shows |
| 2026-12-19 | New `organizations.attendance_since` (defaults to the day the column was added, org local date) | Days before the org started using Muster must not show as absences |
| 2026-12-19 | Absences are computed (work days − holidays − sessions), never stored | Changing a holiday or work days fixes history automatically |
| 2026-12-19 | Malformed ids in the URL return 404 and unique clashes 409 from the global error handler | A bad link must never look like a server crash |
| 2026-12-19 | A timesheet week can be approved only after it ends (org time zone); future weeks cannot be submitted | BR-18 lock must not be changed by timers still running in that week |
| 2026-12-19 | Room roll call is for Supervisors (their scope) and Admins only | BR-17: members never see colleagues' attendance |
| 2026-12-19 | No timer during a break or within 8 h after clocking out; people who never clock in can still time | Time on tasks ≤ time at work, but attendance stays optional |
| 2026-12-19 | A workday fix for a day that is still open is refused (request and approval) | Clock out first; avoids a closed day with a running timer |
| 2026-12-19 | Invitations are re-validated against the inviter at accept time | A removed or demoted inviter's links must stop working (BR-14) |
| 2026-12-19 | Supervisor scope never contains Owners/Admins; team leads may add Members only | FR-2.5 / BR-17: managers are not managed by a Supervisor |
| 2026-12-19 | Suspend/remove/role change cuts live sockets; revoked sessions are swept every 30 s | Real-time access follows the same rules as HTTP |
| 2026-12-19 | Pipeline stages with work history cannot be removed (copy the pipeline instead) | Assignment history and per-person time must survive |
| 2026-12-19 | Wall-clock inputs in the web app use the org time zone (`lib/tz.ts`), never the browser's | A laptop on another zone must not shift attendance or roll call |
| 2026-12-19 | Notifications are created only through `notify()` inside the caller's transaction; the live push waits 300 ms so it lands after commit | One place for preferences and DND; a rolled-back change never notifies |
| 2026-12-19 | DND is stored as a later `deliver_at` instead of a queue; ending DND early moves held rows to now | No extra job or table; the inbox query just filters `deliver_at <= now()` |
| 2026-12-19 | Critical bugs pass through DND like urgent task assignments | The spec names urgent assignments; a critical bug is the same level of "stop what you're doing" |
| 2026-12-19 | Email preference is stored now but no email is sent until the real email provider is set up | $0 budget: the digest ships with the pilot checklist |
| 2026-12-19 | `Dialog` ignores a native `close` event if the dialog is open again | React StrictMode's double mount closed dialogs that mount already open |
| 2026-12-19 | Scorecards are computed live from source tables (grouped queries, 60 s cache) instead of a `daily_member_stats` table | Pilot-size orgs make this cheap; a stats table plus rebuild job can come later without changing the API |
| 2026-12-19 | Comparison group = first team + the stage kind a member passed most; percentiles only among members with ≥5 passed stages; no score with fewer than 2 comparable people | FR-13.3: never compare across teams or kinds of work; self view must equal the Supervisor's view |
| 2026-12-19 | First-pass = the stage never got a later round; rework rate per stage = send-backs to it ÷ passes out of it | Uses the existing round counter; shows process bottlenecks at team level |
| 2026-12-19 | "PDF" export is the browser's Print → Save as PDF with a light print stylesheet | $0 and no PDF library in the bundle |
| 2026-12-19 | Settings changes apply immediately (spec: attendance from the next day) | Simpler; days already recorded keep their marks |
| 2026-12-19 | Audit log is append-only through DB triggers, not role permissions; FK `SET NULL` and org-delete cascades are allowed | PGlite has no role setup; triggers work on both PGlite and Postgres |
| 2026-12-19 | Data export is a direct download (1 per minute per org), not an emailed 24 h link | No email provider yet ($0) |
| 2026-12-19 | Erasing a former member keeps aggregates and audit rows; renames the account only if it has no other active org | Append-only audit; a person may still work in another organization |
| 2026-12-19 | Imported tasks and stages get no completion time, and import transitions are ignored by reports | A spreadsheet import must not inflate this week's output or throughput |
