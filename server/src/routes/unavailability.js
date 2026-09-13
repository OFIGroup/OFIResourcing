import { Router } from 'express';
import { db } from '../lib/db.js';
import { requireAuth, requireEditor } from '../lib/auth.js';
import { visibleEngineerIds } from '../lib/visibility.js';

export const unavailabilityRouter = Router();

const SELECT = `SELECT u.*, e.name AS engineer_name FROM unavailability u LEFT JOIN engineers e ON e.id = u.engineer_id`;

unavailabilityRouter.get('/', requireAuth, (req, res) => {
  const { from, to } = req.query;
  let sql = SELECT;
  const params = [];
  if (from && to) { sql += ' WHERE u.start_date <= ? AND u.end_date >= ?'; params.push(to, from); }
  sql += ' ORDER BY u.start_date';
  const rows = db.prepare(sql).all(...params);
  const vis = visibleEngineerIds(req.user);
  res.json(vis === null ? rows : rows.filter((u) => vis.has(u.engineer_id)));
});

unavailabilityRouter.post('/', requireEditor, (req, res) => {
  const b = req.body || {};
  if (!b.engineer_id || !b.start_date || !b.end_date) {
    return res.status(400).json({ error: 'engineer_id, start_date, end_date required' });
  }
  const info = db
    .prepare(`INSERT INTO unavailability(engineer_id, type, start_date, end_date, percent, note, created_by)
              VALUES(?,?,?,?,?,?,?)`)
    .run(b.engineer_id, b.type || 'Sick', b.start_date, b.end_date, b.percent ?? 100, b.note || null, req.user.email);
  res.json(db.prepare(SELECT + ' WHERE u.id = ?').get(info.lastInsertRowid));
});

unavailabilityRouter.patch('/:id', requireEditor, (req, res) => {
  const fields = ['engineer_id', 'type', 'start_date', 'end_date', 'percent', 'note'];
  const sets = [];
  const vals = [];
  for (const f of fields) {
    if (f in (req.body || {})) { sets.push(`${f} = ?`); vals.push(req.body[f]); }
  }
  if (!sets.length) return res.status(400).json({ error: 'nothing to update' });
  vals.push(req.params.id);
  db.prepare(`UPDATE unavailability SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  res.json(db.prepare(SELECT + ' WHERE u.id = ?').get(req.params.id));
});

unavailabilityRouter.delete('/:id', requireEditor, (req, res) => {
  db.prepare('DELETE FROM unavailability WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});
