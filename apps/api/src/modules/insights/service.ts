// Module 13 — scorecards (FR-13.1–13.4, scope §3.8) and team reports (FR-13.5).
// Everything is computed from source tables with a few grouped queries over the window; no per-member loops.
import { sql } from 'drizzle-orm';
import { DEFAULT_SCORE_WEIGHTS, MIN_PASSED_FOR_SCORE, SCORE_DIMENSIONS, type ScoreDimension, type ScoreWeights } from '@muster/shared';
import type { DB } from '../../db/client';
import type { OrgSettings } from '../../db/schema';
import { rowsOf } from '../../lib/sql';

export const weightsOf = (s: OrgSettings | null | undefined): ScoreWeights => ({ ...DEFAULT_SCORE_WEIGHTS, ...(s?.scoreWeights ?? {}) });

/** Lower is better for these; their percentile is inverted. */
const LOWER_IS_BETTER: ScoreDimension[] = ['bugRate'];
const SEVERITY_WEIGHT = sql`CASE b.severity WHEN 'low' THEN 0.5 WHEN 'medium' THEN 1 WHEN 'high' THEN 2 ELSE 4 END`;

type Values = Record<ScoreDimension, number | null>;
export type Scorecard = {
  memberId: string; name: string; role: string;
  team: { id: string; name: string } | null;
  kind: string | null;
  /** Comparison group (FR-13.3): same team, same main kind of stage work. */
  group: string;
  enoughData: boolean;
  values: Values;
  percentiles: Values | null;
  score: number | null;
  /** Why there is no score: too few passed stages (BR-16) or nobody comparable. */
  noScoreReason: 'not_enough_data' | 'no_peers' | null;
  counts: { passed: number; firstPass: number; tasksCompleted: number; withDue: number; onTime: number; bugs: number; bugPoints: number; workdays: number; lateDays: number };
  /** Context only — never scored. */
  effort: { trackedHours: number; attendedHours: number };
};

const n = (v: unknown) => Number(v ?? 0);
const round = (v: number | null, d = 3) => (v === null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);

