import { Allocation, Engineer, Leave, Requirement, RoleLine, Unavailability } from './api';
import { isWorkingDay, parseWorkDays, startOfWeek } from './dates';

export const NO_ROLE = '(unspecified)';

// A project is resourced line by line: a LINE is one role doing one task ("Senior Engineer · Drawing reviews").
// Requirements, people's allocations and open roles that share a role and a task are the same line; a different
// task is a different line. (An allocation whose task just repeats its role — older data — has no task.)
export const normTask = (task: string | null | undefined, role?: string | null) => {
  const t = (task || '').trim();
  return t && t !== (role || '') ? t : '';
};
export const lineKeyOf = (role: string | null | undefined, task: string | null | undefined) =>
  `${role || NO_ROLE}\u0001${normTask(task, role).toLowerCase()}`;
const EPS = 0.01;

/** Returns a function giving an engineer's availability factor (0..1) on a date,
 *  folding in working days, leave and ad-hoc unavailability. */
export function buildAvailability(engineers: Engineer[], leave: Leave[], unavail: Unavailability[]) {
  const work = new Map(engineers.map((e) => [e.id, parseWorkDays(e.work_days)]));
  return (engineerId: number, iso: string): number => {
    const wd = work.get(engineerId);
    if (!wd || !isWorkingDay(iso, wd)) return 0;
    let off = 0;
    for (const l of leave) {
      if (l.engineer_id === engineerId && l.approval_status !== 'Declined' && l.start_date <= iso && l.end_date >= iso) off = Math.max(off, l.percent);
    }
    for (const u of unavail) {
      if (u.engineer_id === engineerId && u.start_date <= iso && u.end_date >= iso) off = Math.max(off, u.percent);
    }
    return Math.max(0, 1 - off / 100);
  };
}

// staffing health of a demand day: red→gold→green→blue→black, by FTE gap
export type DemandStatus = 'short' | 'low' | 'met' | 'over' | 'crit';
export interface DemandDay {
  date: string;
  alloc: Record<string, number>; // effective FTE by role
  allocTotal: number;
  reqByRole: Record<string, number>; // what the project needs: the larger of the requirement and what the grid holds
  reqTotal: number;
  open: Record<string, number>;      // open (unfilled) role-line FTE by role
  under: boolean;                // short on the total OR on any individual role (gold or red)
  status: DemandStatus;
}

// FTE thresholds for the demand-cell colour
const UNDER_RED = 0.5;   // short by more than this → red, else gold
const OVER_BLUE = 0.5;   // over by up to this → green (on target); 0.5–1.0 → blue; >1.0 → black
const OVER_BLACK = 1.0;  // over by more than this → black

// map a signed FTE gap (allocated − required) to a colour status
function statusFromGap(gap: number): DemandStatus {
  if (gap < -EPS) return -gap > UNDER_RED ? 'short' : 'low';   // under-allocated
  if (gap <= OVER_BLUE) return 'met';                           // on target (incl. over by ≤0.5)
  return gap > OVER_BLACK ? 'crit' : 'over';                    // over by 0.5–1.0 → blue, >1.0 → black
}
export interface DemandResult {
  roles: string[];               // roles present in allocations (stack order)
  days: DemandDay[];
  maxFte: number;
}

