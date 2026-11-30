import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Allocation, Engineer, Leave, Project, projectWeights, Requirement, Unavailability } from '../lib/api';
import { addDays, diffDays, fmtDay, fmtDow, fmtFull, fmtMonth, isWeekend, isWorkingDay, parseWorkDays, startOfWeek, todayISO } from '../lib/dates';
import { buildAvailability, computeProjectDemand, DemandDay, NO_ROLE } from '../lib/resource';
import { textWidth } from '../lib/measure';

interface Props {
  engineers: Engineer[];
  allEngineers: Engineer[];           // unfiltered — for project demand (independent of row filters)
  allocations: Allocation[];          // visible (project-filtered) set — rendered as bars
  utilAllocations: Allocation[];      // all projects — used for utilisation/sparkline
  leave: Leave[];
  unavailability: Unavailability[];
  projects: Project[];
  requirements: Requirement[];
  filteredProject: Project | null;
  roleFilter: string | 'all';         // when a role is filtered, the demand row reflects only that role
  sortMode: 'name' | 'allocDesc' | 'allocAsc';  // row order: name, or by peak allocation (name tiebreak)
  rangeStart: string;
  rangeDays: number;                  // days drawn — grows as the timeline is scrolled right
  statDays: number;                   // the zoom's base window: what the badges / sparkline / allocation sort summarise
  onExtend?: () => void;              // ask the parent for more days (scrolled near the right-hand end)
  pxPerDay: number;
  showWeekends: boolean;
  canEdit: boolean;
  onCommit: (id: number, patch: Partial<Allocation>) => void;
  onDuplicate: (src: Allocation, patch: Partial<Allocation>) => void;
  onEditAllocation: (a: Allocation) => void;
  onEditLeave: (l: Leave) => void;
  onEditUnavail: (u: Unavailability) => void;
  onNewAt: (engineerId: number, start: string, end: string) => void;
}

const DEMAND_LABEL: Record<string, string> = {
  short: '⚠ under-resourced',
  low: 'slightly under',
  met: 'fully staffed',
  over: 'over-allocated',
  crit: '⚠ heavily over-allocated',
};

const BAR_H = 22;
const LANE_GAP = 3;
const CREATE_H = BAR_H + LANE_GAP; // blank "drag to add" strip under each person

type DragMode = 'move' | 'resize-l' | 'resize-r';
interface DragSession {
  id: number; mode: DragMode; startX: number; startEng: number;
  origStart: string; origEnd: string; src: Allocation;
}
interface Draft { id: number; start: string; end: string; eng: number; copy: boolean; }
interface CreateSession { engId: number; lanesLeft: number; }
interface CreateDraft { engId: number; a: number; b: number; }

