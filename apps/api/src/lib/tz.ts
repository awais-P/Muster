// Organization-time-zone helpers (no dependencies). Dates are YYYY-MM-DD, times HH:MM in the org's zone.
const cache = new Map<string, Intl.DateTimeFormat>();
const fmt = (tz: string) => {
  let f = cache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    cache.set(tz, f);
  }
  return f;
};

/** Wall-clock parts of an instant in `tz`. */
export function partsIn(at: Date, tz: string) {
  const p = Object.fromEntries(fmt(tz).formatToParts(at).map((x) => [x.type, x.value]));
  const date = `${p.year}-${p.month}-${p.day}`;
  return { date, minutes: Number(p.hour) * 60 + Number(p.minute), seconds: Number(p.second) };
}
const offsetAt = (at: Date, tz: string) => {
  const { date, minutes, seconds } = partsIn(at, tz);
  return Date.parse(`${date}T00:00:00Z`) + (minutes * 60 + seconds) * 1000 - Math.floor(at.getTime() / 1000) * 1000;
};

/** The instant of a wall-clock time ("09:00" or "09:00:00") on `date` in `tz`. */
export function instantOf(date: string, hhmm: string, tz: string): Date {
  const guess = Date.parse(`${date}T${hhmm.slice(0, 5)}:00Z`);
  let t = guess - offsetAt(new Date(guess), tz);
  const again = guess - offsetAt(new Date(t), tz);
  if (again !== t) t = again; // across a DST change
  return new Date(t);
}

export const isoWeekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
export const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export function datesBetween(from: string, to: string) {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}