/** Compute per-day required vs effective-allocated FTE for a single project. */
export function computeProjectDemand(opts: {
  days: string[];
  allocations: Allocation[];     // already filtered to the project
  requirements: Requirement[];
  avail: (engineerId: number, iso: string) => number;
  lines?: RoleLine[];            // the project's role lines from the allocation grid
  focusRole?: string | null;     // when set, "under" reflects only this role's staffing
}): DemandResult {
  const { days, allocations, requirements, avail, focusRole } = opts;
  const openLines = (opts.lines || []).filter((l) => l.engineer_id == null);
  const roleSet = new Set<string>();
  for (const a of allocations) roleSet.add(a.role || NO_ROLE);
  const roles = [...roleSet].sort();

  let maxFte = 0;
  const out: DemandDay[] = days.map((date) => {
    const alloc: Record<string, number> = {};
    let allocTotal = 0;
    // per line (role + task): what is asked for, and what the grid holds
    const askedL: Record<string, number> = {}, gridL: Record<string, number> = {}, roleOfLine: Record<string, string> = {};
    const add = (m: Record<string, number>, role: string, task: string | null | undefined, v: number) => {
      const k = lineKeyOf(role, task); roleOfLine[k] = role; m[k] = (m[k] || 0) + v;
    };
    for (const a of allocations) {
      if (!a.start_date || !a.end_date || a.start_date > date || a.end_date < date) continue;
      const fte = (a.percent / 100) * avail(a.engineer_id, date);
      if (fte <= 0) continue;
      const role = a.role || NO_ROLE;
      alloc[role] = (alloc[role] || 0) + fte;
      allocTotal += fte;
      add(gridL, role, a.task_name, fte);
    }
    const asked: Record<string, number> = {}; // the requirements as entered
    for (const r of requirements) {
      if (r.start_date > date || r.end_date < date) continue;
      const role = r.role || NO_ROLE;
      asked[role] = (asked[role] || 0) + r.required_fte;
      add(askedL, role, r.task, r.required_fte);
    }
    const open: Record<string, number> = {};
    if (openLines.length) {
      const wk = startOfWeek(date);
      for (const l of openLines) { const v = (l.weeks[wk] || 0) / 100; if (v > 0) { open[l.role] = (open[l.role] || 0) + v; add(gridL, l.role, l.task, v); } }
    }
    // Whatever is on the allocation grid is needed, so a role's demand is the larger of its requirement and
    // the people + open role hours the grid holds for it. An "any role" requirement is met by whatever the
    // grid holds beyond the role-specific requirements.
    const reqByRole: Record<string, number> = {};
    let reqTotal = 0, extra = 0;
    for (const k of new Set([...Object.keys(askedL), ...Object.keys(gridL)])) { // line by line; a role's need is the sum of its lines
      const role = roleOfLine[k];
      if (role === NO_ROLE) continue;
      const onGrid = gridL[k] || 0, ask = askedL[k] || 0;
      const need = Math.max(ask, onGrid);
      extra += Math.max(0, onGrid - ask);
      if (need > 0) { reqByRole[role] = (reqByRole[role] || 0) + need; reqTotal += need; }
    }
    const anyNeedFte = Math.max(alloc[NO_ROLE] || 0, (asked[NO_ROLE] || 0) - extra);
    if (anyNeedFte > 0) { reqByRole[NO_ROLE] = anyNeedFte; reqTotal += anyNeedFte; }
    maxFte = Math.max(maxFte, allocTotal, reqTotal);

    let status: DemandStatus;
    if (focusRole) {
      // scoped to one role: colour from that role's own allocated − required gap
      status = statusFromGap((alloc[focusRole] || 0) - (reqByRole[focusRole] || 0));
    } else {
      // whole project: the worst-staffed role drives the colour. A role-specific requirement must be
      // met by same-role allocation; an unspecified ("any role") requirement is met by leftover FTE.
      let worstShort = 0; // biggest single-role shortfall (FTE)
      let consumed = 0;
      for (const role of Object.keys(reqByRole)) {
        if (role === NO_ROLE) continue;
        const short = reqByRole[role] - (alloc[role] || 0);
        if (short > worstShort) worstShort = short;
        consumed += Math.min(alloc[role] || 0, reqByRole[role]);
      }
      const anyNeed = reqByRole[NO_ROLE] || 0;
      if (anyNeed > 0) {
        const short = anyNeed - (allocTotal - consumed);
        if (short > worstShort) worstShort = short;
      }
      // if a role is short, colour by that shortfall; otherwise the project is staffed → colour by surplus
      status = worstShort > EPS ? statusFromGap(-worstShort) : statusFromGap(allocTotal - reqTotal);
    }
    const under = status === 'short' || status === 'low';
    return { date, alloc, allocTotal, reqByRole, reqTotal, open, under, status };
  });

  return { roles, days: out, maxFte };
}
