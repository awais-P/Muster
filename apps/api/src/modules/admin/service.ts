// Module 14 — administration services: settings (FR-14.1), audit search (FR-14.2), spreadsheet import (FR-14.3),
// export (FR-14.4), retention and personal-data removal (FR-14.5).
import { randomBytes } from 'node:crypto';
import { and, asc, desc, eq, getTableColumns, gte, ilike, inArray, isNotNull, isNull, lt, max, ne, or, sql, type SQL } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import {
  DEFAULT_RETENTION_MONTHS, DEFAULT_SCORE_WEIGHTS, type ExportTable, type ImportRequest, type OrgSettingsPatch, type Priority, type ScoreWeights,
} from '@muster/shared';
import type { DB, Tx } from '../../db/client';
import {
  activityLog, authSessions, bugReports, emailTokens, holidays, invitations, memberships, notificationPrefs, notifications, organizations, pipelines,
  pipelineStages, projects, roomAttendance, roomMembers, rooms, sections, taskAssignments, taskComments, tasks, taskTransitions, teamMembers, teams,
  timeEntries, timeRequests, timesheets, users, workBreaks, workSessions, type OrgSettings,
} from '../../db/schema';
import { audit } from '../../lib/audit';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { newId } from '../../lib/ids';
import { addDays, instantOf, partsIn } from '../../lib/tz';

// ───────────────────────────── FR-14.1 settings ─────────────────────────────

export async function readSettings(db: DB | Tx, orgId: string) {
  const [o] = await db.select({
    name: organizations.name, timezone: organizations.timezone, workDays: organizations.workDays, workStart: organizations.workStart, workEnd: organizations.workEnd,
    lateAfterMinutes: organizations.lateAfterMinutes, checkinIntervalMinutes: organizations.checkinIntervalMinutes, disconnectAutopause: organizations.disconnectAutopause,
    maxTimerHours: organizations.maxTimerHours, allowManualTime: organizations.allowManualTime, settings: organizations.settings,
  }).from(organizations).where(eq(organizations.id, orgId)).limit(1);
  if (!o) throw notFound('Organization not found');
  const { settings, ...rest } = o;
  return {
    ...rest,
    workStart: o.workStart.slice(0, 5),
    workEnd: o.workEnd.slice(0, 5),
    scoreWeights: { ...DEFAULT_SCORE_WEIGHTS, ...settings.scoreWeights } as ScoreWeights,
    retentionMonths: settings.retentionMonths ?? DEFAULT_RETENTION_MONTHS,
  };
}
export type SettingsView = Awaited<ReturnType<typeof readSettings>>;

/** Key order does not matter ({ output, bugRate } equals { bugRate, output }). */
const canon = (v: unknown): unknown => (v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([x], [y]) => x.localeCompare(y)).map(([k, x]) => [k, canon(x)])) : v);
const same = (a: unknown, b: unknown) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

/** Applies only what changed and logs `{ field: { from, to } }`. Attendance changes apply immediately (decision log). */
export async function updateSettings(tx: Tx, orgId: string, actorId: string, input: OrgSettingsPatch) {
  await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, orgId)).for('update');
  const current = await readSettings(tx, orgId);
  const start = input.workStart ?? current.workStart, end = input.workEnd ?? current.workEnd;
  if (end <= start) throw badRequest('End time must be after start time', { workEnd: 'Must be after the start time' });

  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const [k, v] of Object.entries(input) as [keyof SettingsView, unknown][]) {
    if (v === undefined || same(current[k], v)) continue;
    changes[k] = { from: current[k], to: v };
  }
  if (!Object.keys(changes).length) return { settings: current, changed: [] as string[] };

  const { scoreWeights, retentionMonths, ...columns } = input;
  const json: OrgSettings = {};
  if (changes.scoreWeights) json.scoreWeights = scoreWeights;
  if (changes.retentionMonths) json.retentionMonths = retentionMonths;
  const set: Partial<typeof organizations.$inferInsert> = { updatedAt: new Date() };
  for (const k of Object.keys(columns) as (keyof typeof columns)[]) if (changes[k]) (set as Record<string, unknown>)[k] = columns[k];
  await tx.update(organizations).set({
    ...set,
    // Merged, so other keys (checklistDismissed) survive.
    ...(Object.keys(json).length ? { settings: sql`${organizations.settings} || ${JSON.stringify(json)}::jsonb` } : {}),
  }).where(eq(organizations.id, orgId));
  await audit(tx, { orgId, actorId, action: 'org.settings_changed', entityType: 'org', entityId: orgId, changes });
  return { settings: await readSettings(tx, orgId), changed: Object.keys(changes) };
}