/** Scorecards for every active member of the org; callers filter what the viewer may see. */
export async function scorecards(db: DB, orgId: string, settings: OrgSettings, days: number): Promise<Scorecard[]> {
  const from = new Date(Date.now() - days * 86_400_000);
  const [people, passed, completed, bugs, attendance, tracked] = await Promise.all([
    // Active members, their first team (comparison group) — joined by insertion order for stability.
    db.execute(sql`
      SELECT m.id, u.full_name AS name, m.role, t.id AS team_id, t.name AS team_name
      FROM memberships m JOIN users u ON u.id = m.user_id
      LEFT JOIN LATERAL (
        SELECT tm.team_id FROM team_members tm JOIN teams tt ON tt.id = tm.team_id
        WHERE tm.membership_id = m.id AND tt.org_id = m.org_id ORDER BY tm.added_at, tm.team_id LIMIT 1
      ) ft ON true
      LEFT JOIN teams t ON t.id = ft.team_id
      WHERE m.org_id = ${orgId} AND m.status = 'active'`),
    // Stages passed in the window; "first pass" = the stage never had a later round (not sent back to it again).
    db.execute(sql`
      SELECT a.assignee_id AS id, s.kind,
        count(*)::int AS passed,
        count(*) FILTER (WHERE NOT EXISTS (
          SELECT 1 FROM task_assignments a2 WHERE a2.task_id = a.task_id AND a2.stage_id = a.stage_id AND a2.round > a.round))::int AS first_pass,
        sum(CASE WHEN t.estimate_minutes IS NULL THEN 1 ELSE least(greatest(t.estimate_minutes / 60.0, 0.5), 16) END)::float AS output
      FROM task_assignments a JOIN tasks t ON t.id = a.task_id JOIN pipeline_stages s ON s.id = a.stage_id
      WHERE t.org_id = ${orgId} AND a.status = 'passed' AND a.completed_at >= ${from}
      GROUP BY a.assignee_id, s.kind`),
    // Tasks completed in the window that the member passed a stage on: timeliness and estimate accuracy.
    db.execute(sql`
      SELECT x.id, count(*)::int AS completed,
        count(*) FILTER (WHERE x.due_at IS NOT NULL)::int AS with_due,
        count(*) FILTER (WHERE x.due_at IS NOT NULL AND x.completed_at <= x.due_at)::int AS on_time,
        avg(greatest(0, 1 - abs(x.secs / 60.0 - x.estimate_minutes) / x.estimate_minutes)) FILTER (WHERE x.estimate_minutes IS NOT NULL AND x.secs > 0)::float AS accuracy
      FROM (
        SELECT a.assignee_id AS id, t.id AS task_id, t.due_at, t.completed_at, t.estimate_minutes, sum(a.tracked_seconds) AS secs
        FROM tasks t JOIN task_assignments a ON a.task_id = t.id
        WHERE t.org_id = ${orgId} AND t.status = 'done' AND t.completed_at >= ${from}
        GROUP BY a.assignee_id, t.id
        HAVING bool_or(a.status = 'passed')
      ) x GROUP BY x.id`),
    // Confirmed bug attributions only (BR-11), weighted by severity.
    db.execute(sql`
      SELECT b.responsible_id AS id, count(*)::int AS bugs, sum(${SEVERITY_WEIGHT})::float AS points
      FROM bug_reports b
      WHERE b.org_id = ${orgId} AND b.attribution = 'confirmed' AND b.responsible_id IS NOT NULL AND b.created_at >= ${from}
      GROUP BY b.responsible_id`),
    // Punctuality and attended hours (breaks taken off).
    db.execute(sql`
      SELECT w.membership_id AS id, count(*)::int AS workdays, count(*) FILTER (WHERE w.late_minutes > 0)::int AS late_days,
        sum(extract(epoch FROM coalesce(w.clock_out_at, now()) - w.clock_in_at)
          - coalesce((SELECT sum(extract(epoch FROM coalesce(br.ended_at, coalesce(w.clock_out_at, now())) - br.started_at)) FROM work_breaks br WHERE br.work_session_id = w.id), 0))::float AS secs
      FROM work_sessions w
      WHERE w.org_id = ${orgId} AND w.clock_in_at >= ${from}
      GROUP BY w.membership_id`),
    db.execute(sql`
      SELECT membership_id AS id, sum(extract(epoch FROM coalesce(ended_at, now()) - started_at))::float AS secs
      FROM time_entries WHERE org_id = ${orgId} AND started_at >= ${from} GROUP BY membership_id`),
  ]);

  type Row = Record<string, unknown>;
  const by = (rows: Row[]) => new Map(rows.map((r) => [r.id as string, r]));
  const done = by(rowsOf<Row>(completed)), bug = by(rowsOf<Row>(bugs)), att = by(rowsOf<Row>(attendance)), time = by(rowsOf<Row>(tracked));
  // Per member: totals over all kinds, plus the kind they passed most (their comparison group).
  const pass = new Map<string, { passed: number; firstPass: number; output: number; kind: string | null; best: number }>();
  for (const r of rowsOf<Row>(passed)) {
    const p = pass.get(r.id as string) ?? { passed: 0, firstPass: 0, output: 0, kind: null, best: -1 };
    p.passed += n(r.passed); p.firstPass += n(r.first_pass); p.output += n(r.output);
    if (n(r.passed) > p.best) { p.best = n(r.passed); p.kind = r.kind as string; }
    pass.set(r.id as string, p);
  }

  const cards: Scorecard[] = rowsOf<Row>(people).map((m) => {
    const id = m.id as string;
    const p = pass.get(id), d = done.get(id), b = bug.get(id), a = att.get(id), t = time.get(id);
    const counts = {
      passed: p?.passed ?? 0, firstPass: p?.firstPass ?? 0, tasksCompleted: n(d?.completed), withDue: n(d?.with_due), onTime: n(d?.on_time),
      bugs: n(b?.bugs), bugPoints: n(b?.points), workdays: n(a?.workdays), lateDays: n(a?.late_days),
    };
    const values: Values = {
      output: p ? round(p.output, 2) : 0,
      firstPassYield: counts.passed ? round(counts.firstPass / counts.passed) : null,
      bugRate: counts.tasksCompleted ? round(counts.bugPoints / counts.tasksCompleted) : null,
      timeliness: counts.withDue ? round(counts.onTime / counts.withDue) : null,
      punctuality: counts.workdays ? round(1 - counts.lateDays / counts.workdays) : null,
      estimateAccuracy: d?.accuracy == null ? null : round(n(d.accuracy)),
    };
    const kind = p?.kind ?? null;
    return {
      memberId: id, name: m.name as string, role: m.role as string,
      team: m.team_id ? { id: m.team_id as string, name: m.team_name as string } : null,
      kind, group: `${m.team_id ?? 'none'}:${kind ?? 'none'}`,
      enoughData: counts.passed >= MIN_PASSED_FOR_SCORE,
      values, percentiles: null, score: null, noScoreReason: null, counts,
      effort: { trackedHours: round(n(t?.secs) / 3600, 1)!, attendedHours: round(n(a?.secs) / 3600, 1)! },
    };
  });

  // Percentiles inside each comparison group, among members with enough data (BR-16).
  const weights = weightsOf(settings);
  const groups = new Map<string, Scorecard[]>();
  for (const c of cards) if (c.enoughData) groups.set(c.group, [...(groups.get(c.group) ?? []), c]);
  for (const c of cards) {
    if (!c.enoughData) { c.noScoreReason = 'not_enough_data'; continue; }
    const peers = groups.get(c.group)!;
    if (peers.length < 2) { c.noScoreReason = 'no_peers'; continue; }
    const pct = {} as Values;
    for (const dim of SCORE_DIMENSIONS) {
      const mine = c.values[dim];
      const others = peers.filter((o) => o !== c && o.values[dim] !== null).map((o) => o.values[dim]!);
      if (mine === null || !others.length) { pct[dim] = null; continue; }
      const low = LOWER_IS_BETTER.includes(dim);
      const below = others.filter((v) => (low ? v > mine : v < mine)).length;
      const equal = others.filter((v) => v === mine).length;
      pct[dim] = Math.round(((below + equal / 2) / others.length) * 100);
    }
    c.percentiles = pct;
    // Weighted sum; dimensions with no data drop out and the rest are re-weighted.
    let total = 0, used = 0;
    for (const dim of SCORE_DIMENSIONS) if (pct[dim] !== null && weights[dim] > 0) { total += pct[dim]! * weights[dim]; used += weights[dim]; }
    c.score = used ? Math.round(total / used) : null;
  }
  return cards;
}

