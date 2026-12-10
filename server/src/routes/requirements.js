import { Router } from 'express';
import { db } from '../lib/db.js';
import { requireEditor } from '../lib/auth.js';

export const requirementsRouter = Router();

requirementsRouter.get('/', (req, res) => {
  const { project_id } = req.query;
  if (project_id) {
    return res.json(db.prepare('SELECT * FROM requirements WHERE project_id = ? ORDER BY role, start_date').all(project_id));
  }
  res.json(db.prepare('SELECT * FROM requirements ORDER BY project_id, role, start_date').all());
});

requirementsRouter.post('/', requireEditor, (req, res) => {
  const b = req.body || {};
  if (!b.project_id || !b.start_date || !b.end_date) {
    return res.status(400).json({ error: 'project_id, start_date, end_date required' });
  }
  const info = db
    .prepare(`INSERT INTO requirements(project_id, role, required_fte, start_date, end_date, note, task)
              VALUES(?,?,?,?,?,?,?)`)
    .run(b.project_id, b.role || null, b.required_fte ?? 1.0, b.start_date, b.end_date, b.note || null, (b.task || '').toString().trim() || null);
  res.json(db.prepare('SELECT * FROM requirements WHERE id = ?').get(info.lastInsertRowid));
});

requirementsRouter.patch('/:id', requireEditor, (req, res) => {
  const fields = ['role', 'required_fte', 'start_date', 'end_date', 'note', 'task'];
  const sets = [];
  const vals = [];
  for (const f of fields) {
    if (f in (req.body || {})) { sets.push(`${f} = ?`); vals.push(req.body[f]); }
  }
  if (!sets.length) return res.status(400).json({ error: 'nothing to update' });
  vals.push(req.params.id);
  db.prepare(`UPDATE requirements SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  res.json(db.prepare('SELECT * FROM requirements WHERE id = ?').get(req.params.id));
});

requirementsRouter.delete('/:id', requireEditor, (req, res) => {
  db.prepare('DELETE FROM requirements WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});
