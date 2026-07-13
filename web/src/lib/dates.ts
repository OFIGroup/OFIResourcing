// Timezone-safe YYYY-MM-DD date math for the timeline.

export function parseISO(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function toISO(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDays(iso: string, n: number): string {
  const d = parseISO(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return toISO(d);
}

export function diffDays(a: string, b: string): number {
  return Math.round((parseISO(b).getTime() - parseISO(a).getTime()) / 86400000);
}

// Inclusive list of ISO dates from start..end
export function eachDay(startISO: string, endISO: string): string[] {
  const out: string[] = [];
  let cur = startISO;
  while (cur <= endISO) { out.push(cur); cur = addDays(cur, 1); }
  return out;
}

export function dayOfWeek(iso: string): number {
  return parseISO(iso).getUTCDay();
}

export function isWeekend(iso: string): boolean {
  const d = dayOfWeek(iso);
  return d === 0 || d === 6;
}

// ISO weekday: Mon=1 .. Sun=7
export function isoWeekday(iso: string): number {
  const d = dayOfWeek(iso);
  return d === 0 ? 7 : d;
}

export function parseWorkDays(s: string | null | undefined): Set<number> {
  return new Set(String(s || '1,2,3,4,5').split(',').map((x) => Number(x.trim())).filter(Boolean));
}

export function isWorkingDay(iso: string, workDays: Set<number>): boolean {
  return workDays.has(isoWeekday(iso));
}

export function startOfWeek(iso: string): string {
  // Monday as start of week
  const dow = dayOfWeek(iso);
  const back = dow === 0 ? 6 : dow - 1;
  return addDays(iso, -back);
}

export function todayISO(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOW = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

export function fmtDay(iso: string): string {
  return String(parseISO(iso).getUTCDate());
}
export function fmtDow(iso: string): string {
  return DOW[dayOfWeek(iso)];
}
export function fmtMonth(iso: string): string {
  const d = parseISO(iso);
  return `${MONTHS[d.getUTCMonth()]} ${String(d.getUTCFullYear()).slice(2)}`;
}
export function fmtFull(iso: string): string {
  const d = parseISO(iso);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
