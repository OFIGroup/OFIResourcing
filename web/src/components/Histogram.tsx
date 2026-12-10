import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Allocation, api, compareProjects, Engineer, Leave, Project, projectWeights, Requirement, Role, RoleLine, Unavailability } from '../lib/api';
import { addDays, diffDays, eachDay, fmtFull, fmtMonth, isoWeekday, isWeekend, parseISO, parseWorkDays, todayISO } from '../lib/dates';
import { buildAvailability, computeProjectDemand, lineKeyOf, NO_ROLE } from '../lib/resource';
import { buildProjectLines, runsWithTotal } from '../lib/plan';
import { BulkRequirementsModal } from './BulkRequirementsModal';
import { ShiftDelayModal } from './ShiftDelayModal';
import { AllocationModal } from './AllocationModal';
import { OpenRoleModal, OpenRoleSave, PickItemModal, RequirementModal } from './DemandModals';
import { HistoryButton, useDataChanged } from './History';
import { useColWidth } from '../lib/colwidth';
import { loadOrder, saveOrder, saveSort, SortState, storedSort, textCompare, useRowDrag } from '../lib/roworder';
import { confirmDialog } from './Dialogs';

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
const SIDE_W = 300; // left label column's starting width — shared by chart, requirements board & crew so dates line up; drag its edge to resize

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
  // dialogs opened by clicking a bar on the Required resources board
  const [editReq, setEditReq] = useState<Requirement | null>(null);
  const [editLine, setEditLine] = useState<RoleLine | null>(null);
  const [pickItems, setPickItems] = useState<{ title: string; requirements: Requirement[]; allocations: Allocation[]; lines: RoleLine[] } | null>(null);
  const [zoom, setZoom] = useState<Zoom>('fitData');
  const pageRef = useRef<HTMLDivElement>(null);
  // the left label column can be dragged wider (to read long roles / tasks in full) or narrower
  const [sideW, dragSide, resetSide] = useColWidth('ofi_demand_side_w', SIDE_W, 180, 760);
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
  // order of the Required resources rows: "Sort by", or the manual order they were dragged into (kept with the project)
  const [boardSort, setBoardSortState] = useState(() => storedSort<BoardSort>('ofi_demand_sort', BOARD_SORTS, 'role'));
  const setBoardSort = (s: SortState<BoardSort>) => { setBoardSortState(s); saveSort('ofi_demand_sort', s); };
  const [boardOrder, setBoardOrder] = useState<string[]>([]);
  useEffect(() => { setBoardOrder(loadOrder('demand', projects.find((p) => p.id === projectId))); }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps
  const reorderBoard = (keys: string[]) => {
    setBoardOrder(keys); setBoardSort({ mode: 'manual', desc: false });
    if (projectId) saveOrder('demand', projectId, keys).catch((e) => flash((e as Error).message, true));
  };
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
  useDataChanged(loadAll); // something was restored from the recycle bin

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
    const avail = Math.max(320, containerW - sideW - 52); // leave room for borders/padding so fit modes don't scroll
    const DAY_W = Math.max(0.6, zoom === 'day' || zoom === 'week' || zoom === 'month' ? FIXED_DAY_W[zoom] : avail / totalDays);
    const W = totalDays * DAY_W;
    return {
      from, to, totalDays, DAY_W, W,
      x: (d: string) => diffDays(from, d) * DAY_W,
      barW: (s: string, e: string) => Math.max(6, (diffDays(s, e) + 1) * DAY_W),
      ticks: monthTicks(from, to, DAY_W),
    };
  }, [allocations, requirements, lineDates, zoom, containerW, sideW]);

  const days = useMemo(() => eachDay(axis.from, axis.to).filter((d) => !isWeekend(d)), [axis]);

  const avail = useMemo(() => buildAvailability(engineers, leave, unavail), [engineers, leave, unavail]);
  const demand = useMemo(
    () => computeProjectDemand({ days, allocations, requirements, avail, lines: openLines, focusRole }),
    [days, allocations, requirements, avail, openLines, focusRole]
  );

  // The Required resources board: one row per LINE — a role doing a task — whether it was entered here as a
  // requirement, planned on the allocation grid, or both. Its bars are what the line needs over time (the larger
  // of the requirement and what the grid holds), shaded by how much of that has someone assigned. People count
  // at the % they are allocated, the same figure the allocation grid shows.
  const boardRows = useMemo<BoardRow[]>(() => {
    const engName = new Map(engineers.map((e) => [e.id, e.name]));
    const out: BoardRow[] = [];
    for (const l of buildProjectLines(days, requirements, allocations, openLines).values()) {
      if (focusRole && l.role !== focusRole) continue;
      const segs = runsWithTotal(days, l.demand, l.alloc).map((s) => ({
        start: s.start, end: s.end, fte: s.fte, assigned: Math.min(s.fte, s.total),
        names: [...new Set(l.allocs.filter((a) => a.start_date! <= s.end && a.end_date! >= s.start).map((a) => engName.get(a.engineer_id) || '—'))].sort().join(', '),
      }));
      if (!segs.length && !l.reqs.length) continue;
      const dates = [...segs.flatMap((s) => [s.start, s.end]), ...l.reqs.flatMap((r) => [r.start_date, r.end_date])].sort();
      out.push({
        key: l.key, role: l.role, task: l.task, segs, reqs: l.reqs, allocs: l.allocs, lines: l.lines,
        peak: Math.max(0, ...segs.map((s) => s.fte)), short: Math.max(0, ...segs.map((s) => Math.round((s.fte - s.assigned) * 100) / 100)),
        start: dates[0] ?? '', end: dates[dates.length - 1] ?? '',
      });
    }
    return out;
  }, [days, requirements, allocations, openLines, engineers, focusRole]);

  // roles present in this project (requirements or allocations), in precedence order — for the focus dropdown
  const projectRoles = useMemo(() => {
    const set = new Set<string>();
    for (const r of requirements) set.add(r.role || NO_ROLE);
    for (const a of allocations) if (a.role) set.add(a.role);
    for (const l of openLines) set.add(l.role);
    const order = new Map(roles.map((r, i) => [r.name, i]));
    return [...set].sort((a, b) => (order.get(a) ?? 999) - (order.get(b) ?? 999) || a.localeCompare(b));
  }, [requirements, allocations, openLines, roles]);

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

  // who fills a requirement: the people on the same line (role + task) over its dates, each at the % they are
  // allocated, averaged over the requirement's working days
  const sameLine = (a: Allocation, r: Requirement) => lineKeyOf(a.role, a.task_name) === lineKeyOf(r.role, r.task);
  function assigneesForReq(r: Requirement) {
    const wdays = eachDay(r.start_date, r.end_date).filter((d) => !isWeekend(d));
    if (!wdays.length) return [];
    const byEng = new Map<number, number>();
    for (const a of allocations) {
      if (!sameLine(a, r) || !a.start_date || !a.end_date) continue;
      let sum = 0;
      for (const d of wdays) if (a.start_date <= d && a.end_date >= d) sum += a.percent / 100;
      if (sum > 0) byEng.set(a.engineer_id, (byEng.get(a.engineer_id) || 0) + sum);
    }
    return [...byEng.entries()]
      .map(([id, s]) => ({ id, fte: s / wdays.length, name: engineers.find((e) => e.id === id)?.name || '—' }))
      .filter((x) => x.fte > 0.005)
      .sort((a, b) => b.fte - a.fte);
  }
  const allocatedForReq = (r: Requirement) => assigneesForReq(r).reduce((sum, a) => sum + a.fte, 0);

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
        engineer_id: engId, project_id: projectId!, role: r.role || undefined, task_name: r.task || r.role || undefined,
        percent: pct, start_date: r.start_date, end_date: r.end_date,
      });
      const a = await api.allocations(WIDE_FROM, WIDE_TO); setAllAllocations(a);
      flash('Resource assigned');
    } catch (e) { flash((e as Error).message, true); }
  }

  // ---- editing what the allocation grid holds, from the "from allocation grid" rows ----
  const gridChanged = (msg: string) => { loadAll(); onProjectChanged?.(); flash(msg); };
  // resources free over an open role line's weeks (same list a requirement row offers)
  const availableForLine = (l: RoleLine) => {
    const wks = Object.entries(l.weeks).filter(([, v]) => v > 0).map(([wk]) => wk).sort();
    const start = wks[0] ?? todayISO();
    return availableFor({ role: l.role, start_date: start, end_date: addDays(wks[wks.length - 1] ?? start, 4) } as Requirement);
  };
  // A line that is on the allocation grid with no requirement entered for it is still a requirement to the user:
  // it opens the same dialog, filled in from the grid (id 0 = not saved as a requirement yet — see saveGridReq).
  const gridReq = (row: BoardRow, fte: number, start: string, end: string): Requirement =>
    ({ id: 0, project_id: projectId!, role: row.role === NO_ROLE ? null : row.role, required_fte: fte, start_date: start, end_date: end, note: null, task: row.task || null });
  // who is behind a grid-only requirement, with the % they are allocated (as the grid shows it)
  function gridAssignees(r: Requirement) {
    const pct = new Map<number, number>();
    for (const a of allocations) if (sameLine(a, r) && a.start_date! <= r.end_date && a.end_date! >= r.start_date) pct.set(a.engineer_id, Math.max(pct.get(a.engineer_id) || 0, a.percent));
    return [...pct].map(([id, p]) => ({ id, name: engineers.find((e) => e.id === id)?.name || '—', fte: p / 100 })).sort((a, b) => a.name.localeCompare(b.name));
  }
  const rowLabel = (row: BoardRow) => `${row.role === NO_ROLE ? 'Any role' : row.role}${row.task ? ` · ${row.task}` : ''}`;
  // A line (or one of its bars) was clicked: open what it is made of. One requirement → that requirement; several
  // → a list to pick from; none (it is on the grid only) → the same requirement dialog filled in from the grid,
  // or the open role when nobody is assigned.
  function openRow(row: BoardRow, seg?: { start: string; end: string; fte: number }) {
    const over = (s: string, e: string) => !seg || (s <= seg.end && e >= seg.start);
    const reqs = row.reqs.filter((r) => over(r.start_date, r.end_date));
    const allocs = row.allocs.filter((a) => over(a.start_date!, a.end_date!));
    const lines = row.lines.filter((l) => Object.entries(l.weeks).some(([wk, v]) => v > 0 && over(wk, addDays(wk, 4))));
    if (reqs.length === 1) { setEditReq(reqs[0]); return; }
    if (reqs.length > 1) { setPickItems({ title: rowLabel(row), requirements: reqs, allocations: allocs, lines }); return; }
    if (allocs.length) { setEditReq(gridReq(row, seg?.fte ?? row.peak, seg?.start ?? row.start, seg?.end ?? row.end)); return; }
    if (lines.length === 1) setEditLine(lines[0]);
    else if (lines.length) setPickItems({ title: `${rowLabel(row)} — unfilled`, requirements: [], allocations: [], lines });
  }
  // a line's role / task was changed in its dialog: the people and open roles on it move with it
  async function retagLine(allocs: Allocation[], lines: RoleLine[], oldRole: string, oldTask: string, newRole: string, newTask: string) {
    const roleChanged = !!newRole && newRole !== oldRole, taskChanged = newTask !== oldTask;
    if (!roleChanged && !taskChanged) return;
    for (const id of new Set(allocs.map((a) => a.engineer_id))) {
      if (taskChanged) await api.setGridTask(projectId!, id, newTask || null, { role: oldRole, from_task: oldTask });
      if (roleChanged) await api.setGridRole(projectId!, id, newRole, oldRole);
    }
    for (const l of lines) {
      if (taskChanged) await api.setRoleLineTask(l.id, newTask || null);
      if (roleChanged) await api.setRoleLineRole(l.id, newRole);
    }
  }
  // Save a requirement. When it is the only requirement on its line and its role or task changed, the line is
  // being renamed — so the people and open roles on it are renamed with it and stay assigned.
  async function saveRequirement(orig: Requirement, patch: Partial<Requirement>) {
    const row = boardRows.find((r) => r.reqs.some((q) => q.id === orig.id));
    try {
      if (row && row.reqs.length === 1) await retagLine(row.allocs, row.lines, orig.role || '', orig.task || '', patch.role || '', patch.task || '');
      await api.updateRequirement(orig.id, patch);
      setEditReq(null);
      gridChanged('Requirement saved');
    } catch (e) { flash((e as Error).message, true); loadAll(); }
  }
  async function saveOpenRole(line: RoleLine, s: OpenRoleSave) {
    try {
      if (s.role) await api.setRoleLineRole(line.id, s.role);
      if (s.task !== undefined) await api.setRoleLineTask(line.id, s.task);
      if (s.cells?.length) await api.setRoleLineWeeks(s.cells);
      if (s.assignTo) await api.assignRoleLine(line.id, s.assignTo);
      setEditLine(null);
      gridChanged(s.assignTo ? 'Resource assigned' : 'Open role updated');
    } catch (e) { flash((e as Error).message, true); loadAll(); }
  }
  async function deleteOpenRole(line: RoleLine) {
    if (!await confirmDialog(`Delete the open "${line.role}" role?\n\nThe hours entered against it are deleted too.`)) return;
    try { await api.deleteRoleLine(line.id); setEditLine(null); gridChanged('Open role deleted'); }
    catch (e) { flash((e as Error).message, true); }
  }
  // Save from the dialog of a grid-only line: it is recorded as a real requirement. If its role or task was
  // changed, the people (and open roles) on the line are renamed too, so they stay assigned to it.
  async function saveGridReq(orig: Requirement, patch: Partial<Requirement>) {
    const inWin = (s: string, e: string) => s <= orig.end_date && e >= orig.start_date;
    try {
      await retagLine(
        allocations.filter((a) => sameLine(a, orig) && inWin(a.start_date!, a.end_date!)),
        openLines.filter((l) => lineKeyOf(l.role, l.task) === lineKeyOf(orig.role, orig.task) && Object.entries(l.weeks).some(([wk, v]) => v > 0 && inWin(wk, addDays(wk, 4)))),
        orig.role || '', orig.task || '', patch.role || '', patch.task || '');
      await api.createRequirement({
        project_id: projectId!, role: patch.role || undefined, required_fte: patch.required_fte ?? orig.required_fte,
        start_date: patch.start_date ?? orig.start_date, end_date: patch.end_date ?? orig.end_date, note: patch.note ?? undefined,
        task: patch.task ?? undefined,
      });
      setEditReq(null);
      gridChanged('Requirement saved');
    } catch (e) { flash((e as Error).message, true); loadAll(); }
  }
  // an assignee in the requirement dialog was clicked: that person's time in the role over the requirement's dates
  function openAssignee(r: Requirement, engId: number) {
    const list = allocations.filter((a) => a.engineer_id === engId && sameLine(a, r) && a.start_date! <= r.end_date && a.end_date! >= r.start_date);
    if (!list.length) return;
    setEditReq(null);
    if (list.length === 1) setEditAlloc(list[0]);
    else setPickItems({ title: `${engineers.find((e) => e.id === engId)?.name ?? 'Resource'} — ${r.role || 'Any role'}`, requirements: [], allocations: list, lines: [] });
  }
  // add one requirement from the board; a brand-new one (dragged on the blank strip) opens straight into its dialog
  async function addRequirement(role: string, fte: number, start: string, end: string, thenOpen: boolean) {
    if (!projectId) return;
    try {
      const created = await api.createRequirement({ project_id: projectId, role: role.trim() || undefined, required_fte: fte, start_date: start, end_date: end });
      setRequirements(await api.requirements(projectId));
      if (thenOpen) setEditReq(created); else flash('Requirement added');
    } catch (e) { flash((e as Error).message, true); }
  }

  async function bulkAddRequirements(rows: { role: string; fte: string; start: string; end: string; task?: string; note?: string }[]) {
    if (!projectId) return;
    const valid = rows.filter((r) => r.start && r.end);
    if (!valid.length) return;
    try {
      await Promise.all(valid.map((r) => api.createRequirement({
        project_id: projectId, role: r.role.trim() || undefined, required_fte: Number(r.fte) || 0, start_date: r.start, end_date: r.end,
        task: r.task?.trim() || undefined, note: r.note?.trim() || undefined,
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
  const PAD_L = sideW, PAD_B = 28, PAD_T = 10;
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
    <div className="hist-page" ref={pageRef} style={{ ['--side-w' as string]: `${sideW}px` } as React.CSSProperties}>
      <div className="hist-controls">
        <select value={projectId ?? ''} onChange={(e) => { const id = Number(e.target.value); setProjectId(id); onSelectProject?.(id); }}>
          {projects.slice().sort(compareProjects).map((p) => <option key={p.id} value={p.id}>{p.job_number ? p.job_number + ' · ' : ''}{p.name}</option>)}
        </select>
        <select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} title="Focus on a single role">
          <option value="all">All roles</option>
          {projectRoles.map((r) => <option key={r} value={r}>{r === NO_ROLE ? '(unspecified)' : r}</option>)}
        </select>
        {canEdit && project && <button className="btn" onClick={() => setShiftOpen(true)} title="Move the whole project, or insert a delay">⏱ Shift / delay</button>}
        {project && <HistoryButton show={canEdit} scope={{ scope: 'project', id: project.id, deep: true }} title={`${project.job_number ? project.job_number + ' · ' : ''}${project.name}`} />}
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
            <label className="po-sort" title="Order of the rows — or drag a row by its ⋮⋮ handle to arrange them by hand">
              <span>Sort by</span>
              <select value={boardSort.mode} onChange={(e) => setBoardSort({ mode: e.target.value as BoardSort, desc: false })}>
                {BOARD_SORTS.map((m) => <option key={m} value={m}>{BOARD_SORT_LABEL[m]}</option>)}
              </select>
              {boardSort.mode !== 'manual' && (
                <button className="btn" onClick={() => setBoardSort({ mode: boardSort.mode, desc: !boardSort.desc })}
                  title={boardSort.desc ? 'Descending — click for ascending' : 'Ascending — click for descending'}>{boardSort.desc ? '↓' : '↑'}</button>
              )}
            </label>
          </div>
          <div className="hint">One line per role and task — whether it was entered here or planned on the allocation grid, it is the same line. <b>Click a line or one of its bars to edit it, assign people or delete it.</b> Drag the blank strip at the bottom to add one; drag a line by its ⋮⋮ handle to reorder.</div>
          <div className="rqb-legend">Bar shade shows staffing:
            <span><i className="sw" style={{ background: 'rgb(178,193,212)', border: '1px dashed rgba(80,90,104,.7)' }} />nobody assigned</span>
            <span><i className="sw rqb-partsw" style={{ backgroundColor: '#4e79a7' }} />partly assigned</span>
            <span><i className="sw" style={{ background: '#4e79a7' }} />fully assigned</span>
          </div>
          <RequirementsBoard
            rows={boardRows} roleColor={roleColor} canEdit={canEdit} axis={axis}
            onOpen={openRow} onAdd={addRequirement}
            onResizeSide={dragSide} onResetSide={resetSide}
            sort={boardSort} manualOrder={boardOrder} onReorder={reorderBoard} roleOrder={roleOptions}
          />
        </div>
      )}

      {/* ---- Crew schedule: one row per resource, their bars on THIS project (gaps = breaks in work) ---- */}
      {project && (
        <div className="hist-reqs-section">
          <div className="reqs-head"><h3>Crew schedule{focusRole ? ` — ${focusRole}` : ''}</h3></div>
          <div className="hint">Each row is a resource working on this project. Bars are their allocations here; gaps between bars show when their work on the project pauses.</div>
          <CrewGantt allocations={focusRole ? allocations.filter((a) => (a.role || NO_ROLE) === focusRole) : allocations} engineers={engineers} roleColor={roleColor}
            axis={axis} loadByEng={dailyLoad} onSelect={(id) => setCrewMember(id)} onEdit={(a) => setEditAlloc(a)}
            onResizeSide={dragSide} onResetSide={resetSide} />
        </div>
      )}

      {bulkOpen && project && (
        <BulkRequirementsModal
          projectLabel={`${project.job_number ? project.job_number + ' · ' : ''}${project.name}`}
          roles={roleOptions} defaultFrom={span?.from} defaultTo={span?.to}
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

      {editReq && (
        <RequirementModal
          key={`${editReq.id}|${editReq.role}|${editReq.start_date}|${editReq.end_date}`}
          value={editReq} roles={roleOptions} canEdit={canEdit} fromGrid={editReq.id === 0}
          allocated={allocatedForReq(editReq)} assignees={editReq.id === 0 ? gridAssignees(editReq) : assigneesForReq(editReq)}
          people={availableFor(editReq).map((o) => ({ id: o.e.id, name: o.e.name + (o.e.is_external ? ' (ext)' : ''), match: o.match, free: o.free,
            note: (o.free > 0 ? `${o.free}% free` : o.free === 0 ? 'fully booked' : `over ${-o.free}%`) + (o.off ? ' · leave/off' : '') }))}
          onAssign={(engId, pct) => assign(editReq, engId, pct)}
          onOpenAssignee={(engId) => openAssignee(editReq, engId)}
          onClose={() => setEditReq(null)}
          onSave={(patch) => (editReq.id === 0 ? saveGridReq(editReq, patch) : saveRequirement(editReq, patch))}
          onDelete={() => { removeRequirement(editReq.id); setEditReq(null); onProjectChanged?.(); }}
        />
      )}

      {editLine && (
        <OpenRoleModal
          line={editLine} roles={roleOptions} canEdit={canEdit}
          people={availableForLine(editLine).map((o) => ({ id: o.e.id, name: o.e.name + (o.e.is_external ? ' (ext)' : ''), match: o.match,
            note: (o.free > 0 ? `${o.free}% free` : o.free === 0 ? 'fully booked' : `over ${-o.free}%`) + (o.off ? ' · leave/off' : '') }))}
          onClose={() => setEditLine(null)}
          onSave={(s) => saveOpenRole(editLine, s)}
          onDelete={() => deleteOpenRole(editLine)}
        />
      )}

      {pickItems && (
        <PickItemModal
          title={pickItems.title} requirements={pickItems.requirements} allocations={pickItems.allocations} lines={pickItems.lines} engineers={engineers}
          onPickRequirement={(r) => { setPickItems(null); setEditReq(r); }}
          onPickAllocation={(a) => { setPickItems(null); setEditAlloc(a); }}
          onPickLine={(l) => { setPickItems(null); setEditLine(l); }}
          onClose={() => setPickItems(null)}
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

const ROW_H = 28; // height of a row on the Required resources board
// how the board's rows can be ordered ('manual' = as dragged, saved with the project)
const BOARD_SORTS = ['role', 'task', 'start', 'end', 'fte', 'status', 'manual'] as const;
type BoardSort = typeof BOARD_SORTS[number];
const BOARD_SORT_LABEL: Record<BoardSort, string> = { role: 'Role', task: 'Task', start: 'Start date', end: 'End date', fte: 'FTE', status: 'Staffing (short first)', manual: 'Manual (as dragged)' };

// One line of the board: a role doing a task. `segs` = what it needs over time (bars), each with how much of
// that is assigned and who to; `reqs` / `allocs` / `lines` = the requirements, people's allocations and open
// roles it is made of.
interface BoardSeg { start: string; end: string; fte: number; assigned: number; names: string; }
interface BoardRow {
  key: string; role: string; task: string; segs: BoardSeg[];
  peak: number; short: number; start: string; end: string;
  reqs: Requirement[]; allocs: Allocation[]; lines: RoleLine[];
}

// The Required resources board: one row per line, bars showing its demand; drag the blank strip to add a requirement.
function RequirementsBoard({ rows, roleColor, canEdit, axis, onOpen, onAdd, onResizeSide, onResetSide, sort, manualOrder, onReorder, roleOrder }: {
  rows: BoardRow[]; roleColor: (role: string) => string; canEdit: boolean; axis: Axis;
  onOpen: (row: BoardRow, seg?: BoardSeg) => void; // a line (or one bar of it) was clicked
  onAdd: (role: string, fte: number, start: string, end: string, thenOpen: boolean) => void;
  onResizeSide: (e: React.PointerEvent) => void; onResetSide: () => void; // drag / reset the left column's width
  sort: SortState<BoardSort>; manualOrder: string[]; onReorder: (keys: string[]) => void; roleOrder: string[]; // row order
}) {
  // shared calendar axis so this lines up with the chart and crew schedule
  const { from, W, x, barW, ticks, DAY_W: dayW } = axis;

  // drag on the blank strip at the bottom = a new requirement over those dates
  const [createDraft, setCreateDraft] = useState<{ a: string; b: string } | null>(null);
  const createRef = useRef<{ left: number; a: string } | null>(null);
  const createMirror = useRef<{ a: string; b: string } | null>(null); createMirror.current = createDraft;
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
    if (c && cur) { const s = cur.a < cur.b ? cur.a : cur.b, en = cur.a < cur.b ? cur.b : cur.a; onAdd('', 1, s, en, true); }
    setCreateDraft(null);
  }

  // ---- the rows, in the chosen order ----
  const rank = new Map(roleOrder.map((r, i) => [r, i]));
  const roleRank = (role: string) => rank.get(role) ?? (role === NO_ROLE ? 1e6 : 1e5);
  // the default: by role (in the role list's order), then task, then start
  const byRole = (a: BoardRow, b: BoardRow) => (roleRank(a.role) - roleRank(b.role)) || a.role.localeCompare(b.role) || textCompare(a.task, b.task, 1) || (a.start < b.start ? -1 : a.start > b.start ? 1 : 0);
  const dir = sort.desc ? -1 : 1;
  const pos = new Map(manualOrder.map((k, i) => [k, i]));
  const how: Record<BoardSort, (a: BoardRow, b: BoardRow) => number> = {
    role: (a, b) => dir * byRole(a, b),
    task: (a, b) => textCompare(a.task, b.task, dir),
    start: (a, b) => textCompare(a.start, b.start, dir),
    end: (a, b) => textCompare(a.end, b.end, dir),
    fte: (a, b) => dir * (a.peak - b.peak),
    status: (a, b) => dir * (b.short - a.short),
    manual: (a, b) => (pos.get(a.key) ?? 1e9) - (pos.get(b.key) ?? 1e9), // lines added since follow, by role
  };
  const ordered = rows.slice().sort((a, b) => how[sort.mode](a, b) || byRole(a, b));
  const dnd = useRowDrag(ordered.map((r) => r.key), onReorder);
  const fmt = (v: number) => String(Math.round(v * 100) / 100);

  return (
    <div className="rqb">
      <div className="rqb-head">
        <div className="rqb-side">Role · task<span className="col-resize" onPointerDown={onResizeSide} onDoubleClick={onResetSide} title="Drag to resize this column · double-click to reset" /></div>
        <div className="rqb-track" style={{ width: W, height: 16 }}>
          {ticks.map((t, i) => <span key={i} className="rq-month" style={{ left: t.x }}>{t.label}</span>)}
        </div>
      </div>
      {!rows.length && <div className="muted" style={{ padding: '8px 10px' }}>No requirements yet — drag the strip below to add one, or paste a table.</div>}
      {ordered.map((row) => {
        const color = roleColor(row.role);
        const label = row.role === NO_ROLE ? 'Any role' : row.role;
        const short = row.short > 0.005;
        const made = [row.reqs.length && `${row.reqs.length} requirement${row.reqs.length === 1 ? '' : 's'}`,
          row.allocs.length && `${new Set(row.allocs.map((a) => a.engineer_id)).size} assigned`,
          row.lines.length && `${row.lines.length} open role${row.lines.length === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
        return (
          <div className={`rqb-row rqb-compact${dnd.cls(row.key)}`} key={row.key} {...dnd.row(row.key)}>
            <div className="rqb-side rqb-cside" onClick={() => onOpen(row)}
              title={`${label}${row.task ? ` · ${row.task}` : ''} — up to ${fmt(row.peak)} FTE${row.start ? ` · ${row.start} → ${row.end}` : ''}\n${made}\n${canEdit ? 'Click to edit or assign' : 'Click for details'}`}>
              {canEdit && <span className="row-grip" {...dnd.grip(row.key)}>⋮⋮</span>}
              <span className="rqb-crole">{row.role === NO_ROLE ? <i>Any role</i> : row.role}{row.task && <span className="rqb-ctask"> · {row.task}</span>}</span>
              <span className="rqb-cfte">{fmt(row.peak)} FTE</span>
              <span className={`staff-gap ${short ? 'under' : 'met'}`}>{short ? `short ${fmt(row.short)}` : 'covered'}</span>
            </div>
            <div className="rqb-track" style={{ width: W, height: ROW_H }}>
              {ticks.map((t, i) => <div key={i} className="rq-gl" style={{ left: t.x }} />)}
              {row.segs.map((s, i) => {
                const unfilled = Math.round((s.fte - s.assigned) * 100) / 100;
                const state = unfilled <= 0.005 ? 'met' : s.assigned <= 0.005 ? 'under' : 'part';
                return (
                  <div key={i} className={`rq-bar rqb-seg ${state}`}
                    style={{ left: x(s.start), width: barW(s.start, s.end), top: (ROW_H - 18) / 2, backgroundColor: state === 'under' ? shadeFor(color, 'under') : color, color: state === 'under' ? '#1f2733' : '#fff' }}
                    title={`${fmt(s.fte)} FTE needed · ${fmt(s.assigned)} assigned${s.names ? ` (${s.names})` : ''}${unfilled > 0.005 ? ` · ${fmt(unfilled)} unfilled` : ''}\n${s.start} → ${s.end}\nClick to edit`}
                    onClick={() => onOpen(row, s)}>
                    {fmt(s.fte)} FTE{s.names ? ` · ${s.names}` : ''}{state === 'part' ? ` · ${fmt(unfilled)} unfilled` : state === 'under' ? ' · unfilled' : ''}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
      {canEdit && (
        <div className="rqb-row rqb-addrow">
          <div className="rqb-side rqb-addlabel"><b>+ New required role</b><span className="hint">drag the strip to set its dates →</span></div>
          <div className="rqb-track rqb-create" style={{ width: W, height: ROW_H }} onPointerDown={beginCreate}>
            {ticks.map((t, i) => <div key={i} className="rq-gl" style={{ left: t.x }} />)}
            {createDraft && (() => { const a = createDraft.a < createDraft.b ? createDraft.a : createDraft.b, b = createDraft.a < createDraft.b ? createDraft.b : createDraft.a; return <div className="rqb-create-preview" style={{ left: x(a), width: barW(a, b), top: 4 }}>new role</div>; })()}
          </div>
        </div>
      )}
    </div>
  );
}

// Per-resource Gantt for one project: rows = crew, bars = their allocations here (gaps show breaks).
function CrewGantt({ allocations, engineers, roleColor, axis, loadByEng, onSelect, onEdit, onResizeSide, onResetSide }: {
  onResizeSide: (e: React.PointerEvent) => void; onResetSide: () => void;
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
        <div className="rqb-side">Crew member<span className="col-resize" onPointerDown={onResizeSide} onDoubleClick={onResetSide} title="Drag to resize this column · double-click to reset" /></div>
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
