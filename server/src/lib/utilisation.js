import { db } from './db.js';
import { eachDay, isWeekend, maxISO, minISO, overlaps, parseISO } from './dates.js';

/**
 * Compute per-engineer, per-working-day utilisation for a date window.
 * Returns { byEngineer: { [engineerId]: { days: {iso: {alloc, leave, capacity}}, ... } } }
 *
 * utilisation for a day = sum(allocation.percent for allocations covering that day)
 * availability is reduced by approved leave (leave.percent).
 */
export function computeUtilisation(startISO, endISO, { includeWeekends = false, visibleIds = null } = {}) {
  let engineers = db.prepare('SELECT * FROM engineers WHERE active = 1 ORDER BY sort_order, name').all();
  if (visibleIds) engineers = engineers.filter((e) => visibleIds.has(e.id)); // scope to what the viewer may see
  const allocations = db
    .prepare(`SELECT * FROM allocations WHERE start_date IS NOT NULL AND end_date IS NOT NULL
              AND start_date <= ? AND end_date >= ?`)
    .all(endISO, startISO);
  const leaves = db
    .prepare(`SELECT * FROM leave WHERE start_date <= ? AND end_date >= ?`)
    .all(endISO, startISO);
  const unavail = db
    .prepare(`SELECT * FROM unavailability WHERE start_date <= ? AND end_date >= ?`)
    .all(endISO, startISO);

  const days = eachDay(startISO, endISO).filter((d) => includeWeekends || !isWeekend(d));
  const isoDow = (d) => { const n = parseISO(d).getUTCDay(); return n === 0 ? 7 : n; };

  const byEngineer = {};
  for (const e of engineers) {
    const workSet = new Set(String(e.work_days || '1,2,3,4,5').split(',').map((s) => Number(s.trim())));
    byEngineer[e.id] = { engineerId: e.id, days: {}, peak: 0, totalAllocDays: 0, workSet };
    for (const d of days) {
      const working = workSet.has(isoDow(d));
      byEngineer[e.id].days[d] = { alloc: 0, leave: 0, unavail: 0, capacity: working ? e.capacity * 100 : 0 };
    }
  }

  for (const a of allocations) {
    const bucket = byEngineer[a.engineer_id];
    if (!bucket) continue;
    const s = maxISO(a.start_date, startISO);
    const en = minISO(a.end_date, endISO);
    for (const d of eachDay(s, en)) {
      if (!includeWeekends && isWeekend(d)) continue;
      if (bucket.days[d]) {
        bucket.days[d].alloc += a.percent;
        bucket.totalAllocDays += a.percent / 100;
      }
    }
  }

  for (const lv of leaves) {
    const bucket = byEngineer[lv.engineer_id];
    if (!bucket) continue;
    if (lv.approval_status === 'Declined') continue;
    const s = maxISO(lv.start_date, startISO);
    const en = minISO(lv.end_date, endISO);
    for (const d of eachDay(s, en)) {
      if (!includeWeekends && isWeekend(d)) continue;
      if (bucket.days[d]) bucket.days[d].leave = Math.max(bucket.days[d].leave, lv.percent);
    }
  }

  for (const ua of unavail) {
    const bucket = byEngineer[ua.engineer_id];
    if (!bucket) continue;
    const s = maxISO(ua.start_date, startISO);
    const en = minISO(ua.end_date, endISO);
    for (const d of eachDay(s, en)) {
      if (!includeWeekends && isWeekend(d)) continue;
      if (bucket.days[d]) bucket.days[d].unavail = Math.max(bucket.days[d].unavail, ua.percent);
    }
  }

  for (const id of Object.keys(byEngineer)) {
    const b = byEngineer[id];
    for (const d of Object.keys(b.days)) b.peak = Math.max(b.peak, b.days[d].alloc);
  }

  return { start: startISO, end: endISO, days, byEngineer };
}

export { overlaps };
