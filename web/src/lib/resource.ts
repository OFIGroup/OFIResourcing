import { Allocation, Engineer, Leave, Requirement, Unavailability } from './api';
import { isWorkingDay, parseWorkDays } from './dates';

export const NO_ROLE = '(unspecified)';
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
  reqByRole: Record<string, number>;
  reqTotal: number;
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
  focusRole?: string | null;     // when set, "under" reflects only this role's staffing
}): DemandResult {
  const { days, allocations, requirements, avail, focusRole } = opts;
  const roleSet = new Set<string>();
  for (const a of allocations) roleSet.add(a.role || NO_ROLE);
  const roles = [...roleSet].sort();

  let maxFte = 0;
  const out: DemandDay[] = days.map((date) => {
    const alloc: Record<string, number> = {};
    let allocTotal = 0;
    for (const a of allocations) {
      if (!a.start_date || !a.end_date || a.start_date > date || a.end_date < date) continue;
      const fte = (a.percent / 100) * avail(a.engineer_id, date);
      if (fte <= 0) continue;
      const role = a.role || NO_ROLE;
      alloc[role] = (alloc[role] || 0) + fte;
      allocTotal += fte;
    }
    const reqByRole: Record<string, number> = {};
    let reqTotal = 0;
    for (const r of requirements) {
      if (r.start_date > date || r.end_date < date) continue;
      const role = r.role || NO_ROLE;
      reqByRole[role] = (reqByRole[role] || 0) + r.required_fte;
      reqTotal += r.required_fte;
    }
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
    return { date, alloc, allocTotal, reqByRole, reqTotal, under, status };
  });

  return { roles, days: out, maxFte };
}
