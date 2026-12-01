import { Router } from 'express';
import { db } from '../lib/db.js';
import { requireAuth, requireEditor } from '../lib/auth.js';
import { visibleProjectIds } from '../lib/visibility.js';
import { addDays, dayOfWeek } from '../lib/dates.js';
import { setWeekOnce, coalesce } from './allocations.js';

// Role lines: the planned roles on a project's allocation grid. An OPEN line (no engineer) carries its own
// week-by-week hours — the unfilled resource need. Assigning a resource moves those hours onto the person's
// allocations; taking the person off again moves them back onto the (re-opened) line.
export const roleLinesRouter = Router();

const isISO = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
const clampPct = (v) => Math.max(0, Math.min(500, Math.round(Number(v) || 0)));
const mondayOf = (iso) => { const dow = dayOfWeek(iso); return addDays(iso, -(dow === 0 ? 6 : dow - 1)); };

function withWeeks(lines) {
  if (!lines.length) return [];
  const byId = new Map(lines.map((l) => [l.id, { ...l, weeks: {} }]));
  for (const w of db.prepare('SELECT * FROM role_line_weeks WHERE percent > 0').all()) {
    const l = byId.get(w.line_id);
    if (l) l.weeks[w.week_start] = w.percent;
  }
  return [...byId.values()];
}
const oneLine = (id) => withWeeks(db.prepare('SELECT * FROM role_lines WHERE id = ?').all(id))[0] || null;

roleLinesRouter.get('/', requireAuth, (req, res) => {
  const pid = Number(req.query.project_id) || null;
  const rows = pid
    ? db.prepare('SELECT * FROM role_lines WHERE project_id = ? ORDER BY id').all(pid)
    : db.prepare('SELECT * FROM role_lines ORDER BY project_id, id').all();
  const vis = visibleProjectIds(req.user);
  res.json(withWeeks(vis === null ? rows : rows.filter((l) => vis.has(l.project_id))));
});

roleLinesRouter.post('/', requireEditor, (req, res) => {
  const pid = Number(req.body?.project_id);
  const role = (req.body?.role || '').toString().trim();
  if (!pid || !role) return res.status(400).json({ error: 'project_id and role required' });
  if (!db.prepare('SELECT id FROM projects WHERE id = ?').get(pid)) return res.status(404).json({ error: 'project not found' });
  const info = db.prepare('INSERT INTO role_lines(project_id, role) VALUES(?,?)').run(pid, role);
  res.json(oneLine(info.lastInsertRowid));
});

// Set the % needed on open role lines for a block of weeks. Body: { cells: [{ line_id, week_start, percent }] }
roleLinesRouter.post('/set-weeks', requireEditor, (req, res) => {
  const cells = Array.isArray(req.body?.cells) ? req.body.cells : null;
  if (!cells) return res.status(400).json({ error: 'cells array required' });
  const open = new Set(db.prepare('SELECT id FROM role_lines WHERE engineer_id IS NULL').all().map((l) => l.id));
  const valid = cells.filter((c) => open.has(Number(c.line_id)) && isISO(c.week_start));
  const put = db.prepare(`INSERT INTO role_line_weeks(line_id, week_start, percent) VALUES(?,?,?)
                          ON CONFLICT(line_id, week_start) DO UPDATE SET percent = excluded.percent`);
  const del = db.prepare('DELETE FROM role_line_weeks WHERE line_id = ? AND week_start = ?');
  db.transaction(() => {
    for (const c of valid) {
      const wk = mondayOf(c.week_start), pct = clampPct(c.percent);
      if (pct > 0) put.run(Number(c.line_id), wk, pct); else del.run(Number(c.line_id), wk);
    }
  })();
  res.json({ count: valid.length });
});

// Fill an open line with a resource: its weekly hours become that person's allocations on the project.
roleLinesRouter.post('/:id/assign', requireEditor, (req, res) => {
  const line = db.prepare('SELECT * FROM role_lines WHERE id = ?').get(Number(req.params.id));
  const eng = Number(req.body?.engineer_id);
  if (!line) return res.status(404).json({ error: 'role line not found' });
  if (line.engineer_id) return res.status(400).json({ error: 'That role is already filled' });
  if (!eng || !db.prepare('SELECT id FROM engineers WHERE id = ?').get(eng)) return res.status(400).json({ error: 'engineer_id required' });
  if (db.prepare('SELECT id FROM role_lines WHERE project_id = ? AND engineer_id = ?').get(line.project_id, eng)) {
    return res.status(400).json({ error: 'That resource is already filling a role on this project' });
  }
  db.transaction(() => {
    const weeks = db.prepare('SELECT * FROM role_line_weeks WHERE line_id = ? AND percent > 0 ORDER BY week_start').all(line.id);
    for (const w of weeks) setWeekOnce(eng, line.project_id, w.week_start, w.percent, line.role, req.user.email);
    if (weeks.length) coalesce(line.project_id, eng);
    db.prepare('DELETE FROM role_line_weeks WHERE line_id = ?').run(line.id);
    db.prepare('UPDATE role_lines SET engineer_id = ? WHERE id = ?').run(eng, line.id);
  })();
  res.json(oneLine(line.id));
});

