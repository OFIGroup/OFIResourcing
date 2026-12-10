import { Router } from 'express';
import { db } from '../lib/db.js';
import { requireAuth, requireEditor } from '../lib/auth.js';
import { visibleEngineerIds } from '../lib/visibility.js';

export const allocationsRouter = Router();

const SELECT = `
  SELECT a.*, e.name AS engineer_name, p.name AS project_name, p.job_number, p.color AS project_color, p.category
  FROM allocations a
  LEFT JOIN engineers e ON e.id = a.engineer_id
  LEFT JOIN projects  p ON p.id = a.project_id
`;

allocationsRouter.get('/', requireAuth, (req, res) => {
  const { from, to } = req.query;
  let sql = SELECT;
  const params = [];
  if (from && to) {
    // include unscheduled (null dates) plus anything overlapping the window
    sql += ` WHERE (a.start_date IS NULL OR (a.start_date <= ? AND a.end_date >= ?))`;
    params.push(to, from);
  }
  sql += ' ORDER BY a.engineer_id, a.start_date';
  const rows = db.prepare(sql).all(...params);
  const vis = visibleEngineerIds(req.user);
  res.json(vis === null ? rows : rows.filter((a) => vis.has(a.engineer_id)));
});

allocationsRouter.post('/', requireEditor, (req, res) => {
  const b = req.body || {};
  if (!b.engineer_id || !b.project_id) return res.status(400).json({ error: 'engineer_id and project_id required' });
  const info = db
    .prepare(`INSERT INTO allocations(engineer_id, project_id, task_name, role, percent, start_date, end_date, percent_complete, status, comments, updated_by)
              VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
    .run(b.engineer_id, b.project_id, b.task_name || null, b.role ?? b.task_name ?? null, b.percent ?? 100,
         b.start_date || null, b.end_date || null, b.percent_complete ?? 0,
         b.status || null, b.comments || null, req.user.email);
  res.json(db.prepare(SELECT + ' WHERE a.id = ?').get(info.lastInsertRowid));
});

allocationsRouter.patch('/:id', requireEditor, (req, res) => {
  const fields = ['engineer_id', 'project_id', 'task_name', 'role', 'percent', 'start_date', 'end_date', 'percent_complete', 'status', 'comments'];
  const sets = [];
  const vals = [];
  for (const f of fields) {
    if (f in (req.body || {})) { sets.push(`${f} = ?`); vals.push(req.body[f]); }
  }
  if (!sets.length) return res.status(400).json({ error: 'nothing to update' });
  sets.push("updated_at = datetime('now')", 'updated_by = ?');
  vals.push(req.user.email, req.params.id);
  db.prepare(`UPDATE allocations SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  res.json(db.prepare(SELECT + ' WHERE a.id = ?').get(req.params.id));
});

// Set a resource's allocation to a project for ONE week (Mon–Sun) to `percent`. Clears the resource's
// existing coverage of that week (splitting/trimming straddling ranges), then inserts a single Mon–Sun
// allocation at the new percent (or nothing if 0). Runs inside the caller's transaction.
// `task`: the task name for the week. Left out, the week keeps the task it already had (so changing a week's %
// on the grid no longer wipes the task off it).
export function setWeekOnce(eng, proj, wkStart, pct, role, email, task) {
  const [y, m, d] = wkStart.split('-').map(Number);
  const wkEnd = new Date(Date.UTC(y, m - 1, d) + 6 * 86400000).toISOString().slice(0, 10); // Sunday
  const overlapping = db.prepare(
    `SELECT * FROM allocations WHERE engineer_id=? AND project_id=? AND start_date IS NOT NULL AND end_date IS NOT NULL AND start_date<=? AND end_date>=?`
  ).all(eng, proj, wkEnd, wkStart);
  const insAfter = db.prepare(`INSERT INTO allocations(engineer_id,project_id,task_name,role,percent,start_date,end_date,percent_complete,status,comments,predecessors)
                               VALUES(?,?,?,?,?, date(?, '+1 day'), ?, ?,?,?,?)`);
  const keepTask = (task ?? '').toString().trim() || overlapping.find((a) => a.task_name)?.task_name || null;
  for (const a of overlapping) {
    const before = a.start_date < wkStart, after = a.end_date > wkEnd;
    if (before && after) {
      db.prepare(`UPDATE allocations SET end_date=date(?, '-1 day') WHERE id=?`).run(wkStart, a.id);
      insAfter.run(a.engineer_id, a.project_id, a.task_name, a.role, a.percent, wkEnd, a.end_date, a.percent_complete, a.status, a.comments, a.predecessors);
    } else if (before) {
      db.prepare(`UPDATE allocations SET end_date=date(?, '-1 day') WHERE id=?`).run(wkStart, a.id);
    } else if (after) {
      db.prepare(`UPDATE allocations SET start_date=date(?, '+1 day') WHERE id=?`).run(wkEnd, a.id);
    } else {
      db.prepare('DELETE FROM allocations WHERE id=?').run(a.id);
    }
  }
  if (pct > 0) {
    db.prepare(`INSERT INTO allocations(engineer_id,project_id,role,task_name,percent,start_date,end_date,updated_by) VALUES(?,?,?,?,?,?,?,?)`)
      .run(eng, proj, role || null, keepTask, pct, wkStart, wkEnd, email);
  }
}
const clampPct = (v) => Math.max(0, Math.min(500, Math.round(Number(v) || 0)));
const isMonday = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
const plusDay = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d) + 86400000).toISOString().slice(0, 10); };

