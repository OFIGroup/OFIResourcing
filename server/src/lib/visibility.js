import { db } from './db.js';
import { isLeadership, normalizeRole } from './auth.js';

// The set of engineer ids a user is allowed to see. Returns null to mean "everyone".
// leadership & manager → all resources (managers just default the PM filter to their own name in the UI).
// employee → ONLY themselves (their own schedule, on their own projects).
// supervisor → their own linked resource ∪ everyone in their team(s) ∪ anyone assigned to a project they
// manage. Team(s) = their linked resource's department plus any teams explicitly assigned (user_teams).
// (Cost/rate visibility is separate — managers still see cost only for direct reports; see lib/rates.js.)
export function visibleEngineerIds(user) {
  if (!user) return new Set();
  const role = normalizeRole(user.role);
  if (isLeadership(user) || role === 'manager') return null; // see all resources
  if (role === 'employee') return new Set(user.engineer_id ? [user.engineer_id] : []);
  const ids = new Set();
  const teams = new Set();

  if (user.engineer_id) {
    ids.add(user.engineer_id);
    const e = db.prepare('SELECT department FROM engineers WHERE id = ?').get(user.engineer_id);
    if (e && e.department) teams.add(e.department);
  }
  for (const r of db.prepare('SELECT team FROM user_teams WHERE user_id = ?').all(user.id)) teams.add(r.team);

  if (teams.size) {
    const arr = [...teams];
    const rows = db.prepare(`SELECT id FROM engineers WHERE department IN (${arr.map(() => '?').join(',')})`).all(...arr);
    for (const row of rows) ids.add(row.id);
  }

  // …plus any resource assigned to a project this user manages (even if outside their team).
  for (const row of db.prepare(
    `SELECT DISTINCT a.engineer_id AS id FROM allocations a JOIN projects p ON p.id = a.project_id
     WHERE p.manager_id = ? AND a.engineer_id IS NOT NULL`).all(user.id)) ids.add(row.id);

  return ids;
}

// Filter rows to those whose engineer is visible to the user (a null set = see all).
export function filterVisible(user, rows, key = 'engineer_id') {
  const vis = visibleEngineerIds(user);
  if (vis === null) return rows;
  return rows.filter((r) => vis.has(r[key]));
}

// The set of project ids a user may see. null = all. employee → only projects they're allocated to.
export function visibleProjectIds(user) {
  if (!user) return new Set();
  if (normalizeRole(user.role) !== 'employee') return null; // everyone else sees all projects
  if (!user.engineer_id) return new Set();
  return new Set(db.prepare('SELECT DISTINCT project_id AS id FROM allocations WHERE engineer_id = ? AND project_id IS NOT NULL')
    .all(user.engineer_id).map((r) => r.id));
}
