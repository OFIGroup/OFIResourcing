import { Fragment, useEffect, useMemo, useRef, useState, type Ref } from 'react';
import { Allocation, api, Engineer, isProspect, Manager, Project, projectWeight, projectWeights, Requirement, Role } from '../lib/api';
import { addDays, eachDay, fmtFull, fmtMonth, isWeekend, parseISO, todayISO } from '../lib/dates';
import { ProjectModal } from './ProjectModal';
import { textWidth } from '../lib/measure';

// measured in bold so the estimate errs wide (the job number is bold; a too-narrow track would clip the label)
const PLABEL_FONT = 'bold 11px "Helvetica Neue", Helvetica, Arial, sans-serif';

const WIDE_FROM = '2024-01-01';
const WIDE_TO = '2030-12-31';
const UNSPEC = '(unspecified)';
const pad2 = (n: number) => String(n).padStart(2, '0');

interface Month { key: string; label: string; year: number; workdays: number; firstOfYear: boolean; }

// Build consecutive month buckets spanning fromISO..toISO, each with its Mon–Fri working-day count.
function monthBuckets(fromISO: string, toISO: string): Month[] {
  const out: Month[] = [];
  let y = parseISO(fromISO).getUTCFullYear(), m = parseISO(fromISO).getUTCMonth();
  const end = `${parseISO(toISO).getUTCFullYear()}-${pad2(parseISO(toISO).getUTCMonth() + 1)}`;
  for (let guard = 0; guard < 160; guard++) {
    const key = `${y}-${pad2(m + 1)}`;
    const first = `${key}-01`;
    const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    let wd = 0;
    for (const d of eachDay(first, `${key}-${pad2(lastDay)}`)) if (!isWeekend(d)) wd++;
    out.push({ key, label: fmtMonth(first), year: y, workdays: wd, firstOfYear: m === 0 });
    if (key === end) break;
    m++; if (m > 11) { m = 0; y++; }
  }
  return out;
}

const money0 = (n: number) => n.toFixed(1);

// Shared geometry so the Gantt and the FTE matrix line up by date.
const SIDE = 200;    // left label column
const MONTH_W = 54;  // px per month column
const SUM_W = 64;    // Σ total column

// shown after a future prospect's name on its bar
const confNote = (r: { conf: number | null }) => (r.conf != null ? ` · ${r.conf}% confidence` : '');

interface GanttRow { id: number; job_number: string | null; name: string; color: string; from: string; to: string; conf: number | null; /* confidence %, future prospects only */ }

