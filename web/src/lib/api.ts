export type Role4 = 'leadership' | 'manager' | 'supervisor' | 'employee';
export interface User {
  id: number; email: string; name: string; role: Role4;
  engineer_id?: number | null; teams?: string[]; created_at?: string;
}
// Access-level labels + capability helpers, shared by the UI.
export const ROLE_LABELS: Record<Role4, string> = {
  leadership: 'Leadership / HR', manager: 'Manager', supervisor: 'Supervisor', employee: 'Employee',
};
export const ROLE_HELP: Record<Role4, string> = {
  leadership: 'Sees everything, all rates, and manages users.',
  manager: 'Can edit. Sees their team(s) and anyone on projects they manage.',
  supervisor: 'Read-only. Sees their team’s allocations. No rates.',
  employee: 'Read-only. Sees their own and their team’s allocations. No rates.',
};
export const canEditRole = (r: string) => r === 'leadership' || r === 'manager';
// Charge-out rates + the Costs view are visible to leadership and managers only.
export const canSeeRates = (r: string) => r === 'leadership' || r === 'manager';
export interface Manager { id: number; name: string; email: string; role: string; }
export interface ProjectRate { role: string; rate: number; } // role '' = project default
export interface CostRow {
  project_id: number; job_number: string | null; name: string; category: string | null; archived?: number;
  fteDays: number; revenue: number; cost: number; costComplete: boolean; margin: number | null;
}
export interface Costing { from: string; to: string; rows: CostRow[]; totals: { fteDays: number; revenue: number; cost: number; costComplete: boolean; margin: number | null }; }
export interface ForecastPerson { engineer_id: number; engineer_name: string; role: string | null; fteDays: number; revenue: number; cost: number; costSeen: boolean; charge_rate: number; cost_rate: number | null; }
export interface ForecastRow {
  project_id: number; job_number: string | null; name: string; category: string | null; archived?: number;
  start: string; end: string; fteDays: number; revenue: number; cost: number; costComplete: boolean;
  margin: number | null; marginPct: number | null; breakdown: ForecastPerson[];
}
export interface Forecast { rows: ForecastRow[]; totals: { fteDays: number; revenue: number; cost: number; costComplete: boolean; margin: number | null; marginPct: number | null }; }
export interface Engineer {
  id: number; name: string; email: string | null; role_title: string | null;
  capacity: number; is_external: number; active: number; color: string | null; sort_order: number;
  work_days: string; // ISO weekdays worked, e.g. "1,2,3,4,5" (Mon=1..Sun=7)
  department: string;
  cost_rate?: number | null;   // internal cost ($/day); null when the viewer isn't allowed to see it
  manager_id?: number | null;  // reports-to (another engineer)
}
export interface Project {
  id: number; job_number: string | null; name: string; pm: string | null; site: string | null;
  category: string | null; status: string | null; hard_deadline: string | null; color: string | null; sort_order: number;
  archived?: number; manager_id?: number | null; brief?: string | null;
  confidence?: number; // 0–100: how likely a FUTURE PROSPECTS project is to go ahead (ignored for other categories)
  grid_order?: string | null; demand_order?: string | null; // manual row order on the Allocation grid / Project demand (JSON row keys)
}

// A "future prospect" is work that isn't won yet. Its allocations and requirements count toward resource
// loading at the project's confidence (a 100% allocation on a 40%-confidence prospect counts as 40%).
export const isProspect = (category: string | null | undefined) => /prospect/i.test(category || '');
export const projectWeight = (p: Pick<Project, 'category' | 'confidence'>) =>
  (isProspect(p.category) ? Math.max(0, Math.min(100, p.confidence ?? 100)) / 100 : 1);
