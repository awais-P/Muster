// Module 14 — settings (FR-14.1), audit log (FR-14.2), spreadsheet import (FR-14.3), export (FR-14.4),
// retention and personal-data removal (FR-14.5).
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids';
import { RateLimiter } from '../src/lib/rate-limit';
import { rowsOf } from '../src/lib/sql';
import { partsIn } from '../src/lib/tz';
import { monthsBefore, parseSheetDate, purgeRetention, splitNames } from '../src/modules/admin/service';
import { setup, type Harness } from './helpers';

let h: Harness;
const tok: Record<string, string> = {};
const mid: Record<string, string> = {};
let orgId = '';
let stages: { id: string; name: string }[] = [];
const S = (name: string) => stages.find((s) => s.name === name)!.id;
const q = async <T = any>(query: ReturnType<typeof sql>) => rowsOf<T>(await h.deps.db.execute(query));

beforeAll(async () => {
  h = await setup();
  h.deps.limits.signup = new RateLimiter(100, 3600_000);
  tok.owner = (await h.signup('owner@adm.test', 'Olivia Owner')).token;
  orgId = (await h.call('POST', '/orgs', { token: tok.owner, body: { name: 'Acme', slug: 'acme' } })).body.organization.id;
  for (const [key, name, role] of [['admin', 'Adam Admin', 'admin'], ['sup', 'Sara Supervisor', 'supervisor'], ['dev', 'Dana Developer', 'member'],
    ['qa', 'Quinn Tester', 'member'], ['lee', 'Lee Chen', 'member']] as const) {
    const inv = await h.call('POST', '/o/acme/invitations', { token: tok.owner, body: { kind: 'link', role } });
    tok[key] = (await h.signup(`${key}@adm.test`, name)).token;
    await h.call('POST', `/invitations/${h.tokenFrom(inv.body.link)}/accept`, { token: tok[key] });
  }
  for (const m of (await h.call('GET', '/o/acme/members', { token: tok.owner })).body.members) mid[m.email.split('@')[0]] = m.id;
  const team = (await h.call('POST', '/o/acme/teams', { token: tok.owner, body: { name: 'ERP Team', leadId: mid.sup } })).body.team.id;
  await h.call('POST', '/o/acme/projects', { token: tok.sup, body: { name: 'ERP', key: 'ERP', teamId: team } });
  stages = (await h.call('GET', '/o/acme/projects/ERP', { token: tok.sup })).body.stages;
});
afterAll(async () => { await h.close(); });

