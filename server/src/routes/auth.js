import { Router } from 'express';
import { db } from '../lib/db.js';
import { verifyLogin, signToken, requireAuth, requireAdmin, requireEditor, hashPassword, normalizeRole } from '../lib/auth.js';

export const authRouter = Router();

// Replace a user's team assignments with the given list (trimmed, de-duped).
function setUserTeams(userId, teams) {
  if (!Array.isArray(teams)) return;
  db.prepare('DELETE FROM user_teams WHERE user_id = ?').run(userId);
  const ins = db.prepare('INSERT OR IGNORE INTO user_teams(user_id, team) VALUES(?,?)');
  for (const t of [...new Set(teams.map((x) => String(x).trim()).filter(Boolean))]) ins.run(userId, t);
}

authRouter.post('/login', (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: 'email and password required' });
  const user = verifyLogin(email, password);
  if (!user) return res.status(401).json({ error: 'Invalid credentials' });
  const token = signToken(user);
  res.json({ token, user: { id: user.id, email: user.email, name: user.name, role: normalizeRole(user.role), engineer_id: user.engineer_id ?? null } });
});

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

// Candidate project managers (leadership / manager) — used to assign a project's manager.
authRouter.get('/managers', requireEditor, (_req, res) => {
  res.json(db.prepare("SELECT id, name, email, role FROM users WHERE role IN ('leadership','manager') ORDER BY name").all());
});

// Admin (leadership): list / create users
authRouter.get('/users', requireAdmin, (_req, res) => {
  const users = db.prepare('SELECT id, email, name, role, engineer_id, created_at FROM users ORDER BY name').all();
  const teamsByUser = {};
  for (const r of db.prepare('SELECT user_id, team FROM user_teams').all()) (teamsByUser[r.user_id] ||= []).push(r.team);
  res.json(users.map((u) => ({ ...u, role: normalizeRole(u.role), teams: teamsByUser[u.id] || [] })));
});

authRouter.post('/users', requireAdmin, (req, res) => {
  const { email, name, password, role, engineer_id, teams } = req.body || {};
  if (!email || !name || !password) return res.status(400).json({ error: 'email, name, password required' });
  try {
    const info = db
      .prepare('INSERT INTO users(email, name, password_hash, role, engineer_id) VALUES(?,?,?,?,?)')
      .run(String(email).toLowerCase().trim(), name, hashPassword(password), normalizeRole(role), engineer_id || null);
    setUserTeams(info.lastInsertRowid, teams);
    res.json({ id: info.lastInsertRowid });
  } catch (e) {
    res.status(400).json({ error: 'Could not create user (email may already exist)' });
  }
});

authRouter.delete('/users/:id', requireAdmin, (req, res) => {
  if (Number(req.params.id) === req.user.id) return res.status(400).json({ error: "You can't delete your own account" });
  const target = db.prepare('SELECT role FROM users WHERE id = ?').get(req.params.id);
  const remaining = db.prepare("SELECT COUNT(*) c FROM users WHERE id != ? AND role IN ('leadership','admin')").get(req.params.id).c;
  if (target && normalizeRole(target.role) === 'leadership' && remaining === 0) return res.status(400).json({ error: 'Cannot delete the last leadership user' });
  db.transaction(() => {
    db.prepare('UPDATE projects SET manager_id = NULL WHERE manager_id = ?').run(req.params.id); // unassign from projects they manage
    db.prepare('DELETE FROM users WHERE id = ?').run(req.params.id); // user_teams cascade
  })();
  res.json({ ok: true });
});

authRouter.patch('/users/:id', requireAdmin, (req, res) => {
  const b = req.body || {};
  const sets = [];
  const vals = [];
  if (b.name) { sets.push('name = ?'); vals.push(b.name); }
  if (b.role !== undefined) {
    const newRole = normalizeRole(b.role);
    if (newRole !== 'leadership') {
      // never let the last leadership user be demoted — that would lock everyone out of user admin
      const target = db.prepare('SELECT role FROM users WHERE id = ?').get(req.params.id);
      const others = db.prepare("SELECT COUNT(*) c FROM users WHERE id != ? AND role IN ('leadership','admin')").get(req.params.id).c;
      if (target && normalizeRole(target.role) === 'leadership' && others === 0) {
        return res.status(400).json({ error: 'Cannot remove the last leadership user — promote someone else to Leadership first' });
      }
    }
    sets.push('role = ?'); vals.push(newRole);
  }
  if (b.password) { sets.push('password_hash = ?'); vals.push(hashPassword(b.password)); }
  if ('engineer_id' in b) { sets.push('engineer_id = ?'); vals.push(b.engineer_id || null); }
  if (sets.length) {
    vals.push(req.params.id);
    db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  }
  if ('teams' in b) setUserTeams(Number(req.params.id), b.teams);
  if (!sets.length && !('teams' in b)) return res.status(400).json({ error: 'nothing to update' });
  res.json({ ok: true });
});
