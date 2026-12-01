import { Router } from 'express';
import { db } from '../lib/db.js';
import { requireEditor } from '../lib/auth.js';

export const rolesRouter = Router();

rolesRouter.get('/', (_req, res) => {
  res.json(db.prepare('SELECT * FROM roles ORDER BY sort_order, name').all());
});

rolesRouter.post('/', requireEditor, (req, res) => {
  const name = (req.body?.name || '').toString().trim();
  if (!name) return res.status(400).json({ error: 'name required' });
  const max = db.prepare('SELECT COALESCE(MAX(sort_order),0) m FROM roles').get().m;
  try {
    const info = db.prepare('INSERT INTO roles(name, sort_order) VALUES(?,?)').run(name, max + 1);
    res.json(db.prepare('SELECT * FROM roles WHERE id=?').get(info.lastInsertRowid));
  } catch {
    res.status(400).json({ error: 'That role already exists' });
  }
});

// Set the precedence order of roles (drives dropdown order everywhere). Body: { ids: [...] } in the
// desired order; sort_order is rewritten to match.
rolesRouter.post('/reorder', requireEditor, (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Number.isFinite) : null;
  if (!ids || !ids.length) return res.status(400).json({ error: 'ids array required' });
  const upd = db.prepare('UPDATE roles SET sort_order=? WHERE id=?');
  db.transaction(() => ids.forEach((id, i) => upd.run(i, id)))();
  res.json(db.prepare('SELECT * FROM roles ORDER BY sort_order, name').all());
});

// Rename a role; cascades the new name onto every allocation & requirement using it.
// If the new name already exists as another role, this becomes a merge.
rolesRouter.patch('/:id', requireEditor, (req, res) => {
  const role = db.prepare('SELECT * FROM roles WHERE id=?').get(req.params.id);
  if (!role) return res.status(404).json({ error: 'role not found' });
  const newName = (req.body?.name || '').toString().trim();
  if (!newName) return res.status(400).json({ error: 'name required' });
  if (newName === role.name) return res.json(role);
  const existing = db.prepare('SELECT id FROM roles WHERE name=? AND id<>?').get(newName, role.id);
  const tx = db.transaction(() => {
    const allocations = db.prepare('UPDATE allocations SET role=? WHERE role=?').run(newName, role.name).changes;
    const requirements = db.prepare('UPDATE requirements SET role=? WHERE role=?').run(newName, role.name).changes;
    db.prepare('UPDATE role_lines SET role=? WHERE role=?').run(newName, role.name);
    if (existing) db.prepare('DELETE FROM roles WHERE id=?').run(role.id);          // merged into existing
    else db.prepare('UPDATE roles SET name=? WHERE id=?').run(newName, role.id);
    return { allocations, requirements, merged: !!existing };
  });
  res.json(tx());
});

// Merge this role into another (by target role id): re-tag allocations/requirements, delete this role.
rolesRouter.post('/:id/merge', requireEditor, (req, res) => {
  const role = db.prepare('SELECT * FROM roles WHERE id=?').get(req.params.id);
  const target = db.prepare('SELECT * FROM roles WHERE id=?').get(Number(req.body?.into));
  if (!role || !target) return res.status(404).json({ error: 'role not found' });
  if (role.id === target.id) return res.status(400).json({ error: 'pick a different target' });
  const tx = db.transaction(() => {
    const allocations = db.prepare('UPDATE allocations SET role=? WHERE role=?').run(target.name, role.name).changes;
    const requirements = db.prepare('UPDATE requirements SET role=? WHERE role=?').run(target.name, role.name).changes;
    db.prepare('UPDATE role_lines SET role=? WHERE role=?').run(target.name, role.name);
    db.prepare('DELETE FROM roles WHERE id=?').run(role.id);
    return { allocations, requirements };
  });
  res.json(tx());
});

rolesRouter.delete('/:id', requireEditor, (req, res) => {
  db.prepare('DELETE FROM roles WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});
