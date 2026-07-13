import { Router } from 'express';
import { db } from '../lib/db.js';
import { verifyLogin, signToken, requireAuth, requireAdmin, hashPassword } from '../lib/auth.js';

export const authRouter = Router();

authRouter.post('/login', (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: 'email and password required' });
  const user = verifyLogin(email, password);
  if (!user) return res.status(401).json({ error: 'Invalid credentials' });
  const token = signToken(user);
  res.json({ token, user: { id: user.id, email: user.email, name: user.name, role: user.role } });
});

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

// Admin: list / create users
authRouter.get('/users', requireAdmin, (_req, res) => {
  res.json(db.prepare('SELECT id, email, name, role, created_at FROM users ORDER BY name').all());
});

authRouter.post('/users', requireAdmin, (req, res) => {
  const { email, name, password, role } = req.body || {};
  if (!email || !name || !password) return res.status(400).json({ error: 'email, name, password required' });
  const r = ['admin', 'pm', 'viewer'].includes(role) ? role : 'viewer';
  try {
    const info = db
      .prepare('INSERT INTO users(email, name, password_hash, role) VALUES(?,?,?,?)')
      .run(String(email).toLowerCase().trim(), name, hashPassword(password), r);
    res.json({ id: info.lastInsertRowid });
  } catch (e) {
    res.status(400).json({ error: 'Could not create user (email may already exist)' });
  }
});

authRouter.delete('/users/:id', requireAdmin, (req, res) => {
  if (Number(req.params.id) === req.user.id) return res.status(400).json({ error: "You can't delete your own account" });
  const remaining = db.prepare("SELECT COUNT(*) c FROM users WHERE role = 'admin' AND id != ?").get(req.params.id).c;
  const target = db.prepare('SELECT role FROM users WHERE id = ?').get(req.params.id);
  if (target && target.role === 'admin' && remaining === 0) return res.status(400).json({ error: 'Cannot delete the last admin' });
  db.prepare('DELETE FROM users WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

authRouter.patch('/users/:id', requireAdmin, (req, res) => {
  const { name, role, password } = req.body || {};
  const sets = [];
  const vals = [];
  if (name) { sets.push('name = ?'); vals.push(name); }
  if (role && ['admin', 'pm', 'viewer'].includes(role)) { sets.push('role = ?'); vals.push(role); }
  if (password) { sets.push('password_hash = ?'); vals.push(hashPassword(password)); }
  if (!sets.length) return res.status(400).json({ error: 'nothing to update' });
  vals.push(req.params.id);
  db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  res.json({ ok: true });
});