// Portfolio Gantt on the SAME month geometry as the matrix: each bar is positioned by month-fraction so
// its edges land on the month columns below. Clicking a project expands its own requirement bars beneath
// it. Horizontal scroll is synced with the matrix; the whole section collapses via its header chevron.
function ProjectsGantt({ rows, months, monthW, reqsByProject, expanded, onToggleProject, onEditProject, onOpenDemand, collapsed, onToggleSection, scrollRef, onScroll }: {
  rows: GanttRow[]; months: Month[]; monthW: number; reqsByProject: Map<number, Requirement[]>;
  expanded: Set<number>; onToggleProject: (id: number) => void; onEditProject: (id: number) => void;
  onOpenDemand: (id: number) => void;
  collapsed: boolean; onToggleSection: () => void;
  scrollRef: Ref<HTMLDivElement>; onScroll: () => void;
}) {
  const n = months.length;
  const idx = new Map(months.map((m, i) => [m.key, i]));
  const dim = (key: string) => { const [y, m] = key.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
  // x within the track (px from the start of the month area) for a date, interpolating inside its month
  const xT = (d: string) => {
    const key = d.slice(0, 7); const i = idx.get(key);
    if (i === undefined) return key < months[0].key ? 0 : n * monthW;
    return (i + (Number(d.slice(8, 10)) - 1) / dim(key)) * monthW;
  };
  const trackW = n * monthW;
  const rowW = SIDE + trackW + SUM_W; // trailing SUM_W matches the matrix's Σ column so scroll ranges align
  // Width of a project's label track: its bar plus one label-width. Pinning happens inside this track, so the
  // label stays readable (overhanging in dark text) while any of its bar is on screen, then leaves with it.
  const labelTrackW = (r: GanttRow) => {
    const barW = Math.max(4, xT(addDays(r.to, 1)) - xT(r.from));
    const textW = textWidth(`${r.job_number ? r.job_number + ' · ' : ''}${r.name}${confNote(r)}`, PLABEL_FONT) + 18;
    return Math.max(0, Math.min(rowW - SIDE - xT(r.from), barW + textW));
  };
  return (
    <div className="pg-sync" ref={scrollRef} onScroll={onScroll} style={{ flex: collapsed ? '0 0 auto' : '1 1 0', minHeight: 0 }}>
      <div className="pg-grid" style={{ width: rowW }}>
        {!collapsed && <div className="pg-lines" style={{ left: SIDE, width: trackW, backgroundImage: `repeating-linear-gradient(to right, #eef1f5 0 1px, transparent 1px ${monthW}px)` }} />}
        <div className="pg-hrow" style={{ width: rowW }}>
          <div className="pg-side pg-hside">
            <button className="pg-collapse" onClick={onToggleSection} title={collapsed ? 'Expand projects' : 'Collapse projects'}>{collapsed ? '▸' : '▾'} Projects ({rows.length})</button>
          </div>
          {months.map((m, i) => <div key={m.key} className={`pg-mlabel ${m.firstOfYear ? 'yr' : ''}`} style={{ left: SIDE + i * monthW }}>{m.label}{m.firstOfYear ? <span className="pg-yr">{m.year}</span> : null}</div>)}
        </div>
        {!collapsed && rows.map((r) => {
          const qs = reqsByProject.get(r.id) || [];
          const canExpand = qs.length > 0;
          const open = expanded.has(r.id);
          return (
            <Fragment key={r.id}>
              <div className={`pg-row pg-clickable`} style={{ width: rowW }}
                onClick={canExpand ? () => onToggleProject(r.id) : undefined}
                onDoubleClick={() => onOpenDemand(r.id)}>
                <div className="pg-side" title={`${r.job_number ? r.job_number + ' · ' : ''}${r.name}${canExpand ? ` — ${qs.length} requirement${qs.length === 1 ? '' : 's'} (click to expand)` : ''} · double-click → project demand`}>
                  <span className="pg-exp">{canExpand ? (open ? '▾' : '▸') : ''}</span>
                  <span className="pg-name">{r.job_number ? <b>{r.job_number}</b> : null} {r.name}</span>
                  <button className="pg-edit" title="Edit project" aria-label={`Edit ${r.job_number ? r.job_number + ' ' : ''}${r.name}`}
                    onClick={(e) => { e.stopPropagation(); onEditProject(r.id); }}
                    onDoubleClick={(e) => e.stopPropagation()}>✎</button>
                </div>
                {/* The label ("job · name") sits in a track running from the bar start to the row end, so it can
                    overhang a short bar and stay pinned beside the name column when the bar starts off-screen
                    (as on the Timeline). It is drawn twice in the same place: dark underneath, and white inside
                    the bar (which clips it) — so text is white on the bar and dark where it runs past the end. */}
                <div className="pg-labelbox" style={{ left: SIDE + xT(r.from), width: labelTrackW(r) }}>
                  <span className="pg-plabel dark">{r.job_number ? <><b>{r.job_number}</b> · </> : null}{r.name}{confNote(r)}</span>
                </div>
                <div className="pg-bar pg-pbar" style={{ left: SIDE + xT(r.from), width: Math.max(4, xT(addDays(r.to, 1)) - xT(r.from)), background: r.color }}
                  title={`${r.job_number ? r.job_number + ' · ' : ''}${r.name}\n${fmtFull(r.from)} → ${fmtFull(r.to)}${r.conf != null ? `\nFuture prospect — its FTE is counted at ${r.conf}%` : ''}`}>
                  <div className="pg-ptrack" style={{ width: labelTrackW(r) }}>
                    <span className="pg-plabel">{r.job_number ? <><b>{r.job_number}</b> · </> : null}{r.name}{confNote(r)}</span>
                  </div>
                </div>
              </div>
              {open && qs.map((q) => (
                <div className="pg-row pg-subrow" key={'q' + q.id} style={{ width: rowW }}>
                  <div className="pg-side pg-subside" title={`${q.role || 'Any role'} — ${q.required_fte} FTE · ${fmtFull(q.start_date)} → ${fmtFull(q.end_date)}`}>
                    {q.role || <span className="muted">Any role</span>} — <b>{q.required_fte}</b> FTE
                  </div>
                  <div className="pg-bar pg-subbar" style={{ left: SIDE + xT(q.start_date), width: Math.max(4, xT(addDays(q.end_date, 1)) - xT(q.start_date)), background: r.color }}
                    title={`${q.role || 'Any role'} · ${q.required_fte} FTE\n${fmtFull(q.start_date)} → ${fmtFull(q.end_date)}`}>
                    <span className="pg-bar-label">{q.required_fte} FTE{q.role ? ` · ${q.role}` : ''}</span>
                  </div>
                </div>
              ))}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}

interface Props {
  engineers: Engineer[];
  projects: Project[];
  roles: Role[];
  canSeeRates?: boolean;
  onUpdateProject: (id: number, patch: Partial<Project>) => Promise<void> | void;
  onOpenDemand: (projectId: number) => void;
  flash: (m: string, err?: boolean) => void;
}

// Program-wide resourcing overview: monthly FTE demand (required roles) and supply (committed people)
// across every active project, on a shared month axis.
export function ProgramOverview({ engineers, projects, roles, canSeeRates = false, onUpdateProject, onOpenDemand, flash }: Props) {
  const [reqs, setReqs] = useState<Requirement[]>([]);
  const [allocs, setAllocs] = useState<Allocation[]>([]);
  const [managers, setManagers] = useState<Manager[]>([]);
  const [editProject, setEditProject] = useState<Project | null>(null);
  const [loaded, setLoaded] = useState(false);

  // one shared horizontal scrollbar drives all three panels (they have no horizontal scrollbar of their own)
  const ganttRef = useRef<HTMLDivElement>(null);
  const demandRef = useRef<HTMLDivElement>(null);
  const committedRef = useRef<HTMLDivElement>(null);
  const hbarRef = useRef<HTMLDivElement>(null);
  const setScrollLeft = (sl: number) => { for (const r of [ganttRef, demandRef, committedRef, hbarRef]) if (r.current) r.current.scrollLeft = sl; };
  const onHbarScroll = () => { const sl = hbarRef.current?.scrollLeft ?? 0; for (const r of [ganttRef, demandRef, committedRef]) if (r.current) r.current.scrollLeft = sl; };

  // zoom + section collapse + per-project expand state
  const [monthW, setMonthW] = useState(MONTH_W);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [showProjects, setShowProjects] = useState(true);
  const [showDemand, setShowDemand] = useState(true);
  const [showSupply, setShowSupply] = useState(true);
  const toggleProject = (id: number) => setExpanded((s) => { const nx = new Set(s); nx.has(id) ? nx.delete(id) : nx.add(id); return nx; });

  useEffect(() => {
    Promise.all([api.requirements(), api.allocations(WIDE_FROM, WIDE_TO)])
      .then(([r, a]) => { setReqs(r); setAllocs(a); })
      .catch((e) => flash((e as Error).message, true))
      .finally(() => setLoaded(true));
    api.managers().then(setManagers).catch(() => {});
  }, [flash]);

  // keep the open modal's values fresh if the project list refreshes after a save
  useEffect(() => {
    setEditProject((cur) => (cur ? projects.find((p) => p.id === cur.id) ?? cur : cur));
  }, [projects]);

  const activeProjIds = useMemo(() => new Set(projects.filter((p) => !p.archived).map((p) => p.id)), [projects]);
  const engById = useMemo(() => new Map(engineers.map((e) => [e.id, e])), [engineers]);

  const model = useMemo(() => {
    const R = reqs.filter((r) => activeProjIds.has(r.project_id) && r.start_date && r.end_date);
    const A = allocs.filter((a) => activeProjIds.has(a.project_id) && a.start_date && a.end_date);
    const dates: string[] = [];
    for (const r of R) { dates.push(r.start_date, r.end_date); }
    for (const a of A) { dates.push(a.start_date!, a.end_date!); }
    if (!dates.length) return null;
    dates.sort();
    const span = { from: dates[0], to: dates[dates.length - 1] };

    // per-project span (earliest→latest of its requirements + allocations) for the portfolio Gantt
    const projById = new Map(projects.map((p) => [p.id, p]));
    const pspan = new Map<number, { from: string; to: string }>();
    const grow = (id: number, s: string, e: string) => {
      const cur = pspan.get(id);
      if (!cur) pspan.set(id, { from: s, to: e });
      else { if (s < cur.from) cur.from = s; if (e > cur.to) cur.to = e; }
    };
    for (const r of R) grow(r.project_id, r.start_date, r.end_date);
    for (const a of A) grow(a.project_id, a.start_date!, a.end_date!);
    // future prospects count toward demand and committed FTE at their confidence
    const weightOf = projectWeights(projects);
    const projectRows = [...pspan.entries()]
      .map(([id, s]) => { const p = projById.get(id)!; return { id, job_number: p.job_number, name: p.name, color: p.color || '#4e79a7', from: s.from, to: s.to, conf: isProspect(p.category) ? Math.round(projectWeight(p) * 100) : null }; })
      .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : (a.job_number || '~').localeCompare(b.job_number || '~')));

    // requirements grouped per project (its own demand), for the expandable Gantt rows
    const reqsByProject = new Map<number, Requirement[]>();
    for (const r of R) { let arr = reqsByProject.get(r.project_id); if (!arr) { arr = []; reqsByProject.set(r.project_id, arr); } arr.push(r); }
    for (const arr of reqsByProject.values()) arr.sort((a, b) => (a.role || '').localeCompare(b.role || '') || (a.start_date < b.start_date ? -1 : 1));

    const months = monthBuckets(dates[0], dates[dates.length - 1]);
    const idx = new Map(months.map((m, i) => [m.key, i]));
    const n = months.length;
    const blank = () => new Array(n).fill(0);

    // demand: role → per-month summed required FTE (×working days), later divided by month workdays
    const demand = new Map<string, number[]>();
    const roleOrder = new Map(roles.map((r, i) => [r.name, i]));
    for (const r of R) {
      const role = r.role || UNSPEC;
      let row = demand.get(role); if (!row) { row = blank(); demand.set(role, row); }
      for (const d of eachDay(r.start_date, r.end_date)) {
        if (isWeekend(d)) continue;
        const i = idx.get(d.slice(0, 7)); if (i === undefined) continue;
        row[i] += r.required_fte * weightOf(r.project_id);
      }
    }
    // supply: engineer → per-month summed committed FTE (×working days)
    const supply = new Map<number, number[]>();
    for (const a of A) {
      let row = supply.get(a.engineer_id); if (!row) { row = blank(); supply.set(a.engineer_id, row); }
      for (const d of eachDay(a.start_date!, a.end_date!)) {
        if (isWeekend(d)) continue;
        const i = idx.get(d.slice(0, 7)); if (i === undefined) continue;
        row[i] += (a.percent / 100) * weightOf(a.project_id);
      }
    }
    // divide every cell by its month's working-day count → average FTE for the month
    const avg = (row: number[]) => row.map((v, i) => (months[i].workdays ? v / months[i].workdays : 0));
    const demandRows = [...demand.entries()]
      .map(([role, row]) => ({ key: role, label: role === UNSPEC ? UNSPEC : role, cells: avg(row) }))
      .sort((a, b) => {
        const ra = a.key === UNSPEC ? 1e6 : (roleOrder.get(a.key) ?? 1e5);
        const rb = b.key === UNSPEC ? 1e6 : (roleOrder.get(b.key) ?? 1e5);
        return ra - rb || a.label.localeCompare(b.label);
      });
    const supplyRows = [...supply.entries()]
      .map(([id, row]) => ({ id, label: engById.get(id)?.name || '—', active: engById.get(id)?.active !== 0, cells: avg(row) }))
      .filter((r) => r.cells.some((v) => v > 0.005))
      .sort((a, b) => a.label.localeCompare(b.label));

    const totalDemand = months.map((_, i) => demandRows.reduce((s, r) => s + r.cells[i], 0));
    const totalSupply = months.map((_, i) => supplyRows.reduce((s, r) => s + r.cells[i], 0));
    const maxDemandCell = Math.max(1, ...demandRows.flatMap((r) => r.cells));

    return { months, demandRows, supplyRows, totalDemand, totalSupply, maxDemandCell, span, projectRows, reqsByProject };
  }, [reqs, allocs, activeProjIds, engById, roles, projects]);

  if (!loaded) return <div className="muted" style={{ padding: 24 }}>Loading pipeline overview…</div>;
  if (!model) return <div className="muted" style={{ padding: 24 }}>No requirements or allocations on any active project yet.</div>;

  const { months, demandRows, supplyRows, totalDemand, totalSupply, maxDemandCell, span, projectRows, reqsByProject } = model;
  const rowTotal = (cells: number[]) => cells.reduce((s, v) => s + v, 0);

  const demandBg = (v: number) => (v < 0.05 ? undefined : `rgba(31,99,167,${Math.min(0.82, 0.12 + (v / maxDemandCell) * 0.7)})`);
  const demandFg = (v: number) => (v / maxDemandCell > 0.55 ? '#fff' : '#17324a');
  const supplyBg = (v: number) => {
    if (v < 0.05) return undefined;
    if (v > 1.05) return `rgba(200,50,50,${Math.min(0.85, 0.3 + (v - 1) * 0.45)})`; // over-allocated
    return `rgba(89,161,79,${Math.min(0.7, 0.12 + v * 0.55)})`;
  };
  const supplyFg = (v: number) => (v > 1.05 ? '#fff' : '#1f3d1a');

  const tableW = SIDE + months.length * monthW + SUM_W;
  const monthIndex = new Map(months.map((m, i) => [m.key, i]));
  const goToday = () => {
    const t = todayISO(); const key = t.slice(0, 7);
    const i = monthIndex.has(key) ? monthIndex.get(key)! : (key < months[0].key ? 0 : months.length - 1);
    const [yy, mm] = key.split('-').map(Number);
    const frac = monthIndex.has(key) ? (Number(t.slice(8, 10)) - 1) / new Date(Date.UTC(yy, mm, 0)).getUTCDate() : 0;
    setScrollLeft(Math.max(0, (i + frac) * monthW - monthW));
  };
  const zoomIn = () => setMonthW((w) => Math.min(160, w + 14));
  const zoomOut = () => setMonthW((w) => Math.max(30, w - 14));
  return (
    <div className="po-page">
      <div className="po-head">
        <h2>Pipeline Overview</h2>
        <span className="muted">All active projects · {fmtFull(span.from)} → {fmtFull(span.to)} · {projectRows.length} project{projectRows.length === 1 ? '' : 's'} · monthly FTE, weekends excluded</span>
        <span className="po-ctrls">
          <span className="btn-group" title="Timescale">
            <button onClick={zoomOut} title="Zoom out — compress the timescale" aria-label="Zoom out">－</button>
            <button onClick={zoomIn} title="Zoom in — expand the timescale" aria-label="Zoom in">＋</button>
          </span>
          <button className="btn" onClick={goToday} title="Scroll to today">Today</button>
        </span>
      </div>

      <div className="po-sections">
        <ProjectsGantt rows={projectRows} months={months} monthW={monthW} reqsByProject={reqsByProject}
          expanded={expanded} onToggleProject={toggleProject}
          onEditProject={(id) => setEditProject(projects.find((p) => p.id === id) ?? null)}
          onOpenDemand={onOpenDemand}
          collapsed={!showProjects} onToggleSection={() => setShowProjects((v) => !v)}
          scrollRef={ganttRef} onScroll={() => {}} />

        <div className="po-scroll" ref={demandRef} style={{ flex: showDemand ? '1 1 0' : '0 0 auto' }}>
          <table className="po-table" style={{ width: tableW }}>
          <colgroup>
            <col style={{ width: SIDE }} />
            {months.map((m) => <col key={m.key} style={{ width: monthW }} />)}
            <col style={{ width: SUM_W }} />
          </colgroup>
          <thead>
            <tr>
              <th className="po-corner"><button className="po-collapse" onClick={() => setShowDemand((v) => !v)} title={showDemand ? 'Collapse section' : 'Expand section'}>{showDemand ? '▾' : '▸'} Required roles (demand)</button></th>
              {months.map((m) => <th key={m.key} className={`po-mcol ${m.firstOfYear ? 'yr' : ''}`}>{m.label}<span className="po-yr">{m.firstOfYear ? m.year : ''}</span></th>)}
              <th className="po-total-col">Σ FTE-mo</th>
            </tr>
          </thead>
          <tbody>
            {showDemand && demandRows.length === 0 && <tr><td className="po-rowlabel">—</td><td colSpan={months.length + 1} className="muted" style={{ padding: 10 }}>No requirements captured yet.</td></tr>}
            {showDemand && demandRows.map((r) => (
              <tr key={r.key}>
                <td className="po-rowlabel">{r.label}</td>
                {r.cells.map((v, i) => <td key={i} className={`po-cell${months[i].firstOfYear ? ' yr' : ''}`} style={{ background: demandBg(v), color: demandFg(v) }}>{v >= 0.05 ? money0(v) : ''}</td>)}
                <td className="po-total">{rowTotal(r.cells).toFixed(1)}</td>
              </tr>
            ))}
            <tr className="po-totrow">
              <td className="po-rowlabel">Total required</td>
              {totalDemand.map((v, i) => <td key={i} className={`po-cell${months[i].firstOfYear ? ' yr' : ''}`}>{v >= 0.05 ? money0(v) : ''}</td>)}
              <td className="po-total">{totalDemand.reduce((s, v) => s + v, 0).toFixed(1)}</td>
            </tr>
          </tbody>
        </table>
        </div>

        <div className="po-scroll" ref={committedRef} style={{ flex: showSupply ? '1 1 0' : '0 0 auto' }}>
          <table className="po-table" style={{ width: tableW }}>
            <colgroup>
              <col style={{ width: SIDE }} />
              {months.map((m) => <col key={m.key} style={{ width: monthW }} />)}
              <col style={{ width: SUM_W }} />
            </colgroup>
            <thead>
              <tr>
                <th className="po-corner"><button className="po-collapse" onClick={() => setShowSupply((v) => !v)} title={showSupply ? 'Collapse section' : 'Expand section'}>{showSupply ? '▾' : '▸'} Resources (committed)</button></th>
                {months.map((m) => <th key={m.key} className={`po-mcol ${m.firstOfYear ? 'yr' : ''}`}>{m.label}<span className="po-yr">{m.firstOfYear ? m.year : ''}</span></th>)}
                <th className="po-total-col">Σ FTE-mo</th>
              </tr>
            </thead>
            <tbody>
            {showSupply && supplyRows.map((r) => (
              <tr key={r.id}>
                <td className="po-rowlabel">{r.label}</td>
                {r.cells.map((v, i) => <td key={i} className={`po-cell${months[i].firstOfYear ? ' yr' : ''}`} style={{ background: supplyBg(v), color: supplyFg(v) }} title={v > 1.05 ? `${money0(v)} FTE — over-allocated` : undefined}>{v >= 0.05 ? money0(v) : ''}</td>)}
                <td className="po-total">{rowTotal(r.cells).toFixed(1)}</td>
              </tr>
            ))}
            <tr className="po-totrow">
              <td className="po-rowlabel">Total committed</td>
              {totalSupply.map((v, i) => <td key={i} className={`po-cell${months[i].firstOfYear ? ' yr' : ''}`}>{v >= 0.05 ? money0(v) : ''}</td>)}
              <td className="po-total">{totalSupply.reduce((s, v) => s + v, 0).toFixed(1)}</td>
            </tr>
          </tbody>
        </table>
        </div>

        <div className="po-hbar" ref={hbarRef} onScroll={onHbarScroll}><div className="po-hbar-inner" style={{ width: tableW }} /></div>
      </div>
      <div className="po-legend">
        <span className="po-leg"><i className="sw" style={{ background: 'rgba(31,99,167,0.6)' }} /> required FTE (deeper = more)</span>
        <span className="po-leg"><i className="sw" style={{ background: 'rgba(89,161,79,0.5)' }} /> committed ≤ 1 FTE</span>
        <span className="po-leg"><i className="sw" style={{ background: 'rgba(200,50,50,0.7)' }} /> over-allocated (&gt; 1 FTE)</span>
        <span className="muted">Each cell is the average FTE for that month (a half-month requirement shows ~half its FTE). Σ = FTE-months over the span. Future prospects are counted at their confidence %.</span>
      </div>

      {editProject && (
        <ProjectModal
          value={editProject}
          managers={managers}
          roles={roles}
          categories={[...new Set(projects.map((p) => p.category).filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b))}
          canSeeRates={canSeeRates}
          onClose={() => setEditProject(null)}
          onSave={(id, patch) => onUpdateProject(id, patch)}
        />
      )}
    </div>
  );
}
