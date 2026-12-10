import { Fragment, useEffect, useMemo, useRef, useState, type Ref } from 'react';
import { Allocation, api, Engineer, isProspect, Manager, Project, projectWeight, projectWeights, Requirement, Role, ROLE_GROUPS, roleGroupOf, RoleLine } from '../lib/api';
import { addDays, eachDay, fmtFull, fmtMonth, isWeekend, parseISO, startOfWeek, todayISO } from '../lib/dates';
import { ProjectModal } from './ProjectModal';
import { textWidth } from '../lib/measure';
import { buildProjectLines, rollupByRole, runsWithTotal } from '../lib/plan';
import { UnlistedRoles } from './UnlistedRoles';
import { useDataChanged } from './History';
import { useColWidth } from '../lib/colwidth';

// measured in bold so the estimate errs wide (the job number is bold; a too-narrow track would clip the label)
const PLABEL_FONT = 'bold 11px "Helvetica Neue", Helvetica, Arial, sans-serif';

const WIDE_FROM = '2024-01-01';
const WIDE_TO = '2035-12-31';
const UNSPEC = '(unspecified)';
const pad2 = (n: number) => String(n).padStart(2, '0');

interface Month { key: string; label: string; year: number; workdays: number; firstOfYear: boolean; }

// Build consecutive month buckets spanning fromISO..toISO, each with its Mon–Fri working-day count. The first
// bucket only counts working days from fromISO on (the overview starts part-way through the current month).
function monthBuckets(fromISO: string, toISO: string): Month[] {
  const out: Month[] = [];
  let y = parseISO(fromISO).getUTCFullYear(), m = parseISO(fromISO).getUTCMonth();
  const end = `${parseISO(toISO).getUTCFullYear()}-${pad2(parseISO(toISO).getUTCMonth() + 1)}`;
  for (let guard = 0; guard < 160; guard++) {
    const key = `${y}-${pad2(m + 1)}`;
    const first = `${key}-01`;
    const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    let wd = 0;
    for (const d of eachDay(guard === 0 ? fromISO : first, `${key}-${pad2(lastDay)}`)) if (!isWeekend(d)) wd++;
    out.push({ key, label: fmtMonth(first), year: y, workdays: wd, firstOfYear: m === 0 });
    if (key === end) break;
    m++; if (m > 11) { m = 0; y++; }
  }
  return out;
}

const money0 = (n: number) => n.toFixed(1);

// Shared geometry so the Gantt and the FTE matrix line up by date.
const SIDE_DEFAULT = 200; // left label column's starting width — drag its edge to resize (shared by all three panels)
const MONTH_W = 54;  // px per month column, before the page has been measured
const MIN_MONTH_W = 30, MAX_MONTH_W = 400;
const SUM_W = 64;    // Σ total column

// shown after a future prospect's name on its bar
const confNote = (r: { conf: number | null }) => (r.conf != null ? ` · ${r.conf}% confidence` : '');

// One line of a project's demand — a role doing a task, whether entered as a requirement or planned on the
// allocation grid (see lib/plan). `segs` = what it needs over time and how much of that has someone assigned.
type Seg = { start: string; end: string; fte: number; assigned: number };
interface DemandLine { key: string; role: string; task: string; segs: Seg[]; peak: number; short: number; }

interface GanttRow {
  id: number; job_number: string | null; name: string; color: string; from: string; to: string;
  conf: number | null; // confidence %, future prospects only
  peak: number;        // most FTE the project needs in any one month, from now on
  total: number;       // FTE-months it needs in all, from now on
  idle: boolean;       // nothing current or upcoming on it (no bar; from/to are '')
  lastEnd: string | null; // idle only: when its last (past) work ended, if it ever had any
}

// How the project rows of the Gantt can be grouped (each group is a foldable heading; rows keep the chosen order inside it).
type GroupKey = 'none' | 'manager' | 'client' | 'category';
const GROUPS: { key: GroupKey; label: string; none: string }[] = [
  { key: 'none', label: 'None', none: '' },
  { key: 'manager', label: 'Project manager', none: 'No project manager' },
  { key: 'client', label: 'Client', none: 'No client' },
  { key: 'category', label: 'Category', none: 'No category' },
];
const GROUP_STORE = 'ofi_po_group';
const storedGroup = (): GroupKey => { try { const v = localStorage.getItem(GROUP_STORE) as GroupKey; return GROUPS.some((g) => g.key === v) ? v : 'none'; } catch { return 'none'; } };
interface GanttGroup { key: string; label: string; rows: GanttRow[]; }

// How the project rows of the Gantt can be ordered.
type SortKey = 'start' | 'number' | 'name' | 'end' | 'resources';
const SORTS: { key: SortKey; label: string; desc: boolean /* default direction */ }[] = [
  { key: 'start', label: 'Start date', desc: false },
  { key: 'number', label: 'Project number', desc: false },
  { key: 'name', label: 'Project name', desc: false },
  { key: 'end', label: 'End date', desc: false },
  { key: 'resources', label: 'Resources required', desc: true },
];
const SORT_STORE = 'ofi_po_sort';
function storedSort(): { key: SortKey; desc: boolean } {
  try {
    const v = JSON.parse(localStorage.getItem(SORT_STORE) || 'null');
    if (v && SORTS.some((o) => o.key === v.key)) return { key: v.key, desc: !!v.desc };
  } catch { /* ignore */ }
  return { key: 'start', desc: false };
}