// Merge contiguous allocations with identical attributes for one engineer+project into single records,
// so week-by-week grid edits don't leave many identical fragments. Runs inside the caller's transaction.
export function coalesce(projId, engId) {
  const rows = db.prepare(`SELECT * FROM allocations WHERE project_id=? AND engineer_id=? AND start_date IS NOT NULL AND end_date IS NOT NULL ORDER BY start_date, end_date`).all(projId, engId);
  const same = (a, b) => (a.role || '') === (b.role || '') && a.percent === b.percent && (a.task_name || '') === (b.task_name || '')
    && (a.percent_complete || 0) === (b.percent_complete || 0) && (a.status || '') === (b.status || '') && (a.comments || '') === (b.comments || '') && (a.predecessors || '') === (b.predecessors || '');
  const upd = db.prepare('UPDATE allocations SET end_date=? WHERE id=?');
  const del = db.prepare('DELETE FROM allocations WHERE id=?');
  let cur = null, merged = 0;
  for (const a of rows) {
    if (cur && same(cur, a) && a.start_date <= plusDay(cur.end_date)) {          // adjacent or overlapping + identical
      if (a.end_date > cur.end_date) { cur.end_date = a.end_date; upd.run(cur.end_date, cur.id); }
      del.run(a.id); merged++;
    } else cur = a;
  }
  return merged;
}

allocationsRouter.post('/set-week', requireEditor, (req, res) => {
  const b = req.body || {};
  const eng = Number(b.engineer_id), proj = Number(b.project_id);
  if (!eng || !proj || !isMonday(b.week_start)) return res.status(400).json({ error: 'engineer_id, project_id and week_start (YYYY-MM-DD) required' });
  db.transaction(() => { setWeekOnce(eng, proj, b.week_start, clampPct(b.percent), b.role || null, req.user.email, b.task_name); coalesce(proj, eng); })();
  res.json({ ok: true });
});

// Bulk version for pasting a block of cells from Excel — one transaction.
allocationsRouter.post('/set-weeks', requireEditor, (req, res) => {
  const cells = Array.isArray(req.body?.cells) ? req.body.cells : null;
  if (!cells) return res.status(400).json({ error: 'cells array required' });
  const valid = cells.filter((c) => Number(c.engineer_id) && Number(c.project_id) && isMonday(c.week_start));
  db.transaction(() => {
    const pairs = new Set();
    for (const c of valid) { setWeekOnce(Number(c.engineer_id), Number(c.project_id), c.week_start, clampPct(c.percent), c.role || null, req.user.email, c.task_name); pairs.add(`${c.project_id}:${c.engineer_id}`); }
    for (const p of pairs) { const [pr, en] = p.split(':').map(Number); coalesce(pr, en); }
  })();
  res.json({ count: valid.length });
});

// Merge already-fragmented allocations across the whole database (safe: only merges identical, contiguous rows).
export function coalesceAll() {
  const pairs = db.prepare(`SELECT DISTINCT project_id, engineer_id FROM allocations WHERE start_date IS NOT NULL AND end_date IS NOT NULL`).all();
  let merged = 0;
  db.transaction(() => { for (const p of pairs) merged += coalesce(p.project_id, p.engineer_id); })();
  return merged;
}

allocationsRouter.post('/coalesce', requireEditor, (_req, res) => res.json({ merged: coalesceAll() }));

allocationsRouter.delete('/:id', requireEditor, (req, res) => {
  db.prepare('DELETE FROM allocations WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});
