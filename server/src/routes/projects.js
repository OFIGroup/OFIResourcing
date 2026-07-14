import { Router } from 'express';
import { db } from '../lib/db.js';
import { requireAuth, requireEditor } from '../lib/auth.js';

export const projectsRouter = Router();

projectsRouter.get('/', (_req, res) => {
  res.json(db.prepare('SELECT * FROM projects ORDER BY category, sort_order, name').all());
});

projectsRouter.post('/', requireEditor, (req, res) => {
  const { job_number, name, pm, site, category, status, hard_deadline, color } = req.body || {};
  if (!name) return res.status(400).json({ error: 'name required' });
  const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM projects').get().m;
  const info = db
    .prepare(`INSERT INTO projects(job_number, name, pm, site, category, status, hard_deadline, color, sort_order)
              VALUES(?,?,?,?,?,?,?,?,?)`)
    .run(job_number || null, name, pm || null, site || null, category || null, status || null,
         hard_deadline || null, color || '#59a14f', maxOrder + 1);
  res.json(db.prepare('SELECT * FROM projects WHERE id = ?').get(info.lastInsertRowid));
});

projectsRouter.patch('/:id', requireEditor, (req, res) => {
  const fields = ['job_number', 'name', 'pm', 'site', 'category', 'status', 'hard_deadline', 'color', 'sort_order', 'archived'];
  const sets = [];
  const vals = [];
  for (const f of fields) {
    if (f in (req.body || {})) { sets.push(`${f} = ?`); vals.push(req.body[f]); }
  }
  if (!sets.length) return res.status(400).json({ error: 'nothing to update' });
  vals.push(req.params.id);
  db.prepare(`UPDATE projects SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  res.json(db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id));
});

projectsRouter.delete('/:id', requireEditor, (req, res) => {
  db.prepare('DELETE FROM projects WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// Shift the WHOLE project (every allocation + requirement) by N days (signed: + forward, − back).
projectsRouter.post('/:id/shift', requireEditor, (req, res) => {
  const id = Number(req.params.id);
  const days = Math.trunc(Number((req.body || {}).days));
  if (!days) return res.status(400).json({ error: 'a non-zero number of days is required' });
  const mod = `${days >= 0 ? '+' : ''}${days} days`;
  const tx = db.transaction(() => {
    const allocations = db.prepare(
      `UPDATE allocations SET start_date=date(start_date,?), end_date=date(end_date,?)
       WHERE project_id=? AND start_date IS NOT NULL AND end_date IS NOT NULL`).run(mod, mod, id).changes;
    const requirements = db.prepare(
      `UPDATE requirements SET start_date=date(start_date,?), end_date=date(end_date,?) WHERE project_id=?`).run(mod, mod, id).changes;
    return { allocations, requirements };
  });
  res.json(tx());
});

// Apply a delay's date math (no transaction of its own — caller wraps). Items starting on/after `from`
// move by `days`; items spanning `from` are extended (or split, only for positive `days`).
function applyDelay(id, from, days, mode) {
  const mod = `${days >= 0 ? '+' : ''}${days} days`;
  const aShift = db.prepare(`UPDATE allocations SET start_date=date(start_date,?), end_date=date(end_date,?) WHERE project_id=? AND start_date>=?`).run(mod, mod, id, from).changes;
  const rShift = db.prepare(`UPDATE requirements SET start_date=date(start_date,?), end_date=date(end_date,?) WHERE project_id=? AND start_date>=?`).run(mod, mod, id, from).changes;
  let extended = 0, split = 0;
  if (mode === 'split' && days > 0) {
    const spanA = db.prepare(`SELECT * FROM allocations WHERE project_id=? AND start_date<? AND end_date>=?`).all(id, from, from);
    const truncA = db.prepare(`UPDATE allocations SET end_date=date(?, '-1 day') WHERE id=?`);
    const insA = db.prepare(`INSERT INTO allocations(engineer_id, project_id, task_name, role, percent, start_date, end_date, percent_complete, status, comments, predecessors)
                             VALUES(?,?,?,?,?, date(?,?), date(?,?), ?, ?, ?, ?)`);
    for (const a of spanA) { truncA.run(from, a.id); insA.run(a.engineer_id, a.project_id, a.task_name, a.role, a.percent, from, mod, a.end_date, mod, a.percent_complete, a.status, a.comments, a.predecessors); split++; }
    const spanR = db.prepare(`SELECT * FROM requirements WHERE project_id=? AND start_date<? AND end_date>=?`).all(id, from, from);
    const truncR = db.prepare(`UPDATE requirements SET end_date=date(?, '-1 day') WHERE id=?`);
    const insR = db.prepare(`INSERT INTO requirements(project_id, role, required_fte, start_date, end_date, note) VALUES(?,?,?, date(?,?), date(?,?), ?)`);
    for (const r of spanR) { truncR.run(from, r.id); insR.run(r.project_id, r.role, r.required_fte, from, mod, r.end_date, mod, r.note); split++; }
  } else {
    // extend spanning items (also used for pull-in / resize); clamp so end never lands before start
    const aExt = db.prepare(`UPDATE allocations SET end_date=MAX(start_date, date(end_date,?)) WHERE project_id=? AND start_date<? AND end_date>=?`).run(mod, id, from, from).changes;
    const rExt = db.prepare(`UPDATE requirements SET end_date=MAX(start_date, date(end_date,?)) WHERE project_id=? AND start_date<? AND end_date>=?`).run(mod, id, from, from).changes;
    extended = aExt + rExt;
  }
  return { shifted: aShift + rShift, extended, split };
}

// Insert a delay/break of N days at a date, and record it so it can be resized/removed later.
projectsRouter.post('/:id/delay', requireEditor, (req, res) => {
  const id = Number(req.params.id);
  const days = Math.trunc(Number((req.body || {}).days));
  const from = (req.body || {}).from;
  const mode = (req.body || {}).mode === 'split' ? 'split' : 'extend';
  if (!days) return res.status(400).json({ error: 'a non-zero number of days is required' });
  if (!from || !/^\d{4}-\d{2}-\d{2}$/.test(from)) return res.status(400).json({ error: 'a valid from date (YYYY-MM-DD) is required' });
  if (mode === 'split' && days < 0) return res.status(400).json({ error: 'splitting needs a positive number of days' });
  const result = db.transaction(() => {
    const r = applyDelay(id, from, days, mode);
    r.id = db.prepare('INSERT INTO delays(project_id, from_date, days, mode) VALUES(?,?,?,?)').run(id, from, days, mode).lastInsertRowid;
    return r;
  })();
  res.json(result);
});

// List the delays recorded on a project.
projectsRouter.get('/:id/delays', requireAuth, (req, res) => {
  res.json(db.prepare('SELECT * FROM delays WHERE project_id=? ORDER BY from_date').all(Number(req.params.id)));
});

// Resize a delay to `days` (applies the difference, extending or pulling work in).
projectsRouter.patch('/:id/delays/:did', requireEditor, (req, res) => {
  const id = Number(req.params.id), did = Number(req.params.did);
  const newDays = Math.trunc(Number((req.body || {}).days));
  const d = db.prepare('SELECT * FROM delays WHERE id=? AND project_id=?').get(did, id);
  if (!d) return res.status(404).json({ error: 'delay not found' });
  if (!newDays) return res.status(400).json({ error: 'a non-zero number of days is required' });
  db.transaction(() => {
    if (newDays !== d.days) applyDelay(id, d.from_date, newDays - d.days, 'extend'); // shift by the difference
    db.prepare('UPDATE delays SET days=? WHERE id=?').run(newDays, did);
  })();
  res.json({ ok: true, days: newDays });
});

// Remove a delay: pull the work back in by its size, then delete the record.
projectsRouter.delete('/:id/delays/:did', requireEditor, (req, res) => {
  const id = Number(req.params.id), did = Number(req.params.did);
  const d = db.prepare('SELECT * FROM delays WHERE id=? AND project_id=?').get(did, id);
  if (!d) return res.status(404).json({ error: 'delay not found' });
  db.transaction(() => {
    applyDelay(id, d.from_date, -d.days, 'extend'); // reverse the shift
    db.prepare('DELETE FROM delays WHERE id=?').run(did);
  })();
  res.json({ ok: true });
});

// Merge this project into another: move its allocations & requirements to the target, then delete it.
projectsRouter.post('/:id/merge', requireEditor, (req, res) => {
  const source = Number(req.params.id);
  const target = Number((req.body || {}).into);
  if (!target || target === source) return res.status(400).json({ error: 'A different target project is required' });
  if (!db.prepare('SELECT id FROM projects WHERE id = ?').get(target)) return res.status(404).json({ error: 'Target project not found' });
  if (!db.prepare('SELECT id FROM projects WHERE id = ?').get(source)) return res.status(404).json({ error: 'Source project not found' });
  const tx = db.transaction(() => {
    const allocations = db.prepare('UPDATE allocations SET project_id = ? WHERE project_id = ?').run(target, source).changes;
    const requirements = db.prepare('UPDATE requirements SET project_id = ? WHERE project_id = ?').run(target, source).changes;
    db.prepare('DELETE FROM projects WHERE id = ?').run(source);
    return { allocations, requirements };
  });
  res.json(tx());
});