describe('FR-14.1 settings', () => {
  it('Owner and Admins only', async () => {
    expect((await h.call('GET', '/o/acme/admin/settings', { token: tok.sup })).status).toBe(403);
    expect((await h.call('PATCH', '/o/acme/admin/settings', { token: tok.dev, body: { maxTimerHours: 8 } })).status).toBe(403);
    const r = await h.call('GET', '/o/acme/admin/settings', { token: tok.admin });
    expect(r.status).toBe(200);
    expect(r.body.settings).toMatchObject({ name: 'Acme', timezone: 'Asia/Karachi', workStart: '09:00', retentionMonths: 12, allowManualTime: true });
    expect(Object.values(r.body.settings.scoreWeights as Record<string, number>).reduce((a, b) => a + b, 0)).toBe(100);
  });

  it('validates weights, time zone and hours', async () => {
    const bad = (body: unknown) => h.call('PATCH', '/o/acme/admin/settings', { token: tok.admin, body });
    const w = { output: 30, firstPassYield: 25, bugRate: 15, timeliness: 20, punctuality: 10, estimateAccuracy: 0 };
    expect((await bad({ scoreWeights: { ...w, output: 29 } })).status).toBe(400); // 99
    expect((await bad({ scoreWeights: { ...w, output: 101, firstPassYield: -6 } })).status).toBe(400);
    expect((await bad({ timezone: 'Mars/Olympus' })).body.error.fields.timezone).toBe('Unknown time zone');
    expect((await bad({ workEnd: '08:00' })).body.error.fields.workEnd).toBeTruthy(); // before the stored 09:00 start
    expect((await bad({ retentionMonths: 1 })).status).toBe(400);
    expect((await bad({ workDays: [] })).status).toBe(400);
  });

  it('saves only what changed, keeps other settings and logs { field: { from, to } }', async () => {
    await h.call('PATCH', '/o/acme/checklist', { token: tok.owner, body: { dismissed: true } });
    const w = { output: 40, firstPassYield: 20, bugRate: 10, timeliness: 20, punctuality: 10, estimateAccuracy: 0 };
    const r = await h.call('PATCH', '/o/acme/admin/settings', { token: tok.admin, body: { timezone: 'UTC', scoreWeights: w, retentionMonths: 6, maxTimerHours: 10, allowManualTime: false } });
    expect(r.status).toBe(200);
    expect(r.body.changed.sort()).toEqual(['allowManualTime', 'retentionMonths', 'scoreWeights', 'timezone']); // maxTimerHours was already 10
    const [o] = await q(sql`SELECT timezone, allow_manual_time, settings FROM organizations WHERE id = ${orgId}`);
    expect(o).toMatchObject({ timezone: 'UTC', allow_manual_time: false });
    expect(o.settings).toMatchObject({ checklistDismissed: true, retentionMonths: 6, scoreWeights: w });
    const [log] = await q(sql`SELECT changes FROM activity_log WHERE org_id = ${orgId} AND action = 'org.settings_changed' ORDER BY id DESC LIMIT 1`);
    expect(log.changes).toMatchObject({ timezone: { from: 'Asia/Karachi', to: 'UTC' }, retentionMonths: { from: 12, to: 6 } });
    expect(log.changes.maxTimerHours).toBeUndefined();
    // Nothing changed: no new log entry.
    const again = await h.call('PATCH', '/o/acme/admin/settings', { token: tok.admin, body: { timezone: 'UTC' } });
    expect(again.body.changed).toEqual([]);
    await h.call('PATCH', '/o/acme/admin/settings', { token: tok.owner, body: { allowManualTime: true, retentionMonths: 12 } });
  });
});

describe('FR-14.2 audit log', () => {
  it('search, filters and paging; Owner and Admins only', async () => {
    expect((await h.call('GET', '/o/acme/admin/audit', { token: tok.sup })).status).toBe(403);
    const all = await h.call('GET', '/o/acme/admin/audit', { token: tok.admin });
    expect(all.status).toBe(200);
    expect(all.body.actions).toContain('org.settings_changed');
    expect(all.body.entries[0].id).toBeGreaterThan(all.body.entries[all.body.entries.length - 1].id); // newest first
    const hit = await h.call('GET', '/o/acme/admin/audit?q=Asia%2FKarachi', { token: tok.admin }); // inside the changes JSON
    expect(hit.body.entries.length).toBeGreaterThan(0);
    expect(hit.body.entries.every((e: any) => e.action === 'org.settings_changed')).toBe(true);
    expect(hit.body.entries[0].actorName).toBe('Adam Admin');
    const byActor = await h.call('GET', `/o/acme/admin/audit?actorId=${mid.owner}&action=org.settings_changed`, { token: tok.admin });
    expect(byActor.body.entries.length).toBe(1);
    const page2 = await h.call('GET', `/o/acme/admin/audit?before=${all.body.entries[0].id}`, { token: tok.admin });
    expect(page2.body.actions).toBeNull();
    expect(page2.body.entries.every((e: any) => e.id < all.body.entries[0].id)).toBe(true);
    const future = await h.call('GET', '/o/acme/admin/audit?from=2099-01-01', { token: tok.admin });
    expect(future.body.entries).toEqual([]);
  });

  it('is append-only in the database', async () => {
    const [row] = await q<{ id: number }>(sql`SELECT id FROM activity_log WHERE org_id = ${orgId} ORDER BY id LIMIT 1`);
    await expect(h.deps.db.execute(sql`UPDATE activity_log SET action = 'tampered' WHERE id = ${row!.id}`)).rejects.toThrow();
    await expect(h.deps.db.execute(sql`DELETE FROM activity_log WHERE id = ${row!.id}`)).rejects.toThrow();
    await expect(h.deps.db.execute(sql`TRUNCATE activity_log`)).rejects.toThrow();
    const [still] = await q(sql`SELECT action FROM activity_log WHERE id = ${row!.id}`);
    expect(still.action).not.toBe('tampered');
  });

  it('foreign keys still work: a removed actor is nulled, a deleted organization takes its log with it', async () => {
    const other = await h.signup('temp@adm.test', 'Tom Temp');
    const tmp = (await h.call('POST', '/orgs', { token: other.token, body: { name: 'Temp', slug: 'temp-org' } })).body.organization.id;
    const [m] = await q<{ id: string }>(sql`SELECT id FROM memberships WHERE org_id = ${tmp}`);
    await h.deps.db.execute(sql`INSERT INTO activity_log (org_id, actor_id, action, entity_type, entity_id) VALUES (${tmp}, ${m!.id}, 'test.x', 'org', ${tmp})`);
    await h.deps.db.execute(sql`UPDATE activity_log SET actor_id = NULL WHERE org_id = ${tmp}`); // what ON DELETE SET NULL does
    await h.deps.db.execute(sql`DELETE FROM organizations WHERE id = ${tmp}`);
    expect(await q(sql`SELECT id FROM activity_log WHERE org_id = ${tmp}`)).toEqual([]);
  });
});