/** project id → loading weight (1 for everything that isn't a prospect, or isn't in the list) */
export function projectWeights(projects: Project[]): (projectId: number) => number {
  const m = new Map(projects.map((p) => [p.id, projectWeight(p)]));
  return (id) => m.get(id) ?? 1;
}
export interface Allocation {
  id: number; engineer_id: number; project_id: number; task_name: string | null; role: string | null;
  percent: number; start_date: string | null; end_date: string | null;
  percent_complete: number; status: string | null; comments: string | null;
  engineer_name?: string; project_name?: string; job_number?: string | null; project_color?: string | null; category?: string | null;
}
export interface Role { id: number; name: string; sort_order: number; role_group?: string; }
// The kinds of resource a role can be. The Pipeline Overview totals demand by these. (Administration comes later.)
export const ROLE_GROUPS = ['Engineering', 'Project'];
export const roleGroupOf = (r: Pick<Role, 'role_group'> | undefined) => r?.role_group || 'Engineering';

// ---- change history ----
// What to show history for. A project / resource can be `deep`: everything that happened on it, not just its own details.
export type HistoryScope =
  | { scope: 'allocation'; project_id: number; engineer_id: number }   // one person's time on one project
  | { scope: 'project_role'; project_id: number; role: string }        // one role on one project: requirements, people, open roles ('' = no role)
  | { scope: 'requirement' | 'role_line' | 'role' | 'leave' | 'unavailability'; id: number }
  | { scope: 'project' | 'engineer'; id: number; deep?: boolean }
  | { scope: 'all' };
export interface HistoryItem { kind: string; title: string; action: 'added' | 'changed' | 'deleted' | 'note'; changes: { field: string; from: string; to: string }[]; }
// one user action (everything it added / changed / deleted)
export interface HistoryBatch { batch: string; at: string; user: string | null; user_name: string | null; label: string; items: HistoryItem[]; restorable: boolean; restored: boolean; }
export interface BinEntry { batch: string; at: string; user: string | null; user_name: string | null; label: string; title: string; count: number; detail: string[]; expires_at: string; }
// A role name in use that isn't in the managed list (name '' = allocations with no role at all).
export interface UnlistedRole {
  name: string; allocations: number; requirements: number; lines: number; upcoming: boolean; projects: number;
  people: string[]; disciplines: { role: string; count: number; listed: boolean }[];
}
// A planned role on a project's allocation grid. engineer_id null = still open (unfilled): `weeks` then holds
// the % of one person needed per week (keyed by the Monday). Once filled, the hours live on allocations.
export interface RoleLine { id: number; project_id: number; role: string; engineer_id: number | null; weeks: Record<string, number>; task?: string | null; }
export interface Roster { id: number; project_id: number; cycle_weeks: number; on_days: string; anchor_date: string; }
export interface RosterMember {
  id: number; roster_id: number; engineer_id: number; engineer_name?: string;
  offset_weeks: number; start_date: string | null; end_date: string | null; percent: number; role: string | null;
}
export interface Delay { id: number; project_id: number; from_date: string; days: number; mode: string; created_at?: string; }
export interface Requirement {
  id: number; project_id: number; role: string | null; required_fte: number;
  start_date: string; end_date: string; note: string | null;
  task?: string | null; // what the role will be doing ("Drawing reviews")
}
export interface Unavailability {
  id: number; engineer_id: number; type: string; start_date: string; end_date: string;
  percent: number; note: string | null; engineer_name?: string;
}
export interface Leave {
  id: number; engineer_id: number; type: string | null; description: string | null;
  start_date: string; end_date: string; percent: number; approval_status: string | null;
  approver: string | null; comments: string | null; engineer_name?: string;
}
export interface UtilDay { alloc: number; leave: number; capacity: number; }
export interface Utilisation {
  start: string; end: string; days: string[];
  byEngineer: Record<string, { engineerId: number; days: Record<string, UtilDay>; peak: number; totalAllocDays: number }>;
}