// ───────────────────────────── FR-14.2 audit log ─────────────────────────────

export const AUDIT_PAGE = 50;
type AuditFilter = { q?: string; action?: string; actorId?: string; entityType?: string; from?: string; to?: string; before?: number };

export async function searchAudit(db: DB, orgId: string, tz: string, f: AuditFilter) {
  const like = f.q ? `%${f.q.replace(/[%_\\]/g, (m) => `\\${m}`)}%` : null;
  const conds: (SQL | undefined)[] = [
    eq(activityLog.orgId, orgId),
    f.before ? lt(activityLog.id, f.before) : undefined,
    f.action ? eq(activityLog.action, f.action) : undefined,
    f.actorId ? eq(activityLog.actorId, f.actorId) : undefined,
    f.entityType ? eq(activityLog.entityType, f.entityType) : undefined,
    f.from ? gte(activityLog.createdAt, instantOf(f.from, '00:00', tz)) : undefined,
    f.to ? lt(activityLog.createdAt, instantOf(addDays(f.to, 1), '00:00', tz)) : undefined,
    like ? or(ilike(activityLog.action, like), sql`${activityLog.changes}::text ILIKE ${like}`, sql`${activityLog.entityId}::text ILIKE ${like}`) : undefined,
  ];
  const [rows, actions] = await Promise.all([
    db.select({
      id: activityLog.id, action: activityLog.action, entityType: activityLog.entityType, entityId: activityLog.entityId, changes: activityLog.changes,
      createdAt: activityLog.createdAt, actorId: activityLog.actorId, actorName: users.fullName,
    }).from(activityLog)
      .leftJoin(memberships, eq(memberships.id, activityLog.actorId)).leftJoin(users, eq(users.id, memberships.userId))
      .where(and(...conds)).orderBy(desc(activityLog.id)).limit(AUDIT_PAGE + 1),
    // The filter list is only needed for the first page.
    f.before ? Promise.resolve(null) : db.selectDistinct({ action: activityLog.action }).from(activityLog).where(eq(activityLog.orgId, orgId)).orderBy(asc(activityLog.action)),
  ]);
  return { entries: rows.slice(0, AUDIT_PAGE), more: rows.length > AUDIT_PAGE, actions: actions?.map((a) => a.action) ?? null };
}

// ───────────────────────────── FR-14.3 spreadsheet import ─────────────────────────────

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
const loose = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

const STATUS_WORDS: Record<string, 'open' | 'done' | 'cancelled'> = {};
for (const w of ['done', 'complete', 'completed', 'fullycompleted', 'finished', 'closed', 'approved', 'live', 'deployed', 'released']) STATUS_WORDS[w] = 'done';
for (const w of ['cancelled', 'canceled', 'dropped', 'wontdo', 'wontfix', 'rejected', 'removed', 'void']) STATUS_WORDS[w] = 'cancelled';
for (const w of ['open', 'inprogress', 'pending', 'todo', 'notstarted', 'new', 'wip', 'ongoing', 'started', 'onhold', 'blocked', 'underprogress', 'working']) STATUS_WORDS[w] = 'open';

/** Cells in a stage's status columns that mean "this stage is passed" (Dev. STATUS "Done", DELIVERY STATUS "Sent to QA", Tester "Pass"). */
const PASS_WORDS = new Set(['done', 'complete', 'completed', 'fullycompleted', 'passed', 'pass', 'ok', 'okay', 'yes', 'y', 'approved', 'senttoqa', 'sent',
  'delivered', 'fixed', 'verified', 'tested', 'closed', 'finished', 'true', 'qapassed', 'testpassed']);
const isPass = (v: string) => PASS_WORDS.has(loose(v)) || /^[✓✔☑]$/u.test(v.trim());

