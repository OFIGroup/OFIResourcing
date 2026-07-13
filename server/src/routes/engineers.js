import { Router } from 'express';
import { db } from '../lib/db.js';
import { requireEditor } from '../lib/auth.js';

export const engineersRouter = Router();

engineersRouter.get('/', (_req, res) => {
  res.json(db.prepare('SELECT * FROM engineers ORDER BY sort_order, name').all());
});

engineersRouter.post('/', requireEditor, (req, res) => {
  const { name, email, role_title, capacity, is_external, color, work_days, department } = req.body || {};
  if (!name) return res.status(400).json({ error: 'name required' });
  const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM engineers').get().m;
  const info = db
    .prepare(`INSERT INTO engineers(name, email, role_title, capacity, is_external, color, sort_order, work_days, department)
              VALUES(?,?,?,?,?,?,?,?,?)`)
    .run(name, email || null, role_title || null, capacity ?? 1.0, is_external ? 1 : 0, color || '#4e79a7', maxOrder + 1, work_days || '1,2,3,4,5', department || 'Engineering');
  res.json(db.prepare('SELECT * FROM engineers WHERE id = ?').get(info.lastInsertRowid));
});

engineersRouter.patch('/:id', requireEditor, (req, res) => {
  const fields = ['name', 'email', 'role_title', 'capacity', 'is_external', 'active', 'color', 'sort_order', 'work_days', 'department'];
  const sets = [];
  const vals = [];
  for (const f of fields) {
    if (f in (req.body || {})) {
      sets.push(`${f} = ?`);
      let v = req.body[f];
      if (f === 'is_external' || f === 'active') v = v ? 1 : 0;
      vals.push(v);
    }
  }
  if (!sets.length) return res.status(400).json({ error: 'nothing to update' });
  vals.push(req.params.id);
  db.prepare(`UPDATE engineers SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  res.json(db.prepare('SELECT * FROM engineers WHERE id = ?').get(req.params.id));
});

engineersRouter.delete('/:id', requireEditor, (req, res) => {
  db.prepare('DELETE FROM engineers WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});