export type StageReport = { stageId: string; stage: string; pipeline: string; position: number; passes: number; sentBackFrom: number; sentBackTo: number; reworkRate: number | null; avgHours: number | null };

/**
 * FR-13.5 team report: weekly throughput and bugs, and per-stage cycle time and send-back rates.
 * `teamIds` null = whole org.
 */
export async function teamReport(db: DB, orgId: string, tz: string, teamIds: string[] | null, weeks: number) {
  const from = new Date(Date.now() - weeks * 7 * 86_400_000);
  const teamFilter = teamIds === null ? sql`true` : teamIds.length ? sql`p.team_id IN (${sql.join(teamIds.map((t) => sql`${t}`), sql`, `)})` : sql`false`;
  const [weekly, bugsWeekly, stages] = await Promise.all([
    db.execute(sql`
      SELECT to_char(date_trunc('week', t.completed_at AT TIME ZONE ${tz}), 'YYYY-MM-DD') AS week, count(*)::int AS completed
      FROM tasks t JOIN projects p ON p.id = t.project_id
      WHERE t.org_id = ${orgId} AND t.status = 'done' AND t.completed_at >= ${from} AND ${teamFilter}
      GROUP BY 1`),
    db.execute(sql`
      SELECT to_char(date_trunc('week', b.created_at AT TIME ZONE ${tz}), 'YYYY-MM-DD') AS week, count(*)::int AS raised,
        count(*) FILTER (WHERE b.attribution = 'confirmed')::int AS confirmed
      FROM bug_reports b JOIN tasks t ON t.id = b.task_id JOIN projects p ON p.id = t.project_id
      WHERE b.org_id = ${orgId} AND b.created_at >= ${from} AND ${teamFilter}
      GROUP BY 1`),
    db.execute(sql`
      WITH tr AS (
        SELECT tt.from_stage_id, tt.to_stage_id, tt.kind, tt.created_at,
          coalesce(tt.reason, '') LIKE 'Imported from a spreadsheet%' AS imported,
          coalesce(lag(tt.created_at) OVER (PARTITION BY tt.task_id ORDER BY tt.created_at, tt.id), t.created_at) AS entered
        FROM task_transitions tt JOIN tasks t ON t.id = tt.task_id JOIN projects p ON p.id = t.project_id
        WHERE t.org_id = ${orgId} AND ${teamFilter}
      ),
      leaving AS (
        SELECT from_stage_id AS stage_id,
          count(*) FILTER (WHERE kind IN ('advance', 'complete'))::int AS passes,
          count(*) FILTER (WHERE kind = 'send_back')::int AS sent_back_from,
          avg(extract(epoch FROM created_at - entered)) FILTER (WHERE kind IN ('advance', 'complete', 'send_back'))::float AS secs
        FROM tr WHERE created_at >= ${from} AND from_stage_id IS NOT NULL AND NOT imported GROUP BY from_stage_id
      ),
      arriving AS (
        SELECT to_stage_id AS stage_id, count(*)::int AS sent_back_to FROM tr
        WHERE kind = 'send_back' AND created_at >= ${from} AND to_stage_id IS NOT NULL AND NOT imported GROUP BY to_stage_id
      )
      SELECT s.id, s.name, s.position, pl.name AS pipeline, coalesce(l.passes, 0) AS passes, coalesce(l.sent_back_from, 0) AS sent_back_from,
        coalesce(a.sent_back_to, 0) AS sent_back_to, l.secs
      FROM pipeline_stages s JOIN pipelines pl ON pl.id = s.pipeline_id
      LEFT JOIN leaving l ON l.stage_id = s.id LEFT JOIN arriving a ON a.stage_id = s.id
      WHERE pl.org_id = ${orgId} AND (l.stage_id IS NOT NULL OR a.stage_id IS NOT NULL)
      ORDER BY pl.name, s.position`),
  ]);

  // A continuous list of week starts (Mondays, org time), oldest first, so charts have no gaps.
  type Row = Record<string, unknown>;
  const done = new Map(rowsOf<Row>(weekly).map((r) => [r.week as string, n(r.completed)]));
  const bugs = new Map(rowsOf<Row>(bugsWeekly).map((r) => [r.week as string, r]));
  const today = new Date(new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date()) + 'T00:00:00Z');
  const monday = new Date(today.getTime() - ((today.getUTCDay() + 6) % 7) * 86_400_000);
  const series = Array.from({ length: weeks }, (_, i) => {
    const week = new Date(monday.getTime() - (weeks - 1 - i) * 7 * 86_400_000).toISOString().slice(0, 10);
    const completed = done.get(week) ?? 0, b = bugs.get(week);
    return { week, completed, bugsRaised: n(b?.raised), bugsConfirmed: n(b?.confirmed), bugRate: completed ? round(n(b?.raised) / completed, 2) : null };
  });
  const perStage: StageReport[] = rowsOf<Row>(stages).map((r) => {
    const passes = n(r.passes), back = n(r.sent_back_to);
    return {
      stageId: r.id as string, stage: r.name as string, pipeline: r.pipeline as string, position: n(r.position),
      passes, sentBackFrom: n(r.sent_back_from), sentBackTo: back,
      // Share of work passed out of this stage that later came back to it: where rework starts.
      reworkRate: passes ? round(Math.min(1, back / passes)) : null,
      avgHours: r.secs == null ? null : round(n(r.secs) / 3600, 1),
    };
  });
  return { weeks: series, stages: perStage };
}