const PRIORITY_WORDS: Record<string, Priority> = {
  low: 'low', l: 'low', minor: 'low', lowest: 'low', medium: 'medium', med: 'medium', m: 'medium', normal: 'medium', high: 'high', h: 'high', major: 'high',
  urgent: 'urgent', critical: 'urgent', highest: 'urgent', blocker: 'urgent', asap: 'urgent',
};
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Spreadsheet dates: 2026-03-14, 14/03/2026 (day first unless impossible), 14-Mar-2026, Mar 14, 2026. */
export function parseSheetDate(raw: string): string | null {
  const s = raw.trim();
  let y: number, m: number, d: number;
  let r: RegExpExecArray | null;
  if ((r = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(s))) [y, m, d] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(s))) {
    [d, m, y] = [Number(r[1]), Number(r[2]), Number(r[3])];
    if (m > 12 && d <= 12) [d, m] = [m, d];
  } else if ((r = /^(\d{1,2})[\s-]+([a-z]{3,})\.?[\s,-]+(\d{2}|\d{4})$/i.exec(s))) [d, m, y] = [Number(r[1]), MONTHS.indexOf(r[2]!.slice(0, 3).toLowerCase()) + 1, Number(r[3])];
  else if ((r = /^([a-z]{3,})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/i.exec(s))) [m, d, y] = [MONTHS.indexOf(r[1]!.slice(0, 3).toLowerCase()) + 1, Number(r[2]), Number(r[3])];
  else return null;
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || y < 2000 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null; // 31/02
  return dt.toISOString().slice(0, 10);
}

export const splitNames = (cell: string) => cell.split(/\s*(?:[,;/&+\n]|\band\b)\s*/i).map((n) => n.trim()).filter(Boolean);

type StageRow = { id: string; name: string; position: number; kind: string; requiredPasses: number; skipWhenNoBugs: boolean };
type RowResult = {
  line: number; title: string; section: string | null; stage: string; status: 'open' | 'done' | 'cancelled'; assignees: number;
  errors: string[]; warnings: string[];
};
type Plan = {
  id: string; title: string; externalRef: string | null; section: string | null; description: string | null; priority: Priority;
  dueAt: Date | null; estimateMinutes: number | null; stage: StageRow; status: 'open' | 'done' | 'cancelled'; people: Map<string, string[]>; // stageId → member ids
};