// Portfolio Gantt on the SAME month geometry as the matrix: each bar is positioned by month-fraction so
// its edges land on the month columns below. Clicking a project expands its own requirement bars beneath
// it. Horizontal scroll is synced with the matrix; the whole section collapses via its header chevron.
function ProjectsGantt({ side: SIDE, onResizeSide, onResetSide, rows, groups, foldedGroups, onToggleGroup, months, monthW, linesByProject, noteOf, expanded, onToggleProject, onEditProject, onOpenDemand, collapsed, onToggleSection, scrollRef, onScroll }: {
  side: number; onResizeSide: (e: React.PointerEvent) => void; onResetSide: () => void; // the label column's width, and dragging it
  rows: GanttRow[]; months: Month[]; monthW: number;
  linesByProject: Map<number, DemandLine[]>; // each project's demand, line by line
  groups: GanttGroup[] | null; foldedGroups: Set<string>; onToggleGroup: (key: string) => void; // "Group by" — null = one flat list
  noteOf: (r: GanttRow) => string; // text shown after the project name on its bar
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
    const textW = textWidth(`${r.job_number ? r.job_number + ' · ' : ''}${r.name}${noteOf(r)}`, PLABEL_FONT) + 18;
    return Math.max(0, Math.min(rowW - SIDE - xT(r.from), barW + textW));
  };
  return (
    <div className="pg-sync" ref={scrollRef} onScroll={onScroll} style={{ flex: collapsed ? '0 0 auto' : '1 1 0', minHeight: 0 }}>
      <div className="pg-grid" style={{ width: rowW }}>
        {!collapsed && <div className="pg-lines" style={{ left: SIDE, width: trackW, backgroundImage: `repeating-linear-gradient(to right, #eef1f5 0 1px, transparent 1px ${monthW}px)` }} />}
        <div className="pg-hrow" style={{ width: rowW }}>
          <div className="pg-side pg-hside">
            <button className="pg-collapse" onClick={onToggleSection} title={collapsed ? 'Expand projects' : 'Collapse projects'}>{collapsed ? '▸' : '▾'} Projects ({rows.length})</button>
            <span className="col-resize" onPointerDown={onResizeSide} onDoubleClick={onResetSide} title="Drag to resize this column · double-click to reset" />
          </div>
          {months.map((m, i) => <div key={m.key} className={`pg-mlabel ${m.firstOfYear ? 'yr' : ''}`} style={{ left: SIDE + i * monthW }}>{m.label}{m.firstOfYear ? <span className="pg-yr">{m.year}</span> : null}</div>)}
        </div>
        {!collapsed && (groups ?? [{ key: '', label: '', rows }]).map((sec) => {
          const grouped = groups !== null;
          const folded = grouped && foldedGroups.has(sec.key);
          const dated = sec.rows.filter((x) => !x.idle);
          const gFrom = dated.reduce((m, x) => (x.from < m ? x.from : m), dated[0]?.from ?? '');
          const gTo = dated.reduce((m, x) => (x.to > m ? x.to : m), dated[0]?.to ?? '');
          return (
          <Fragment key={'sec' + sec.key}>
            {grouped && (
              <div className="pg-row pg-grouphead" style={{ width: rowW }} onClick={() => onToggleGroup(sec.key)}
                title={`${sec.label} — ${sec.rows.length} project${sec.rows.length === 1 ? '' : 's'}${dated.length ? ` · ${fmtFull(gFrom)} → ${fmtFull(gTo)}` : ''} (click to ${folded ? 'expand' : 'fold'})`}>
                <div className="pg-side">
                  <span className="pg-exp">{folded ? '▸' : '▾'}</span>
                  <span className="pg-name"><b>{sec.label}</b></span>
                  <span className="pg-gcount">{sec.rows.length}</span>
                </div>
                {dated.length > 0 && <div className="pg-groupspan" style={{ left: SIDE + xT(gFrom), width: Math.max(4, xT(addDays(gTo, 1)) - xT(gFrom)) }} />}
              </div>
            )}
            {!folded && sec.rows.map((r) => {
          const ls = linesByProject.get(r.id) || [];
          const canExpand = ls.length > 0;
          const lines = ls.length;
          const open = expanded.has(r.id);
          return (
            <Fragment key={r.id}>
              <div className={`pg-row pg-clickable`} style={{ width: rowW }}
                onClick={canExpand ? () => onToggleProject(r.id) : undefined}
                onDoubleClick={() => onOpenDemand(r.id)}>
                <div className={`pg-side${r.idle ? ' pg-idleside' : ''}`} title={`${r.job_number ? r.job_number + ' · ' : ''}${r.name}${r.idle ? ' — no upcoming work planned' : ''}${canExpand ? ` — ${lines} line${lines === 1 ? '' : 's'} of demand (click to expand)` : ''} · double-click → project demand`}>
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
                {r.idle && (
                  <div className="pg-idlebox" style={{ left: SIDE, width: trackW }}>
                    <span className="pg-idle" title="No requirements, allocations or planned roles from this week on. Double-click to plan it, or archive the project (✎) if it is finished.">
                      {r.lastEnd ? `No upcoming work · last ended ${fmtFull(r.lastEnd)}` : 'Nothing planned yet'}
                    </span>
                  </div>
                )}
                {!r.idle && <div className="pg-labelbox" style={{ left: SIDE + xT(r.from), width: labelTrackW(r) }}>
                  <span className="pg-plabel dark">{r.job_number ? <><b>{r.job_number}</b> · </> : null}{r.name}{noteOf(r)}</span>
                </div>}
                {!r.idle && <div className="pg-bar pg-pbar" style={{ left: SIDE + xT(r.from), width: Math.max(4, xT(addDays(r.to, 1)) - xT(r.from)), background: r.color }}
                  title={`${r.job_number ? r.job_number + ' · ' : ''}${r.name}\n${fmtFull(r.from)} → ${fmtFull(r.to)}${r.conf != null ? `\nFuture prospect — its FTE is counted at ${r.conf}%` : ''}\nResources required from now on: peak ${r.peak.toFixed(1)} FTE · ${r.total.toFixed(1)} FTE-months`}>
                  <div className="pg-ptrack" style={{ width: labelTrackW(r) }}>
                    <span className="pg-plabel">{r.job_number ? <><b>{r.job_number}</b> · </> : null}{r.name}{noteOf(r)}</span>
                  </div>
                </div>}
              </div>
              {open && ls.map((l) => {
                const label = l.role === UNSPEC ? 'Any role' : l.role;
                const fmt = (v: number) => String(Math.round(v * 100) / 100);
                return (
                  <div className="pg-row pg-subrow" key={'l' + l.key} style={{ width: rowW }}>
                    <div className="pg-side pg-subside" title={`${label}${l.task ? ` · ${l.task}` : ''} — up to ${fmt(l.peak)} FTE${l.short > 0.005 ? ` · up to ${fmt(l.short)} with nobody assigned` : ''}`}>
                      {l.role === UNSPEC ? <span className="muted">Any role</span> : l.role}{l.task ? <span className="muted"> · {l.task}</span> : null} — <b>{fmt(l.peak)}</b> FTE
                      {l.short > 0.005 && <span className="pg-unfilled"> · <b>{fmt(l.short)}</b> unfilled</span>}
                    </div>
                    {l.segs.map((b, k) => {
                      const unfilled = Math.round((b.fte - b.assigned) * 100) / 100;
                      const none = b.assigned <= 0.005;
                      return (
                        <div key={k} className={`pg-bar pg-subbar${none ? ' pg-openbar' : unfilled > 0.005 ? ' pg-partbar' : ''}`}
                          style={{ left: SIDE + xT(b.start), width: Math.max(4, xT(addDays(b.end, 1)) - xT(b.start)), ...(none ? {} : { backgroundColor: r.color }) }}
                          title={`${label}${l.task ? ` · ${l.task}` : ''} · ${fmt(b.fte)} FTE needed, ${fmt(b.assigned)} assigned${unfilled > 0.005 ? `, ${fmt(unfilled)} unfilled` : ''}\n${fmtFull(b.start)} → ${fmtFull(b.end)}`}>
                          <span className="pg-bar-label">{fmt(b.fte)} FTE{unfilled > 0.005 ? (none ? ' unfilled' : ` · ${fmt(unfilled)} unfilled`) : ''}</span>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </Fragment>
          );
        })}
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
  onDataChanged?: () => void; // allocations were changed from here (role clean-up) — let the app reload
  flash: (m: string, err?: boolean) => void;
}

// Program-wide resourcing overview: monthly FTE demand (required roles) and supply (committed people)
// across every active project, on a shared month axis.
export function ProgramOverview({ engineers, projects, roles, canSeeRates = false, onUpdateProject, onOpenDemand, onDataChanged, flash }: Props) {
  const [reqs, setReqs] = useState<Requirement[]>([]);
  const [allocs, setAllocs] = useState<Allocation[]>([]);
  const [roleLines, setRoleLines] = useState<RoleLine[]>([]); // planned roles from the allocation grid
  const [managers, setManagers] = useState<Manager[]>([]);
  const [editProject, setEditProject] = useState<Project | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [showUnlisted, setShowUnlisted] = useState(false); // expand the "not in the role list" demand rows
  // resource groups (Engineering / Project) whose role rows are folded away, leaving just the group total
  const [foldedGroups, setFoldedGroups] = useState<Set<string>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem('ofi_po_groups') || '[]') as string[]); } catch { return new Set(); }
  });
  const toggleGroup = (g: string) => setFoldedGroups((s) => {
    const nx = new Set(s); nx.has(g) ? nx.delete(g) : nx.add(g);
    try { localStorage.setItem('ofi_po_groups', JSON.stringify([...nx])); } catch { /* ignore */ }
    return nx;
  });
  const [fixOpen, setFixOpen] = useState(false);            // the role clean-up tool

  // one shared horizontal scrollbar drives all three panels (they have no horizontal scrollbar of their own)
  const ganttRef = useRef<HTMLDivElement>(null);
  const demandRef = useRef<HTMLDivElement>(null);
  const committedRef = useRef<HTMLDivElement>(null);
  const hbarRef = useRef<HTMLDivElement>(null);
  const setScrollLeft = (sl: number) => { for (const r of [ganttRef, demandRef, committedRef, hbarRef]) if (r.current) r.current.scrollLeft = sl; };
  const onHbarScroll = () => { const sl = hbarRef.current?.scrollLeft ?? 0; for (const r of [ganttRef, demandRef, committedRef]) if (r.current) r.current.scrollLeft = sl; };

  // zoom + section collapse + per-project expand state
  // Timescale: by default the months stretch to fill the page; － / ＋ set a fixed width instead (Fit goes back).
  const [manualW, setManualW] = useState<number | null>(null);
  // the left label column (project / role / resource names) can be dragged wider or narrower
  const [SIDE, dragSide, resetSide] = useColWidth('ofi_po_side_w', SIDE_DEFAULT, 140, 640);
  const [sectionsEl, setSectionsEl] = useState<HTMLDivElement | null>(null);
  const [availW, setAvailW] = useState(0);
  useEffect(() => {
    if (!sectionsEl) return;
    const update = () => { if (sectionsEl.clientWidth > 0) setAvailW(sectionsEl.clientWidth); };
    update();
    const ro = new ResizeObserver(update); ro.observe(sectionsEl);
    return () => ro.disconnect();
  }, [sectionsEl]);
  const [sort, setSort] = useState(storedSort); // order of the project rows; remembered between visits
  const [groupBy, setGroupBy] = useState<GroupKey>(storedGroup); // grouping of the project rows; remembered too
  const changeGroup = (g: GroupKey) => { setGroupBy(g); setFoldedProjGroups(new Set()); try { localStorage.setItem(GROUP_STORE, g); } catch { /* ignore */ } };
  const [foldedProjGroups, setFoldedProjGroups] = useState<Set<string>>(new Set());
  const toggleProjGroup = (k: string) => setFoldedProjGroups((s) => { const nx = new Set(s); nx.has(k) ? nx.delete(k) : nx.add(k); return nx; });
  const changeSort = (next: { key: SortKey; desc: boolean }) => {
    setSort(next);
    try { localStorage.setItem(SORT_STORE, JSON.stringify(next)); } catch { /* ignore */ }
  };
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [showProjects, setShowProjects] = useState(true);
  const [showDemand, setShowDemand] = useState(true);
  const [showSupply, setShowSupply] = useState(true);
  const toggleProject = (id: number) => setExpanded((s) => { const nx = new Set(s); nx.has(id) ? nx.delete(id) : nx.add(id); return nx; });

  useEffect(() => {
    Promise.all([api.requirements(), api.allocations(WIDE_FROM, WIDE_TO), api.roleLines()])
      .then(([r, a, l]) => { setReqs(r); setAllocs(a); setRoleLines(l); })
      .catch((e) => flash((e as Error).message, true))
      .finally(() => setLoaded(true));
    api.managers().then(setManagers).catch(() => {});
  }, [flash, reloadTick]);
  useDataChanged(() => setReloadTick((t) => t + 1)); // something was restored from the recycle bin

  // keep the open modal's values fresh if the project list refreshes after a save
  useEffect(() => {
    setEditProject((cur) => (cur ? projects.find((p) => p.id === cur.id) ?? cur : cur));
  }, [projects]);

  const activeProjIds = useMemo(() => new Set(projects.filter((p) => !p.archived).map((p) => p.id)), [projects]);
  const engById = useMemo(() => new Map(engineers.map((e) => [e.id, e])), [engineers]);

  const model = useMemo(() => {
    const R = reqs.filter((r) => activeProjIds.has(r.project_id) && r.start_date && r.end_date);
    const A = allocs.filter((a) => activeProjIds.has(a.project_id) && a.start_date && a.end_date);
    // open (unfilled) role lines from the allocation grid: hours a project needs that nobody is assigned to yet
    const L = roleLines
      .filter((l) => l.engineer_id == null && activeProjIds.has(l.project_id))
      .map((l) => ({ ...l, wks: Object.entries(l.weeks).filter(([, pct]) => pct > 0) }))
      .filter((l) => l.wks.length);
    const dates: string[] = [];
    for (const r of R) { dates.push(r.start_date, r.end_date); }
    for (const a of A) { dates.push(a.start_date!, a.end_date!); }
    for (const l of L) for (const [wk] of l.wks) dates.push(wk, addDays(wk, 4));
    if (!activeProjIds.size) return null;
    dates.sort();
    // Forward-looking, like the Resource Timeline: everything starts at the current week (or the 1st of this
    // month, when the week began in the previous one). Earlier work is neither drawn nor counted.
    const today = todayISO();
    const monthStart = `${today.slice(0, 7)}-01`;
    const weekStart = startOfWeek(today);
    const axisFrom = weekStart > monthStart ? weekStart : monthStart;
    // the axis runs to the last dated work — or six months out when nothing is current or upcoming
    const lastDate = dates.length ? dates[dates.length - 1] : '';
    const axisTo = lastDate >= axisFrom ? lastDate : addDays(axisFrom, 182);
    const span = { from: axisFrom, to: axisTo };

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
    for (const l of L) for (const [wk] of l.wks) grow(l.project_id, wk, addDays(wk, 4));
    // future prospects count toward demand and committed FTE at their confidence
    const weightOf = projectWeights(projects);
    // One row for every project that isn't archived. A project with nothing current or upcoming gets a row with
    // no bar ("idle"), so it can't quietly go unplanned — archive it when it is finished and it drops off.
    const projectRows = projects.filter((p) => activeProjIds.has(p.id)).map((p) => {
      const s = pspan.get(p.id);
      const idle = !s || s.to < axisFrom;
      return {
        id: p.id, job_number: p.job_number, name: p.name, color: p.color || '#4e79a7',
        from: idle ? '' : s!.from, to: idle ? '' : s!.to, idle, lastEnd: idle && s ? s.to : null,
        conf: isProspect(p.category) ? Math.round(projectWeight(p) * 100) : null,
      };
    });

    // requirements grouped per project (its own demand), for the expandable Gantt rows
    const reqsByProject = new Map<number, Requirement[]>();
    for (const r of R) { if (r.end_date < axisFrom) continue; let arr = reqsByProject.get(r.project_id); if (!arr) { arr = []; reqsByProject.set(r.project_id, arr); } arr.push(r); }
    for (const arr of reqsByProject.values()) arr.sort((a, b) => (a.role || '').localeCompare(b.role || '') || (a.start_date < b.start_date ? -1 : 1));

    const months = monthBuckets(axisFrom, axisTo);
    const idx = new Map(months.map((m, i) => [m.key, i]));
    const n = months.length;
    const blank = () => new Array(n).fill(0);

    // demand: role → per-month summed FTE (×working days), later divided by month workdays. Filled in below from
    // each project's plan: the larger of its requirements and what its allocation grid holds, role by role.
    const demand = new Map<string, number[]>();
    const roleOrder = new Map(roles.map((r, i) => [r.name, i]));
    // supply: engineer → per-month summed committed FTE (×working days)
    const supply = new Map<number, number[]>();
    for (const a of A) {
      let row = supply.get(a.engineer_id); if (!row) { row = blank(); supply.set(a.engineer_id, row); }
      for (const d of eachDay(a.start_date! < axisFrom ? axisFrom : a.start_date!, a.end_date!)) {
        if (isWeekend(d)) continue;
        const i = idx.get(d.slice(0, 7)); if (i === undefined) continue;
        row[i] += (a.percent / 100) * weightOf(a.project_id);
      }
    }
    // Per project, combine its requirements with what its allocation grid holds (see lib/plan):
    //   unfilled — by role: open role lines, plus requirements that nobody on the grid covers yet (the grid's
    //              "from demand" unassigned rows)
    //   need     — the project's whole demand, used to rank projects by the resources they require
    const workdays = eachDay(axisFrom, axisTo).filter((d) => !isWeekend(d));
    const dayMonth = workdays.map((d) => idx.get(d.slice(0, 7)));
    const byProject = <T extends { project_id: number }>(items: T[]) => {
      const m = new Map<number, T[]>();
      for (const it of items) { let arr = m.get(it.project_id); if (!arr) { arr = []; m.set(it.project_id, arr); } arr.push(it); }
      return m;
    };
    const Rby = byProject(R), Aby = byProject(A), Lby = byProject(L);
    const unfilled = new Map<string, number[]>();
    const projNeed = new Map<number, number[]>();
    const linesByProject = new Map<number, DemandLine[]>(); // each project's demand, line by line (role + task)
    for (const pid of pspan.keys()) {
      const projLines = buildProjectLines(workdays, Rby.get(pid) ?? [], Aby.get(pid) ?? [], Lby.get(pid) ?? []);
      const plans = rollupByRole(workdays.length, projLines); // per role = its lines added together
      const w = weightOf(pid);
      const need = blank();
      for (const [role, plan] of plans) {
        let row = unfilled.get(role);
        let drow = demand.get(role);
        for (let k = 0; k < workdays.length; k++) {
          const i = dayMonth[k]; if (i === undefined) continue;
          need[i] += plan.demand[k] * w;
          if (plan.demand[k] > 0.0001) { if (!drow) { drow = blank(); demand.set(role, drow); } drow[i] += plan.demand[k] * w; }
          if (plan.unfilled[k] > 0.0001) { if (!row) { row = blank(); unfilled.set(role, row); } row[i] += plan.unfilled[k] * w; }
        }
      }
      projNeed.set(pid, need);
      const dl: DemandLine[] = [];
      for (const l of projLines.values()) {
        const segs = runsWithTotal(workdays, l.demand, l.alloc).map((s) => ({ start: s.start, end: s.end, fte: s.fte, assigned: Math.min(s.fte, s.total) }));
        if (!segs.length) continue;
        dl.push({ key: l.key, role: l.role, task: l.task, segs, peak: Math.max(...segs.map((s) => s.fte)), short: Math.max(...segs.map((s) => s.fte - s.assigned)) });
      }
      if (dl.length) linesByProject.set(pid, dl.sort((a, b) => ((roleOrder.get(a.role) ?? 1e5) - (roleOrder.get(b.role) ?? 1e5)) || a.role.localeCompare(b.role) || a.task.localeCompare(b.task)));
    }
    // divide every cell by its month's working-day count → average FTE for the month
    const avg = (row: number[]) => row.map((v, i) => (months[i].workdays ? v / months[i].workdays : 0));
    const ganttRows: GanttRow[] = projectRows.map((r) => {
      const need = avg(projNeed.get(r.id) ?? blank());
      return { ...r, peak: Math.max(0, ...need), total: need.reduce((sum, v) => sum + v, 0) };
    });
    const allDemand = [...demand.entries()].map(([role, row]) => ({ key: role, label: role === UNSPEC ? '(no role)' : role, cells: avg(row) }));
    const shownDemand = allDemand
      .filter((r) => r.cells.some((v) => v >= 0.05)) // too small to show in any month → no row
      .sort((a, b) => {
        const ra = a.key === UNSPEC ? 1e6 : (roleOrder.get(a.key) ?? 1e5);
        const rb = b.key === UNSPEC ? 1e6 : (roleOrder.get(b.key) ?? 1e5);
        return ra - rb || a.label.localeCompare(b.label);
      });
    // roles from the managed list, and — kept apart and flagged — names in use that aren't in it (to be fixed)
    const demandRows = shownDemand.filter((r) => roleOrder.has(r.key));
    const unlistedRows = shownDemand.filter((r) => !roleOrder.has(r.key));
    const unlistedTotal = months.map((_, i) => unlistedRows.reduce((sum, r) => sum + r.cells[i], 0));
    const supplyRows = [...supply.entries()]
      .map(([id, row]) => ({ id, label: engById.get(id)?.name || '—', active: engById.get(id)?.active !== 0, cells: avg(row) }))
      .filter((r) => r.cells.some((v) => v > 0.005))
      .sort((a, b) => a.label.localeCompare(b.label));

    const unfilledRows = [...unfilled.entries()]
      .map(([role, row]) => ({ key: role, label: role, cells: avg(row) }))
      .filter((r) => r.cells.some((v) => v >= 0.05)) // too small to show in any month → no row
      .sort((a, b) => ((roleOrder.get(a.key) ?? 1e5) - (roleOrder.get(b.key) ?? 1e5)) || a.label.localeCompare(b.label));

    const totalDemand = months.map((_, i) => allDemand.reduce((s, r) => s + r.cells[i], 0));
    const totalSupply = months.map((_, i) => supplyRows.reduce((s, r) => s + r.cells[i], 0));
    const totalUnfilled = months.map((_, i) => unfilledRows.reduce((s, r) => s + r.cells[i], 0));
    const totalNeeded = months.map((_, i) => totalSupply[i] + totalUnfilled[i]); // people assigned + roles still to fill
    const maxDemandCell = Math.max(1, ...demandRows.flatMap((r) => r.cells));
    const idleCount = ganttRows.filter((r) => r.idle).length;

    return { idleCount, months, demandRows, unlistedRows, unlistedTotal, supplyRows, unfilledRows, totalDemand, totalSupply, totalUnfilled, totalNeeded, maxDemandCell, span, projectRows: ganttRows, linesByProject };
  }, [reqs, allocs, roleLines, activeProjIds, engById, roles, projects]);

  // the project rows in the chosen order (ties fall back to start date, then job number)
  const sortedRows = useMemo(() => {
    if (!model) return [];
    const byStart = (a: GanttRow, b: GanttRow) => (a.from < b.from ? -1 : a.from > b.from ? 1 : (a.job_number || '~').localeCompare(b.job_number || '~'));
    const cmp: Record<SortKey, (a: GanttRow, b: GanttRow) => number> = {
      start: () => 0,
      number: (a, b) => (a.job_number || '').localeCompare(b.job_number || '', undefined, { numeric: true, sensitivity: 'base' }),
      name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }),
      end: (a, b) => (a.to < b.to ? -1 : a.to > b.to ? 1 : 0),
      resources: (a, b) => (a.peak - b.peak) || (a.total - b.total),
    };
    const dir = sort.desc ? -1 : 1;
    // by number: projects with no real job number yet (blank, or a placeholder like XXXX) stay at the bottom either way
    const unnumbered = (r: GanttRow) => !/\d/.test(r.job_number || '');
    const byDate = sort.key === 'start' || sort.key === 'end';
    // idle projects have no dates: by date they sit below the dated ones (latest finished first)
    const idleCmp = (a: GanttRow, b: GanttRow) => (a.idle !== b.idle ? (a.idle ? 1 : -1)
      : a.idle && byDate ? ((b.lastEnd || '').localeCompare(a.lastEnd || '') || a.name.localeCompare(b.name)) : 0);
    return [...model.projectRows].sort((a, b) => (byDate ? idleCmp(a, b) : 0) || (sort.key === 'number' && unnumbered(a) !== unnumbered(b) ? (unnumbered(a) ? 1 : -1) : 0) || (dir * cmp[sort.key](a, b)) || (sort.key === 'start' ? dir : 1) * byStart(a, b));
  }, [model, sort]);

  // the same rows under group headings, when "Group by" is on (groups A→Z, the unassigned ones last)
  const projectGroups = useMemo<GanttGroup[] | null>(() => {
    if (groupBy === 'none') return null;
    const byId = new Map(projects.map((p) => [p.id, p]));
    const mgr = new Map(managers.map((m) => [m.id, m.name]));
    const valueOf = (r: GanttRow) => {
      const p = byId.get(r.id);
      if (!p) return '';
      if (groupBy === 'manager') return ((p.manager_id != null ? mgr.get(p.manager_id) : '') || p.pm || '').trim(); // the linked login, else the PM typed on the project
      if (groupBy === 'client') return (p.site || '').trim();
      return (p.category || '').trim();
    };
    const m = new Map<string, GanttGroup>();
    for (const r of sortedRows) {
      const v = valueOf(r), k = v.toLowerCase();
      let g = m.get(k); if (!g) m.set(k, (g = { key: k || '(none)', label: v || GROUPS.find((x) => x.key === groupBy)!.none, rows: [] }));
      g.rows.push(r);
    }
    return [...m.entries()].sort((a, b) => (a[0] === '' ? 1 : b[0] === '' ? -1 : a[0].localeCompare(b[0], undefined, { numeric: true }))).map(([, g]) => g);
  }, [groupBy, sortedRows, projects, managers]);

  if (!loaded) return <div className="muted" style={{ padding: 24 }}>Loading pipeline overview…</div>;
  if (!model) return <div className="muted" style={{ padding: 24 }}>No projects yet (or all of them are archived).</div>;

  const { idleCount, months, demandRows, unlistedRows, unlistedTotal, supplyRows, unfilledRows, totalDemand, totalSupply, totalUnfilled, totalNeeded, maxDemandCell, span, projectRows, linesByProject } = model;
  const rowTotal = (cells: number[]) => cells.reduce((s, v) => s + v, 0);
  // Demand by resource group: every role in the managed list is an Engineering or a Project resource (set in
  // Manage → Roles). Both groups always show, so leadership sees each total even when one is empty.
  const groupOfRole = new Map(roles.map((r) => [r.name, roleGroupOf(r)]));
  const groupNames = [...new Set([...ROLE_GROUPS, ...roles.map((r) => roleGroupOf(r))])];
  const demandGroups = groupNames.map((g) => {
    const rows = demandRows.filter((r) => groupOfRole.get(r.key) === g);
    return { name: g, rows, total: months.map((_, i) => rows.reduce((sum, r) => sum + r.cells[i], 0)) };
  });

  const demandBg = (v: number) => (v < 0.05 ? undefined : `rgba(31,99,167,${Math.min(0.82, 0.12 + (v / maxDemandCell) * 0.7)})`);
  const demandFg = (v: number) => (v / maxDemandCell > 0.55 ? '#fff' : '#17324a');
  const supplyBg = (v: number) => {
    if (v < 0.05) return undefined;
    if (v > 1.05) return `rgba(200,50,50,${Math.min(0.85, 0.3 + (v - 1) * 0.45)})`; // over-allocated
    return `rgba(89,161,79,${Math.min(0.7, 0.12 + v * 0.55)})`;
  };
  const supplyFg = (v: number) => (v > 1.05 ? '#fff' : '#1f3d1a');
  const unfilledBg = (v: number) => (v < 0.05 ? undefined : `rgba(232,152,23,${Math.min(0.8, 0.18 + v * 0.3)})`);

  // fit: share the page width between the months (less the label + Σ columns and a scrollbar's width);
  // a long pipeline stops shrinking at MIN_MONTH_W and scrolls instead
  const fitW = availW ? Math.min(MAX_MONTH_W, Math.max(MIN_MONTH_W, Math.floor((availW - SIDE - SUM_W - 20) / months.length))) : MONTH_W;
  const monthW = manualW ?? fitW;
  const tableW = SIDE + months.length * monthW + SUM_W;
  const monthIndex = new Map(months.map((m, i) => [m.key, i]));
  const goToday = () => {
    const t = todayISO(); const key = t.slice(0, 7);
    const i = monthIndex.has(key) ? monthIndex.get(key)! : (key < months[0].key ? 0 : months.length - 1);
    const [yy, mm] = key.split('-').map(Number);
    const frac = monthIndex.has(key) ? (Number(t.slice(8, 10)) - 1) / new Date(Date.UTC(yy, mm, 0)).getUTCDate() : 0;
    setScrollLeft(Math.max(0, (i + frac) * monthW - monthW));
  };
  const zoomIn = () => setManualW(Math.min(MAX_MONTH_W, monthW + 14));
  const zoomOut = () => setManualW(Math.max(MIN_MONTH_W, monthW - 14));
  return (
    <div className="po-page" style={{ ['--po-side' as string]: `${SIDE}px` } as React.CSSProperties}>
      <div className="po-head">
        <h2>Pipeline Overview</h2>
        <span className="muted">Current and upcoming work · {fmtFull(span.from)} → {fmtFull(span.to)} · {projectRows.length} project{projectRows.length === 1 ? '' : 's'}{idleCount ? <> · <b className="po-idlecount" title="Projects that aren't archived but have no requirements, allocations or planned roles from this week on">{idleCount} with nothing planned</b></> : null} · monthly FTE, weekends excluded</span>
        <span className="po-ctrls">
          <label className="po-sort" title="Order of the project rows">
            <span>Sort by</span>
            <select value={sort.key} onChange={(e) => { const o = SORTS.find((x) => x.key === e.target.value)!; changeSort({ key: o.key, desc: o.desc }); }}>
              {SORTS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
            </select>
            <button className="btn" onClick={() => changeSort({ key: sort.key, desc: !sort.desc })}
              title={sort.desc ? 'Descending — click for ascending' : 'Ascending — click for descending'}
              aria-label={sort.desc ? 'Sorted descending' : 'Sorted ascending'}>{sort.desc ? '↓' : '↑'}</button>
          </label>
          <label className="po-sort" title="Group the project rows under headings">
            <span>Group by</span>
            <select value={groupBy} onChange={(e) => changeGroup(e.target.value as GroupKey)}>
              {GROUPS.map((g) => <option key={g.key} value={g.key}>{g.label}</option>)}
            </select>
          </label>
          <span className="btn-group" title="Timescale">
            <button className={manualW == null ? 'active' : ''} onClick={() => setManualW(null)} title="Fit the whole pipeline to the page width">Fit</button>
            <button onClick={zoomOut} title="Zoom out — compress the timescale" aria-label="Zoom out">－</button>
            <button onClick={zoomIn} title="Zoom in — expand the timescale" aria-label="Zoom in">＋</button>
          </span>
          <button className="btn" onClick={goToday} title="Scroll to today">Today</button>
        </span>
      </div>

      <div className="po-sections" ref={setSectionsEl}>
        <ProjectsGantt side={SIDE} onResizeSide={dragSide} onResetSide={resetSide} rows={sortedRows} groups={projectGroups} foldedGroups={foldedProjGroups} onToggleGroup={toggleProjGroup} months={months} monthW={monthW} linesByProject={linesByProject}
          noteOf={(r) => confNote(r) + (sort.key === 'resources' ? ` · peak ${r.peak.toFixed(1)} FTE` : '')}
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
              <th className="po-corner"><button className="po-collapse" onClick={() => setShowDemand((v) => !v)} title={showDemand ? 'Collapse section' : 'Expand section'}>{showDemand ? '▾' : '▸'} Required roles (demand)</button><span className="col-resize" onPointerDown={dragSide} onDoubleClick={resetSide} title="Drag to resize this column · double-click to reset" /></th>
              {months.map((m) => <th key={m.key} className={`po-mcol ${m.firstOfYear ? 'yr' : ''}`}>{m.label}<span className="po-yr">{m.firstOfYear ? m.year : ''}</span></th>)}
              <th className="po-total-col">Σ FTE-mo</th>
            </tr>
          </thead>
          <tbody>
            {showDemand && demandRows.length === 0 && unlistedRows.length === 0 && <tr><td className="po-rowlabel">—</td><td colSpan={months.length + 1} className="muted" style={{ padding: 10 }}>No demand from here on.</td></tr>}
            {showDemand && demandGroups.map((g) => {
              const folded = foldedGroups.has(g.name);
              return (
                <Fragment key={'g' + g.name}>
                  <tr className="po-grouprow">
                    <td className="po-rowlabel" title={`${g.name} resources required each month — the total of the ${g.rows.length} ${g.name.toLowerCase()} role${g.rows.length === 1 ? '' : 's'} with demand. Which roles belong to it is set in Manage → Roles.`}>
                      <button className="po-collapse" onClick={() => toggleGroup(g.name)} disabled={!g.rows.length}>{g.rows.length ? (folded ? '▸' : '▾') : '·'} {g.name} resources</button>
                    </td>
                    {g.total.map((v, i) => <td key={i} className={`po-cell${months[i].firstOfYear ? ' yr' : ''}`}>{v >= 0.05 ? money0(v) : ''}</td>)}
                    <td className="po-total">{rowTotal(g.total).toFixed(1)}</td>
                  </tr>
                  {!folded && g.rows.map((r) => (
                    <tr key={r.key} className="po-grouprole">
                      <td className="po-rowlabel">{r.label}</td>
                      {r.cells.map((v, i) => <td key={i} className={`po-cell${months[i].firstOfYear ? ' yr' : ''}`} style={{ background: demandBg(v), color: demandFg(v) }}>{v >= 0.05 ? money0(v) : ''}</td>)}
                      <td className="po-total">{rowTotal(r.cells).toFixed(1)}</td>
                    </tr>
                  ))}
                </Fragment>
              );
            })}
            {showDemand && unlistedRows.length > 0 && (
              <tr className="po-unlisted-head">
                <td className="po-rowlabel" title="Work tagged with a role name that isn't in the role list (or with no role). It still counts toward the total, but can't be matched to requirements or totalled by role until it is fixed.">
                  <button className="po-collapse" onClick={() => setShowUnlisted((v) => !v)}>{showUnlisted ? '▾' : '▸'} Unlisted roles ({unlistedRows.length})</button>
                  <button className="po-fix" onClick={() => setFixOpen(true)} title="Re-tag these to roles from the list">Fix…</button>
                </td>
                {unlistedTotal.map((v, i) => <td key={i} className={`po-cell${months[i].firstOfYear ? ' yr' : ''}`}>{v >= 0.05 ? money0(v) : ''}</td>)}
                <td className="po-total">{rowTotal(unlistedTotal).toFixed(1)}</td>
              </tr>
            )}
            {showDemand && showUnlisted && unlistedRows.map((r) => (
              <tr key={'x' + r.key} className="po-unlisted">
                <td className="po-rowlabel" title={`"${r.label}" is not in the role list`}>{r.label}</td>
                {r.cells.map((v, i) => <td key={i} className={`po-cell${months[i].firstOfYear ? ' yr' : ''}`}>{v >= 0.05 ? money0(v) : ''}</td>)}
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
                <th className="po-corner"><button className="po-collapse" onClick={() => setShowSupply((v) => !v)} title={showSupply ? 'Collapse section' : 'Expand section'}>{showSupply ? '▾' : '▸'} {unfilledRows.length ? 'Resources + unfilled roles' : 'Resources (committed)'}</button><span className="col-resize" onPointerDown={dragSide} onDoubleClick={resetSide} title="Drag to resize this column · double-click to reset" /></th>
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
            {showSupply && unfilledRows.map((r) => (
              <tr key={'u' + r.key} className="po-unfilled">
                <td className="po-rowlabel" title={`"${r.label}" work with nobody assigned yet: open role lines on the allocation grid, and requirements in Project demand that nobody covers`}>{r.label} <span className="po-untag">unfilled</span></td>
                {r.cells.map((v, i) => <td key={i} className={`po-cell${months[i].firstOfYear ? ' yr' : ''}`} style={{ background: unfilledBg(v), color: '#5a3a00' }} title={v >= 0.05 ? `${money0(v)} FTE of ${r.label} still to fill` : undefined}>{v >= 0.05 ? money0(v) : ''}</td>)}
                <td className="po-total">{rowTotal(r.cells).toFixed(1)}</td>
              </tr>
            ))}
            <tr className="po-totrow">
              <td className="po-rowlabel">Total committed</td>
              {totalSupply.map((v, i) => <td key={i} className={`po-cell${months[i].firstOfYear ? ' yr' : ''}`}>{v >= 0.05 ? money0(v) : ''}</td>)}
              <td className="po-total">{totalSupply.reduce((s, v) => s + v, 0).toFixed(1)}</td>
            </tr>
            {unfilledRows.length > 0 && (
              <tr className="po-totrow po-totrow-unfilled">
                <td className="po-rowlabel" title="Work with nobody assigned yet: open role lines on the allocation grid, and requirements in Project demand that nobody covers">Total unfilled roles</td>
                {totalUnfilled.map((v, i) => <td key={i} className={`po-cell${months[i].firstOfYear ? ' yr' : ''}`}>{v >= 0.05 ? money0(v) : ''}</td>)}
                <td className="po-total">{totalUnfilled.reduce((s, v) => s + v, 0).toFixed(1)}</td>
              </tr>
            )}
            {unfilledRows.length > 0 && (
              <tr className="po-totrow po-totrow-needed">
                <td className="po-rowlabel" title="People already assigned plus roles still to fill — how many engineers the pipeline needs in each month">Total engineers needed</td>
                {totalNeeded.map((v, i) => <td key={i} className={`po-cell${months[i].firstOfYear ? ' yr' : ''}`}>{v >= 0.05 ? money0(v) : ''}</td>)}
                <td className="po-total">{totalNeeded.reduce((s, v) => s + v, 0).toFixed(1)}</td>
              </tr>
            )}
          </tbody>
        </table>
        </div>

        <div className="po-hbar" ref={hbarRef} onScroll={onHbarScroll}><div className="po-hbar-inner" style={{ width: tableW }} /></div>
      </div>
      <div className="po-legend">
        <span className="po-leg"><i className="sw" style={{ background: 'rgba(31,99,167,0.6)' }} /> required FTE (deeper = more)</span>
        <span className="po-leg"><i className="sw" style={{ background: 'rgba(89,161,79,0.5)' }} /> committed ≤ 1 FTE</span>
        <span className="po-leg"><i className="sw" style={{ background: 'rgba(200,50,50,0.7)' }} /> over-allocated (&gt; 1 FTE)</span>
        <span className="po-leg"><i className="sw" style={{ background: 'rgba(232,152,23,0.6)' }} /> unfilled role (open role or requirement with nobody assigned)</span>
        <span className="muted">Demand counts each project's requirements and everything on its allocation grid, whichever is larger, and is totalled by resource group (Engineering / Project — set per role in Manage → Roles). Each cell is the average FTE for that month (a half-month requirement shows ~half its FTE). Σ = FTE-months over the span. The first month counts from the current week on; earlier work is left out. Future prospects are counted at their confidence %.</span>
      </div>

      {fixOpen && (
        <div className="modal-bg" onMouseDown={() => setFixOpen(false)}>
          <div className="modal" style={{ width: 820 }} onMouseDown={(e) => e.stopPropagation()}>
            <h2>Roles not in the list</h2>
            <div className="body">
              <UnlistedRoles roles={roles} flash={flash} onChanged={() => { setReloadTick((t) => t + 1); onDataChanged?.(); }} />
            </div>
            <div className="foot"><button className="btn" onClick={() => setFixOpen(false)}>Close</button></div>
          </div>
        </div>
      )}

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
