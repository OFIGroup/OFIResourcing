import { db } from './db.js';
import { eachDay, maxISO, minISO, parseISO } from './dates.js';
import { costVisibleEngineerIds } from './rates.js';

// Forecast cost & charge-out per project over a window, scoped to what `user` may see.
//  revenue = Σ (FTE-days on the project × charge-out rate for that role)
//  cost    = Σ (FTE-days × the engineer's cost rate)  — only for engineers whose cost the user may see
//  costComplete is false when some allocation's cost was hidden, so margin is only meaningful when true.
// Rates are $/day; FTE-days = Σ working-days-in-window × (percent / 100).
export function computeCosting(from, to, user) {
  const engineers = db.prepare('SELECT id, name, work_days, cost_rate FROM engineers').all();
  const engById = new Map(engineers.map((e) => [e.id, e]));
  const projects = db.prepare('SELECT id, job_number, name, category, archived FROM projects').all();
  const projById = new Map(projects.map((p) => [p.id, p]));
  const allocs = db.prepare(
    `SELECT * FROM allocations WHERE start_date IS NOT NULL AND end_date IS NOT NULL AND start_date <= ? AND end_date >= ?`
  ).all(to, from);

  // project → (role → rate), with '' as the project default rate
  const rateMap = new Map();
  for (const r of db.prepare('SELECT project_id, role, rate FROM project_rates').all()) {
    if (!rateMap.has(r.project_id)) rateMap.set(r.project_id, new Map());
    rateMap.get(r.project_id).set(r.role || '', r.rate);
  }
  const chargeRate = (pid, role) => {
    const m = rateMap.get(pid);
    if (!m) return 0;
    if (role && m.has(role)) return m.get(role);
    return m.get('') || 0;
  };

  const costVis = costVisibleEngineerIds(user); // null = all, Set = those, empty = none
  const isoDow = (d) => { const n = parseISO(d).getUTCDay(); return n === 0 ? 7 : n; };
  const fteDays = (a) => {
    const e = engById.get(a.engineer_id);
    if (!e) return 0;
    const work = new Set(String(e.work_days || '1,2,3,4,5').split(',').map((s) => Number(s.trim())));
    let days = 0;
    for (const d of eachDay(maxISO(a.start_date, from), minISO(a.end_date, to))) if (work.has(isoDow(d))) days += a.percent / 100;
    return days;
  };

  const byProject = new Map();
  for (const a of allocs) {
    const p = projById.get(a.project_id);
    if (!p) continue;
    const fd = fteDays(a);
    if (fd <= 0) continue;
    const e = engById.get(a.engineer_id);
    const costSeen = costVis === null || costVis.has(a.engineer_id);
    let row = byProject.get(a.project_id);
    if (!row) {
      row = { project_id: p.id, job_number: p.job_number, name: p.name, category: p.category, archived: p.archived,
        fteDays: 0, revenue: 0, cost: 0, costComplete: true };
      byProject.set(p.id, row);
    }
    row.fteDays += fd;
    row.revenue += fd * chargeRate(a.project_id, a.role);
    if (costSeen) row.cost += fd * (e?.cost_rate || 0);
    else row.costComplete = false;
  }

  const rows = [...byProject.values()].map((r) => ({ ...r, margin: r.costComplete ? r.revenue - r.cost : null }));
  const totals = rows.reduce((t, r) => ({
    fteDays: t.fteDays + r.fteDays, revenue: t.revenue + r.revenue,
    cost: t.cost + r.cost, costComplete: t.costComplete && r.costComplete,
  }), { fteDays: 0, revenue: 0, cost: 0, costComplete: true });
  totals.margin = totals.costComplete ? totals.revenue - totals.cost : null;
  return { from, to, rows, totals };
}