// Take a resource off a project but keep the role: their scheduled hours on the project move onto an open
// role line (the one they were filling, or a new one for `role`), week by week. Body: { project_id, engineer_id, role? }
roleLinesRouter.post('/release', requireEditor, (req, res) => {
  const pid = Number(req.body?.project_id), eng = Number(req.body?.engineer_id);
  if (!pid || !eng) return res.status(400).json({ error: 'project_id and engineer_id required' });
  const existing = db.prepare('SELECT * FROM role_lines WHERE project_id = ? AND engineer_id = ?').get(pid, eng);
  const allocs = db.prepare(
    `SELECT * FROM allocations WHERE project_id = ? AND engineer_id = ? AND start_date IS NOT NULL AND end_date IS NOT NULL`
  ).all(pid, eng);
  const role = existing?.role || (req.body?.role || '').toString().trim() || allocs.find((a) => a.role)?.role || null;
  if (!role) return res.status(400).json({ error: 'No role to leave open for this resource' });

  const id = db.transaction(() => {
    const lineId = existing
      ? existing.id
      : db.prepare('INSERT INTO role_lines(project_id, role) VALUES(?,?)').run(pid, role).lastInsertRowid;
    // each week keeps the highest % any of the person's allocations had in it (what the grid cell showed)
    const pctByWeek = new Map();
    for (const a of allocs) {
      for (let wk = mondayOf(a.start_date); wk <= a.end_date; wk = addDays(wk, 7)) {
        pctByWeek.set(wk, Math.max(pctByWeek.get(wk) || 0, a.percent));
      }
    }
    const put = db.prepare(`INSERT INTO role_line_weeks(line_id, week_start, percent) VALUES(?,?,?)
                            ON CONFLICT(line_id, week_start) DO UPDATE SET percent = excluded.percent`);
    db.prepare('DELETE FROM role_line_weeks WHERE line_id = ?').run(lineId);
    for (const [wk, pct] of pctByWeek) if (pct > 0) put.run(lineId, wk, clampPct(pct));
    const del = db.prepare('DELETE FROM allocations WHERE id = ?');
    for (const a of allocs) del.run(a.id);
    db.prepare('UPDATE role_lines SET engineer_id = NULL WHERE id = ?').run(lineId);
    return lineId;
  })();
  res.json(oneLine(id));
});

// Change the role a resource is planned as on a project (the grid's Role / discipline column): re-tags their
// allocations on the project and the role line they fill. With no hours yet, the choice is kept as a filled
// role line so the row (and its role) is still there next time. Body: { project_id, engineer_id, role }
roleLinesRouter.post('/set-role', requireEditor, (req, res) => {
  const pid = Number(req.body?.project_id), eng = Number(req.body?.engineer_id);
  const role = (req.body?.role || '').toString().trim() || null;
  if (!pid || !eng) return res.status(400).json({ error: 'project_id and engineer_id required' });
  if (!db.prepare('SELECT id FROM projects WHERE id = ?').get(pid) || !db.prepare('SELECT id FROM engineers WHERE id = ?').get(eng)) {
    return res.status(404).json({ error: 'project or resource not found' });
  }
  const result = db.transaction(() => {
    const allocations = db.prepare(
      `UPDATE allocations SET role = ?, updated_at = datetime('now'), updated_by = ? WHERE project_id = ? AND engineer_id = ?`
    ).run(role, req.user.email, pid, eng).changes;
    const line = db.prepare('SELECT id FROM role_lines WHERE project_id = ? AND engineer_id = ?').get(pid, eng);
    if (line && role) db.prepare('UPDATE role_lines SET role = ? WHERE id = ?').run(role, line.id);
    else if (line) db.prepare('DELETE FROM role_lines WHERE id = ?').run(line.id);
    else if (role && !allocations) db.prepare('INSERT INTO role_lines(project_id, role, engineer_id) VALUES(?,?,?)').run(pid, role, eng);
    if (allocations) coalesce(pid, eng); // runs that now share a role merge back into single bars
    return { allocations };
  })();
  res.json(result);
});

roleLinesRouter.delete('/:id', requireEditor, (req, res) => {
  db.prepare('DELETE FROM role_lines WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// ---- helpers for other routes (run inside the caller's transaction) -----------------------------------

// Move a project's open-role weeks by `days` (weeks on/after `from` only, when given). Weeks are whole
// Monday-based weeks, so the move is snapped to the week the shifted date lands in.
export function shiftRoleLineWeeks(projectId, days, from = null) {
  const rows = db.prepare(
    `SELECT w.* FROM role_line_weeks w JOIN role_lines l ON l.id = w.line_id WHERE l.project_id = ?`
  ).all(projectId).filter((w) => !from || w.week_start >= mondayOf(from));
  if (!rows.length || !days) return 0;
  const del = db.prepare('DELETE FROM role_line_weeks WHERE line_id = ? AND week_start = ?');
  const put = db.prepare(`INSERT INTO role_line_weeks(line_id, week_start, percent) VALUES(?,?,?)
                          ON CONFLICT(line_id, week_start) DO UPDATE SET percent = MAX(percent, excluded.percent)`);
  for (const w of rows) del.run(w.line_id, w.week_start);
  for (const w of rows) put.run(w.line_id, mondayOf(addDays(w.week_start, days)), w.percent);
  return rows.length;
}