describe('FR-14.3 spreadsheet import', () => {
  const rows = () => [
    { line: 3, title: 'Sales invoice', externalRef: 'CRF-101', section: 'Sales', priority: 'High', dueAt: '14/03/2027', estimateHours: '6',
      assignees: { [S('Development')]: 'Dana Developer', [S('QA Testing')]: 'Quinn, Zed Unknown' },
      stageStatus: { [S('Development')]: ['Done'], [S('Delivery')]: ['Sent to QA'], [S('QA Testing')]: ['Pass', ''] } },
    { line: 4, title: 'Purchase order', externalRef: 'CRF-102', section: 'sales', status: 'Fully Completed', assignees: { [S('Development')]: 'Lee' } },
    { line: 5, title: '', externalRef: 'CRF-103' },
    { line: 7, title: 'Returns', section: 'Inventory', stage: 'Testing phase', assignees: { [S('Development')]: 'Dana Developer' } },
    { line: 8, title: 'Stock count', status: 'Parked' },
  ];
  const run = (body: unknown, token = tok.sup) => h.call('POST', '/o/acme/admin/import/ERP', { token, body });
  const count = async () => (await q<{ n: number }>(sql`SELECT count(*)::int AS n FROM tasks WHERE org_id = ${orgId}`))[0]!.n;

  it('only people who manage the project', async () => {
    expect((await run({ rows: rows(), dryRun: true }, tok.dev)).status).toBe(403);
  });

  it('a dry run writes nothing and lists errors and unmatched values', async () => {
    const before = await count();
    const logs = (await q<{ n: number }>(sql`SELECT count(*)::int AS n FROM activity_log`))[0]!.n;
    const r = await run({ rows: rows(), dryRun: true });
    expect(r.status).toBe(200);
    expect(await count()).toBe(before);
    expect((await q<{ n: number }>(sql`SELECT count(*)::int AS n FROM activity_log`))[0]!.n).toBe(logs);
    expect(r.body.unmatched.names).toEqual([{ key: 'zed unknown', name: 'Zed Unknown', rows: 1 }]);
    expect(r.body.unmatched.stages.map((s: any) => s.key)).toEqual(['testing phase']);
    expect(r.body.unmatched.statuses.map((s: any) => s.key)).toEqual(['parked']);
    expect(r.body.counts).toMatchObject({ rows: 5, errors: 1, newSections: 2 });
    const byLine = Object.fromEntries(r.body.rows.map((x: any) => [x.line, x]));
    expect(byLine[3]).toMatchObject({ stage: 'QA Testing', status: 'open' }); // Dev done + Delivery sent, QA has one pass of two
    expect(byLine[4]).toMatchObject({ stage: 'Done', status: 'done' });
    expect(byLine[5].errors).toContain('No task title');
    // Lee is matched by unique first name; Quinn too.
    expect(r.body.unmatched.names.find((n: any) => n.key === 'lee' || n.key === 'quinn')).toBeUndefined();
  });

  it('confirm needs every value matched, then imports in one go', async () => {
    expect((await run({ rows: rows(), dryRun: false })).status).toBe(400);
    const before = await count();
    const r = await run({ rows: rows(), dryRun: false, nameMap: { 'zed unknown': 'skip' }, stageMap: { 'testing phase': S('QA Testing') }, statusMap: { parked: 'open' } });
    expect(r.status).toBe(200);
    expect(r.body.imported).toBe(4);
    expect(await count()).toBe(before + 4);

    const t = await q(sql`SELECT t.id, t.number, t.status, t.priority, t.estimate_minutes, t.due_at, t.completed_at, s.name AS stage, sec.name AS section
      FROM tasks t JOIN pipeline_stages s ON s.id = t.current_stage_id LEFT JOIN sections sec ON sec.id = t.section_id WHERE t.org_id = ${orgId} ORDER BY t.number`);
    const by = (title: string) => t.find((x: any) => x.number === r.body.firstNumber + ['Sales invoice', 'Purchase order', 'Returns', 'Stock count'].indexOf(title));
    expect(t.map((x: any) => x.number)).toEqual([...Array(t.length)].map((_, i) => t[0].number + i)); // consecutive numbers
    expect(by('Sales invoice')).toMatchObject({ stage: 'QA Testing', status: 'open', priority: 'high', estimate_minutes: 360, section: 'Sales' });
    expect(by('Sales invoice').due_at).toBeTruthy();
    expect(by('Purchase order')).toMatchObject({ stage: 'Done', status: 'done', section: 'Sales' }); // "sales" reuses the new section
    expect(by('Purchase order').completed_at).toBeNull(); // imported work never counts as this week's output (Module 13)
    expect(by('Returns')).toMatchObject({ stage: 'QA Testing', section: 'Inventory' });
    expect(by('Stock count')).toMatchObject({ stage: 'Development', status: 'open', section: null });

    const a = await q(sql`SELECT a.assignee_id, a.status, a.completed_at, s.name AS stage FROM task_assignments a JOIN pipeline_stages s ON s.id = a.stage_id WHERE a.task_id = ${by('Sales invoice').id}`);
    expect(a.find((x: any) => x.stage === 'Development')).toMatchObject({ assignee_id: mid.dev, status: 'passed' });
    expect(a.find((x: any) => x.stage === 'Development')).toMatchObject({ status: 'passed', completed_at: null });
    expect(a.filter((x: any) => x.stage === 'QA Testing')).toEqual([expect.objectContaining({ assignee_id: mid.qa, status: 'pending', completed_at: null })]); // Zed skipped
    const po = await q(sql`SELECT assignee_id, status FROM task_assignments WHERE task_id = ${by('Purchase order').id}`);
    expect(po).toEqual([{ assignee_id: mid.lee, status: 'passed' }]);
    const tr = await q(sql`SELECT kind FROM task_transitions WHERE task_id = ${by('Purchase order').id}`);
    expect(tr.map((x: any) => x.kind)).toEqual(['complete']);
    const [log] = await q(sql`SELECT changes FROM activity_log WHERE action = 'project.imported'`);
    expect(log.changes).toMatchObject({ tasks: 4, skippedRows: 1, sectionsCreated: 2 });

    // The same CRF numbers again are refused row by row (no duplicates on a second run).
    const again = await run({ rows: rows().slice(0, 2), dryRun: true });
    expect(again.body.rows.every((x: any) => x.errors.some((e: string) => e.includes('already in this project')))).toBe(true);
  });

  it('parses spreadsheet dates and name lists', () => {
    expect(parseSheetDate('2027-03-14')).toBe('2027-03-14');
    expect(parseSheetDate('14/03/2027')).toBe('2027-03-14');
    expect(parseSheetDate('03/14/2027')).toBe('2027-03-14'); // month first only when day first is impossible
    expect(parseSheetDate('14-Mar-27')).toBe('2027-03-14');
    expect(parseSheetDate('Mar 14, 2027')).toBe('2027-03-14');
    expect(parseSheetDate('31/02/2027')).toBeNull();
    expect(parseSheetDate('soon')).toBeNull();
    expect(splitNames('Ali, Sara & Bilal / Zed and Kim')).toEqual(['Ali', 'Sara', 'Bilal', 'Zed', 'Kim']);
  });
});

