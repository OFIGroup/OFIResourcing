import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Allocation, api, compareProjects, Engineer, Leave, Project, projectWeights, Requirement, Role, RoleLine, Unavailability } from '../lib/api';
import { addDays, diffDays, eachDay, fmtFull, fmtMonth, isoWeekday, isWeekend, parseISO, parseWorkDays, todayISO } from '../lib/dates';
import { buildAvailability, computeProjectDemand, NO_ROLE } from '../lib/resource';
import { buildProjectPlan, runsOf } from '../lib/plan';
import { BulkRequirementsModal } from './BulkRequirementsModal';
import { ShiftDelayModal } from './ShiftDelayModal';
import { AllocationModal } from './AllocationModal';

const ROLE_COLORS = ['#4e79a7', '#59a14f', '#f28e2b', '#9c6dab', '#76b7b2', '#edc948', '#b07aa1', '#ff9da7', '#9c755f', '#86bcb6'];

// Shade a role colour by staffing status: light tint = under-allocated, base = adequate, darkened = over.
function shadeFor(hex: string, status: 'under' | 'met' | 'over'): string {
  if (status === 'met') return hex;
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = parseInt(full, 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const mix = (t: number, tr: number, tg: number, tb: number) =>
    `rgb(${Math.round(r + (tr - r) * t)},${Math.round(g + (tg - g) * t)},${Math.round(b + (tb - b) * t)})`;
  return status === 'under' ? mix(0.64, 255, 255, 255) : mix(0.42, 0, 0, 0); // toward white / black
}
const WIDE_FROM = '2025-01-01';
const WIDE_TO = '2040-12-31';
const SIDE_W = 300; // left label column — shared by chart, requirements board & crew so dates line up

// month tick marks (x in px from `from`) for a Gantt axis
function monthTicks(from: string, to: string, dayW: number) {
  const ticks: { x: number; label: string }[] = [];
  let y = parseISO(from).getUTCFullYear(), mo = parseISO(from).getUTCMonth();
  let cur = `${y}-${String(mo + 1).padStart(2, '0')}-01`;
  if (cur < from) { mo++; if (mo > 11) { mo = 0; y++; } cur = `${y}-${String(mo + 1).padStart(2, '0')}-01`; }
  while (cur <= to) { ticks.push({ x: diffDays(from, cur) * dayW, label: fmtMonth(cur) }); mo++; if (mo > 11) { mo = 0; y++; } cur = `${y}-${String(mo + 1).padStart(2, '0')}-01`; }
  if (!ticks.length) ticks.push({ x: 0, label: fmtMonth(from) });
  return ticks;
}

// shared calendar axis so the chart, requirements board and crew schedule all line up by date
type Axis = { from: string; to: string; totalDays: number; DAY_W: number; W: number; x: (d: string) => number; barW: (s: string, e: string) => number; ticks: { x: number; label: string }[] };
type Zoom = 'fitData' | 'fitWidth' | 'day' | 'week' | 'month';
const FIXED_DAY_W: Record<string, number> = { day: 18, week: 7, month: 2.6 };

interface Props {
  projects: Project[];
  engineers: Engineer[];
  roles: Role[];
  canEdit: boolean;
  initialProjectId?: number | null;
  flash: (m: string, err?: boolean) => void;
  onProjectChanged?: () => void; // tell the parent to reload (so the timeline stays in sync)
  onSelectProject?: (id: number) => void; // the user picked a project here — keep the Allocation grid on the same one
}

export function Histogram({ projects, engineers, roles, canEdit, initialProjectId, flash, onProjectChanged, onSelectProject }: Props) {
  const [projectId, setProjectId] = useState<number | null>(initialProjectId ?? projects[0]?.id ?? null);
  const [shiftOpen, setShiftOpen] = useState(false);
  const [crewMember, setCrewMember] = useState<number | null>(null);
  const [editAlloc, setEditAlloc] = useState<Allocation | null>(null);
  const [zoom, setZoom] = useState<Zoom>('fitData');
  const pageRef = useRef<HTMLDivElement>(null);
  const [containerW, setContainerW] = useState(1100);
  useEffect(() => {
    const el = pageRef.current; if (!el) return;
    const update = () => { const w = el.clientWidth; if (w > 0) setContainerW(w); }; // ignore transient 0-width
    update();
    const ro = new ResizeObserver(update); ro.observe(el);
    window.addEventListener('resize', update);
    return () => { ro.disconnect(); window.removeEventListener('resize', update); };
  }, []);
  const [allAllocations, setAllAllocations] = useState<Allocation[]>([]); // all projects (to judge availability)
  const [requirements, setRequirements] = useState<Requirement[]>([]);
  const [roleLines, setRoleLines] = useState<RoleLine[]>([]); // the project's role lines from the allocation grid
  const [leave, setLeave] = useState<Leave[]>([]);
  const [unavail, setUnavail] = useState<Unavailability[]>([]);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [roleFilter, setRoleFilter] = useState<string>('all'); // 'all' or a role name to focus on
  useEffect(() => setRoleFilter('all'), [projectId]); // reset when switching project
  const focusRole = roleFilter === 'all' ? null : roleFilter;

  const project = projects.find((p) => p.id === projectId) || null;

  const loadAll = () => {
    if (!projectId) return;
    Promise.all([
      api.allocations(WIDE_FROM, WIDE_TO),
      api.requirements(projectId),
      api.leave(WIDE_FROM, WIDE_TO),
      api.unavailability(WIDE_FROM, WIDE_TO),
      api.roleLines(projectId),
    ]).then(([a, r, l, u, rl]) => {
      setAllAllocations(a);
      setRequirements(r);
      setLeave(l);
      setUnavail(u);
      setRoleLines(rl);
    });
  };
  useEffect(loadAll, [projectId]);

  const allocations = useMemo(
    () => allAllocations.filter((x) => x.project_id === projectId && x.start_date && x.end_date),
    [allAllocations, projectId]
  );

  // open (unfilled) role lines of this project that have hours, and the dates those hours cover
  const openLines = useMemo(() => roleLines.filter((l) => l.project_id === projectId && l.engineer_id == null && Object.values(l.weeks).some((v) => v > 0)), [roleLines, projectId]);
  const lineDates = useMemo(() => {
    const ds: string[] = [];
    for (const l of openLines) for (const [wk, pct] of Object.entries(l.weeks)) if (pct > 0) ds.push(wk, addDays(wk, 4));
    return ds;
  }, [openLines]);

  // project span from allocations + requirements + open role hours
  const span = useMemo(() => {
    const dates: string[] = [...lineDates];
    for (const a of allocations) { if (a.start_date) dates.push(a.start_date); if (a.end_date) dates.push(a.end_date); }
    for (const r of requirements) { dates.push(r.start_date, r.end_date); }
    if (!dates.length) return null;
    dates.sort();
    return { from: dates[0], to: dates[dates.length - 1] };
  }, [allocations, requirements, lineDates]);

  // one calendar axis for all three sections (chart, requirements, crew) so dates align.
  // zoom: day/week/month = fixed px-per-day (scrolls); fitWidth/fitData = scale to the panel (no scroll).
  const axis = useMemo<Axis>(() => {
    const ds: string[] = [...lineDates];
    for (const a of allocations) { if (a.start_date) ds.push(a.start_date); if (a.end_date) ds.push(a.end_date); }
    for (const r of requirements) { ds.push(r.start_date, r.end_date); }
    const today = todayISO();
    const dMin = ds.length ? ds.reduce((a, b) => (a < b ? a : b)) : today;
    const dMax = ds.length ? ds.reduce((a, b) => (a > b ? a : b)) : addDays(today, 120);
    // fitData hugs the data; other modes keep a buffer so bars can be dragged past the ends
    const from = addDays(dMin, zoom === 'fitData' ? -2 : -14);
    const to = addDays(dMax, zoom === 'fitData' ? 6 : 60);
    const totalDays = diffDays(from, to) + 1;
    const avail = Math.max(320, containerW - SIDE_W - 52); // leave room for borders/padding so fit modes don't scroll
    const DAY_W = Math.max(0.6, zoom === 'day' || zoom === 'week' || zoom === 'month' ? FIXED_DAY_W[zoom] : avail / totalDays);
    const W = totalDays * DAY_W;
    return {
      from, to, totalDays, DAY_W, W,
      x: (d: string) => diffDays(from, d) * DAY_W,
      barW: (s: string, e: string) => Math.max(6, (diffDays(s, e) + 1) * DAY_W),
      ticks: monthTicks(from, to, DAY_W),
    };
  }, [allocations, requirements, lineDates, zoom, containerW]);

  const days = useMemo(() => eachDay(axis.from, axis.to).filter((d) => !isWeekend(d)), [axis]);

  const avail = useMemo(() => buildAvailability(engineers, leave, unavail), [engineers, leave, unavail]);
  const demand = useMemo(
    () => computeProjectDemand({ days, allocations, requirements, avail, lines: openLines, focusRole }),
    [days, allocations, requirements, avail, openLines, focusRole]
  );

  // What the allocation grid holds BEYOND the requirements entered here: people assigned and open role hours
  // that no requirement accounts for. Listed under "Required resources" so the grid's plan shows up as demand.
  const gridPlanned = useMemo(() => {
    const plans = buildProjectPlan(days, requirements, allocations, openLines);
    const order = new Map(roles.map((r, i) => [r.name, i]));
    const engName = new Map(engineers.map((e) => [e.id, e.name]));
    const out: { role: string; assigned: { start: string; end: string; fte: number }[]; open: { start: string; end: string; fte: number }[]; people: string[] }[] = [];
    for (const [role, p] of plans) {
      if (focusRole && role !== focusRole) continue;
      const assigned = runsOf(days, p.extraAlloc), open = runsOf(days, p.extraOpen);
      if (!assigned.length && !open.length) continue;
      const people = [...new Set(allocations.filter((a) => (a.role || NO_ROLE) === role).map((a) => engName.get(a.engineer_id) || '—'))].sort((a, b) => a.localeCompare(b));
      out.push({ role, assigned, open, people: assigned.length ? people : [] });
    }
    return out.sort((a, b) => (order.get(a.role) ?? 999) - (order.get(b.role) ?? 999) || a.role.localeCompare(b.role));
  }, [days, requirements, allocations, openLines, roles, engineers, focusRole]);

  // roles present in this project (requirements or allocations), in precedence order — for the focus dropdown
  const projectRoles = useMemo(() => {
    const set = new Set<string>();
    for (const r of requirements) set.add(r.role || NO_ROLE);
    for (const a of allocations) if (a.role) set.add(a.role);
    for (const l of openLines) set.add(l.role);
    const order = new Map(roles.map((r, i) => [r.name, i]));
    return [...set].sort((a, b) => (order.get(a) ?? 999) - (order.get(b) ?? 999) || a.localeCompare(b));
  }, [requirements, allocations, openLines, roles]);

  const visibleReqs = useMemo(
    () => (focusRole ? requirements.filter((r) => (r.role || NO_ROLE) === focusRole) : requirements),
    [requirements, focusRole]
  );

  const roleColor = (role: string) => {
    if (role === NO_ROLE) return '#b3bac4';
    const idx = demand.roles.filter((r) => r !== NO_ROLE).indexOf(role);
    return ROLE_COLORS[(idx < 0 ? 0 : idx) % ROLE_COLORS.length];
  };

  const underDays = demand.days.filter((d) => d.under).length;

  // ---- staffing: who is free, and the gap per requirement ----
  // per-engineer daily load (% across ALL projects) so we can judge spare capacity
  const dailyLoad = useMemo(() => {
    const m = new Map<number, Map<string, number>>();
    const weightOf = projectWeights(projects); // a future prospect loads people at its confidence
    for (const a of allAllocations) {
      if (!a.start_date || !a.end_date) continue;
      let mm = m.get(a.engineer_id);
      if (!mm) { mm = new Map(); m.set(a.engineer_id, mm); }
      const load = a.percent * weightOf(a.project_id);
      for (let d = a.start_date; d <= a.end_date; d = addDays(d, 1)) mm.set(d, (mm.get(d) || 0) + load);
    }
    for (const mm of m.values()) for (const [d, v] of mm) mm.set(d, Math.round(v * 10) / 10); // drop float dust
    return m;
  }, [allAllocations, projects]);

  // available engineers for a requirement's window. Resources whose discipline matches the
  // requirement's role are flagged so the dropdown can list them first; each group alphabetical.
  function availableFor(r: Requirement) {
    const wdays = eachDay(r.start_date, r.end_date).filter((d) => !isWeekend(d));
    const reqRole = (r.role || '').trim().toLowerCase();
    return engineers.filter((e) => e.active).map((e) => {
      const wd = parseWorkDays(e.work_days);
      let peak = 0; let off = false;
      for (const d of wdays) {
        if (!wd.has(isoWeekday(d))) continue;
        peak = Math.max(peak, dailyLoad.get(e.id)?.get(d) || 0);
        if (avail(e.id, d) === 0) off = true;
      }
      const match = !!reqRole && (e.role_title || '').trim().toLowerCase() === reqRole;
      return { e, free: 100 - peak, off, match };
    }).sort((a, b) => (a.match === b.match ? a.e.name.localeCompare(b.e.name) : a.match ? -1 : 1));
  }

  // current effective allocated FTE for a requirement's role over its window (average)
  function allocatedForReq(r: Requirement) {
    const role = r.role || NO_ROLE;
    const wdays = eachDay(r.start_date, r.end_date).filter((d) => !isWeekend(d));
    if (!wdays.length) return 0;
    let sum = 0;
    for (const d of wdays) { const dd = demand.days.find((x) => x.date === d); sum += dd ? (dd.alloc[role] || 0) : 0; }
    return sum / wdays.length;
  }

  // who fills a requirement: resources allocated to this project + role over the window, with their
  // average effective FTE contribution (sums to allocatedForReq).
  function assigneesForReq(r: Requirement) {
    const role = r.role || NO_ROLE;
    const wdays = eachDay(r.start_date, r.end_date).filter((d) => !isWeekend(d));
    if (!wdays.length) return [];
    const byEng = new Map<number, number>();
    for (const a of allocations) {
      if ((a.role || NO_ROLE) !== role || !a.start_date || !a.end_date) continue;
      let sum = 0;
      for (const d of wdays) if (a.start_date <= d && a.end_date >= d) sum += (a.percent / 100) * avail(a.engineer_id, d);
      if (sum > 0) byEng.set(a.engineer_id, (byEng.get(a.engineer_id) || 0) + sum);
    }
    return [...byEng.entries()]
      .map(([id, s]) => ({ id, fte: s / wdays.length, name: engineers.find((e) => e.id === id)?.name || '—' }))
      .filter((x) => x.fte > 0.005)
      .sort((a, b) => b.fte - a.fte);
  }

  async function saveAlloc(a: Partial<Allocation>) {
    try {
      if (a.id) await api.updateAllocation(a.id, a); else await api.createAllocation(a);
      setEditAlloc(null); loadAll(); onProjectChanged?.(); flash('Allocation updated');
    } catch (e) { flash((e as Error).message, true); }
  }
  async function deleteAlloc(id: number) {
    try { await api.deleteAllocation(id); setEditAlloc(null); loadAll(); onProjectChanged?.(); flash('Allocation deleted'); }
    catch (e) { flash((e as Error).message, true); }
  }

  async function assign(r: Requirement, engId: number, pct: number) {
    try {
      await api.createAllocation({
        engineer_id: engId, project_id: projectId!, role: r.role || undefined, task_name: r.role || undefined,
        percent: pct, start_date: r.start_date, end_date: r.end_date,
      });
      const a = await api.allocations(WIDE_FROM, WIDE_TO); setAllAllocations(a);
      flash('Resource assigned');
    } catch (e) { flash((e as Error).message, true); }
  }

  async function bulkAddRequirements(rows: { role: string; fte: string; start: string; end: string }[]) {
    if (!projectId) return;
    const valid = rows.filter((r) => r.start && r.end);
    if (!valid.length) return;
    try {
      await Promise.all(valid.map((r) => api.createRequirement({
        project_id: projectId, role: r.role.trim() || undefined, required_fte: Number(r.fte) || 0, start_date: r.start, end_date: r.end,
      })));
      const rs = await api.requirements(projectId); setRequirements(rs);
      flash(`Added ${valid.length} requirement${valid.length === 1 ? '' : 's'}`);
    } catch (e) { flash((e as Error).message, true); }
  }
  async function updateRequirement(id: number, patch: Partial<Requirement>) {
    setRequirements((p) => p.map((x) => (x.id === id ? { ...x, ...patch } : x))); // optimistic
    try { await api.updateRequirement(id, patch); }
    catch (e) { flash((e as Error).message, true); const rs = await api.requirements(projectId!); setRequirements(rs); }
  }
  async function removeRequirement(id: number) {
    try { await api.deleteRequirement(id); setRequirements((p) => p.filter((x) => x.id !== id)); flash('Requirement removed'); }
    catch (e) { flash((e as Error).message, true); }
  }

  const roleOptions = useMemo(() => roles.map((r) => r.name), [roles]);

  // ---- SVG chart geometry (shares the calendar axis: each day drawn at its calendar x) ----
  const dayW = axis.DAY_W;
  const chartW = axis.W;
  const chartH = 260;
  const PAD_L = SIDE_W, PAD_B = 28, PAD_T = 10;
  const cx = (iso: string) => PAD_L + axis.x(iso);          // left edge of a day's column
  const barWidth = Math.max(1, dayW - 0.4);
  const stackRoles = focusRole ? [focusRole] : demand.roles;
  const reqValue = (d: typeof demand.days[number]) => (focusRole ? (d.reqByRole[focusRole] || 0) : d.reqTotal);
  const chartMax = focusRole
    ? demand.days.reduce((m, d) => Math.max(m, d.alloc[focusRole] || 0, d.reqByRole[focusRole] || 0), 0)
    : demand.maxFte;
  const yMax = Math.max(1, Math.ceil(chartMax));
  const yScale = (v: number) => PAD_T + (chartH - (v / yMax) * chartH);

  // required step path (per working day, positioned by calendar date)
  const reqPath = demand.days.map((d) => {
    const x0 = cx(d.date), x1 = x0 + dayW, y = yScale(reqValue(d));
    return `M${x0},${y} L${x1},${y}`;
  }).join(' ');

  // focused-role per-day staffing status (matches the requirements board's under/met/over)
  const focusGapStatus = (d: typeof demand.days[number]): 'under' | 'met' | 'over' => {
    const g = (d.alloc[focusRole!] || 0) - (d.reqByRole[focusRole!] || 0);
    return g < -0.05 ? 'under' : g > 0.05 ? 'over' : 'met';
  };

  return (
    <div className="hist-page" ref={pageRef}>
      <div className="hist-controls">
        <select value={projectId ?? ''} onChange={(e) => { const id = Number(e.target.value); setProjectId(id); onSelectProject?.(id); }}>
          {projects.slice().sort(compareProjects).map((p) => <option key={p.id} value={p.id}>{p.job_number ? p.job_number + ' · ' : ''}{p.name}</option>)}
        </select>
        <select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} title="Focus on a single role">
          <option value="all">All roles</option>
          {projectRoles.map((r) => <option key={r} value={r}>{r === NO_ROLE ? '(unspecified)' : r}</option>)}
        </select>
        {canEdit && project && <button className="btn" onClick={() => setShiftOpen(true)} title="Move the whole project, or insert a delay">⏱ Shift / delay</button>}
        {project && (
          <div className="btn-group" title="Timeline zoom">
            <button className={zoom === 'day' ? 'active' : ''} onClick={() => setZoom('day')}>Day</button>
            <button className={zoom === 'week' ? 'active' : ''} onClick={() => setZoom('week')}>Week</button>
            <button className={zoom === 'month' ? 'active' : ''} onClick={() => setZoom('month')}>Month</button>
            <button className={zoom === 'fitWidth' ? 'active' : ''} onClick={() => setZoom('fitWidth')} title="Fit the whole timeline to the panel">Fit width</button>
            <button className={zoom === 'fitData' ? 'active' : ''} onClick={() => setZoom('fitData')} title="Fit tightly around the scheduled work">Fit data</button>
          </div>
        )}
        {project && (
          <span className="hist-summary">
            {span ? `${fmtFull(span.from)} → ${fmtFull(span.to)}` : 'No dates'} ·{' '}
            <b className={underDays ? 'under-count' : ''}>{underDays}</b> under-resourced working day{underDays === 1 ? '' : 's'}
            {focusRole ? <> · focused on <b>{focusRole === NO_ROLE ? '(unspecified)' : focusRole}</b></> : null}
          </span>
        )}
      </div>

      <div className="hist-body">
        <div className="hist-chart-wrap">
          {allocations.length === 0 && requirements.length === 0 && openLines.length === 0 ? (
            <div className="muted" style={{ padding: 30 }}>No scheduled allocations, planned roles or requirements for this project yet.</div>
          ) : (
            <svg width={PAD_L + chartW + 12} height={chartH + PAD_T + PAD_B} className="hist-svg">
              {/* y gridlines */}
              {Array.from({ length: yMax + 1 }, (_, v) => (
                <g key={v}>
                  <line x1={PAD_L} y1={yScale(v)} x2={PAD_L + chartW} y2={yScale(v)} stroke="#e3e8ee" />
                  <text x={PAD_L - 6} y={yScale(v) + 3} textAnchor="end" className="hist-axis">{v}</text>
                </g>
              ))}
              {/* month ticks */}
              {axis.ticks.map((t, i) => (
                <g key={i}>
                  <line x1={PAD_L + t.x} y1={PAD_T} x2={PAD_L + t.x} y2={chartH + PAD_T} stroke="#cbd3dc" strokeDasharray="2,2" />
                  <text x={PAD_L + t.x + 3} y={chartH + PAD_T + 16} className="hist-axis">{t.label}</text>
                </g>
              ))}
              {/* day shading (all-roles view): red = under-resourced, dark = over-allocated.
                  In focused view the per-day status is shown by the bar shade instead. */}
              {!focusRole && demand.days.map((d, i) => {
                // only flag over where there's actually a requirement to exceed (not just any allocated day)
                const fill = d.under ? 'rgba(226,59,59,.13)' : (d.reqTotal > 0 && (d.status === 'over' || d.status === 'crit')) ? 'rgba(43,51,64,.13)' : null;
                return fill ? <rect key={'s' + i} x={cx(d.date)} y={PAD_T} width={dayW} height={chartH} fill={fill} /> : null;
              })}
              {/* allocated stacked bars */}
              {demand.days.map((d, i) => {
                let acc = 0;
                return (
                  <g key={i}>
                    <title>{focusRole
                      ? `${d.date}\n${focusRole}: allocated ${(d.alloc[focusRole] || 0).toFixed(2)} / required ${(d.reqByRole[focusRole] || 0).toFixed(2)} FTE${d.under ? '  ⚠ under-resourced' : ''}`
                      : `${d.date}\nallocated ${d.allocTotal.toFixed(2)} / required ${d.reqTotal.toFixed(2)} FTE${d.under ? '  ⚠ under-resourced' : ''}`}</title>
                    {stackRoles.map((role) => {
                      const v = d.alloc[role] || 0;
                      if (v <= 0) return null;
                      const y0 = yScale(acc + v), h = yScale(acc) - yScale(acc + v);
                      acc += v;
                      // focused on a role → shade the bar under/met/over (matches the board); else solid role colour
                      const fill = focusRole ? shadeFor(roleColor(role), focusGapStatus(d)) : roleColor(role);
                      return <rect key={role} x={cx(d.date)} y={y0} width={barWidth} height={h} fill={fill} />;
                    })}
                  </g>
                );
              })}
              {/* required step line */}
              <path d={reqPath} stroke="#1f2733" strokeWidth={1.6} fill="none" />
            </svg>
          )}

          <div className="hist-legend" style={{ width: PAD_L + chartW + 12 }}>
            {focusRole ? (
              <>
                <span className="leg"><span className="sw" style={{ background: shadeFor(roleColor(focusRole), 'under') }} /> under-allocated</span>
                <span className="leg"><span className="sw" style={{ background: roleColor(focusRole) }} /> adequately staffed</span>
              </>
            ) : (
              stackRoles.map((r) => (
                <span key={r} className="leg"><span className="sw" style={{ background: roleColor(r) }} /> {r} (allocated)</span>
              ))
            )}
            <span className="leg"><span className="sw line" /> Required (FTE)</span>
            {!focusRole && <span className="leg"><span className="sw" style={{ background: 'rgba(226,59,59,.3)' }} /> Under-resourced day</span>}
          </div>
        </div>

      </div>

      {/* ---- Required resources: role Gantt + editable bulk-entry table ---- */}
      {project && (
        <div className="hist-reqs-section">
          <div className="reqs-head">
            <h3>Required resources</h3>
            {canEdit && <button className="btn" onClick={() => setBulkOpen(true)}>⤒ Paste from spreadsheet</button>}
          </div>
          <div className="hint">Whatever is on the allocation grid counts as demand: the <b>Required</b> line is the larger of the requirements below and the people + open roles on the grid, and anything the grid holds beyond the requirements is listed under them. Each row is a required role. Drag a bar to move it, drag its edges to extend/shorten, <b>Ctrl+drag to duplicate</b>, and drag the blank strip at the bottom to add a new one. Edit the role/FTE on the left; <b>×</b> deletes. Assign an available resource beside each bar.</div>
          <div className="rqb-legend">Bar shade shows staffing:
            <span><i className="sw" style={{ background: 'rgb(178,193,212)' }} />under-allocated</span>
            <span><i className="sw" style={{ background: '#4e79a7' }} />adequately staffed</span>
            <span><i className="sw" style={{ background: 'rgb(45,70,97)' }} />over-allocated</span>
          </div>
          <RequirementsBoard
            requirements={visibleReqs} roleColor={roleColor} canEdit={canEdit} roleOptions={roleOptions} axis={axis}
            availableFor={availableFor} allocatedForReq={allocatedForReq} assigneesForReq={assigneesForReq} onAssign={(r, eng, pct) => assign(r, eng, pct)}
            onUpdate={updateRequirement} onDelete={removeRequirement}
            onAdd={(role, fte, start, end) => bulkAddRequirements([{ role, fte: String(fte), start, end }])}
            planned={gridPlanned}
          />
        </div>
      )}

      {/* ---- Crew schedule: one row per resource, their bars on THIS project (gaps = breaks in work) ---- */}
      {project && (
        <div className="hist-reqs-section">
          <div className="reqs-head"><h3>Crew schedule{focusRole ? ` — ${focusRole}` : ''}</h3></div>
          <div className="hint">Each row is a resource working on this project. Bars are their allocations here; gaps between bars show when their work on the project pauses.</div>
          <CrewGantt allocations={focusRole ? allocations.filter((a) => (a.role || NO_ROLE) === focusRole) : allocations} engineers={engineers} roleColor={roleColor}
            axis={axis} loadByEng={dailyLoad} onSelect={(id) => setCrewMember(id)} onEdit={(a) => setEditAlloc(a)} />
        </div>
      )}

      {bulkOpen && project && (
        <BulkRequirementsModal
          projectLabel={`${project.job_number ? project.job_number + ' · ' : ''}${project.name}`}
          onClose={() => setBulkOpen(false)}
          onSubmit={bulkAddRequirements}
        />
      )}

      {editAlloc && (
        <AllocationModal
          value={editAlloc} engineers={engineers} projects={projects} roles={roles} canEdit={canEdit}
          onClose={() => setEditAlloc(null)} onSave={saveAlloc} onDelete={deleteAlloc}
        />
      )}

      {crewMember != null && (
        <CrewMemberModal
          engineerId={crewMember}
          engineers={engineers}
          allocations={allAllocations}
          projects={projects}
          currentProjectId={projectId}
          onClose={() => setCrewMember(null)}
        />
      )}

      {shiftOpen && project && (
        <ShiftDelayModal
          projectId={project.id}
          projectLabel={`${project.job_number ? project.job_number + ' · ' : ''}${project.name}`}
          defaultFrom={span?.from || todayISO()}
          flash={flash}
          onChanged={() => { loadAll(); onProjectChanged?.(); }}
          onClose={() => setShiftOpen(false)}
        />
      )}
    </div>
  );
}