export async function runImport(tx: Tx, org: { id: string }, actorId: string, project: { id: string; key: string; pipelineId: string; status: string }, input: ImportRequest) {
  if (project.status === 'archived') throw badRequest('This project is archived');
  const [[o], stageRows, people, existingRefs, existingSections] = await Promise.all([
    tx.select({ tz: organizations.timezone }).from(organizations).where(eq(organizations.id, org.id)).limit(1),
    tx.select({ id: pipelineStages.id, name: pipelineStages.name, position: pipelineStages.position, kind: pipelineStages.kind, requiredPasses: pipelineStages.requiredPasses, skipWhenNoBugs: pipelineStages.skipWhenNoBugs })
      .from(pipelineStages).where(eq(pipelineStages.pipelineId, project.pipelineId)).orderBy(asc(pipelineStages.position)),
    tx.select({ id: memberships.id, name: users.fullName }).from(memberships).innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.orgId, org.id), eq(memberships.status, 'active'))),
    tx.select({ ref: tasks.externalRef }).from(tasks).where(and(eq(tasks.projectId, project.id), isNotNull(tasks.externalRef))),
    tx.select({ id: sections.id, name: sections.name, position: sections.position }).from(sections).where(eq(sections.projectId, project.id)),
  ]);
  const tz = o!.tz;
  const stages: StageRow[] = stageRows;
  if (!stages.length) throw badRequest('This project’s pipeline has no stages');
  const stageById = new Map(stages.map((s) => [s.id, s]));
  const doneStage = [...stages].reverse().find((s) => s.kind === 'done') ?? stages[stages.length - 1]!;
  const working = stages.filter((s) => s.kind !== 'done');
  const first = stages[0]!;

  // People: full name, then a unique first name, then the manual matches.
  const active = new Set(people.map((p) => p.id));
  const byFull = new Map<string, string>(), byFirst = new Map<string, string[]>();
  for (const p of people) {
    byFull.set(norm(p.name), p.id);
    const f = norm(p.name).split(' ')[0]!;
    byFirst.set(f, [...(byFirst.get(f) ?? []), p.id]);
  }
  for (const [k, v] of Object.entries(input.nameMap)) if (v !== 'skip' && !active.has(v)) throw badRequest(`“${k}” is matched to someone who is not an active member`);
  for (const [k, v] of Object.entries(input.stageMap)) if (!stageById.has(v)) throw badRequest(`“${k}” is matched to a stage of another pipeline`);
  const unmatchedNames = new Map<string, { name: string; rows: number }>();
  const unmatchedStages = new Map<string, { value: string; rows: number }>();
  const unmatchedStatuses = new Map<string, { value: string; rows: number }>();
  const bump = <T extends { rows: number }>(m: Map<string, T>, k: string, v: T) => { const e = m.get(k); if (e) e.rows++; else m.set(k, v); };

  const person = (raw: string): string | null | undefined => {
    const k = norm(raw);
    const hit = byFull.get(k) ?? (byFirst.get(k)?.length === 1 ? byFirst.get(k)![0] : undefined);
    if (hit) return hit;
    const mapped = input.nameMap[k];
    if (mapped) return mapped === 'skip' ? null : mapped;
    bump(unmatchedNames, k, { name: raw.trim(), rows: 1 });
    return undefined;
  };
  const stageOf = (raw: string): StageRow | undefined => {
    const k = norm(raw), l = loose(raw);
    const exact = stages.find((s) => norm(s.name) === k || loose(s.name) === l);
    if (exact) return exact;
    if (l.length >= 3) {
      const near = stages.filter((s) => loose(s.name).startsWith(l) || l.startsWith(loose(s.name)));
      if (near.length === 1) return near[0];
    }
    const mapped = input.stageMap[k];
    if (mapped) return stageById.get(mapped);
    bump(unmatchedStages, k, { value: raw.trim(), rows: 1 });
    return undefined;
  };
  const statusOf = (raw: string): 'open' | 'done' | 'cancelled' | undefined => {
    const word = STATUS_WORDS[loose(raw)];
    if (word) return word;
    const mapped = input.statusMap[norm(raw)];
    if (mapped) return mapped;
    bump(unmatchedStatuses, norm(raw), { value: raw.trim(), rows: 1 });
    return undefined;
  };

  const refs = new Set(existingRefs.map((r) => r.ref!.toLowerCase()));
  const results: RowResult[] = [];
  const plans: Plan[] = [];
  let assignmentCount = 0;
  for (const row of input.rows) {
    const errors: string[] = [], warnings: string[] = [];
    const title = row.title?.trim() ?? '';
    if (!title) errors.push('No task title');
    else if (title.length > 200) errors.push('Title is longer than 200 characters');
    const ref = row.externalRef?.trim() || null;
    if (ref && ref.length > 40) errors.push('CRF # is longer than 40 characters');
    else if (ref && refs.has(ref.toLowerCase())) errors.push(`CRF # ${ref} is already in this project`);
    else if (ref) refs.add(ref.toLowerCase());
    const section = row.section?.trim() || null;
    if (section && section.length > 80) errors.push('Section name is longer than 80 characters');

    let priority: Priority = 'medium';
    if (row.priority?.trim()) {
      const p = PRIORITY_WORDS[loose(row.priority)];
      if (p) priority = p; else warnings.push(`Priority “${row.priority.trim()}” not recognised; Medium used`);
    }
    let dueAt: Date | null = null;
    if (row.dueAt?.trim()) {
      const d = parseSheetDate(row.dueAt);
      if (d) dueAt = instantOf(d, '23:59', tz); else warnings.push(`Due date “${row.dueAt.trim()}” not recognised; left empty`);
    }
    let estimateMinutes: number | null = null;
    if (row.estimateHours?.trim()) {
      const h = Number(row.estimateHours.trim().replace(/\s*(h|hr|hrs|hours?)$/i, '').replace(',', '.'));
      if (Number.isFinite(h) && h > 0 && h <= 1600) estimateMinutes = Math.max(1, Math.round(h * 60));
      else warnings.push(`Estimate “${row.estimateHours.trim()}” not recognised; left empty`);
    }

    // Where the task is: final status, then an explicit stage, then the stage status columns.
    let status: 'open' | 'done' | 'cancelled' | undefined = 'open';
    if (row.status?.trim()) status = statusOf(row.status);
    let stage: StageRow | undefined;
    if (status === 'done') stage = doneStage;
    else if (row.stage?.trim()) stage = stageOf(row.stage);
    else {
      let lastPassed = -1;
      for (const [stageId, cells] of Object.entries(row.stageStatus ?? {})) {
        const s = stageById.get(stageId);
        if (!s) continue;
        const filled = cells.map((c) => c.trim()).filter(Boolean);
        const passes = filled.filter(isPass).length;
        // QA "needs 2" with Tester 1 / Tester 2 columns: both must pass; a single QA status column counts once.
        if (passes > 0 && passes >= Math.min(s.requiredPasses, cells.length)) lastPassed = Math.max(lastPassed, s.position);
      }
      stage = lastPassed < 0 ? first : working.find((s) => s.position > lastPassed && !s.skipWhenNoBugs) ?? doneStage;
    }
    if (stage?.id === doneStage.id && status === 'open') status = 'done';

    const assigned = new Map<string, string[]>();
    let unresolved = false;
    for (const [stageId, cell] of Object.entries(row.assignees ?? {})) {
      const s = stageById.get(stageId);
      if (!s || s.kind === 'done' || !cell.trim()) continue;
      const ids: string[] = [];
      for (const name of splitNames(cell)) {
        const id = person(name);
        if (id === undefined) unresolved = true;
        else if (id && !ids.includes(id)) ids.push(id);
      }
      if (ids.length) assigned.set(stageId, ids.slice(0, 10));
    }
    const count = [...assigned.values()].reduce((n, a) => n + a.length, 0);
    results.push({ line: row.line, title, section, stage: stage?.name ?? '?', status: status ?? 'open', assignees: count, errors, warnings });
    if (!errors.length && stage && status && !unresolved) {
      assignmentCount += count;
      plans.push({ id: newId(), title, externalRef: ref, section, description: row.description?.trim() || null, priority, dueAt, estimateMinutes, stage, status, people: assigned });
    }
  }

  const known = new Map(existingSections.map((s) => [norm(s.name), s.id]));
  // Counted over every row without errors, so the preview shows them before names are matched.
  const newSections = results.filter((r) => !r.errors.length).map((r) => r.section).filter((s): s is string => !!s && !known.has(norm(s)))
    .filter((s, i, all) => all.findIndex((x) => norm(x) === norm(s)) === i);
  const unmatched = {
    names: [...unmatchedNames.entries()].map(([key, v]) => ({ key, ...v })),
    stages: [...unmatchedStages.entries()].map(([key, v]) => ({ key, ...v })),
    statuses: [...unmatchedStatuses.entries()].map(([key, v]) => ({ key, ...v })),
  };
  const errorRows = results.filter((r) => r.errors.length).length;
  const summary = {
    counts: { rows: input.rows.length, ready: plans.length, errors: errorRows, newSections: newSections.length, assignments: assignmentCount },
    newSections, unmatched, rows: results,
    stages: stages.map((s) => ({ id: s.id, name: s.name, kind: s.kind })),
  };
  if (input.dryRun) return { dryRun: true as const, ...summary, imported: 0 };
  if (unmatched.names.length || unmatched.stages.length || unmatched.statuses.length) {
    throw badRequest('Match every name, stage and status value before importing', { unmatched: 'Some values are not matched yet' });
  }
  if (!plans.length) throw badRequest('No rows can be imported. Fix the highlighted rows first.');

  // ── Write everything in this one transaction ──
  let pos = existingSections.reduce((m, s) => Math.max(m, s.position), 0);
  if (newSections.length) {
    const made = await tx.insert(sections).values(newSections.map((name) => ({ projectId: project.id, name, position: ++pos }))).returning({ id: sections.id, name: sections.name });
    for (const s of made) known.set(norm(s.name), s.id);
  }
  // Atomic numbering for the whole batch: one UPDATE … RETURNING reserves n numbers.
  const [num] = await tx.update(projects).set({ nextNumber: sql`${projects.nextNumber} + ${plans.length}` }).where(eq(projects.id, project.id))
    .returning({ start: sql<number>`${projects.nextNumber} - ${plans.length}` });
  const start = Number(num!.start);
  const CHUNK = 500;
  const taskRows = plans.map((p, i) => ({
    id: p.id, orgId: org.id, projectId: project.id, sectionId: p.section ? known.get(norm(p.section)) ?? null : null, number: start + i,
    externalRef: p.externalRef, title: p.title, description: p.description, priority: p.priority, status: p.status, currentStageId: p.stage.id,
    dueAt: p.dueAt, estimateMinutes: p.estimateMinutes, createdBy: actorId,
    // No completion time: the work was not done in Muster, so it must not count as this week's output (Module 13).
    completedAt: null,
  }));
  for (let i = 0; i < taskRows.length; i += CHUNK) await tx.insert(tasks).values(taskRows.slice(i, i + CHUNK));

  const assignmentRows: (typeof taskAssignments.$inferInsert)[] = [];
  const transitionRows: (typeof taskTransitions.$inferInsert)[] = [];
  for (const p of plans) {
    for (const [stageId, ids] of p.people) {
      const s = stageById.get(stageId)!;
      const before = s.position < p.stage.position || p.status === 'done';
      const status = before ? 'passed' : s.id === p.stage.id && p.status === 'cancelled' ? 'skipped' : 'pending';
      for (const assigneeId of ids) {
        assignmentRows.push({ taskId: p.id, stageId, assigneeId, status, assignedBy: actorId, completedAt: null });
      }
    }
    // FR-4.8 history: one entry saying where the task came in.
    if (p.status === 'cancelled') transitionRows.push({ taskId: p.id, fromStageId: p.stage.id, toStageId: null, kind: 'cancel', actorId, reason: 'Imported from a spreadsheet as cancelled' });
    else if (p.stage.id !== first.id) transitionRows.push({ taskId: p.id, fromStageId: first.id, toStageId: p.stage.id, kind: p.status === 'done' ? 'complete' : 'advance', actorId, reason: 'Imported from a spreadsheet' });
  }
  for (let i = 0; i < assignmentRows.length; i += CHUNK) await tx.insert(taskAssignments).values(assignmentRows.slice(i, i + CHUNK));
  for (let i = 0; i < transitionRows.length; i += CHUNK) await tx.insert(taskTransitions).values(transitionRows.slice(i, i + CHUNK));

  await audit(tx, {
    orgId: org.id, actorId, action: 'project.imported', entityType: 'project', entityId: project.id,
    changes: { tasks: plans.length, skippedRows: input.rows.length - plans.length, sectionsCreated: newSections.length, assignments: assignmentRows.length, numbers: `${project.key}-${start}…${project.key}-${start + plans.length - 1}` },
  });
  return { dryRun: false as const, ...summary, imported: plans.length, firstNumber: start, lastNumber: start + plans.length - 1 };
}

