import { Allocation, Requirement, RoleLine } from './api';
import { addDays, startOfWeek } from './dates';
import { NO_ROLE } from './resource';

// One project's resourcing, per role and per day, combining its two sources:
//   • requirements  — what Project demand says the project needs (FTE of a role over dates)
//   • the allocation grid — people assigned (allocations) and open role lines (hours nobody fills yet)
// Whatever is on the grid is needed, so a role's demand is the LARGER of its requirement and what the grid
// holds for it. Demand that no person covers is "unfilled": explicit open role lines, plus any requirement
// that neither a person nor an open line accounts for ("short" — shown on the grid as an unassigned role).
export interface RolePlan {
  req: number[];        // requirement FTE
  alloc: number[];      // people assigned, FTE
  open: number[];       // open role-line FTE
  demand: number[];     // max(req, alloc + open)
  unfilled: number[];   // demand − alloc
  short: number[];      // requirement covered by neither people nor an open role line
  extraAlloc: number[]; // people on the grid beyond the requirement
  extraOpen: number[];  // open role hours beyond the requirement
}

const zeros = (n: number) => new Array<number>(n).fill(0);

/** `days` are the dates to evaluate (usually working days), in order. Role '' / null is keyed as NO_ROLE. */
export function buildProjectPlan(
  days: string[], requirements: Requirement[], allocations: Allocation[], lines: RoleLine[],
  allocFte: (a: Allocation, date: string) => number = (a) => a.percent / 100,
): Map<string, RolePlan> {
  const n = days.length;
  const at = new Map(days.map((d, i) => [d, i]));
  const plans = new Map<string, RolePlan>();
  const planOf = (role: string | null | undefined) => {
    const key = role || NO_ROLE;
    let p = plans.get(key);
    if (!p) { p = { req: zeros(n), alloc: zeros(n), open: zeros(n), demand: zeros(n), unfilled: zeros(n), short: zeros(n), extraAlloc: zeros(n), extraOpen: zeros(n) }; plans.set(key, p); }
    return p;
  };
  if (!n) return plans;
  const first = days[0], last = days[n - 1];

  for (const r of requirements) {
    if (!r.start_date || !r.end_date || r.end_date < first || r.start_date > last) continue;
    const p = planOf(r.role);
    for (let i = 0; i < n; i++) if (days[i] >= r.start_date && days[i] <= r.end_date) p.req[i] += r.required_fte;
  }
  for (const a of allocations) {
    if (!a.start_date || !a.end_date || a.end_date < first || a.start_date > last) continue;
    const p = planOf(a.role);
    for (let i = 0; i < n; i++) if (days[i] >= a.start_date && days[i] <= a.end_date) p.alloc[i] += allocFte(a, days[i]);
  }
  for (const l of lines) {
    if (l.engineer_id != null) continue; // a filled line's hours are that person's allocations
    const p = planOf(l.role);
    for (const [wk, pct] of Object.entries(l.weeks)) {
      if (!(pct > 0)) continue;
      for (let k = 0; k < 7; k++) { const i = at.get(addDays(wk, k)); if (i !== undefined) p.open[i] += pct / 100; }
    }
  }

  const any = plans.get(NO_ROLE);
  for (let i = 0; i < n; i++) {
    let sumExtra = 0; // everything on the grid beyond the role-specific requirements
    for (const [role, p] of plans) {
      if (role === NO_ROLE) continue;
      const req = p.req[i], alloc = p.alloc[i], open = p.open[i];
      p.demand[i] = Math.max(req, alloc + open);
      p.unfilled[i] = p.demand[i] - alloc;
      p.short[i] = Math.max(0, req - alloc - open);
      p.extraAlloc[i] = Math.max(0, alloc - req);
      p.extraOpen[i] = Math.max(0, alloc + open - req) - p.extraAlloc[i];
      sumExtra += p.extraAlloc[i] + p.extraOpen[i];
    }
    if (any) {
      // an "any role" requirement is met by whatever the grid holds beyond the role-specific requirements
      const left = Math.max(0, any.req[i] - sumExtra);
      any.demand[i] = Math.max(any.alloc[i], left);
      any.short[i] = Math.max(0, left - any.alloc[i]);
      any.unfilled[i] = any.short[i];
      any.extraAlloc[i] = Math.max(0, any.alloc[i] - left);
    }
  }
  return plans;
}

/** % of one person an open role line asks for on a date (0 once it is filled). */
export function lineFteOn(line: RoleLine, date: string): number {
  return line.engineer_id == null ? (line.weeks[startOfWeek(date)] || 0) / 100 : 0;
}

/** Contiguous runs of an equal (non-zero) value across `days` — for drawing a per-day series as bars. */
export function runsOf(days: string[], values: number[]): { start: string; end: string; fte: number }[] {
  const out: { start: string; end: string; fte: number }[] = [];
  let cur: { start: string; end: string; fte: number } | null = null;
  for (let i = 0; i < days.length; i++) {
    const v = Math.round((values[i] || 0) * 100) / 100;
    if (cur && v === cur.fte) { cur.end = days[i]; continue; }
    if (cur) out.push(cur);
    cur = v > 0.005 ? { start: days[i], end: days[i], fte: v } : null;
  }
  if (cur) out.push(cur);
  return out;
}