type AvailOpt = { e: { id: number; name: string; is_external: number }; free: number; off: boolean; match: boolean };
interface BoardDraft { id: number; start: string; end: string; copy: boolean; }
type DragMode = 'move' | 'resize-l' | 'resize-r';

// Combined board with draggable bars: move / resize / Ctrl-duplicate / delete / drag-to-add.
interface PlannedRow { role: string; assigned: { start: string; end: string; fte: number }[]; open: { start: string; end: string; fte: number }[]; people: string[]; }

function RequirementsBoard({ requirements, roleColor, canEdit, roleOptions, axis, availableFor, allocatedForReq, assigneesForReq, onAssign, onUpdate, onDelete, onAdd, planned }: {
  planned: PlannedRow[]; // what the allocation grid holds beyond the requirements — read-only rows
  requirements: Requirement[]; roleColor: (role: string) => string; canEdit: boolean; roleOptions: string[]; axis: Axis;
  availableFor: (r: Requirement) => AvailOpt[]; allocatedForReq: (r: Requirement) => number;
  assigneesForReq: (r: Requirement) => { id: number; name: string; fte: number }[];
  onAssign: (r: Requirement, eng: number, pct: number) => void;
  onUpdate: (id: number, patch: Partial<Requirement>) => void;
  onDelete: (id: number) => void;
  onAdd: (role: string, fte: number, start: string, end: string) => void;
}) {
  // shared calendar axis so this lines up with the chart and crew schedule
  const { from, W, x, barW, ticks, DAY_W: dayW } = axis;

  const [draft, setDraft] = useState<BoardDraft | null>(null);
  const dragRef = useRef<{ id: number; mode: DragMode; startX: number; origStart: string; origEnd: string } | null>(null);
  const draftMirror = useRef<BoardDraft | null>(null); draftMirror.current = draft;
  const [createDraft, setCreateDraft] = useState<{ a: string; b: string } | null>(null);
  const createRef = useRef<{ left: number; a: string } | null>(null);
  const createMirror = useRef<{ a: string; b: string } | null>(null); createMirror.current = createDraft;

  function beginDrag(e: React.PointerEvent, r: Requirement, mode: DragMode) {
    if (!canEdit) return; e.preventDefault(); e.stopPropagation();
    dragRef.current = { id: r.id, mode, startX: e.clientX, origStart: r.start_date, origEnd: r.end_date };
    setDraft({ id: r.id, start: r.start_date, end: r.end_date, copy: mode === 'move' && (e.ctrlKey || e.metaKey) });
    window.addEventListener('pointermove', onBarMove);
    window.addEventListener('pointerup', onBarUp);
  }
  function onBarMove(e: PointerEvent) {
    const d = dragRef.current; if (!d) return;
    const dx = Math.round((e.clientX - d.startX) / dayW);
    let s = d.origStart, en = d.origEnd;
    if (d.mode === 'move') { s = addDays(d.origStart, dx); en = addDays(d.origEnd, dx); }
    else if (d.mode === 'resize-l') { s = addDays(d.origStart, dx); if (s > en) s = en; }
    else { en = addDays(d.origEnd, dx); if (en < s) en = s; }
    setDraft({ id: d.id, start: s, end: en, copy: d.mode === 'move' && (e.ctrlKey || e.metaKey) });
  }
  function onBarUp() {
    window.removeEventListener('pointermove', onBarMove); window.removeEventListener('pointerup', onBarUp);
    const d = dragRef.current; const cur = draftMirror.current; dragRef.current = null;
    if (d && cur) {
      if (cur.copy) { const src = requirements.find((z) => z.id === d.id); if (src) onAdd(src.role || '', src.required_fte, cur.start, cur.end); }
      else if (cur.start !== d.origStart || cur.end !== d.origEnd) onUpdate(d.id, { start_date: cur.start, end_date: cur.end });
    }
    setDraft(null);
  }
  function beginCreate(e: React.PointerEvent) {
    if (!canEdit) return; e.preventDefault();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const a = addDays(from, Math.max(0, Math.round((e.clientX - rect.left) / dayW)));
    createRef.current = { left: rect.left, a };
    setCreateDraft({ a, b: a });
    window.addEventListener('pointermove', onCreateMove);
    window.addEventListener('pointerup', onCreateUp);
  }
  function onCreateMove(e: PointerEvent) {
    const c = createRef.current; if (!c) return;
    setCreateDraft({ a: c.a, b: addDays(from, Math.max(0, Math.round((e.clientX - c.left) / dayW))) });
  }
  function onCreateUp() {
    window.removeEventListener('pointermove', onCreateMove); window.removeEventListener('pointerup', onCreateUp);
    const c = createRef.current; const cur = createMirror.current; createRef.current = null;
    if (c && cur) { const s = cur.a < cur.b ? cur.a : cur.b, en = cur.a < cur.b ? cur.b : cur.a; onAdd('', 1, s, en); }
    setCreateDraft(null);
  }

  const sorted = requirements.slice().sort((a, b) => (a.role || NO_ROLE).localeCompare(b.role || NO_ROLE) || (a.start_date < b.start_date ? -1 : 1));

  return (
    <div className="rqb">
      <div className="rqb-head">
        <div className="rqb-side">Role &amp; assignment</div>
        <div className="rqb-track" style={{ width: W, height: 16 }}>
          {ticks.map((t, i) => <span key={i} className="rq-month" style={{ left: t.x }}>{t.label}</span>)}
        </div>
      </div>
      {!requirements.length && !planned.length && <div className="muted" style={{ padding: '8px 10px' }}>No requirements yet — drag the strip below to add one, or paste a table.</div>}
      {sorted.map((r) => {
        const eff = draft && draft.id === r.id ? { start: draft.start, end: draft.end } : { start: r.start_date, end: r.end_date };
        return (
          <CombinedReqRow key={r.id} r={r} eff={eff} options={availableFor(r)} allocated={allocatedForReq(r)} assignees={assigneesForReq(r)}
            left={x(eff.start)} width={barW(eff.start, eff.end)} W={W} ticks={ticks} color={roleColor(r.role || NO_ROLE)}
            dragging={draft?.id === r.id} copy={!!(draft?.id === r.id && draft.copy)} canEdit={canEdit} roleOptions={roleOptions}
            onAssign={(eng, pct) => onAssign(r, eng, pct)} onUpdate={onUpdate} onDelete={onDelete}
            beginDrag={(e, mode) => beginDrag(e, r, mode)} />
        );
      })}
      {planned.map((p) => {
        const both = p.assigned.length > 0 && p.open.length > 0;
        const H = both ? 58 : 40;
        const color = roleColor(p.role);
        const peak = (rs: { fte: number }[]) => Math.max(0, ...rs.map((x) => x.fte));
        return (
          <div className="rqb-row rqb-planned" key={'grid-' + p.role}>
            <div className="rqb-side">
              <div className="rqb-edit"><b className="rqb-planrole">{p.role === NO_ROLE ? '(unspecified)' : p.role}</b><span className="rqb-gridtag" title="Planned on the Allocation grid, with no requirement entered here for it. Change it on the Allocation grid.">from allocation grid</span></div>
              <div className="rqb-assignees">
                {p.assigned.length > 0 && <span className="staff-gap met">assigned up to {peak(p.assigned).toFixed(1)} FTE</span>}
                {p.open.length > 0 && <span className="staff-gap under">unfilled up to {peak(p.open).toFixed(1)} FTE</span>}
              </div>
              {p.people.length > 0 && <div className="rqb-assignees">{p.people.map((n) => <span key={n} className="rqb-chip">{n}</span>)}</div>}
            </div>
            <div className="rqb-track" style={{ width: W, height: H }}>
              {ticks.map((t, i) => <div key={i} className="rq-gl" style={{ left: t.x }} />)}
              {p.assigned.map((b, i) => (
                <div key={'a' + i} className="rq-bar rqb-planbar" style={{ left: x(b.start), width: barW(b.start, b.end), top: both ? 8 : 11, background: color }}
                  title={`${b.fte} FTE assigned on the allocation grid · ${b.start} → ${b.end}`}>{b.fte} FTE</div>
              ))}
              {p.open.map((b, i) => (
                <div key={'o' + i} className="rq-bar rqb-planbar open" style={{ left: x(b.start), width: barW(b.start, b.end), top: both ? 32 : 11 }}
                  title={`${b.fte} FTE unfilled — an open role on the allocation grid · ${b.start} → ${b.end}`}>{b.fte} FTE unfilled</div>
              ))}
            </div>
          </div>
        );
      })}
      {canEdit && (
        <div className="rqb-row rqb-addrow">
          <div className="rqb-side rqb-addlabel"><b>+ New required role</b><span className="hint">drag the strip to set its dates →</span></div>
          <div className="rqb-track rqb-create" style={{ width: W, height: 32 }} onPointerDown={beginCreate}>
            {ticks.map((t, i) => <div key={i} className="rq-gl" style={{ left: t.x }} />)}
            {createDraft && (() => { const a = createDraft.a < createDraft.b ? createDraft.a : createDraft.b, b = createDraft.a < createDraft.b ? createDraft.b : createDraft.a; return <div className="rqb-create-preview" style={{ left: x(a), width: barW(a, b) }}>new role</div>; })()}
          </div>
        </div>
      )}
      <datalist id="rq-roles2">{roleOptions.map((r) => <option key={r} value={r} />)}</datalist>
    </div>
  );
}

