import { Router } from 'express';
import { db } from '../lib/db.js';
import { requireAuth, requireEditor, isLeadership } from '../lib/auth.js';
import { visibleEngineerIds } from '../lib/visibility.js';
import { costVisibleEngineerIds } from '../lib/rates.js';

export const engineersRouter = Router();

engineersRouter.get('/', requireAuth, (req, res) => {
  const rows = db.prepare('SELECT * FROM engineers ORDER BY sort_order, name').all();
  const vis = visibleEngineerIds(req.user);
  const list = vis === null ? rows : rows.filter((e) => vis.has(e.id));
  const costVis = costVisibleEngineerIds(req.user); // null = all; Set = those; empty = none
  res.json(list.map((e) => (costVis === null || costVis.has(e.id)) ? e : { ...e, cost_rate: null }));
});

engineersRouter.post('/', requireEditor, (req, res) => {
  const { name, email, role_title, capacity, is_external, color, work_days, department, cost_rate, manager_id } = req.body || {};
  if (!name) return res.status(400).json({ error: 'name required' });
  const lead = isLeadership(req.user); // only leadership may set cost rate / reporting line
  const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM engineers').get().m;
  const info = db
    .prepare(`INSERT INTO engineers(name, email, role_title, capacity, is_external, color, sort_order, work_days, department, cost_rate, manager_id)
              VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
    .run(name, email || null, role_title || null, capacity ?? 1.0, is_external ? 1 : 0, color || '#4e79a7', maxOrder + 1, work_days || '1,2,3,4,5', department || 'Engineering',
         lead ? (Number(cost_rate) || 0) : 0, lead ? (manager_id || null) : null);
  res.json(db.prepare('SELECT * FROM engineers WHERE id = ?').get(info.lastInsertRowid));
});

engineersRouter.patch('/:id', requireEditor, (req, res) => {
  const fields = ['name', 'email', 'role_title', 'capacity', 'is_external', 'active', 'color', 'sort_order', 'work_days', 'department'];
  if (isLeadership(req.user)) fields.push('cost_rate', 'manager_id'); // cost rate & reporting line: leadership only
  const sets = [];
  const vals = [];
  for (const f of fields) {
    if (f in (req.body || {})) {
      sets.push(`${f} = ?`);
      let v = req.body[f];
      if (f === 'is_external' || f === 'active') v = v ? 1 : 0;
      else if (f === 'cost_rate') v = Number(v) || 0;
      else if (f === 'manager_id') v = v || null; // '' / 0 → no manager
      vals.push(v);
    }
  }
  if (!sets.length) return res.status(400).json({ error: 'nothing to update' });
  vals.push(req.params.id);
  db.prepare(`UPDATE engineers SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  res.json(db.prepare('SELECT * FROM engineers WHERE id = ?').get(req.params.id));
});

engineersRouter.delete('/:id', requireEditor, (req, res) => {
  const id = Number(req.params.id);
  db.transaction(() => {
    // clear references that would otherwise trip a foreign-key constraint
    db.prepare('UPDATE engineers SET manager_id = NULL WHERE manager_id = ?').run(id); // their reports lose this manager
    db.prepare('UPDATE users SET engineer_id = NULL WHERE engineer_id = ?').run(id);    // unlink any login
    db.prepare('DELETE FROM engineers WHERE id = ?').run(id);                            // allocations/leave/unavailability cascade
  })();
  res.json({ ok: true });
});
