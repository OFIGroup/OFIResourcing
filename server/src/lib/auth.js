import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { db } from './db.js';

const JWT_SECRET = process.env.JWT_SECRET || 'dev-insecure-secret-change-me';
const TOKEN_TTL = '30d';

// The four access levels, highest → lowest capability.
//  leadership – HR / senior leadership: sees everything, all rates, user & system admin.
//  manager    – mid-level management: edits; sees their team(s) + resources on projects they manage.
//  supervisor – team leader: read-only; sees their team's allocations. No rates.
//  employee   – read-only; sees their own + their team's allocations. No rates.
export const ROLES = ['leadership', 'manager', 'supervisor', 'employee'];
// Map the previous admin/pm/viewer values (and any stray token role) onto the new set.
const LEGACY = { admin: 'leadership', pm: 'manager', viewer: 'employee' };
export function normalizeRole(r) { return LEGACY[r] || (ROLES.includes(r) ? r : 'employee'); }
export const isLeadership = (u) => !!u && normalizeRole(u.role) === 'leadership';
export const isManager = (u) => !!u && normalizeRole(u.role) === 'manager';
export const canEditRole = (r) => { const n = normalizeRole(r); return n === 'leadership' || n === 'manager'; };

export function hashPassword(plain) {
  return bcrypt.hashSync(plain, 10);
}

export function signToken(user) {
  return jwt.sign({ id: user.id, email: user.email, role: normalizeRole(user.role), name: user.name }, JWT_SECRET, {
    expiresIn: TOKEN_TTL,
  });
}

export function verifyLogin(email, password) {
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(String(email).toLowerCase().trim());
  if (!user) return null;
  if (!bcrypt.compareSync(password, user.password_hash)) return null;
  return user;
}

// Express middleware: attach a FRESH req.user, loaded from the DB by the token's id, so role / team /
// engineer-link changes take effect immediately (no re-login) and deleted users lose access at once.
export function authenticate(req, _res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  req.user = null;
  if (token) {
    try {
      const payload = jwt.verify(token, JWT_SECRET);
      const row = db.prepare('SELECT id, email, name, role, engineer_id FROM users WHERE id = ?').get(payload.id);
      if (row) req.user = { ...row, role: normalizeRole(row.role) };
    } catch {
      req.user = null;
    }
  }
  next();
}

export function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Authentication required' });
  next();
}

// leadership and manager may edit; supervisors and employees are read-only.
export function requireEditor(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Authentication required' });
  if (!canEditRole(req.user.role)) {
    return res.status(403).json({ error: 'Editing requires a manager or leadership role' });
  }
  next();
}

// leadership only (HR / senior leadership) — user & system administration.
export function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Authentication required' });
  if (!isLeadership(req.user)) return res.status(403).json({ error: 'Leadership access required' });
  next();
}
