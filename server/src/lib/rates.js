import { db } from './db.js';
import { normalizeRole } from './auth.js';

// Charge-out (billing) rates are visible to leadership and managers only.
export function canSeeChargeout(user) {
  const r = normalizeRole(user?.role);
  return r === 'leadership' || r === 'manager';
}

// Which engineers' COST rate a user may see. null = all (leadership); a Set = those ids; empty = none.
//  leadership → all;  manager → only their direct reports (engineers whose manager_id is the
//  manager's linked resource);  supervisor / employee → none.
export function costVisibleEngineerIds(user) {
  if (!user) return new Set();
  const r = normalizeRole(user.role);
  if (r === 'leadership') return null;
  if (r === 'manager' && user.engineer_id) {
    return new Set(db.prepare('SELECT id FROM engineers WHERE manager_id = ?').all(user.engineer_id).map((x) => x.id));
  }
  return new Set();
}

export function canSeeCostFor(user, engineerId) {
  const v = costVisibleEngineerIds(user);
  return v === null || v.has(engineerId);
}