function CombinedReqRow({ r, eff, options, allocated, assignees, left, width, W, ticks, color, dragging, copy, canEdit, roleOptions, onAssign, onUpdate, onDelete, beginDrag }: {
  r: Requirement; eff: { start: string; end: string }; options: AvailOpt[]; allocated: number;
  assignees: { id: number; name: string; fte: number }[];
  left: number; width: number; W: number; ticks: { x: number; label: string }[]; color: string;
  dragging: boolean; copy: boolean; canEdit: boolean; roleOptions: string[];
  onAssign: (eng: number, pct: number) => void; onUpdate: (id: number, patch: Partial<Requirement>) => void; onDelete: (id: number) => void;
  beginDrag: (e: React.PointerEvent, mode: DragMode) => void;
}) {
  const [eng, setEng] = useState<number | ''>('');
  const [pct, setPct] = useState('100');
  const [fte, setFte] = useState(String(r.required_fte));
  const gap = allocated - r.required_fte;          // + = over-allocated, − = short
  const status: 'under' | 'met' | 'over' = gap < -0.05 ? 'under' : gap > 0.05 ? 'over' : 'met';
  const shortfall = Math.max(0, -gap);
  const overBy = Math.max(0, gap);
  const fill = shadeFor(color, status);
  const barText = status === 'under' ? '#1f2733' : '#fff'; // dark text on the light (under) tint
  const BAR_H = 18;
  const ROW_H = canEdit ? 90 : 46;
  function pick(id: number) {
    setEng(id);
    const o = options.find((z) => z.e.id === id);
    if (o) setPct(String(Math.max(10, Math.min(100, o.free > 0 ? o.free : 100))));
  }
  return (
    <div className="rqb-row">
      <div className="rqb-side">
        <div className="rqb-edit">
          <select className="rqb-role-input" value={r.role || ''} disabled={!canEdit}
            onChange={(e) => onUpdate(r.id, { role: e.target.value || null })}>
            <option value="">Any role</option>
            {r.role && !roleOptions.includes(r.role) && <option value={r.role}>{r.role} (unlisted)</option>}
            {roleOptions.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
          <input className="rqb-fte-input" type="number" min={0} step={0.5} value={fte} disabled={!canEdit} title="FTEs"
            onChange={(e) => setFte(e.target.value)}
            onBlur={() => { const v = Number(fte) || 0; if (v !== r.required_fte) onUpdate(r.id, { required_fte: v }); }} />
          <span className="rqb-fte-label">FTE</span>
          {canEdit && <button className="btn ghost del rqb-del" title="Delete requirement" onClick={() => onDelete(r.id)}>×</button>}
        </div>
        <div className="muted rqb-dates">{eff.start} → {eff.end}</div>
        <span className={`staff-gap ${status}`}>{status === 'under' ? `short ${shortfall.toFixed(1)} FTE` : status === 'over' ? `over by ${overBy.toFixed(1)} FTE` : `covered (${allocated.toFixed(1)} FTE)`}</span>
        <div className="rqb-assignees">
          {assignees.length === 0
            ? <span className="muted" style={{ fontSize: 11 }}>nobody assigned yet</span>
            : assignees.map((a) => <span key={a.id} className="rqb-chip" title={`${a.name} — ${a.fte.toFixed(2)} FTE on this role over the window`}>{a.name} <b>{a.fte.toFixed(1)}</b></span>)}
        </div>
        {canEdit && (
          <div className="rqb-pick">
            <select value={eng} onChange={(e) => pick(Number(e.target.value))}>
              <option value="" disabled>Pick a resource…</option>
              {(() => {
                const optEl = (o: AvailOpt) => (
                  <option key={o.e.id} value={o.e.id}>
                    {o.e.name}{o.e.is_external ? ' (ext)' : ''} — {o.free > 0 ? `${o.free}% free` : o.free === 0 ? 'fully booked' : `over ${-o.free}%`}{o.off ? ' · leave/off' : ''}
                  </option>
                );
                const matching = options.filter((o) => o.match);
                const others = options.filter((o) => !o.match);
                if (!matching.length) return options.map(optEl); // no role match → flat list
                return (
                  <>
                    <optgroup label={`${r.role} — matching role`}>{matching.map(optEl)}</optgroup>
                    {others.length > 0 && <optgroup label="Other resources">{others.map(optEl)}</optgroup>}
                  </>
                );
              })()}
            </select>
            <input type="number" min={0} max={100} step={5} value={pct} onChange={(e) => setPct(e.target.value)} title="Allocation %" />
            <button className="btn primary" disabled={!eng} onClick={() => { onAssign(Number(eng), Number(pct) || 0); setEng(''); setPct('100'); }}>Assign</button>
          </div>
        )}
      </div>
      <div className="rqb-track" style={{ width: W, height: ROW_H }}>
        {ticks.map((t, i) => <div key={i} className="rq-gl" style={{ left: t.x }} />)}
        <div className={`rq-bar rqb-bar ${status} ${dragging ? 'dragging' : ''} ${copy ? 'copying' : ''}`}
          style={{ left, width, top: (ROW_H - BAR_H) / 2, background: fill, color: barText }}
          title={`${r.required_fte} FTE required · ${allocated.toFixed(1)} allocated · ${status === 'under' ? `short ${shortfall.toFixed(1)}` : status === 'over' ? `over by ${overBy.toFixed(1)}` : 'covered'} · ${eff.start} → ${eff.end}`}
          onPointerDown={canEdit ? (e) => beginDrag(e, 'move') : undefined}>
          {canEdit && <div className="rqb-handle l" onPointerDown={(e) => beginDrag(e, 'resize-l')} />}
          {canEdit && <div className="rqb-handle r" onPointerDown={(e) => beginDrag(e, 'resize-r')} />}
          {r.required_fte} FTE
        </div>
      </div>
    </div>
  );
}

// Per-resource Gantt for one project: rows = crew, bars = their allocations here (gaps show breaks).
function CrewGantt({ allocations, engineers, roleColor, axis, loadByEng, onSelect, onEdit }: {
  allocations: Allocation[]; engineers: Engineer[]; roleColor: (role: string) => string; axis: Axis;
  loadByEng: Map<number, Map<string, number>>; onSelect: (engId: number) => void; onEdit: (a: Allocation) => void;
}) {
  const scheduled = allocations.filter((a) => a.start_date && a.end_date);
  if (!scheduled.length) return <div className="muted" style={{ padding: '8px 10px' }}>No one is allocated to this project yet.</div>;

  const { from, to, W, x, barW, ticks } = axis; // shared axis → lines up with the chart & requirements

  // group allocations by engineer; rows alphabetical
  const byEng = new Map<number, Allocation[]>();
  for (const a of scheduled) { if (!byEng.has(a.engineer_id)) byEng.set(a.engineer_id, []); byEng.get(a.engineer_id)!.push(a); }
  const rows = [...byEng.entries()]
    .map(([id, allocs]) => ({ id, name: engineers.find((e) => e.id === id)?.name || '—', allocs: allocs.slice().sort((a, b) => (a.start_date! < b.start_date! ? -1 : 1)) }))
    .sort((a, b) => a.name.localeCompare(b.name));

  // weekly buckets for the per-name load sparkline (load = total % across ALL projects)
  const sparkWeeks: string[] = [];
  for (let w = from; w <= to; w = addDays(w, 7)) sparkWeeks.push(w);
  const sparkBarW = Math.max(1, Math.min(3, Math.floor(150 / Math.max(1, sparkWeeks.length))));

  return (
    <div className="rqb">
      <div className="rqb-head">
        <div className="rqb-side">Crew member</div>
        <div className="rqb-track" style={{ width: W, height: 16 }}>{ticks.map((t, i) => <span key={i} className="rq-month" style={{ left: t.x }}>{t.label}</span>)}</div>
      </div>
      {rows.map((row) => {
        // lane-pack overlapping allocations so they don't sit on top of each other
        const lanes: Allocation[][] = [];
        for (const a of row.allocs) {
          let placed = false;
          for (const lane of lanes) { if (lane[lane.length - 1].end_date! < a.start_date!) { lane.push(a); placed = true; break; } }
          if (!placed) lanes.push([a]);
        }
        const ROW_H = lanes.length * 22 + 6;
        const onProject = `${minDate(row.allocs)} → ${maxDate(row.allocs)}`;
        const load = loadByEng.get(row.id);
        const peaks = sparkWeeks.map((w) => { let mx = 0; for (let i = 0; i < 7; i++) mx = Math.max(mx, load?.get(addDays(w, i)) || 0); return mx; });
        const peakLoad = Math.max(0, ...peaks);
        return (
          <div className="rqb-row" key={row.id}>
            <div className="rqb-side">
              <button className="crew-name" onClick={() => onSelect(row.id)} title="See everything this resource is allocated to">{row.name}</button>
              <span className="spark" title={`peak load ${Math.round(peakLoad)}% (all projects)`}>
                {peaks.map((v, i) => <span key={i} className={`s ${v > 100 ? 'over' : v === 100 ? 'full' : ''}`} style={{ width: sparkBarW + 'px', height: Math.max(2, Math.min(14, (v / 100) * 14)) + 'px' }} />)}
              </span>
              <div className="muted" style={{ fontSize: 11 }}>{onProject}</div>
            </div>
            <div className="rqb-track" style={{ width: W, height: ROW_H }}>
              {ticks.map((t, i) => <div key={i} className="rq-gl" style={{ left: t.x }} />)}
              {lanes.map((lane, li) => lane.map((a) => (
                <div key={a.id} className="crew-bar" style={{ left: x(a.start_date!), width: barW(a.start_date!, a.end_date!), top: li * 22 + 3, background: roleColor(a.role || NO_ROLE), cursor: 'pointer' }}
                  title={`${a.percent}%${a.role ? ' · ' + a.role : ''}${a.task_name ? ' · ' + a.task_name : ''} · ${a.start_date} → ${a.end_date} · click to edit`}
                  onClick={() => onEdit(a)}>
                  {a.percent}%{a.role ? ' ' + a.role : ''}
                </div>
              )))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function minDate(allocs: Allocation[]) { return allocs.reduce((m, a) => (a.start_date! < m ? a.start_date! : m), allocs[0].start_date!); }
function maxDate(allocs: Allocation[]) { return allocs.reduce((m, a) => (a.end_date! > m ? a.end_date! : m), allocs[0].end_date!); }

// Everything one resource is allocated to, across ALL projects — a Gantt coloured by project + a list,
// with the peak concurrent load flagged so you can see over-allocation before adding more.
function CrewMemberModal({ engineerId, engineers, allocations, projects, currentProjectId, onClose }: {
  engineerId: number; engineers: Engineer[]; allocations: Allocation[]; projects: Project[]; currentProjectId: number | null; onClose: () => void;
}) {
  const name = engineers.find((e) => e.id === engineerId)?.name || '—';
  const projById = new Map(projects.map((p) => [p.id, p]));
  const mine = allocations.filter((a) => a.engineer_id === engineerId && a.start_date && a.end_date)
    .slice().sort((a, b) => (a.start_date! < b.start_date! ? -1 : 1));

  const weightOf = projectWeights(projects); // a future prospect loads people at its confidence
  const dayLoad = new Map<string, number>();
  for (const a of mine) { const load = a.percent * weightOf(a.project_id); for (let d = a.start_date!; d <= a.end_date!; d = addDays(d, 1)) dayLoad.set(d, (dayLoad.get(d) || 0) + load); }
  const peak = Math.round(Math.max(0, ...dayLoad.values()) * 10) / 10;

  let chart = <div className="muted">No allocations on any project.</div>;
  if (mine.length) {
    const dates = mine.flatMap((a) => [a.start_date!, a.end_date!]);
    const minD = dates.reduce((a, b) => (a < b ? a : b)), maxD = dates.reduce((a, b) => (a > b ? a : b));
    const from = addDays(minD, -7), to = addDays(maxD, 14);
    const total = diffDays(from, to) + 1;
    const dayW = Math.max(1.5, Math.min(14, 760 / total));
    const W = total * dayW;
    const x = (d: string) => diffDays(from, d) * dayW;
    const barW = (s: string, e: string) => Math.max(6, (diffDays(s, e) + 1) * dayW);
    const ticks: { x: number; label: string }[] = [];
    { let y = parseISO(from).getUTCFullYear(), mo = parseISO(from).getUTCMonth(); let cur = `${y}-${String(mo + 1).padStart(2, '0')}-01`;
      if (cur < from) { mo++; if (mo > 11) { mo = 0; y++; } cur = `${y}-${String(mo + 1).padStart(2, '0')}-01`; }
      while (cur <= to) { ticks.push({ x: diffDays(from, cur) * dayW, label: fmtMonth(cur) }); mo++; if (mo > 11) { mo = 0; y++; } cur = `${y}-${String(mo + 1).padStart(2, '0')}-01`; } }
    const lanes: Allocation[][] = [];
    for (const a of mine) { let placed = false; for (const lane of lanes) { if (lane[lane.length - 1].end_date! < a.start_date!) { lane.push(a); placed = true; break; } } if (!placed) lanes.push([a]); }
    const H = lanes.length * 22 + 8;
    chart = (
      <div style={{ overflowX: 'auto' }}>
        <div className="rqb-track" style={{ position: 'relative', width: W, height: 16 }}>{ticks.map((t, i) => <span key={i} className="rq-month" style={{ left: t.x }}>{t.label}</span>)}</div>
        <div className="rqb-track" style={{ position: 'relative', width: W, height: H, background: '#fafbfc', borderTop: '1px solid var(--line)' }}>
          {ticks.map((t, i) => <div key={i} className="rq-gl" style={{ left: t.x }} />)}
          {lanes.map((lane, li) => lane.map((a) => {
            const p = projById.get(a.project_id); const cur = a.project_id === currentProjectId;
            return <div key={a.id} className="crew-bar" style={{ left: x(a.start_date!), width: barW(a.start_date!, a.end_date!), top: li * 22 + 4, background: p?.color || '#888', outline: cur ? '2px solid #14222e' : undefined }}
              title={`${p?.job_number ? p.job_number + ' · ' : ''}${p?.name || ''} — ${a.percent}%${a.role ? ' ' + a.role : ''} · ${a.start_date} → ${a.end_date}`}>
              {p?.job_number || p?.name} {a.percent}%
            </div>;
          }))}
        </div>
      </div>
    );
  }

  const byProj = new Map<number, Allocation[]>();
  for (const a of mine) { if (!byProj.has(a.project_id)) byProj.set(a.project_id, []); byProj.get(a.project_id)!.push(a); }

  return (
    <div className="modal-bg" onMouseDown={onClose}>
      <div className="modal" style={{ width: 860 }} onMouseDown={(e) => e.stopPropagation()}>
        <h2>{name} — all allocations</h2>
        <div className="body">
          <div className="hint">Everything {name} is booked on, across all projects. Peak concurrent load: <b style={{ color: peak > 100 ? 'var(--over)' : 'inherit' }}>{Math.round(peak)}%</b>{peak > 100 ? ' — over-allocated' : ''}. The current project is outlined.</div>
          {chart}
          <div className="cm-list">
            {[...byProj.entries()].map(([pid, allocs]) => { const p = projById.get(pid); return (
              <div key={pid} className="cm-proj">
                <div className="cm-proj-name"><span className="sw" style={{ background: p?.color || '#888' }} /> {p?.job_number ? p.job_number + ' · ' : ''}{p?.name}{pid === currentProjectId ? ' · this project' : ''}</div>
                {allocs.map((a) => <div key={a.id} className="cm-alloc muted">{a.percent}%{a.role ? ' · ' + a.role : ''} · {a.start_date} → {a.end_date}</div>)}
              </div>
            ); })}
          </div>
        </div>
        <div className="foot"><button className="btn" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