// Whole-of-job forecast: per project, over the FULL span of its allocations (no window), with a
// per-person (and role) breakdown. Cost is scoped to what `user` may see (partial where hidden).
export function computeJobForecast(user) {
  const engineers = db.prepare('SELECT id, name, work_days, cost_rate FROM engineers').all();
  const engById = new Map(engineers.map((e) => [e.id, e]));
  const projects = db.prepare('SELECT id, job_number, name, category, archived FROM projects').all();
  const projById = new Map(projects.map((p) => [p.id, p]));
  const allocs = db.prepare('SELECT * FROM allocations WHERE start_date IS NOT NULL AND end_date IS NOT NULL').all();

  const rateMap = new Map();
  for (const r of db.prepare('SELECT project_id, role, rate FROM project_rates').all()) {
    if (!rateMap.has(r.project_id)) rateMap.set(r.project_id, new Map());
    rateMap.get(r.project_id).set(r.role || '', r.rate);
  }
  const chargeRate = (pid, role) => { const m = rateMap.get(pid); if (!m) return 0; if (role && m.has(role)) return m.get(role); return m.get('') || 0; };

  const costVis = costVisibleEngineerIds(user);
  const isoDow = (d) => { const n = parseISO(d).getUTCDay(); return n === 0 ? 7 : n; };
  const fteDaysFull = (a, e) => {
    const work = new Set(String(e.work_days || '1,2,3,4,5').split(',').map((s) => Number(s.trim())));
    let days = 0;
    for (const d of eachDay(a.start_date, a.end_date)) if (work.has(isoDow(d))) days += a.percent / 100;
    return days;
  };

  const byProj = new Map();
  for (const a of allocs) {
    const p = projById.get(a.project_id);
    const e = engById.get(a.engineer_id);
    if (!p || !e) continue;
    const fd = fteDaysFull(a, e);
    if (fd <= 0) continue;
    const rate = chargeRate(a.project_id, a.role);
    const rev = fd * rate;
    const costSeen = costVis === null || costVis.has(a.engineer_id);
    const cost = costSeen ? fd * (e.cost_rate || 0) : 0;
    let row = byProj.get(p.id);
    if (!row) {
      row = { project_id: p.id, job_number: p.job_number, name: p.name, category: p.category, archived: p.archived,
        start: a.start_date, end: a.end_date, fteDays: 0, revenue: 0, cost: 0, costComplete: true, _bk: new Map() };
      byProj.set(p.id, row);
    }
    if (a.start_date < row.start) row.start = a.start_date;
    if (a.end_date > row.end) row.end = a.end_date;
    row.fteDays += fd; row.revenue += rev; row.cost += cost;
    if (!costSeen) row.costComplete = false;
    const key = a.engineer_id + '|' + (a.role || '');
    let bk = row._bk.get(key);
    if (!bk) {
      bk = { engineer_id: a.engineer_id, engineer_name: e.name, role: a.role || null, fteDays: 0, revenue: 0, cost: 0,
        costSeen, charge_rate: rate, cost_rate: costSeen ? (e.cost_rate || 0) : null };
      row._bk.set(key, bk);
    }
    bk.fteDays += fd; bk.revenue += rev; bk.cost += cost;
  }

  const rows = [...byProj.values()].map((r) => {
    const breakdown = [...r._bk.values()].sort((a, b) => a.engineer_name.localeCompare(b.engineer_name) || (a.role || '').localeCompare(b.role || ''));
    delete r._bk;
    const margin = r.costComplete ? r.revenue - r.cost : null;
    const marginPct = (r.costComplete && r.revenue > 0) ? (margin / r.revenue) * 100 : null;
    return { ...r, breakdown, margin, marginPct };
  });
  const totals = rows.reduce((t, r) => ({
    fteDays: t.fteDays + r.fteDays, revenue: t.revenue + r.revenue, cost: t.cost + r.cost, costComplete: t.costComplete && r.costComplete,
  }), { fteDays: 0, revenue: 0, cost: 0, costComplete: true });
  totals.margin = totals.costComplete ? totals.revenue - totals.cost : null;
  totals.marginPct = (totals.costComplete && totals.revenue > 0) ? (totals.margin / totals.revenue) * 100 : null;
  return { rows, totals };
}