// ───────────────────────────── FR-14.4 export ─────────────────────────────

/** All columns of a table except the ones named. */
function columnsOf<T extends PgTable>(t: T, omit: string[] = []) {
  const all = getTableColumns(t) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(all).filter(([k]) => !omit.includes(k))) as ReturnType<typeof getTableColumns<T>>;
}

type Rows = Record<string, unknown>[];
/**
 * Every exported table, filtered to one organization. Secrets never leave: no password hashes, auth sessions,
 * email tokens or invitation tokens (invitations are not exported at all).
 */
const EXPORTERS: Record<ExportTable, (db: DB, orgId: string) => Promise<Rows>> = {
  organization: (db, id) => db.select(columnsOf(organizations, ['nextBugNumber'])).from(organizations).where(eq(organizations.id, id)),
  members: (db, id) => db.select({
    id: memberships.id, userId: memberships.userId, fullName: users.fullName, email: users.email, role: memberships.role, status: memberships.status,
    jobTitle: memberships.jobTitle, reportsToId: memberships.reportsToId, joinedAt: memberships.joinedAt,
  }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(eq(memberships.orgId, id)).orderBy(asc(memberships.joinedAt)),
  teams: (db, id) => db.select(columnsOf(teams)).from(teams).where(eq(teams.orgId, id)),
  team_members: (db, id) => db.select(columnsOf(teamMembers)).from(teamMembers).innerJoin(teams, eq(teams.id, teamMembers.teamId)).where(eq(teams.orgId, id)),
  pipelines: (db, id) => db.select(columnsOf(pipelines)).from(pipelines).where(eq(pipelines.orgId, id)),
  pipeline_stages: (db, id) => db.select(columnsOf(pipelineStages)).from(pipelineStages).innerJoin(pipelines, eq(pipelines.id, pipelineStages.pipelineId))
    .where(eq(pipelines.orgId, id)).orderBy(asc(pipelineStages.pipelineId), asc(pipelineStages.position)),
  projects: (db, id) => db.select(columnsOf(projects)).from(projects).where(eq(projects.orgId, id)),
  sections: (db, id) => db.select(columnsOf(sections)).from(sections).innerJoin(projects, eq(projects.id, sections.projectId)).where(eq(projects.orgId, id)),
  tasks: (db, id) => db.select(columnsOf(tasks, ['search'])).from(tasks).where(eq(tasks.orgId, id)).orderBy(asc(tasks.projectId), asc(tasks.number)),
  task_assignments: (db, id) => db.select(columnsOf(taskAssignments)).from(taskAssignments).innerJoin(tasks, eq(tasks.id, taskAssignments.taskId)).where(eq(tasks.orgId, id)),
  task_transitions: (db, id) => db.select(columnsOf(taskTransitions)).from(taskTransitions).innerJoin(tasks, eq(tasks.id, taskTransitions.taskId))
    .where(eq(tasks.orgId, id)).orderBy(asc(taskTransitions.createdAt), asc(taskTransitions.id)),
  task_comments: (db, id) => db.select(columnsOf(taskComments, ['deletedAt'])).from(taskComments).innerJoin(tasks, eq(tasks.id, taskComments.taskId))
    .where(and(eq(tasks.orgId, id), isNull(taskComments.deletedAt))),
  bug_reports: (db, id) => db.select(columnsOf(bugReports)).from(bugReports).where(eq(bugReports.orgId, id)).orderBy(asc(bugReports.number)),
  time_entries: (db, id) => db.select(columnsOf(timeEntries)).from(timeEntries).where(eq(timeEntries.orgId, id)).orderBy(asc(timeEntries.startedAt)),
  time_requests: (db, id) => db.select(columnsOf(timeRequests)).from(timeRequests).where(eq(timeRequests.orgId, id)),
  timesheets: (db, id) => db.select(columnsOf(timesheets)).from(timesheets).where(eq(timesheets.orgId, id)),
  work_sessions: (db, id) => db.select(columnsOf(workSessions)).from(workSessions).where(eq(workSessions.orgId, id)).orderBy(asc(workSessions.workDate)),
  work_breaks: (db, id) => db.select(columnsOf(workBreaks)).from(workBreaks).innerJoin(workSessions, eq(workSessions.id, workBreaks.workSessionId)).where(eq(workSessions.orgId, id)),
  holidays: (db, id) => db.select(columnsOf(holidays)).from(holidays).where(eq(holidays.orgId, id)),
  rooms: (db, id) => db.select(columnsOf(rooms)).from(rooms).where(eq(rooms.orgId, id)),
  room_members: (db, id) => db.select(columnsOf(roomMembers)).from(roomMembers).innerJoin(rooms, eq(rooms.id, roomMembers.roomId)).where(eq(rooms.orgId, id)),
  room_attendance: (db, id) => db.select(columnsOf(roomAttendance)).from(roomAttendance).where(eq(roomAttendance.orgId, id)).orderBy(asc(roomAttendance.joinedAt)),
  activity_log: (db, id) => db.select(columnsOf(activityLog)).from(activityLog).where(eq(activityLog.orgId, id)).orderBy(asc(activityLog.id)),
};

export async function exportAll(db: DB, orgId: string) {
  const names = Object.keys(EXPORTERS) as ExportTable[];
  const data = await Promise.all(names.map((n) => EXPORTERS[n](db, orgId)));
  return Object.fromEntries(names.map((n, i) => [n, data[i]])) as Record<ExportTable, Rows>;
}
export const exportTable = (db: DB, orgId: string, table: ExportTable) => EXPORTERS[table](db, orgId);

/** One CSV cell, neutralised if a spreadsheet would read it as a formula (same rule as the web's csvCell). */
const cell = (v: unknown) => {
  let s = v == null ? '' : v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};
export function toCsv(rows: Rows, header?: string[]) {
  const cols = header ?? (rows[0] ? Object.keys(rows[0]) : []);
  return [cols.map(cell).join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\r\n');
}

// ───────────────────────────── FR-14.5 retention and erasure ─────────────────────────────

/** `date` (YYYY-MM-DD) minus n months, clamped to the month's last day. */
export function monthsBefore(date: string, n: number) {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, m - 1 - n, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}

/**
 * Hourly: removes workdays (with their breaks) and room visits older than each organization's retention period
 * (default 12 months), counted in the organization's own calendar. Open rows are never touched.
 */
export async function purgeRetention(db: DB, now = new Date()) {
  const orgs = await db.select({ id: organizations.id, tz: organizations.timezone, settings: organizations.settings }).from(organizations);
  let sessions = 0, visits = 0;
  for (const o of orgs) {
    const cutoff = monthsBefore(partsIn(now, o.tz).date, o.settings.retentionMonths ?? DEFAULT_RETENTION_MONTHS);
    const [s, v] = await Promise.all([
      db.delete(workSessions).where(and(eq(workSessions.orgId, o.id), lt(workSessions.workDate, cutoff), isNotNull(workSessions.clockOutAt))).returning({ id: workSessions.id }),
      db.delete(roomAttendance).where(and(eq(roomAttendance.orgId, o.id), lt(roomAttendance.joinedAt, instantOf(cutoff, '00:00', o.tz)), isNotNull(roomAttendance.leftAt))).returning({ id: roomAttendance.id }),
    ]);
    sessions += s.length; visits += v.length;
  }
  return { sessions, visits };
}

/**
 * FR-14.5: removes a former member's personal data. Work records (tasks, assignments, bugs, time totals) stay so
 * the organization's numbers do not change; the person behind them becomes "Former member" when they belong to
 * no other organization. Returns revoked auth sessions so the caller can refuse their access tokens at once.
 */
export async function eraseMember(tx: Tx, orgId: string, actorId: string, memberId: string, confirmName: string) {
  const [m] = await tx.select({ id: memberships.id, status: memberships.status, userId: memberships.userId, name: users.fullName, email: users.email })
    .from(memberships).innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.id, memberId), eq(memberships.orgId, orgId))).limit(1).for('update', { of: memberships });
  if (!m) throw notFound('Member not found');
  if (m.status !== 'left') throw conflict('Only a former member’s data can be removed. Remove them from the organization first.');
  if (norm(confirmName) !== norm(m.name)) throw badRequest('Type the member’s name exactly to confirm', { confirmName: 'Does not match' });

  const [sessionsGone, visitsGone, notesGone] = await Promise.all([
    tx.delete(workSessions).where(eq(workSessions.membershipId, m.id)).returning({ id: workSessions.id }), // breaks cascade
    tx.delete(roomAttendance).where(eq(roomAttendance.membershipId, m.id)).returning({ id: roomAttendance.id }),
    tx.delete(notifications).where(eq(notifications.recipientId, m.id)).returning({ id: notifications.id }),
  ]);
  await tx.delete(notificationPrefs).where(eq(notificationPrefs.membershipId, m.id));
  await tx.update(memberships).set({ statusText: null, statusExpiresAt: null, dndUntil: null, lastSeenAt: null }).where(eq(memberships.id, m.id));
  await tx.update(timeEntries).set({ note: null }).where(and(eq(timeEntries.membershipId, m.id), isNotNull(timeEntries.note)));
  await tx.update(timeRequests).set({ reason: '(removed)', reviewNote: null }).where(eq(timeRequests.membershipId, m.id));
  await tx.update(timesheets).set({ reviewNote: null }).where(eq(timesheets.membershipId, m.id));
  // Invitations sent to their address in this organization.
  const placeholder = `erased-${m.id}@invalid.local`;
  await tx.update(invitations).set({ email: placeholder, revokedAt: sql`coalesce(${invitations.revokedAt}, now())` })
    .where(and(eq(invitations.orgId, orgId), eq(invitations.email, m.email)));

  // The person's account: anonymised only when no other organization still has them.
  const [other] = await tx.select({ n: sql<number>`count(*)::int` }).from(memberships)
    .where(and(eq(memberships.userId, m.userId), ne(memberships.id, m.id), ne(memberships.status, 'left')));
  let revoked: string[] = [];
  const anonymized = !other?.n;
  if (anonymized) {
    await tx.update(users).set({
      fullName: 'Former member', email: `erased-${m.userId}@invalid.local`, passwordHash: `erased$${randomBytes(24).toString('hex')}`,
      avatarUrl: null, emailVerifiedAt: null, lastLoginAt: null, updatedAt: new Date(),
    }).where(eq(users.id, m.userId));
    revoked = (await tx.update(authSessions).set({ revokedAt: new Date() }).where(and(eq(authSessions.userId, m.userId), isNull(authSessions.revokedAt)))
      .returning({ id: authSessions.id })).map((r) => r.id);
    await tx.delete(emailTokens).where(eq(emailTokens.userId, m.userId));
  }
  await audit(tx, {
    orgId, actorId, action: 'member.erased', entityType: 'member', entityId: m.id,
    changes: { workdays: sessionsGone.length, roomVisits: visitsGone.length, notifications: notesGone.length, accountAnonymized: anonymized },
  });
  return { revoked, anonymized, removed: { workdays: sessionsGone.length, roomVisits: visitsGone.length, notifications: notesGone.length } };
}

/** Former members with whether their data has already been removed (from the audit trail). */
export async function formerMembers(db: DB, orgId: string) {
  const rows = await db.select({ id: memberships.id, fullName: users.fullName, email: users.email, role: memberships.role, joinedAt: memberships.joinedAt })
    .from(memberships).innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.orgId, orgId), eq(memberships.status, 'left'))).orderBy(asc(users.fullName)).limit(500);
  const erased = rows.length ? await db.select({ id: activityLog.entityId, at: max(activityLog.createdAt) }).from(activityLog)
    .where(and(eq(activityLog.orgId, orgId), eq(activityLog.action, 'member.erased'), inArray(activityLog.entityId, rows.map((r) => r.id))))
    .groupBy(activityLog.entityId) : [];
  const at = new Map(erased.map((e) => [e.id, e.at]));
  return rows.map((r) => ({ ...r, erasedAt: at.get(r.id) ?? null }));
}
