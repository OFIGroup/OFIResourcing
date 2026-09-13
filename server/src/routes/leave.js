import { Router } from 'express';
import { db } from '../lib/db.js';
import { requireAuth, requireEditor } from '../lib/auth.js';
import { visibleEngineerIds } from '../lib/visibility.js';

export const leaveRouter = Router();

const SELECT = `SELECT l.*, e.name AS engineer_name FROM leave l LEFT JOIN engineers e ON e.id = l.engineer_id`;

leaveRouter.get('/', requireAuth, (req, res) => {
  const { from, to } = req.query;
  let sql = SELECT;
  const params = [];
  if (from && to) {
    sql += ` WHERE l.start_date <= ? AND l.end_date >= ?`;
    params.push(to, from);
  }
  sql += ' ORDER BY l.start_date';
  const rows = db.prepare(sql).all(...params);
  const vis = visibleEngineerIds(req.user);
  res.json(vis === null ? rows : rows.filter((l) => vis.has(l.engineer_id)));
});

leaveRouter.post('/', requireEditor, (req, res) => {
  const b = req.body || {};
  if (!b.engineer_id || !b.start_date || !b.end_date) {
    return res.status(400).json({ error: 'engineer_id, start_date, end_date required' });
  }
  const info = db
    .prepare(`INSERT INTO leave(engineer_id, type, description, start_date, end_date, percent, approval_status, approver, comments)
              VALUES(?,?,?,?,?,?,?,?,?)`)
    .run(b.engineer_id, b.type || 'Annual Leave', b.description || null, b.start_date, b.end_date,
         b.percent ?? 100, b.approval_status || 'Submitted', b.approver || null, b.comments || null);
  res.json(db.prepare(SELECT + ' WHERE l.id = ?').get(info.lastInsertRowid));
});

leaveRouter.patch('/:id', requireEditor, (req, res) => {
  const fields = ['engineer_id', 'type', 'description', 'start_date', 'end_date', 'percent', 'approval_status', 'approver', 'comments'];
  const sets = [];
  const vals = [];
  for (const f of fields) {
    if (f in (req.body || {})) { sets.push(`${f} = ?`); vals.push(req.body[f]); }
  }
  if (!sets.length) return res.status(400).json({ error: 'nothing to update' });
  vals.push(req.params.id);
  db.prepare(`UPDATE leave SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  res.json(db.prepare(SELECT + ' WHERE l.id = ?').get(req.params.id));
});

leaveRouter.delete('/:id', requireEditor, (req, res) => {
  db.prepare('DELETE FROM leave WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});