export function Timeline(p: Props) {
  const { rangeStart, rangeDays, pxPerDay } = p;
  const columns = useMemo(() => Array.from({ length: rangeDays }, (_, i) => addDays(rangeStart, i)), [rangeStart, rangeDays]);
  const width = rangeDays * pxPerDay;
  const today = todayISO();
  // The Free/Full/Over badge, sparkline and "% allocation" sort describe the zoom's base window from the range
  // start — not the extra days added by scrolling — so rows don't re-badge or re-sort as the timeline grows.
  const statEnd = addDays(rangeStart, Math.min(rangeDays, p.statDays) - 1);

  // Grow to the right "continuously": whenever the view is within EXTEND_WITHIN px of the right-hand end
  // (scrolling, a wide window, or right after a previous extension) ask the parent for another stretch.
  const EXTEND_WITHIN = 600;
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const onExtendRef = useRef(p.onExtend);
  onExtendRef.current = p.onExtend;
  // Measured against the grid's own right edge — not scrollWidth, which long bars overflowing the grid inflate.
  const gridRightRef = useRef(0);
  gridRightRef.current = 220 /* name column */ + width;
  const maybeExtend = () => {
    const el = wrapRef.current;
    if (el && el.scrollLeft + el.clientWidth >= gridRightRef.current - EXTEND_WITHIN) onExtendRef.current?.();
  };
  // changing zoom keeps the same date at the left edge (rather than the same pixel offset)
  const prevPx = useRef(pxPerDay);
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (el && prevPx.current !== pxPerDay) el.scrollLeft = (el.scrollLeft / prevPx.current) * pxPerDay;
    prevPx.current = pxPerDay;
  }, [pxPerDay]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { maybeExtend(); }, [rangeDays, pxPerDay]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { window.addEventListener('resize', maybeExtend); return () => window.removeEventListener('resize', maybeExtend); }, []);

  const dragRef = useRef<DragSession | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const lanesAreaRef = useRef<HTMLDivElement | null>(null);

  const x = (iso: string) => diffDays(rangeStart, iso) * pxPerDay;

  const applyDraft = (a: Allocation) =>
    draft && a.id === draft.id ? { ...a, start_date: draft.start, end_date: draft.end, engineer_id: draft.eng } : a;

  // Bars to render: the (possibly project-filtered) set, with any in-flight drag applied.
  const effective = useMemo(() => (draft ? p.allocations.map(applyDraft) : p.allocations), [p.allocations, draft]);
  // Utilisation source: ALL of each engineer's allocations across every project, so the
  // sparkline / Free-Full-Over badge reflect overall availability even when a project is filtered.
  const effectiveAll = useMemo(() => (draft ? p.utilAllocations.map(applyDraft) : p.utilAllocations), [p.utilAllocations, draft]);

  // estimated rendered width (px) of an allocation's label, so a long label that overruns
  // the next bar pushes that bar onto a new lane (line) instead of overlapping it.
  const LABEL_FONT = '11px "Helvetica Neue", Helvetica, Arial, sans-serif';
  // shown after the % on a prospect's bar: what the allocation actually counts as once weighted by confidence
  const countsNote = (a: Allocation) => (weightOf(a.project_id) < 1 ? ` (counts ${Math.round(a.percent * weightOf(a.project_id))}%)` : '');
  const labelWidth = (a: Allocation) =>
    textWidth(`${a.percent}%${countsNote(a)}  ${a.job_number ? a.job_number + ' · ' : ''}${a.project_name || ''}${a.role ? ' · ' + a.role : ''}${a.task_name && a.task_name !== a.role ? ' — ' + a.task_name : ''}`, LABEL_FONT) + 14;

  // loading weight per project: 1, or a future prospect's confidence
  const weightOf = useMemo(() => projectWeights(p.projects), [p.projects]);

  // Group scheduled allocations by engineer: lanes from the visible set, utilisation from all projects.
  const byEngineer = useMemo(() => {
    const map = new Map<number, { lanes: Allocation[][]; util: Map<string, number>; laneRight: number[] }>();
    for (const e of p.engineers) map.set(e.id, { lanes: [], util: new Map(), laneRight: [] });
    const rangeEnd = columns[columns.length - 1];
    const GAP = 6;

    // lanes from the visible (filtered) allocations — packed by both date span AND label width
    const scheduled = effective
      .filter((a) => a.start_date && a.end_date && a.end_date >= rangeStart && a.start_date <= rangeEnd)
      .slice()
      .sort((a, b) => (a.start_date! < b.start_date! ? -1 : 1));
    for (const a of scheduled) {
      const bucket = map.get(a.engineer_id);
      if (!bucket) continue;
      const leftPx = diffDays(rangeStart, a.start_date!) * pxPerDay;
      const barRightPx = (diffDays(rangeStart, a.end_date!) + 1) * pxPerDay;
      const occRight = Math.max(barRightPx, leftPx + labelWidth(a)); // how far this bar+label reaches
      let placed = false;
      for (let i = 0; i < bucket.lanes.length; i++) {
        if (bucket.laneRight[i] + GAP <= leftPx) { bucket.lanes[i].push(a); bucket.laneRight[i] = occRight; placed = true; break; }
      }
      if (!placed) { bucket.lanes.push([a]); bucket.laneRight.push(occRight); }
    }

    // utilisation per day from ALL allocations (overall load, not just the filtered project)
    for (const a of effectiveAll) {
      if (!a.start_date || !a.end_date || a.end_date < rangeStart || a.start_date > rangeEnd) continue;
      const bucket = map.get(a.engineer_id);
      if (!bucket) continue;
      const s = a.start_date > rangeStart ? a.start_date : rangeStart;
      const en = a.end_date < rangeEnd ? a.end_date : rangeEnd;
      // a future prospect only loads the person at its confidence (100% on a 40%-confidence prospect = 40%)
      const load = a.percent * weightOf(a.project_id);
      for (let d = s; d <= en; d = addDays(d, 1)) {
        bucket.util.set(d, (bucket.util.get(d) || 0) + load);
      }
    }
    // weighted sums can carry float dust (e.g. 100.00000000000001) — round so "> 100" means genuinely over
    for (const b of map.values()) for (const [d, v] of b.util) b.util.set(d, Math.round(v * 10) / 10);
    return map;
  }, [p.engineers, effective, effectiveAll, rangeStart, columns, weightOf]);

  // peak load per engineer over the visible window (drives the "% allocation" sort)
  const engineerPeak = useMemo(() => {
    const m = new Map<number, number>();
    for (const e of p.engineers) {
      let mx = 0;
      const util = byEngineer.get(e.id)?.util;
      if (util) for (const [d, v] of util) if (d <= statEnd && v > mx) mx = v;
      m.set(e.id, mx);
    }
    return m;
  }, [p.engineers, byEngineer, statEnd]);

  // rows sorted by name (default), or by peak allocation with name as the tiebreaker
  const sortedEngineers = useMemo(() => {
    const byName = (a: Engineer, b: Engineer) => a.name.localeCompare(b.name);
    const list = p.engineers.slice();
    if (p.sortMode === 'allocDesc') list.sort((a, b) => (engineerPeak.get(b.id) || 0) - (engineerPeak.get(a.id) || 0) || byName(a, b));
    else if (p.sortMode === 'allocAsc') list.sort((a, b) => (engineerPeak.get(a.id) || 0) - (engineerPeak.get(b.id) || 0) || byName(a, b));
    else list.sort(byName);
    return list;
  }, [p.engineers, engineerPeak, p.sortMode]);

  const leaveByEng = useMemo(() => {
    const map = new Map<number, Leave[]>();
    for (const l of p.leave) {
      if (l.approval_status === 'Declined') continue;
      if (!map.has(l.engineer_id)) map.set(l.engineer_id, []);
      map.get(l.engineer_id)!.push(l);
    }
    return map;
  }, [p.leave]);

  const unavailByEng = useMemo(() => {
    const map = new Map<number, Unavailability[]>();
    for (const u of p.unavailability) {
      if (!map.has(u.engineer_id)) map.set(u.engineer_id, []);
      map.get(u.engineer_id)!.push(u);
    }
    return map;
  }, [p.unavailability]);

  const workDaysByEng = useMemo(() => {
    const map = new Map<number, Set<number>>();
    for (const e of p.engineers) map.set(e.id, parseWorkDays(e.work_days));
    return map;
  }, [p.engineers]);

  // under-resourced demand per visible day (only when a single project is filtered).
  // Always uses ALL engineers + ALL of the project's allocations so role/resource row filters
  // don't make other roles look unallocated.
  const focusRole = p.roleFilter !== 'all' ? p.roleFilter : null;
  const demandByDay = useMemo(() => {
    if (!p.filteredProject) return null;
    const avail = buildAvailability(p.allEngineers, p.leave, p.unavailability);
    const d = computeProjectDemand({
      days: columns,
      allocations: p.utilAllocations.filter((a) => a.project_id === p.filteredProject!.id),
      requirements: p.requirements,
      avail,
      focusRole,
    });
    const map = new Map<string, DemandDay>();
    for (const day of d.days) map.set(day.date, day);
    return map;
  }, [p.filteredProject, p.allEngineers, p.leave, p.unavailability, p.utilAllocations, p.requirements, columns, focusRole]);

  const [demandPopup, setDemandPopup] = useState<{ date: string; day: DemandDay } | null>(null);

  // ---- drag handling ----
  function beginDrag(e: React.PointerEvent, a: Allocation, mode: DragMode) {
    if (!p.canEdit) return;
    e.preventDefault();
    e.stopPropagation();
    dragRef.current = { id: a.id, mode, startX: e.clientX, startEng: a.engineer_id, origStart: a.start_date!, origEnd: a.end_date!, src: a };
    setDraft({ id: a.id, start: a.start_date!, end: a.end_date!, eng: a.engineer_id, copy: e.ctrlKey || e.metaKey });
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  function onMove(e: PointerEvent) {
    const d = dragRef.current;
    if (!d) return;
    const dxDays = Math.round((e.clientX - d.startX) / pxPerDay);
    let start = d.origStart, end = d.origEnd, eng = d.startEng;
    if (d.mode === 'move') {
      start = addDays(d.origStart, dxDays);
      end = addDays(d.origEnd, dxDays);
      const row = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest('[data-eng-id]') as HTMLElement | null;
      if (row) eng = Number(row.dataset.engId);
    } else if (d.mode === 'resize-l') {
      start = addDays(d.origStart, dxDays);
      if (start > end) start = end;
    } else {
      end = addDays(d.origEnd, dxDays);
      if (end < start) end = start;
    }
    // hold Ctrl/Cmd while moving to duplicate instead of move
    setDraft({ id: d.id, start, end, eng, copy: d.mode === 'move' && (e.ctrlKey || e.metaKey) });
  }

  function onUp() {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    const d = dragRef.current;
    const cur = draftRef.current;
    dragRef.current = null;
    if (d && cur) {
      const patch: Partial<Allocation> = {};
      if (cur.start !== d.origStart) patch.start_date = cur.start;
      if (cur.end !== d.origEnd) patch.end_date = cur.end;
      if (cur.eng !== d.startEng) patch.engineer_id = cur.eng;
      if (cur.copy) {
        // duplicate: leave the original, create a copy at the drop location
        p.onDuplicate(d.src, { start_date: cur.start, end_date: cur.end, engineer_id: cur.eng });
      } else if (Object.keys(patch).length) {
        p.onCommit(d.id, patch);
      }
    }
    setDraft(null);
  }

  // keep a ref mirror of draft for the pointerup closure
  const draftRef = useRef<Draft | null>(null);
  draftRef.current = draft;

  // ---- drag-to-create (blank strip under each person) ----
  const createRef = useRef<CreateSession | null>(null);
  const [create, setCreate] = useState<CreateDraft | null>(null);
  const createDraftRef = useRef<CreateDraft | null>(null);
  createDraftRef.current = create;

  function clampDay(n: number) {
    return Math.max(0, Math.min(rangeDays - 1, n));
  }
  function beginCreate(e: React.PointerEvent, engId: number) {
    if (!p.canEdit) return;
    e.preventDefault();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const day = clampDay(Math.floor((e.clientX - rect.left) / pxPerDay));
    createRef.current = { engId, lanesLeft: rect.left };
    setCreate({ engId, a: day, b: day });
    window.addEventListener('pointermove', onCreateMove);
    window.addEventListener('pointerup', onCreateUp);
  }
  function onCreateMove(e: PointerEvent) {
    const c = createRef.current;
    if (!c) return;
    const day = clampDay(Math.floor((e.clientX - c.lanesLeft) / pxPerDay));
    setCreate((prev) => (prev ? { ...prev, b: day } : prev));
  }
  function onCreateUp() {
    window.removeEventListener('pointermove', onCreateMove);
    window.removeEventListener('pointerup', onCreateUp);
    const c = createRef.current;
    const cur = createDraftRef.current;
    createRef.current = null;
    setCreate(null);
    if (c && cur) {
      const a = Math.min(cur.a, cur.b);
      const b = Math.max(cur.a, cur.b);
      p.onNewAt(c.engId, addDays(rangeStart, a), addDays(rangeStart, b));
    }
  }

  const colWeekendClass = (iso: string) => (isWeekend(iso) && p.showWeekends ? 'weekend' : '');

  // month spans for header
  const monthSpans = useMemo(() => {
    const spans: { label: string; days: number }[] = [];
    for (const iso of columns) {
      const label = fmtMonth(iso);
      const last = spans[spans.length - 1];
      if (last && last.label === label) last.days++;
      else spans.push({ label, days: 1 });
    }
    return spans;
  }, [columns]);

  // weeks for sparkline
  const sparkWeeks = useMemo(() => {
    const weeks: string[] = [];
    let w = startOfWeek(rangeStart);
    while (w <= statEnd) { weeks.push(w); w = addDays(w, 7); }
    return weeks;
  }, [rangeStart, statEnd]);

  // keep the sparkline within the name column regardless of how many weeks are in view
  const sparkBarW = Math.max(1, Math.min(4, Math.floor(150 / Math.max(1, sparkWeeks.length))));

  const NAME_W = 220;
  return (
    <div className="timeline-wrap" ref={wrapRef} onScroll={maybeExtend}>
      <div className="timeline" style={{ width: NAME_W + width + 'px' }}>
        {/* sticky header */}
        <div className="tl-header" style={{ display: 'flex', width: NAME_W + width + 'px' }}>
          <div className="tl-corner">Resource</div>
          <div>
            <div className="tl-months">
              {monthSpans.map((m, i) => (
                <div key={i} className="tl-month" style={{ width: m.days * pxPerDay + 'px' }}>{m.label}</div>
              ))}
            </div>
            <div className="tl-days">
              {columns.map((iso) => (
                <div key={iso} className={`tl-day ${colWeekendClass(iso)} ${iso === today ? 'is-today' : ''}`} style={{ width: pxPerDay + 'px' }}>
                  {pxPerDay >= 18 && <span className="dow">{fmtDow(iso)}</span>}
                  {pxPerDay >= 11 && <span>{fmtDay(iso)}</span>}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* body */}
        <div className="tl-body">
          {/* project demand strip — only when a single project is filtered */}
          {demandByDay && p.filteredProject && (
            <div className="tl-row tl-demand-row">
              <div className="tl-name">
                <div className="nm">Required vs allocated{focusRole ? ` — ${focusRole}` : ''}</div>
                <div className="meta"><span className="muted" style={{ fontSize: 10 }}>{p.filteredProject.job_number ? p.filteredProject.job_number + ' · ' : ''}{p.filteredProject.name}</span></div>
              </div>
              <div className="tl-lanes" style={{ height: BAR_H + LANE_GAP * 2 + 'px', width: width + 'px' }}>
                <div className="tl-grid">
                  {columns.map((iso, i) => {
                    const d = demandByDay.get(iso);
                    if (!d) return null;
                    // when filtered to a role, only show days that role is actually required
                    const req = focusRole ? (d.reqByRole[focusRole] || 0) : d.reqTotal;
                    const alloc = focusRole ? (d.alloc[focusRole] || 0) : d.allocTotal;
                    if (req <= 0) return null;
                    const weekend = isWeekend(iso);
                    const cls = weekend ? 'we' : d.status; // weekends are greyed, not flagged
                    return (
                      <div key={iso} className={`tl-demand-cell ${cls}`}
                           style={{ left: i * pxPerDay + 'px', width: Math.max(1, pxPerDay - 1) + 'px', cursor: weekend ? 'default' : 'pointer' }}
                           title={weekend ? `${iso}: weekend` : `${iso}: ${focusRole ? focusRole + ' — ' : ''}allocated ${alloc.toFixed(1)} / required ${req.toFixed(1)} FTE — ${DEMAND_LABEL[d.status]} — click for detail`}
                           onClick={() => { if (!weekend) setDemandPopup({ date: iso, day: d }); }} />
                    );
                  })}
                </div>
                {today >= rangeStart && today <= columns[columns.length - 1] && (
                  <div className="tl-today-line" style={{ left: x(today) + 'px' }} />
                )}
              </div>
            </div>
          )}
          {sortedEngineers.map((e) => {
            const data = byEngineer.get(e.id)!;
            const workSet = workDaysByEng.get(e.id) || parseWorkDays(e.work_days);
            const laneCount = Math.max(1, data.lanes.length);
            const lanesH = laneCount * (BAR_H + LANE_GAP) + LANE_GAP;
            const createTop = lanesH;                       // blank strip sits below the bars
            const rowH = lanesH + (p.canEdit ? CREATE_H : 0);
            const creating = create && create.engId === e.id;
            const isDropTarget = draft?.eng === e.id && draft?.id != null && dragRef.current?.startEng !== e.id;
            const peak = sparkWeeks.map((w) => {
              let mx = 0;
              for (let i = 0; i < 7; i++) { const d = addDays(w, i); mx = Math.max(mx, data.util.get(d) || 0); }
              return mx;
            });
            const overallPeak = Math.max(0, ...peak);
            const status = overallPeak > 100 ? 'over' : overallPeak >= 80 ? 'full' : 'free';

            return (
              <div className={`tl-row ${isDropTarget ? 'drop-target' : ''}`} key={e.id}>
                <div className="tl-name">
                  <div className="nm">
                    {e.name}
                    {e.is_external ? <span className="ext">EXT</span> : null}
                  </div>
                  {e.role_title ? <div className="role-sub">{e.role_title}</div> : null}
                  <div className="meta">
                    <span className={`badge ${status}`}>{status === 'over' ? `Over ${Math.round(overallPeak)}%` : status === 'full' ? 'Full' : 'Free'}</span>
                    <span className="spark">
                      {peak.map((v, i) => (
                        <span key={i} className={`s ${v > 100 ? 'over' : v === 100 ? 'full' : ''}`} style={{ width: sparkBarW + 'px', height: Math.max(2, Math.min(16, (v / 100) * 16)) + 'px' }} title={`wk peak: ${Math.round(v)}%`} />
                      ))}
                    </span>
                  </div>
                </div>

                <div
                  className="tl-lanes"
                  data-eng-id={e.id}
                  ref={e.id === p.engineers[0]?.id ? lanesAreaRef : undefined}
                  style={{ height: rowH + 'px', width: width + 'px' }}
                >
                  {/* gridlines + weekend shading + per-person non-working day + overload shading */}
                  {/* plain day lines are one repeating background; only days that need more (month line, weekend
                      shade, non-working day, overload) get an element — keeps a long timeline light */}
                  <div className="tl-grid" style={{ backgroundImage: `repeating-linear-gradient(to right, transparent 0 ${pxPerDay - 1}px, var(--line) ${pxPerDay - 1}px ${pxPerDay}px)` }}>
                    {columns.map((iso, i) => {
                      const over = (data.util.get(iso) || 0) > 100;
                      const firstOfMonth = fmtDay(iso) === '1';
                      const offday = !isWeekend(iso) && !isWorkingDay(iso, workSet);
                      if (!over && !firstOfMonth && !offday && !colWeekendClass(iso)) return null;
                      return (
                        <div key={iso} className={`gl ${colWeekendClass(iso)} ${firstOfMonth ? 'month' : ''}`} style={{ left: i * pxPerDay + 'px', width: pxPerDay + 'px' }}>
                          {offday && <div className="tl-offday" style={{ position: 'absolute', inset: 0 }} title="Non-working day" />}
                          {over && <div className="tl-over-day" style={{ position: 'absolute', inset: 0 }} />}
                        </div>
                      );
                    })}
                  </div>

                  {/* leave overlays (partial days drawn as a shorter, bottom-anchored block) */}
                  {(leaveByEng.get(e.id) || []).map((l) => {
                    const left = x(l.start_date);
                    const w = (diffDays(l.start_date, l.end_date) + 1) * pxPerDay;
                    const pct = l.percent ?? 100;
                    const partial = pct < 100;
                    return (
                      <div key={'lv' + l.id} className={`tl-leave ${partial ? 'partial' : ''}`}
                           style={{ left, width: w, cursor: p.canEdit ? 'pointer' : 'default', pointerEvents: 'auto', ...(partial ? { top: 'auto', bottom: 0, height: pct + '%' } : {}) }}
                           title={`${l.type || 'Leave'}${partial ? ` — ${pct}% of day` : ''} (${l.approval_status})${l.description ? ' — ' + l.description : ''}`}
                           onClick={() => p.canEdit && p.onEditLeave(l)}>
                        {w > 34 && <span className="tl-leave-label">{l.type || 'Leave'}{partial ? ` ${pct}%` : ''}</span>}
                      </div>
                    );
                  })}

                  {/* ad-hoc unavailability (sick / time off) overlays */}
                  {(unavailByEng.get(e.id) || []).map((u) => {
                    const left = x(u.start_date);
                    const w = (diffDays(u.start_date, u.end_date) + 1) * pxPerDay;
                    const pct = u.percent ?? 100;
                    const partial = pct < 100;
                    return (
                      <div key={'ua' + u.id} className={`tl-unavail ${partial ? 'partial' : ''}`}
                           style={{ left, width: w, cursor: p.canEdit ? 'pointer' : 'default', pointerEvents: 'auto', ...(partial ? { top: 'auto', bottom: 0, height: pct + '%' } : {}) }}
                           title={`${u.type}${partial ? ` — ${pct}% of day` : ''} (time off)${u.note ? ' — ' + u.note : ''}`}
                           onClick={() => p.canEdit && p.onEditUnavail(u)}>
                        {w > 30 && <span className="tl-leave-label">{u.type}{partial ? ` ${pct}%` : ''}</span>}
                      </div>
                    );
                  })}

                  {/* today line */}
                  {today >= rangeStart && today <= columns[columns.length - 1] && (
                    <div className="tl-today-line" style={{ left: x(today) + 'px' }} />
                  )}

                  {/* allocation bars + their (separately tracked) labels */}
                  {data.lanes.map((lane, li) =>
                    lane.map((a, idx) => {
                      const left = x(a.start_date!);
                      const w = Math.max(pxPerDay - 1, (diffDays(a.start_date!, a.end_date!) + 1) * pxPerDay - 1);
                      const top = li * (BAR_H + LANE_GAP) + LANE_GAP;
                      const color = a.project_color || '#4e79a7';
                      const over = (data.util.get(a.start_date!) || 0) > 100;
                      const dragging = draft?.id === a.id;
                      // The label's track runs from the bar start to one label-width past the bar's end (never past
                      // the timeline end): the label can overhang a short bar and stay pinned while any of its bar
                      // is on screen, but leaves with the bar instead of lingering across a long timeline.
                      const boxW = Math.max(0, Math.min(width - left, w + labelWidth(a) + 6));
                      // clip the label where the next allocation on this lane begins
                      const next = lane[idx + 1];
                      const clipRight = next ? Math.max(0, left + boxW - x(next.start_date!) + 4) : 0;
                      return (
                        <Fragment key={a.id}>
                          <div
                            className={`alloc ${over ? 'over' : ''} ${dragging ? 'dragging' : ''} ${dragging && draft?.copy ? 'copying' : ''} ${weightOf(a.project_id) < 1 ? 'prospect' : ''}`}
                            style={{ left, width: w, top: top + 'px', backgroundColor: color }}
                            title={`${a.percent}% · ${a.project_name || ''}${a.role ? ' · ' + a.role : ''}${a.task_name && a.task_name !== a.role ? ' — ' + a.task_name : ''}\n${a.start_date} → ${a.end_date}${weightOf(a.project_id) < 1 ? `\nFuture prospect at ${Math.round(weightOf(a.project_id) * 100)}% confidence — counts as ${Math.round(a.percent * weightOf(a.project_id))}% of their time` : ''}`}
                            onPointerDown={(ev) => beginDrag(ev, a, 'move')}
                            onClick={(ev) => { ev.stopPropagation(); if (!draft) p.onEditAllocation(a); }}
                          >
                            {a.percent_complete > 0 && <div className="complete" style={{ width: a.percent_complete + '%' }} />}
                            {p.canEdit && <div className="handle l" onPointerDown={(ev) => beginDrag(ev, a, 'resize-l')} />}
                            {p.canEdit && <div className="handle r" onPointerDown={(ev) => beginDrag(ev, a, 'resize-r')} />}
                          </div>
                          {/* the label lives in its own track so it can pin left and overhang past the bar's right edge */}
                          <div className="alloc-labelbox" style={{ left, width: boxW, top: top + 'px', height: BAR_H + 'px', clipPath: clipRight ? `inset(0 ${clipRight}px 0 0)` : undefined }}>
                            <span className="alloc-label">
                              <span className="pct">{a.percent}%{countsNote(a)}</span>
                              <span className="lbl">{a.job_number ? a.job_number + ' · ' : ''}{a.project_name}{a.role ? ' · ' + a.role : ''}{a.task_name && a.task_name !== a.role ? ' — ' + a.task_name : ''}</span>
                            </span>
                          </div>
                        </Fragment>
                      );
                    })
                  )}

                  {/* blank "drag to add" strip under the bars */}
                  {p.canEdit && (
                    <div
                      className="tl-create"
                      style={{ top: createTop + 'px', height: CREATE_H + 'px', width: width + 'px' }}
                      onPointerDown={(ev) => beginCreate(ev, e.id)}
                      title="Drag across days to add an allocation"
                    >
                      {creating && (
                        <div
                          className="tl-create-preview"
                          style={{
                            left: Math.min(create!.a, create!.b) * pxPerDay,
                            width: (Math.abs(create!.b - create!.a) + 1) * pxPerDay,
                          }}
                        >
                          <span>{Math.abs(create!.b - create!.a) + 1}d</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
          {p.engineers.length === 0 && <div style={{ padding: 24 }} className="muted">No resources match the current filters.</div>}
        </div>
      </div>

      {demandPopup && (() => {
        const { date, day } = demandPopup;
        const rows = [...new Set([...Object.keys(day.reqByRole), ...Object.keys(day.alloc)])]
          .map((role) => ({ role, req: day.reqByRole[role] || 0, alloc: day.alloc[role] || 0 }))
          .filter((r) => r.req > 0 || r.alloc > 0)
          .sort((a, b) => b.req - a.req || (a.role < b.role ? -1 : 1));
        return (
          <div className="modal-bg" onMouseDown={() => setDemandPopup(null)}>
            <div className="modal" style={{ width: 420 }} onMouseDown={(e) => e.stopPropagation()}>
              <h2>Required resources — {fmtFull(date)}</h2>
              <div className="body">
                <div className="hint">{p.filteredProject?.job_number ? p.filteredProject.job_number + ' · ' : ''}{p.filteredProject?.name}</div>
                <table className="demand-detail">
                  <thead><tr><th>Role</th><th>Required</th><th>Allocated</th><th>Short</th></tr></thead>
                  <tbody>
                    {rows.map((r) => {
                      const short = Math.max(0, r.req - r.alloc);
                      return (
                        <tr key={r.role} className={short > 0.01 ? 'short' : ''}>
                          <td>{r.role === NO_ROLE ? 'Any role' : r.role}</td>
                          <td>{r.req ? r.req.toFixed(2) : '—'}</td>
                          <td>{r.alloc ? r.alloc.toFixed(2) : '—'}</td>
                          <td>{short > 0.01 ? short.toFixed(2) : '—'}</td>
                        </tr>
                      );
                    })}
                    <tr className="total">
                      <td>Total (FTE)</td>
                      <td>{day.reqTotal.toFixed(2)}</td>
                      <td>{day.allocTotal.toFixed(2)}</td>
                      <td>{Math.max(0, day.reqTotal - day.allocTotal) > 0.01 ? (day.reqTotal - day.allocTotal).toFixed(2) : '—'}</td>
                    </tr>
                  </tbody>
                </table>
                <div className="demand-legend">
                  <span><i className="sw short" />under &gt;0.5</span>
                  <span><i className="sw low" />under ≤0.5</span>
                  <span><i className="sw met" />on target</span>
                  <span><i className="sw over" />over 0.5–1.0</span>
                  <span><i className="sw crit" />over &gt;1.0</span>
                </div>
                <div className="hint" style={{ marginTop: 8 }}>1 FTE = one full-time person. Allocated counts only resources actually available that day (working day, not on leave/off). Colour reflects the worst-staffed role.</div>
              </div>
              <div className="foot"><button className="btn" onClick={() => setDemandPopup(null)}>Close</button></div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
