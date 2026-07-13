// Date helpers working purely in YYYY-MM-DD strings (UTC-safe, no timezone drift).

export function toISO(d) {
  if (!d) return null;
  if (typeof d === 'string') return d.slice(0, 10);
  const dt = d instanceof Date ? d : new Date(d);
  // Use *local* date parts: SheetJS returns dates at local midnight, and
  // toISOString() would shift them across the date boundary in non-UTC zones.
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const day = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// Convert an Excel serial date (days since 1899-12-30) to YYYY-MM-DD,
// timezone-independently. Also accepts Date objects and ISO strings.
export function excelToISO(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') {
    const ms = Math.round((v - 25569) * 86400 * 1000); // 25569 = days 1899-12-30 -> 1970-01-01
    return new Date(ms).toISOString().slice(0, 10);
  }
  if (v instanceof Date) {
    return `${v.getUTCFullYear()}-${String(v.getUTCMonth() + 1).padStart(2, '0')}-${String(v.getUTCDate()).padStart(2, '0')}`;
  }
  return String(v).slice(0, 10);
}

export function parseISO(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function addDays(iso, n) {
  const dt = parseISO(iso);
  dt.setUTCDate(dt.getUTCDate() + n);
  return dt.toISOString().slice(0, 10);
}

// 0 = Sunday ... 6 = Saturday
export function dayOfWeek(iso) {
  return parseISO(iso).getUTCDay();
}

export function isWeekend(iso) {
  const d = dayOfWeek(iso);
  return d === 0 || d === 6;
}

// Inclusive list of dates from start..end
export function eachDay(startISO, endISO) {
  const out = [];
  let cur = startISO;
  while (cur <= endISO) {
    out.push(cur);
    cur = addDays(cur, 1);
  }
  return out;
}

export function maxISO(a, b) {
  return a > b ? a : b;
}
export function minISO(a, b) {
  return a < b ? a : b;
}

export function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart <= bEnd && bStart <= aEnd;
}
