// Organization time zone helpers. Work hours, attendance days and timesheet weeks are wall-clock times in the
// org's zone, which may differ from the browser's (a laptop left on UTC, a member travelling).

const fmts = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string) {
  let f = fmts.get(tz);
  if (!f) fmts.set(tz, (f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })));
  return f;
}
/** Milliseconds the zone is ahead of UTC at instant t. */
function offset(t: number, tz: string) {
  const p = Object.fromEntries(fmt(tz).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!) - Math.floor(t / 1000) * 1000;
}

/** The instant a wall clock in `tz` shows `hhmm` on `date` (YYYY-MM-DD). DST-safe. */
export function zonedInstant(date: string, hhmm: string, tz: string): Date {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = hhmm.split(':').map(Number);
  const wall = Date.UTC(y!, mo! - 1, d!, h ?? 0, mi ?? 0);
  let t = wall - offset(wall, tz);
  t = wall - offset(t, tz);
  return new Date(t);
}

/** Today's date (YYYY-MM-DD) in `tz`. */
export const todayIn = (tz: string, at = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(at);

/** One CSV cell: quoted, and neutralised if a spreadsheet would read it as a formula. */
export const csvCell = (v: unknown) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};
