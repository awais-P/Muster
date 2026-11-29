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

