import { Router } from 'express';
import { db } from '../lib/db.js';
import { requireEditor } from '../lib/auth.js';
import { coalesceAll } from './allocations.js';

export const rolesRouter = Router();

rolesRouter.get('/', (_req, res) => {
  res.json(db.prepare('SELECT * FROM roles ORDER BY sort_order, name').all());
});

rolesRouter.post('/', requireEditor, (req, res) => {
  const name = (req.body?.name || '').toString().trim();
  if (!name) return res.status(400).json({ error: 'name required' });
  const max = db.prepare('SELECT COALESCE(MAX(sort_order),0) m FROM roles').get().m;
  // resource group: as given, else Project for a "Project …" role and Engineering for everything else
  const group = (req.body?.role_group || '').toString().trim() || (/project/i.test(name) ? 'Project' : 'Engineering');
  try {
    const info = db.prepare('INSERT INTO roles(name, sort_order, role_group) VALUES(?,?,?)').run(name, max + 1, group);
    res.json(db.prepare('SELECT * FROM roles WHERE id=?').get(info.lastInsertRowid));
  } catch {
    res.status(400).json({ error: 'That role already exists' });
  }
});

// Role names in use on allocations / requirements / role lines that are NOT in the managed list (mostly task
// names from the imported schedule), plus allocations with no role at all (name ''). For the clean-up tool.
rolesRouter.get('/unlisted', requireEditor, (_req, res) => {
  const listed = new Set(db.prepare('SELECT name FROM roles').all().map((r) => r.name));
  const today = new Date().toISOString().slice(0, 10);
  const out = new Map();
  const entry = (name) => {
    let e = out.get(name);
    if (!e) { e = { name, allocations: 0, requirements: 0, lines: 0, upcoming: false, people: new Set(), projects: new Set(), disciplines: new Map() }; out.set(name, e); }
    return e;
  };
  for (const a of db.prepare(`SELECT a.role, a.project_id, a.end_date, e.name AS engineer, e.role_title
                              FROM allocations a LEFT JOIN engineers e ON e.id = a.engineer_id`).all()) {
    const name = (a.role || '').trim();
    if (listed.has(name)) continue;
    const e = entry(name);
    e.allocations++;
    if (a.project_id) e.projects.add(a.project_id);
    if (a.engineer) e.people.add(a.engineer);
    if (a.role_title) e.disciplines.set(a.role_title, (e.disciplines.get(a.role_title) || 0) + 1);
    if (a.end_date && a.end_date >= today) e.upcoming = true;
  }
  for (const r of db.prepare('SELECT role, project_id, end_date FROM requirements').all()) {
    const name = (r.role || '').trim();
    if (!name || listed.has(name)) continue; // a requirement with no role means "any role" — that is deliberate
    const e = entry(name);
    e.requirements++; e.projects.add(r.project_id);
    if (r.end_date >= today) e.upcoming = true;
  }
  for (const l of db.prepare('SELECT role, project_id FROM role_lines').all()) {
    const name = (l.role || '').trim();
    if (!name || listed.has(name)) continue;
    const e = entry(name);
    e.lines++; e.projects.add(l.project_id); e.upcoming = true;
  }
  res.json([...out.values()].map((e) => ({
    name: e.name, allocations: e.allocations, requirements: e.requirements, lines: e.lines, upcoming: e.upcoming,
    projects: e.projects.size, people: [...e.people].sort(),
    disciplines: [...e.disciplines.entries()].map(([role, count]) => ({ role, count, listed: listed.has(role) })),
  })).sort((a, b) => (Number(b.upcoming) - Number(a.upcoming)) || a.name.localeCompare(b.name)));
});

// Re-tag everything using an unlisted role name. Body: { from, to } — `to` is a role in the list, or
// '@discipline' to give each allocation its person's own discipline (only where that discipline is itself in
// the list; the rest are left alone and counted as skipped). `from` '' means allocations with no role.
rolesRouter.post('/retag', requireEditor, (req, res) => {
  const from = (req.body?.from || '').toString().trim();
  const to = (req.body?.to || '').toString().trim();
  if (!to) return res.status(400).json({ error: 'a target role is required' });
  const byDiscipline = to === '@discipline';
  if (!byDiscipline && !db.prepare('SELECT id FROM roles WHERE name = ?').get(to)) return res.status(400).json({ error: `"${to}" is not in the role list` });
  if (from && db.prepare('SELECT id FROM roles WHERE name = ?').get(from)) return res.status(400).json({ error: `"${from}" is a listed role — merge it from the list above instead` });
  const match = from ? 'TRIM(role) = ?' : "(role IS NULL OR TRIM(role) = '')";
  const args = from ? [from] : [];
  const result = db.transaction(() => {
    let allocations, requirements = 0, lines = 0;
    if (byDiscipline) {
      allocations = db.prepare(
        `UPDATE allocations SET role = (SELECT e.role_title FROM engineers e WHERE e.id = allocations.engineer_id)
         WHERE ${match} AND engineer_id IN (SELECT id FROM engineers WHERE role_title IN (SELECT name FROM roles))`
      ).run(...args).changes;
    } else {
      allocations = db.prepare(`UPDATE allocations SET role = ? WHERE ${match}`).run(to, ...args).changes;
      if (from) {
        requirements = db.prepare('UPDATE requirements SET role = ? WHERE TRIM(role) = ?').run(to, from).changes;
        lines = db.prepare('UPDATE role_lines SET role = ? WHERE TRIM(role) = ?').run(to, from).changes;
      }
    }
    const skipped = db.prepare(`SELECT COUNT(*) c FROM allocations WHERE ${match}`).get(...args).c;
    return { allocations, requirements, lines, skipped };
  })();
  coalesceAll(); // bars that now share a role merge back together
  res.json(result);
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
  // { role_group } on its own moves the role to another resource group
  const group = req.body?.role_group == null ? '' : String(req.body.role_group).trim();
  if (group && group !== role.role_group) { db.prepare('UPDATE roles SET role_group=? WHERE id=?').run(group, role.id); role.role_group = group; }
  const newName = (req.body?.name || '').toString().trim();
  if (!newName && group) return res.json({ ...role, allocations: 0, requirements: 0, merged: false });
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
