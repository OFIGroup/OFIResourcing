import { Allocation, Requirement, RoleLine } from './api';
import { addDays, startOfWeek } from './dates';
import { lineKeyOf, normTask, NO_ROLE } from './resource';

// One project's resourcing, per day, combining its two sources:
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

// One line of a project's plan: a role doing a task (see lineKeyOf). Arrays are per entry of `days`.
export interface LinePlan {
  key: string; role: string; task: string;
  req: number[];      // requirement FTE
  alloc: number[];    // people assigned, FTE
  open: number[];     // open role FTE
  demand: number[];   // max(req, alloc + open) — what the line needs
  unfilled: number[]; // demand − alloc
  short: number[];    // requirement covered by neither people nor an open role
  reqs: Requirement[]; allocs: Allocation[]; lines: RoleLine[]; // what the line is made of
}

/**
 * The project's plan, line by line. `days` are the dates to evaluate (usually working days), in order.
 * A requirement with no role ("any role") is met by whatever the grid holds beyond the role lines' own needs.
 */
export function buildProjectLines(
  days: string[], requirements: Requirement[], allocations: Allocation[], lines: RoleLine[],
  allocFte: (a: Allocation, date: string) => number = (a) => a.percent / 100,
): Map<string, LinePlan> {
  const n = days.length;
  const at = new Map(days.map((d, i) => [d, i]));
  const out = new Map<string, LinePlan>();
  const lineOf = (role: string | null | undefined, task: string | null | undefined) => {
    const key = lineKeyOf(role, task);
    let p = out.get(key);
    if (!p) {
      p = { key, role: role || NO_ROLE, task: normTask(task, role), req: zeros(n), alloc: zeros(n), open: zeros(n), demand: zeros(n), unfilled: zeros(n), short: zeros(n), reqs: [], allocs: [], lines: [] };
      out.set(key, p);
    }
    return p;
  };
  if (!n) return out;
  const first = days[0], last = days[n - 1];

  for (const r of requirements) {
    if (!r.start_date || !r.end_date || r.end_date < first || r.start_date > last) continue;
    const p = lineOf(r.role, r.task); p.reqs.push(r);
    for (let i = 0; i < n; i++) if (days[i] >= r.start_date && days[i] <= r.end_date) p.req[i] += r.required_fte;
  }
  for (const a of allocations) {
    if (!a.start_date || !a.end_date || a.end_date < first || a.start_date > last) continue;
    const p = lineOf(a.role, a.task_name); p.allocs.push(a);
    for (let i = 0; i < n; i++) if (days[i] >= a.start_date && days[i] <= a.end_date) p.alloc[i] += allocFte(a, days[i]);
  }
  for (const l of lines) {
    if (l.engineer_id != null) continue; // a filled line's hours are that person's allocations
    const p = lineOf(l.role, l.task); p.lines.push(l);
    for (const [wk, pct] of Object.entries(l.weeks)) {
      if (!(pct > 0)) continue;
      for (let k = 0; k < 7; k++) { const i = at.get(addDays(wk, k)); if (i !== undefined) p.open[i] += pct / 100; }
    }
  }

  const anyLines = [...out.values()].filter((p) => p.role === NO_ROLE);
  for (let i = 0; i < n; i++) {
    let extra = 0; // everything on the grid beyond the role lines' own requirements
    for (const p of out.values()) {
      if (p.role === NO_ROLE) continue;
      const req = p.req[i], alloc = p.alloc[i], open = p.open[i];
      p.demand[i] = Math.max(req, alloc + open);
      p.unfilled[i] = p.demand[i] - alloc;
      p.short[i] = Math.max(0, req - alloc - open);
      extra += Math.max(0, alloc + open - req);
    }
    for (const p of anyLines) { // an "any role" requirement is met by that surplus first
      const left = Math.max(0, p.req[i] - extra);
      extra = Math.max(0, extra - p.req[i]);
      p.demand[i] = Math.max(p.alloc[i], left);
      p.short[i] = Math.max(0, left - p.alloc[i]);
      p.unfilled[i] = p.short[i];
    }
  }
  return out;
}

/** The same plan per ROLE: each role's lines added together. Role '' / null is keyed as NO_ROLE. */
export function buildProjectPlan(
  days: string[], requirements: Requirement[], allocations: Allocation[], lines: RoleLine[],
  allocFte: (a: Allocation, date: string) => number = (a) => a.percent / 100,
): Map<string, RolePlan> {
  return rollupByRole(days.length, buildProjectLines(days, requirements, allocations, lines, allocFte));
}
export function rollupByRole(n: number, lines: Map<string, LinePlan>): Map<string, RolePlan> {
  const plans = new Map<string, RolePlan>();
  for (const l of lines.values()) {
    let p = plans.get(l.role);
    if (!p) { p = { req: zeros(n), alloc: zeros(n), open: zeros(n), demand: zeros(n), unfilled: zeros(n), short: zeros(n), extraAlloc: zeros(n), extraOpen: zeros(n) }; plans.set(l.role, p); }
    for (let i = 0; i < n; i++) {
      p.req[i] += l.req[i]; p.alloc[i] += l.alloc[i]; p.open[i] += l.open[i];
      p.demand[i] += l.demand[i]; p.unfilled[i] += l.unfilled[i]; p.short[i] += l.short[i];
      const ea = Math.max(0, l.alloc[i] - l.req[i]);
      p.extraAlloc[i] += ea; p.extraOpen[i] += Math.max(0, l.alloc[i] + l.open[i] - l.req[i]) - ea;
    }
  }
  return plans;
}

/** % of one person an open role line asks for on a date (0 once it is filled). */
export function lineFteOn(line: RoleLine, date: string): number {
  return line.engineer_id == null ? (line.weeks[startOfWeek(date)] || 0) / 100 : 0;
}

/** Contiguous runs of an equal (non-zero) value across `days` — for drawing a per-day series as bars. */
/**
 * Like runsOf, but each run also carries `total` — a second series sampled alongside (a run ends when either
 * changes). Used for "beyond the requirement" bars: fte = the part beyond it, total = everything on the grid.
 */
export function runsWithTotal(days: string[], values: number[], totals: number[]): { start: string; end: string; fte: number; total: number }[] {
  const out: { start: string; end: string; fte: number; total: number }[] = [];
  let cur: { start: string; end: string; fte: number; total: number } | null = null;
  const r2 = (v: number) => Math.round((v || 0) * 100) / 100;
  for (let i = 0; i < days.length; i++) {
    const v = r2(values[i]), tot = r2(totals[i]);
    if (cur && v === cur.fte && tot === cur.total) { cur.end = days[i]; continue; }
    if (cur) out.push(cur);
    cur = v > 0.005 ? { start: days[i], end: days[i], fte: v, total: tot } : null;
  }
  if (cur) out.push(cur);
  return out;
}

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
