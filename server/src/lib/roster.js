import { db } from './db.js';

const MS = 86400000;
const toUTC = (iso) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const toISO = (ms) => new Date(ms).toISOString().slice(0, 10);
const addDaysISO = (iso, n) => toISO(toUTC(iso) + n * MS);
const isoDow = (iso) => { const n = new Date(toUTC(iso)).getUTCDay(); return n === 0 ? 7 : n; }; // Mon=1..Sun=7
const mondayOnOrBefore = (iso) => addDaysISO(iso, -(isoDow(iso) - 1));
const maxISO = (a, b) => (a > b ? a : b);
const minISO = (a, b) => (a < b ? a : b);

// The "on" (working) blocks between startISO..endISO for a cycle defined as a day grid: `cycleWeeks`
// weeks × 7 days, `onDays` a Mon-anchored bitmask ('1' = worked) of length cycleWeeks*7, phased from
// anchorISO (rounded to its Monday) and shifted by offsetW whole weeks. Consecutive on-days merge into
// one block. Empty/invalid mask → a single continuous block; an all-off mask → no blocks.
export function rosterBlocks(startISO, endISO, anchorISO, cycleWeeks, onDays, offsetW = 0) {
  const cycleLen = Math.max(0, Math.trunc(cycleWeeks)) * 7;
  const mask = typeof onDays === 'string' ? onDays : '';
  if (cycleLen <= 0 || mask.length < cycleLen || !mask.includes('1')) {
    return mask && mask.length && !mask.includes('1') ? [] : [{ start: startISO, end: endISO }];
  }
  const anchorMon = mondayOnOrBefore(anchorISO);
  const offsetDays = Math.trunc(offsetW) * 7;
  const blocks = [];
  let cur = null;
  for (let d = startISO; d <= endISO; d = addDaysISO(d, 1)) {
    const k = Math.round((toUTC(d) - toUTC(anchorMon)) / MS);
    const idx = (((k - offsetDays) % cycleLen) + cycleLen) % cycleLen;
    if (mask[idx] === '1') {
      if (cur && addDaysISO(cur.end, 1) === d) cur.end = d;
      else { cur = { start: d, end: d }; blocks.push(cur); }
    } else cur = null;
  }
  return blocks;
}

// Remove a project engineer's scheduled coverage inside [ws,we], trimming/splitting straddling rows so
// coverage outside the window is preserved. Returns the number of rows touched.
function clearWindow(proj, eng, ws, we) {
  const overlapping = db.prepare(
    `SELECT * FROM allocations WHERE project_id=? AND engineer_id=? AND start_date IS NOT NULL AND end_date IS NOT NULL AND start_date<=? AND end_date>=?`
  ).all(proj, eng, we, ws);
  const insAfter = db.prepare(`INSERT INTO allocations(engineer_id,project_id,task_name,role,percent,start_date,end_date,percent_complete,status,comments,predecessors)
                               VALUES(?,?,?,?,?,?,?,?,?,?,?)`);
  const setEnd = db.prepare('UPDATE allocations SET end_date=? WHERE id=?');
  const setStart = db.prepare('UPDATE allocations SET start_date=? WHERE id=?');
  const del = db.prepare('DELETE FROM allocations WHERE id=?');
  let n = 0;
  for (const a of overlapping) {
    const before = a.start_date < ws, after = a.end_date > we;
    if (before && after) { setEnd.run(addDaysISO(ws, -1), a.id); insAfter.run(a.engineer_id, a.project_id, a.task_name, a.role, a.percent, addDaysISO(we, 1), a.end_date, a.percent_complete, a.status, a.comments, a.predecessors); }
    else if (before) setEnd.run(addDaysISO(ws, -1), a.id);
    else if (after) setStart.run(addDaysISO(we, 1), a.id);
    else del.run(a.id);
    n++;
  }
  return n;
}

// Rewrite each member's on-project allocations to the roster's on/off pattern within their span.
export function applyRoster(projectId) {
  const roster = db.prepare('SELECT * FROM rosters WHERE project_id=?').get(projectId);
  if (!roster) return { members: 0, created: 0, cleared: 0 };
  const members = db.prepare('SELECT * FROM roster_members WHERE roster_id=?').all(roster.id);
  const ins = db.prepare(`INSERT INTO allocations(engineer_id,project_id,role,percent,start_date,end_date,updated_by) VALUES(?,?,?,?,?,?, 'roster')`);
  let created = 0, cleared = 0;
  db.transaction(() => {
    for (const m of members) {
      if (!m.start_date || !m.end_date || m.end_date < m.start_date) continue;
      cleared += clearWindow(projectId, m.engineer_id, m.start_date, m.end_date);
      for (const b of rosterBlocks(m.start_date, m.end_date, roster.anchor_date, roster.cycle_weeks, roster.on_days, m.offset_weeks)) {
        ins.run(m.engineer_id, projectId, m.role || null, m.percent || 100, b.start, b.end);
        created++;
      }
    }
  })();
  return { members: members.length, created, cleared };
}

// Add a roster member per engineer currently allocated to the project (keeping any existing members'
// edits). Span = their min/max scheduled dates on the project; percent = their max; role = a present one.
export function populateMembers(rosterId, projectId) {
  const rows = db.prepare(
    `SELECT engineer_id, MIN(start_date) AS s, MAX(end_date) AS e, MAX(percent) AS p,
            MAX(role) AS role
       FROM allocations
      WHERE project_id=? AND engineer_id IS NOT NULL AND start_date IS NOT NULL AND end_date IS NOT NULL
      GROUP BY engineer_id`
  ).all(projectId);
  const existing = new Set(db.prepare('SELECT engineer_id FROM roster_members WHERE roster_id=?').all(rosterId).map((r) => r.engineer_id));
  const ins = db.prepare('INSERT INTO roster_members(roster_id, engineer_id, offset_weeks, start_date, end_date, percent, role) VALUES(?,?,0,?,?,?,?)');
  let added = 0;
  db.transaction(() => {
    for (const r of rows) {
      if (existing.has(r.engineer_id)) continue;
      ins.run(rosterId, r.engineer_id, r.s, r.e, r.p || 100, r.role || null);
      added++;
    }
  })();
  return added;
}