describe('FR-14.4 export', () => {
  const get = (path: string, token: string) => h.app.request(`/api/v1/o/acme/admin/export${path}`, { headers: { authorization: `Bearer ${token}` } });

  it('Owner only; JSON has every table and no secrets', async () => {
    expect((await get('', tok.admin)).status).toBe(403);
    await h.call('POST', '/o/acme/projects/ERP/tasks', { token: tok.sup, body: { title: '=HYPERLINK("http://x")' } });
    const res = await get('?format=json', tok.owner);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="muster-acme-.*\.json"$/);
    const text = await res.text();
    const data = JSON.parse(text);
    for (const k of ['organization', 'members', 'teams', 'pipelines', 'pipeline_stages', 'projects', 'sections', 'tasks', 'task_assignments', 'task_transitions',
      'task_comments', 'bug_reports', 'time_entries', 'time_requests', 'timesheets', 'work_sessions', 'work_breaks', 'holidays', 'rooms', 'room_members', 'room_attendance', 'activity_log']) {
      expect(Array.isArray(data[k]), k).toBe(true);
    }
    expect(data.members.find((m: any) => m.email === 'dev@adm.test')).toMatchObject({ fullName: 'Dana Developer', role: 'member', status: 'active' });
    expect(text).not.toMatch(/argon2|passwordHash|password_hash|tokenHash|refreshTokenHash/);
    expect(data.tasks[0].search).toBeUndefined();
    expect(data.activity_log.some((e: any) => e.action === 'project.imported')).toBe(true);
    expect((await get('?format=json', tok.owner)).status).toBe(429); // one a minute
  });

  it('CSV per table, guarded against formulas', async () => {
    expect((await get('?format=csv', tok.owner)).status).toBe(400); // needs a table
    const res = await get('?format=csv&table=tasks', tok.owner);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/csv');
    const text = await res.text();
    expect(text.split('\r\n')[0]).toContain('"title"');
    expect(text).toContain(`"'=HYPERLINK(""http://x"")"`);
    const [log] = await q(sql`SELECT changes FROM activity_log WHERE action = 'org.exported' ORDER BY id DESC LIMIT 1`);
    expect(log.changes).toEqual({ format: 'csv', table: 'tasks' });
  });
});