// Sort projects by job number: numeric numbers ascending first, then text/TBA, then unnumbered.
export function compareProjects(a: Project, b: Project): number {
  const num = (j: string | null) => { if (!j) return null; const n = Number(j); return Number.isFinite(n) ? n : null; };
  const na = num(a.job_number), nb = num(b.job_number);
  if (na !== null && nb !== null) return na - nb || a.name.localeCompare(b.name);
  if (na !== null) return -1;
  if (nb !== null) return 1;
  const ja = a.job_number || '~', jb = b.job_number || '~';
  return ja.localeCompare(jb) || a.name.localeCompare(b.name);
}

let token: string | null = localStorage.getItem('ofi_token');
export function setToken(t: string | null) {
  token = t;
  if (t) localStorage.setItem('ofi_token', t);
  else localStorage.removeItem('ofi_token');
}
export function getToken() { return token; }

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`/api${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let msg = `${res.status}`;
    try { msg = (await res.json()).error || msg; } catch { /* ignore */ }
    throw new Error(msg);
  }
  if (res.status === 204) return undefined as T;
  return res.json();
}

export const api = {
  login: (email: string, password: string) => req<{ token: string; user: User }>('POST', '/auth/login', { email, password }),
  me: () => req<{ user: User }>('GET', '/auth/me'),

  users: () => req<User[]>('GET', '/auth/users'),
  managers: () => req<Manager[]>('GET', '/auth/managers'),
  createUser: (u: { email: string; name: string; password: string; role: string; engineer_id?: number | null; teams?: string[] }) => req<{ id: number }>('POST', '/auth/users', u),
  updateUser: (id: number, u: { name?: string; role?: string; password?: string; engineer_id?: number | null; teams?: string[] }) => req<{ ok: boolean }>('PATCH', `/auth/users/${id}`, u),
  deleteUser: (id: number) => req<{ ok: boolean }>('DELETE', `/auth/users/${id}`),

  engineers: () => req<Engineer[]>('GET', '/engineers'),
  createEngineer: (e: Partial<Engineer>) => req<Engineer>('POST', '/engineers', e),
  updateEngineer: (id: number, e: Partial<Engineer>) => req<Engineer>('PATCH', `/engineers/${id}`, e),
  deleteEngineer: (id: number) => req<void>('DELETE', `/engineers/${id}`),

  projects: () => req<Project[]>('GET', '/projects'),
  createProject: (p: Partial<Project>) => req<Project>('POST', '/projects', p),
  updateProject: (id: number, p: Partial<Project>) => req<Project>('PATCH', `/projects/${id}`, p),
  deleteProject: (id: number) => req<void>('DELETE', `/projects/${id}`),
  mergeProject: (sourceId: number, intoId: number) => req<{ allocations: number; requirements: number }>('POST', `/projects/${sourceId}/merge`, { into: intoId }),
  projectRates: (id: number) => req<ProjectRate[]>('GET', `/projects/${id}/rates`),
  setProjectRates: (id: number, rates: ProjectRate[]) => req<{ ok: boolean }>('PUT', `/projects/${id}/rates`, { rates }),
  getRoster: (id: number) => req<{ roster: Roster | null; members: RosterMember[] }>('GET', `/projects/${id}/roster`),
  setRoster: (id: number, pattern: { cycle_weeks: number; on_days: string; anchor_date: string }) => req<Roster>('PUT', `/projects/${id}/roster`, pattern),
  deleteRoster: (id: number) => req<{ ok: boolean }>('DELETE', `/projects/${id}/roster`),
  populateRoster: (id: number) => req<{ added: number; members: RosterMember[] }>('POST', `/projects/${id}/roster/populate`),
  updateRosterMember: (id: number, mid: number, patch: Partial<RosterMember>) => req<{ ok: boolean }>('PATCH', `/projects/${id}/roster/members/${mid}`, patch),
  deleteRosterMember: (id: number, mid: number) => req<{ ok: boolean }>('DELETE', `/projects/${id}/roster/members/${mid}`),
  applyRoster: (id: number) => req<{ members: number; created: number; cleared: number }>('POST', `/projects/${id}/roster/apply`),
  shiftProject: (id: number, days: number) => req<{ allocations: number; requirements: number }>('POST', `/projects/${id}/shift`, { days }),
  delayProject: (id: number, from: string, days: number, mode: 'extend' | 'split') => req<{ shifted: number; extended: number; split: number; id: number }>('POST', `/projects/${id}/delay`, { from, days, mode }),
  listDelays: (id: number) => req<Delay[]>('GET', `/projects/${id}/delays`),
  resizeDelay: (id: number, did: number, days: number) => req<{ ok: boolean; days: number }>('PATCH', `/projects/${id}/delays/${did}`, { days }),
  removeDelay: (id: number, did: number) => req<{ ok: boolean }>('DELETE', `/projects/${id}/delays/${did}`),

  allocations: (from: string, to: string) => req<Allocation[]>('GET', `/allocations?from=${from}&to=${to}`),
  createAllocation: (a: Partial<Allocation>) => req<Allocation>('POST', '/allocations', a),
  setAllocationWeek: (engineer_id: number, project_id: number, week_start: string, percent: number, role: string | null) =>
    req<{ ok: boolean }>('POST', '/allocations/set-week', { engineer_id, project_id, week_start, percent, role }),
  setAllocationWeeks: (cells: { engineer_id: number; project_id: number; week_start: string; percent: number; role: string | null; task_name?: string | null }[]) =>
    req<{ count: number }>('POST', '/allocations/set-weeks', { cells }),
  updateAllocation: (id: number, a: Partial<Allocation>) => req<Allocation>('PATCH', `/allocations/${id}`, a),
  deleteAllocation: (id: number) => req<void>('DELETE', `/allocations/${id}`),

  leave: (from: string, to: string) => req<Leave[]>('GET', `/leave?from=${from}&to=${to}`),
  createLeave: (l: Partial<Leave>) => req<Leave>('POST', '/leave', l),
  updateLeave: (id: number, l: Partial<Leave>) => req<Leave>('PATCH', `/leave/${id}`, l),
  deleteLeave: (id: number) => req<void>('DELETE', `/leave/${id}`),

  roles: () => req<Role[]>('GET', '/roles'),
  createRole: (name: string) => req<Role>('POST', '/roles', { name }),
  setRoleGroup: (id: number, role_group: string) => req<Role>('PATCH', `/roles/${id}`, { role_group }),
  history: (s: HistoryScope) => req<HistoryBatch[]>('GET', `/history?${new URLSearchParams(Object.entries(s).map(([k, v]) => [k, v === true ? '1' : v === false ? '0' : String(v)])).toString()}`),
  recycleBin: () => req<BinEntry[]>('GET', '/history/bin'),
  restoreDeleted: (batch: string) => req<{ restored: number; skipped: number }>('POST', '/history/restore', { batch }),
  updateRole: (id: number, name: string) => req<{ allocations: number; requirements: number; merged: boolean }>('PATCH', `/roles/${id}`, { name }),
  mergeRole: (id: number, intoId: number) => req<{ allocations: number; requirements: number }>('POST', `/roles/${id}/merge`, { into: intoId }),
  reorderRoles: (ids: number[]) => req<Role[]>('POST', '/roles/reorder', { ids }),
  deleteRole: (id: number) => req<void>('DELETE', `/roles/${id}`),
  unlistedRoles: () => req<UnlistedRole[]>('GET', '/roles/unlisted'),
  /** re-tag everything using an unlisted role name; `to` is a listed role, or '@discipline' (each person's own) */
  retagRole: (from: string, to: string) => req<{ allocations: number; requirements: number; lines: number; skipped: number }>('POST', '/roles/retag', { from, to }),

  roleLines: (projectId?: number) => req<RoleLine[]>('GET', `/role-lines${projectId ? `?project_id=${projectId}` : ''}`),
  createRoleLine: (project_id: number, role: string) => req<RoleLine>('POST', '/role-lines', { project_id, role }),
  deleteRoleLine: (id: number) => req<{ ok: boolean }>('DELETE', `/role-lines/${id}`),
  setRoleLineWeeks: (cells: { line_id: number; week_start: string; percent: number }[]) => req<{ count: number }>('POST', '/role-lines/set-weeks', { cells }),
  assignRoleLine: (id: number, engineer_id: number) => req<RoleLine>('POST', `/role-lines/${id}/assign`, { engineer_id }),
  /** change the role a resource is planned as on a project (their allocations there + the role line they fill) */
  // `from` (a role name, '' = no role): only the person's time currently tagged that way is re-tagged
  setGridRole: (project_id: number, engineer_id: number, role: string, from?: string) => req<{ allocations: number }>('POST', '/role-lines/set-role', { project_id, engineer_id, role, from }),
  setRoleLineRole: (id: number, role: string) => req<RoleLine>('PATCH', `/role-lines/${id}`, { role }),
  setRoleLineTask: (id: number, task: string | null) => req<RoleLine>('PATCH', `/role-lines/${id}`, { task }),
  // the task a resource is doing on a project: written onto their current and upcoming time there
  // `only` narrows it to their time in one role / on one task ('' = no task), past time included
  setGridTask: (project_id: number, engineer_id: number, task: string | null, only?: { role?: string; from_task?: string }) =>
    req<{ allocations: number }>('POST', '/role-lines/set-task', { project_id, engineer_id, task, ...only }),
  /** take a resource off a project but keep the role open, with their hours left on it */
  // `only_role` (a role name, '' = no role): release just the person's time in that role
  releaseToRoleLine: (project_id: number, engineer_id: number, role: string | null, only_role?: string) => req<RoleLine>('POST', '/role-lines/release', { project_id, engineer_id, role, only_role }),

  requirements: (projectId?: number) => req<Requirement[]>('GET', `/requirements${projectId ? `?project_id=${projectId}` : ''}`),
  createRequirement: (r: Partial<Requirement>) => req<Requirement>('POST', '/requirements', r),
  updateRequirement: (id: number, r: Partial<Requirement>) => req<Requirement>('PATCH', `/requirements/${id}`, r),
  deleteRequirement: (id: number) => req<void>('DELETE', `/requirements/${id}`),

  unavailability: (from: string, to: string) => req<Unavailability[]>('GET', `/unavailability?from=${from}&to=${to}`),
  createUnavailability: (u: Partial<Unavailability>) => req<Unavailability>('POST', '/unavailability', u),
  updateUnavailability: (id: number, u: Partial<Unavailability>) => req<Unavailability>('PATCH', `/unavailability/${id}`, u),
  deleteUnavailability: (id: number) => req<void>('DELETE', `/unavailability/${id}`),

  utilisation: (from: string, to: string, weekends = false) =>
    req<Utilisation>('GET', `/utilisation?from=${from}&to=${to}${weekends ? '&weekends=1' : ''}`),

  costing: (from: string, to: string) => req<Costing>('GET', `/costing?from=${from}&to=${to}`),
  forecast: () => req<Forecast>('GET', '/forecast'),

  exportWorkbook: async (): Promise<Blob> => {
    const res = await fetch('/api/export.xlsx', { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!res.ok) throw new Error('Export failed');
    return res.blob();
  },
  importWorkbook: async (file: File, details = true) => {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch(`/api/import?details=${details ? '1' : '0'}`, { method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : {}, body: fd });
    if (!res.ok) { let m = 'Import failed'; try { m = (await res.json()).error || m; } catch { /* ignore */ } throw new Error(m); }
    return res.json() as Promise<Record<string, number> & { unmatchedProjects?: string[] }>;
  },
};