describe('FR-14.5 retention and erasure', () => {
  it('purges workdays and room visits older than the retention period, in the org calendar', async () => {
    const today = partsIn(new Date(), 'UTC').date;
    const old = monthsBefore(today, 13), recent = monthsBefore(today, 2), mid4 = monthsBefore(today, 4);
    const room = newId();
    await h.deps.db.execute(sql`INSERT INTO rooms (id, org_id, name) VALUES (${room}, ${orgId}, 'Lounge')`);
    for (const d of [old, recent, mid4]) {
      await h.deps.db.execute(sql`INSERT INTO work_sessions (id, org_id, membership_id, work_date, clock_in_at, clock_out_at)
        VALUES (${newId()}, ${orgId}, ${mid.qa}, ${d}, ${`${d}T09:00:00Z`}, ${`${d}T17:00:00Z`})`);
      await h.deps.db.execute(sql`INSERT INTO room_attendance (id, org_id, room_id, membership_id, joined_at, left_at)
        VALUES (${newId()}, ${orgId}, ${room}, ${mid.qa}, ${`${d}T09:00:00Z`}, ${`${d}T10:00:00Z`})`);
    }
    const ws = await q<{ id: string }>(sql`SELECT id FROM work_sessions WHERE work_date = ${old} AND membership_id = ${mid.qa}`);
    await h.deps.db.execute(sql`INSERT INTO work_breaks (id, work_session_id, started_at, ended_at) VALUES (${newId()}, ${ws[0]!.id}, ${`${old}T12:00:00Z`}, ${`${old}T12:30:00Z`})`);

    await purgeRetention(h.deps.db); // default 12 months
    const dates = async () => (await q<{ d: string }>(sql`SELECT work_date::text AS d FROM work_sessions WHERE membership_id = ${mid.qa} ORDER BY work_date`)).map((r) => r.d);
    expect(await dates()).toEqual([mid4, recent]);
    expect((await q(sql`SELECT id FROM room_attendance WHERE membership_id = ${mid.qa}`)).length).toBe(2);
    expect((await q(sql`SELECT id FROM work_breaks WHERE work_session_id = ${ws[0]!.id}`)).length).toBe(0);

    await h.call('PATCH', '/o/acme/admin/settings', { token: tok.owner, body: { retentionMonths: 3 } });
    await purgeRetention(h.deps.db);
    expect(await dates()).toEqual([recent]);
    expect((await q(sql`SELECT id FROM room_attendance WHERE membership_id = ${mid.qa}`)).length).toBe(1);
  });

  it('erases a former member’s personal data and keeps the work', async () => {
    const [task] = await q<{ id: string }>(sql`SELECT task_id AS id FROM task_assignments WHERE assignee_id = ${mid.lee} LIMIT 1`);
    await h.deps.db.execute(sql`INSERT INTO time_entries (id, org_id, membership_id, task_id, started_at, ended_at, note)
      VALUES (${newId()}, ${orgId}, ${mid.lee}, ${task!.id}, now() - interval '3 hours', now() - interval '2 hours', 'Dentist at 4, back later')`);
    await h.deps.db.execute(sql`INSERT INTO work_sessions (id, org_id, membership_id, work_date, clock_in_at, clock_out_at)
      VALUES (${newId()}, ${orgId}, ${mid.lee}, '2026-12-01', '2026-12-01T09:00:00Z', '2026-12-01T17:00:00Z')`);
    await h.deps.db.execute(sql`UPDATE memberships SET status_text = 'On leave', dnd_until = now() + interval '1 day' WHERE id = ${mid.lee}`);

    const erase = (name: string, token = tok.admin) => h.call('POST', `/o/acme/admin/members/${mid.lee}/erase`, { token, body: { confirmName: name } });
    expect((await erase('Lee Chen', tok.sup)).status).toBe(403);
    expect((await erase('Lee Chen')).status).toBe(409); // still active
    await h.call('DELETE', `/o/acme/members/${mid.lee}`, { token: tok.owner });
    expect((await erase('Lee')).status).toBe(400); // name must match
    expect((await h.call('GET', '/o/acme/admin/members/former', { token: tok.admin })).body.members).toEqual([expect.objectContaining({ id: mid.lee, erasedAt: null })]);

    const r = await erase('lee chen');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ anonymized: true, removed: { workdays: 1 } });
    const [u] = await q(sql`SELECT u.full_name, u.email, u.password_hash FROM users u JOIN memberships m ON m.user_id = u.id WHERE m.id = ${mid.lee}`);
    expect(u.full_name).toBe('Former member');
    expect(u.email).toMatch(/^erased-.*@invalid\.local$/);
    expect(u.password_hash).not.toMatch(/argon2/);
    expect((await h.call('GET', '/me', { token: tok.lee })).status).toBe(401); // sessions revoked
    expect((await h.call('POST', '/auth/login', { body: { email: 'lee@adm.test', password: 'correct horse battery' } })).status).toBe(401);
    const [m] = await q(sql`SELECT status_text, dnd_until FROM memberships WHERE id = ${mid.lee}`);
    expect(m).toEqual({ status_text: null, dnd_until: null });
    expect(await q(sql`SELECT id FROM work_sessions WHERE membership_id = ${mid.lee}`)).toEqual([]);
    expect((await q(sql`SELECT note FROM time_entries WHERE membership_id = ${mid.lee}`))[0]).toEqual({ note: null });
    // Work stays: assignment and the time entry (totals) remain.
    expect((await q(sql`SELECT id FROM task_assignments WHERE assignee_id = ${mid.lee}`)).length).toBeGreaterThan(0);
    const [log] = await q(sql`SELECT changes::text AS c FROM activity_log WHERE action = 'member.erased'`);
    expect(log.c).not.toMatch(/lee|Chen|adm\.test/i);
    expect((await h.call('GET', '/o/acme/admin/members/former', { token: tok.admin })).body.members[0].erasedAt).toBeTruthy();
  });
});
