import { useEffect, useMemo, useRef, useState } from 'react';
import { Allocation, api, compareProjects, Engineer, Project, Requirement, Role, RoleLine } from '../lib/api';
import { NO_ROLE } from '../lib/resource';
import { addDays, parseISO, startOfWeek, todayISO } from '../lib/dates';
import { GridPasteCell, GridPasteModal } from './GridPasteModal';

const WIDE_FROM = '2025-01-01';
const WIDE_TO = '2040-12-31';
const PAD_AFTER = 12;   // empty weeks always offered after the last entry, so there is room to add time
const MIN_COLS = 26;    // never show fewer week columns than this
const STEP_AFTER = 12;  // weeks added each time the grid is extended to the right
const STEP_BEFORE = 4;  // weeks added each time it is extended to the left
const MAX_AFTER = 520, MAX_BEFORE = 156;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtWk = (iso: string) => { const d = parseISO(iso); return `${String(d.getUTCDate()).padStart(2, '0')}-${MON[d.getUTCMonth()]}-${String(d.getUTCFullYear()).slice(2)}`; };
const parsePct = (raw: string) => { const s = String(raw).replace('%', '').trim(); if (!s) return 0; const n = Number(s); return Number.isFinite(n) ? Math.max(0, Math.min(500, Math.round(n))) : 0; };
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

interface Props {
  projects: Project[]; engineers: Engineer[]; roles: Role[]; canEdit: boolean;
  initialProjectId?: number | null; flash: (m: string, err?: boolean) => void; onChanged?: () => void;
  onSelectProject?: (id: number) => void; // the user picked a project here — keep Project demand on the same one
}

// A grid row is either a resource (hours saved as their allocations) or an OPEN role line — a planned role
// nobody fills yet, whose hours are saved on the line itself and count as unfilled resource need.
// A third kind, 'need', is not saved anywhere: it is worked out from Project demand — a requirement that
// neither a person nor an open role line on the grid accounts for yet — and shown as an unassigned role.
type NeedRow = { kind: 'need'; id: string; role: string; vals: Record<string, number> };
type Row = { kind: 'eng'; id: string; e: Engineer } | { kind: 'line'; id: string; line: RoleLine } | NeedRow;
const NEED_HINT = 'Rows marked "from demand" come from Project demand. Assign a resource to the row, or change the requirement in Project demand.';

// Spreadsheet-style allocation grid with range selection, fill, copy/paste and delete.
export function GridView({ projects, engineers, roles, canEdit, initialProjectId, flash, onChanged, onSelectProject }: Props) {
  const [projectId, setProjectId] = useState<number | null>(initialProjectId ?? projects[0]?.id ?? null);
  const [allocs, setAllocs] = useState<Allocation[]>([]);
  const [requirements, setRequirements] = useState<Requirement[]>([]); // the project's demand, from Project demand
  const [extraRows, setExtraRows] = useState<number[]>([]);
  const [addPick, setAddPick] = useState<number | ''>('');
  // "role lines" a PM adds to plan a discipline (saved on the server); engineer_id null = still open — the
  // line then carries its own weekly hours — else the resource filling it
  const [roleLines, setRoleLines] = useState<RoleLine[]>([]);
  const [rolePick, setRolePick] = useState<string>('');
  const [weeksBefore, setWeeksBefore] = useState(0); // extra week columns the user asked for, each side
  const [weeksAfter, setWeeksAfter] = useState(0);
  const scrollTo = useRef<'start' | 'end' | null>(null);
  // every save and reload goes through one queue, so e.g. hours typed on a role are stored before it is assigned
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const enqueue = <T,>(fn: () => Promise<T>): Promise<T> => { const p = queue.current.then(fn, fn); queue.current = p.catch(() => {}); return p; };
  const loadSeq = useRef(0);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [edits, setEdits] = useState<Record<string, number>>({});
  const [anchor, setAnchor] = useState({ r: 0, c: 0 });
  const [active, setActive] = useState({ r: 0, c: 0 });
  const [editing, setEditing] = useState<string | null>(null); // seed value when a cell is in edit mode
  const gridRef = useRef<HTMLDivElement>(null);
  const editRef = useRef<HTMLInputElement>(null);
  const editCell = useRef({ r: 0, c: 0 });
  const committed = useRef(false);
  const dragging = useRef(false);
  const project = projects.find((p) => p.id === projectId) || null;

  const load = () => {
    if (!projectId) { setAllocs([]); setRoleLines([]); setRequirements([]); return; }
    const pid = projectId, seq = ++loadSeq.current;
    enqueue(() => Promise.all([api.allocations(WIDE_FROM, WIDE_TO), api.roleLines(pid), api.requirements(pid)]))
      .then(([a, l, rq]) => {
        if (seq !== loadSeq.current) return; // a newer load (or another project) superseded this one
        setAllocs(a.filter((x) => x.project_id === pid && x.start_date && x.end_date)); setRoleLines(l); setRequirements(rq); setEdits({});
      })
      .catch((err) => flash((err as Error).message, true));
  };
  useEffect(load, [projectId]);
  useEffect(() => { setExtraRows([]); setAddPick(''); setRoleLines([]); setRequirements([]); setRolePick(''); setWeeksBefore(0); setWeeksAfter(0); setEdits({}); }, [projectId]);

  const thisWeek = startOfWeek(todayISO());
  // Week columns: from the first entry on the project (or this week) to PAD_AFTER weeks past the later of the
  // last entry and today, plus whatever the user has extended by on either side.
  const weeks = useMemo(() => {
    const dates = allocs.flatMap((a) => [a.start_date!, a.end_date!]);
    for (const l of roleLines) if (l.engineer_id == null) for (const wk of Object.keys(l.weeks)) dates.push(wk);
    for (const r of requirements) dates.push(r.start_date, r.end_date);
    let start = thisWeek, end = thisWeek;
    if (dates.length) {
      start = startOfWeek(dates.reduce((a, b) => (a < b ? a : b)));
      const last = startOfWeek(dates.reduce((a, b) => (a > b ? a : b)));
      end = last > thisWeek ? last : thisWeek;
    }
    start = addDays(start, -7 * weeksBefore);
    const lastCol = addDays(end, 7 * (PAD_AFTER + weeksAfter));
    const out: string[] = [];
    for (let w = start; w <= lastCol || out.length < MIN_COLS; w = addDays(w, 7)) out.push(w);
    return out;
  }, [allocs, roleLines, requirements, weeksBefore, weeksAfter, thisWeek]);

  // engineer → the role line they're filling (so the row shows the planned role and can be re-opened)
  const filledRole = useMemo(() => {
    const m = new Map<number, { lineId: number; role: string }>();
    for (const l of roleLines) if (l.engineer_id != null) m.set(l.engineer_id, { lineId: l.id, role: l.role });
    return m;
  }, [roleLines]);
  const openLines = useMemo(() => {
    const order = new Map(roles.map((r, i) => [r.name, i]));
    return roleLines.filter((l) => l.engineer_id == null).sort((a, b) => ((order.get(a.role) ?? 999) - (order.get(b.role) ?? 999)) || a.id - b.id);
  }, [roleLines, roles]);
  // engineer → the role saved on their allocations for THIS project (survives leaving and returning to the grid)
  const allocRole = useMemo(() => {
    const m = new Map<number, string>();
    for (const a of allocs) if (a.role && !m.has(a.engineer_id)) m.set(a.engineer_id, a.role);
    return m;
  }, [allocs]);
  // the role a row carries on this project: planned line → saved on allocations → the person's own discipline
  const roleOf = (e: Engineer): string | null => filledRole.get(e.id)?.role ?? allocRole.get(e.id) ?? e.role_title ?? null;

  const rowEngineers = useMemo(() => {
    const ids = new Set<number>(allocs.map((a) => a.engineer_id));
    extraRows.forEach((id) => ids.add(id));
    filledRole.forEach((_v, id) => ids.add(id));
    const order = new Map(roles.map((r, i) => [r.name, i]));
    const sortRole = (e: Engineer) => filledRole.get(e.id)?.role ?? allocRole.get(e.id) ?? e.role_title ?? '';
    return [...ids].map((id) => engineers.find((e) => e.id === id)).filter((e): e is Engineer => !!e)
      .sort((a, b) => ((order.get(sortRole(a)) ?? 999) - (order.get(sortRole(b)) ?? 999)) || a.name.localeCompare(b.name));
  }, [allocs, extraRows, filledRole, allocRole, engineers, roles]);

  // resources first, then the open role lines — both have editable week cells
  const baseRows = useMemo<Row[]>(() => [
    ...rowEngineers.map((e): Row => ({ kind: 'eng', id: `E${e.id}`, e })),
    ...openLines.map((line): Row => ({ kind: 'line', id: `L${line.id}`, line })),
  ], [rowEngineers, openLines]);

  const rowValue = (row: Row, wk: string) => {
    if (row.kind === 'need') return row.vals[wk] ?? 0;
    const k = `${row.id}:${wk}`;
    if (k in edits) return edits[k];
    if (row.kind === 'line') return row.line.weeks[wk] ?? 0;
    const wkEnd = addDays(wk, 6);
    let v = 0;
    for (const a of allocs) if (a.engineer_id === row.e.id && a.start_date! <= wkEnd && a.end_date! >= wk) v = Math.max(v, a.percent);
    return v;
  };

  // Unallocated project demand → unassigned role rows. Week by week, a role's requirement (the most asked for
  // on any weekday) less what the grid already holds for that role — people and open role lines — is the
  // shortfall; each 100% of it is one unassigned row. An "any role" requirement is met by whatever the grid
  // holds beyond the role-specific requirements.
  const needRows = useMemo<NeedRow[]>(() => {
    if (!requirements.length) return [];
    // the role a person's hours count toward in a week: the role on their allocation, or the row's role for a fresh edit
    const weekRole = (e: Engineer, wk: string): string => {
      if (!(`E${e.id}:${wk}` in edits)) {
        const wkEnd = addDays(wk, 6);
        let best: Allocation | null = null;
        for (const a of allocs) if (a.engineer_id === e.id && a.start_date! <= wkEnd && a.end_date! >= wk && (!best || a.percent > best.percent)) best = a;
        if (best) return best.role || NO_ROLE;
      }
      return roleOf(e) || NO_ROLE;
    };
    const short = new Map<string, Record<string, number>>(); // role → week → % of a person still needed
    for (const wk of weeks) {
      if (wk < thisWeek) continue; // a shortfall in the past can't be filled any more — only look ahead
      const ask = new Map<string, number>();
      for (let k = 0; k < 5; k++) {
        const d = addDays(wk, k);
        const day = new Map<string, number>();
        for (const r of requirements) if (r.start_date <= d && r.end_date >= d) { const role = r.role || NO_ROLE; day.set(role, (day.get(role) || 0) + r.required_fte * 100); }
        for (const [role, v] of day) if (v > (ask.get(role) || 0)) ask.set(role, v);
      }
      if (!ask.size) continue;
      const have = new Map<string, number>();
      for (const row of baseRows) {
        const v = rowValue(row, wk);
        if (!(v > 0)) continue;
        const role = row.kind === 'line' ? row.line.role : row.kind === 'eng' ? weekRole(row.e, wk) : NO_ROLE;
        have.set(role, (have.get(role) || 0) + v);
      }
      let extra = 0;
      for (const [role, v] of have) if (role !== NO_ROLE) extra += Math.max(0, v - (ask.get(role) || 0));
      for (const [role, a] of ask) {
        const pct = Math.round(role === NO_ROLE ? a - extra - (have.get(NO_ROLE) || 0) : a - (have.get(role) || 0));
        if (pct >= 1) { let m = short.get(role); if (!m) { m = {}; short.set(role, m); } m[wk] = pct; }
      }
    }
    const order = new Map(roles.map((r, i) => [r.name, i]));
    const out: NeedRow[] = [];
    for (const [role, byWeek] of [...short.entries()].sort((a, b) => ((order.get(a[0]) ?? 999) - (order.get(b[0]) ?? 999)) || a[0].localeCompare(b[0]))) {
      const slots = Math.ceil(Math.max(...Object.values(byWeek)) / 100);
      for (let k = 0; k < slots; k++) {
        const vals: Record<string, number> = {};
        for (const [wk, pct] of Object.entries(byWeek)) { const v = Math.min(100, pct - 100 * k); if (v > 0) vals[wk] = v; }
        out.push({ kind: 'need', id: `N${role}#${k}`, role, vals });
      }
    }
    return out;
  }, [requirements, weeks, thisWeek, baseRows, allocs, edits, filledRole, allocRole, roles]);

  const gridRows = useMemo<Row[]>(() => [...baseRows, ...needRows], [baseRows, needRows]);
  const rows = gridRows.length, cols = weeks.length;
  const cellValue = (engId: number, wk: string) => { const row = gridRows.find((x) => x.kind === 'eng' && x.e.id === engId); return row ? rowValue(row, wk) : 0; };
  const val = (r: number, c: number) => rowValue(gridRows[r], weeks[c]);
  const rect = { r1: Math.min(anchor.r, active.r), r2: Math.max(anchor.r, active.r), c1: Math.min(anchor.c, active.c), c2: Math.max(anchor.c, active.c) };

  useEffect(() => { // keep selection in bounds when the grid changes
    // (return the same object when nothing moved, so adding week columns doesn't re-scroll to the active cell)
    const fit = (a: { r: number; c: number }) => { const r = clamp(a.r, 0, Math.max(0, rows - 1)), c = clamp(a.c, 0, Math.max(0, cols - 1)); return r === a.r && c === a.c ? a : { r, c }; };
    setActive(fit);
    setAnchor(fit);
  }, [rows, cols]);
  useEffect(() => { if (editing !== null && editRef.current) { const el = editRef.current; el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, [editing]);
  useEffect(() => { const el = gridRef.current?.querySelector<HTMLElement>(`td[data-r="${active.r}"][data-c="${active.c}"]`); el?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [active]);
  useEffect(() => { const up = () => { dragging.current = false; }; window.addEventListener('mouseup', up); return () => window.removeEventListener('mouseup', up); }, []);

  // ---- extending the date range ----
  const canLater = weeksAfter < MAX_AFTER, canEarlier = weeksBefore < MAX_BEFORE;
  const extendLater = (jump: boolean) => { if (!canLater) return; if (jump) scrollTo.current = 'end'; setWeeksAfter((w) => Math.min(MAX_AFTER, w + STEP_AFTER)); };
  const extendEarlier = () => {
    if (!canEarlier) return;
    const n = Math.min(STEP_BEFORE, MAX_BEFORE - weeksBefore);
    scrollTo.current = 'start';
    setWeeksBefore((w) => w + n);
    setAnchor((a) => ({ ...a, c: a.c + n })); setActive((a) => ({ ...a, c: a.c + n })); // keep the same cells selected
  };
  useEffect(() => { // after an explicit extend, bring the new weeks into view
    const el = gridRef.current, to = scrollTo.current;
    if (!el || !to) return;
    scrollTo.current = null;
    // stop just short of the right-hand edge, so the jump itself doesn't trigger another extension
    el.scrollLeft = to === 'end' ? Math.max(0, el.scrollWidth - el.clientWidth - 160) : 0;
  }, [weeks]);
  // scrolling (or arrow-keying) up to the right-hand edge adds more weeks, so the grid runs on continuously
  const onGridScroll = () => {
    const el = gridRef.current;
    if (el && canLater && el.scrollLeft > 0 && el.scrollLeft + el.clientWidth >= el.scrollWidth - 140) extendLater(false);
  };

  function setCells(list: { r: number; c: number; val: number }[]) {
    const cells: { engineer_id: number; project_id: number; week_start: string; percent: number; role: string | null }[] = [];
    const lineCells: { line_id: number; week_start: string; percent: number }[] = [];
    const ne: Record<string, number> = {};
    let derived = 0;
    for (const { r, c, val } of list) {
      if (r < 0 || r >= rows || c < 0 || c >= cols) continue;
      const row = gridRows[r], wk = weeks[c];
      if (row.kind === 'need') { derived++; continue; } // worked out from Project demand — not editable here
      ne[`${row.id}:${wk}`] = val;
      if (row.kind === 'eng') cells.push({ engineer_id: row.e.id, project_id: projectId!, week_start: wk, percent: val, role: roleOf(row.e) });
      else lineCells.push({ line_id: row.line.id, week_start: wk, percent: val });
    }
    if (!cells.length && !lineCells.length) { if (derived) flash(NEED_HINT); return; }
    setEdits((p) => ({ ...p, ...ne }));
    enqueue(async () => {
      if (cells.length) await api.setAllocationWeeks(cells);
      if (lineCells.length) await api.setRoleLineWeeks(lineCells);
    }).then(() => onChanged?.()).catch((err) => flash((err as Error).message, true));
  }

  const setSel = (ar: number, ac: number, fr: number, fc: number) => { setAnchor({ r: ar, c: ac }); setActive({ r: fr, c: fc }); };
  const moveActive = (r: number, c: number, extend: boolean) => { const nr = clamp(r, 0, rows - 1), nc = clamp(c, 0, cols - 1); setActive({ r: nr, c: nc }); if (!extend) setAnchor({ r: nr, c: nc }); };

  function startEdit(r: number, c: number, seed: string) {
    if (gridRows[r]?.kind === 'need') { flash(NEED_HINT); return; }
    editCell.current = { r, c }; committed.current = false; setSel(r, c, r, c); setEditing(seed); }
  function commit(vStr: string, move: 'down' | 'right' | null) {
    if (committed.current) return; committed.current = true;
    const { r, c } = editCell.current;
    const v = parsePct(vStr);
    if (v !== val(r, c)) setCells([{ r, c, val: v }]);
    setEditing(null);
    if (move === 'down') moveActive(r + 1, c, false);
    else if (move === 'right') moveActive(r, c + 1, false);
    setTimeout(() => gridRef.current?.focus(), 0);
  }
  function cancelEdit() { committed.current = true; setEditing(null); setTimeout(() => gridRef.current?.focus(), 0); }

  function fillDown() { const l: { r: number; c: number; val: number }[] = []; for (let c = rect.c1; c <= rect.c2; c++) { const s = val(rect.r1, c); for (let r = rect.r1 + 1; r <= rect.r2; r++) l.push({ r, c, val: s }); } setCells(l); }
  function fillRight() { const l: { r: number; c: number; val: number }[] = []; for (let r = rect.r1; r <= rect.r2; r++) { const s = val(r, rect.c1); for (let c = rect.c1 + 1; c <= rect.c2; c++) l.push({ r, c, val: s }); } setCells(l); }
  function clearSel() { const l: { r: number; c: number; val: number }[] = []; for (let r = rect.r1; r <= rect.r2; r++) for (let c = rect.c1; c <= rect.c2; c++) l.push({ r, c, val: 0 }); setCells(l); }
  function copyToClipboard(e: React.ClipboardEvent) {
    const lines: string[] = [];
    for (let r = rect.r1; r <= rect.r2; r++) { const row: string[] = []; for (let c = rect.c1; c <= rect.c2; c++) row.push(String(val(r, c) || '')); lines.push(row.join('\t')); }
    e.clipboardData.setData('text/plain', lines.join('\n')); e.preventDefault();
  }
  function pasteFrom(text: string) {
    const linesRaw = text.replace(/\r/g, '').split('\n'); if (linesRaw.length && linesRaw[linesRaw.length - 1] === '') linesRaw.pop();
    const grid = linesRaw.map((l) => l.split('\t')); if (!grid.length) return;
    const l: { r: number; c: number; val: number }[] = [];
    if (grid.length === 1 && grid[0].length === 1 && (rect.r2 > rect.r1 || rect.c2 > rect.c1)) {
      const v = parsePct(grid[0][0]); for (let r = rect.r1; r <= rect.r2; r++) for (let c = rect.c1; c <= rect.c2; c++) l.push({ r, c, val: v });
    } else {
      grid.forEach((rowV, i) => rowV.forEach((raw, j) => { const r = rect.r1 + i, c = rect.c1 + j; if (r < rows && c < cols) l.push({ r, c, val: parsePct(raw) }); }));
      setSel(rect.r1, rect.c1, Math.min(rows - 1, rect.r1 + grid.length - 1), Math.min(cols - 1, rect.c1 + grid[0].length - 1));
    }
    setCells(l);
  }

  function onGridKey(e: React.KeyboardEvent) {
    if (editing !== null || !rows || !cols) return;
    const mod = e.ctrlKey || e.metaKey, k = e.key, { r, c } = active;
    if (mod && (k === 'd' || k === 'D')) { e.preventDefault(); if (canEdit) fillDown(); return; }
    if (mod && (k === 'r' || k === 'R')) { e.preventDefault(); if (canEdit) fillRight(); return; }
    if (mod && (k === 'c' || k === 'C' || k === 'v' || k === 'V' || k === 'a' || k === 'A')) { if (k === 'a' || k === 'A') { e.preventDefault(); setSel(0, 0, rows - 1, cols - 1); } return; } // copy/paste via clipboard events
    if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); if (canEdit) clearSel(); return; }
    if (k === 'ArrowUp') { e.preventDefault(); moveActive(r - 1, c, e.shiftKey); return; }
    if (k === 'ArrowDown') { e.preventDefault(); moveActive(r + 1, c, e.shiftKey); return; }
    if (k === 'ArrowLeft') { e.preventDefault(); moveActive(r, c - 1, e.shiftKey); return; }
    if (k === 'ArrowRight') { e.preventDefault(); moveActive(r, c + 1, e.shiftKey); return; }
    if (k === 'Enter') { e.preventDefault(); moveActive(r + 1, c, false); return; }
    if (k === 'Tab') { e.preventDefault(); moveActive(r, e.shiftKey ? c - 1 : c + 1, false); return; }
    if (k === 'F2') { e.preventDefault(); if (canEdit) startEdit(r, c, String(val(r, c) || '')); return; }
    if (canEdit && k.length === 1 && /[0-9.%]/.test(k)) { e.preventDefault(); startEdit(r, c, k); return; }
  }
  function onEditKey(e: React.KeyboardEvent<HTMLInputElement>) {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); commit(e.currentTarget.value, 'down'); }
    else if (e.key === 'Tab') { e.preventDefault(); commit(e.currentTarget.value, 'right'); }
    else if (e.key === 'Escape') { e.preventDefault(); cancelEdit(); }
  }

  const notYetRows = engineers.filter((e) => e.active && !rowEngineers.some((r) => r.id === e.id)).sort((a, b) => a.name.localeCompare(b.name));

  // role-line lifecycle: add a role → an open line that takes hours; assign a resource → the hours become theirs;
  // remove the resource → the line re-opens with the hours back on it; delete an open line → the row is gone
  const fail = (err: unknown) => flash((err as Error).message, true);
  function addRole(role: string) {
    enqueue(() => api.createRoleLine(projectId!, role)).then((line) => setRoleLines((p) => [...p, line])).catch(fail);
  }
  function assignRole(lineId: number, engineerId: number) {
    enqueue(() => api.assignRoleLine(lineId, engineerId)).then(() => { load(); onChanged?.(); }).catch(fail);
  }
  // the Role / discipline dropdown on a resource row: re-tag everything that person has on this project
  function setRowRole(e: Engineer, role: string) {
    const mixed = allocs.some((a) => a.engineer_id === e.id && (a.role ?? '') !== role); // some bars still say otherwise
    if (!role || (role === (roleOf(e) ?? '') && !mixed)) return;
    enqueue(() => api.setGridRole(projectId!, e.id, role)).then(() => { load(); onChanged?.(); }).catch(fail);
  }
  // fill an unassigned role that came from Project demand: its weekly hours become that person's allocations
  function assignNeed(row: NeedRow, engineerId: number) {
    const role = row.role === NO_ROLE ? (engineers.find((e) => e.id === engineerId)?.role_title ?? null) : row.role;
    const cells = Object.entries(row.vals).filter(([, v]) => v > 0)
      .map(([wk, v]) => ({ engineer_id: engineerId, project_id: projectId!, week_start: wk, percent: v, role }));
    if (!cells.length) return;
    enqueue(() => api.setAllocationWeeks(cells)).then(() => { load(); onChanged?.(); }).catch(fail);
  }
  function deleteLine(row: Row & { kind: 'line' }) {
    if (weeks.some((w) => rowValue(row, w) > 0) || Object.keys(row.line.weeks).length) {
      if (!confirm(`Delete the open "${row.line.role}" role on ${project?.name ?? 'this project'}?\n\nThe hours entered against it are deleted too.`)) return;
    }
    enqueue(() => api.deleteRoleLine(row.line.id)).then(() => { setRoleLines((p) => p.filter((l) => l.id !== row.line.id)); onChanged?.(); }).catch(fail);
  }
  // "Paste from spreadsheet": write every pasted cell in one go, then reload so new people / weeks appear.
  async function applyPaste(cells: GridPasteCell[], engineerIds: number[]) {
    try {
      if (cells.length) await api.setAllocationWeeks(cells.map((c) => ({ ...c, project_id: projectId! })));
      setExtraRows((p) => [...new Set([...p, ...engineerIds])]); // keep pasted people visible even with no hours yet
      load(); onChanged?.();
      flash(`Imported ${cells.length} cell${cells.length === 1 ? '' : 's'} for ${engineerIds.length} resource${engineerIds.length === 1 ? '' : 's'}`);
    } catch (err) { flash((err as Error).message, true); throw err; }
  }
  // the current grid as rows of text (or an example when it's empty) — the "Sample spreadsheet" download
  const pasteTemplate = (): string[][] => {
    const head = ['Resource', 'Role / discipline', ...weeks.map(fmtWk)];
    if (!rowEngineers.length) return [head, ['(resource name)', roles[0]?.name ?? '', ...weeks.map((_w, i) => (i < 4 ? '100' : ''))]];
    return [head, ...rowEngineers.map((e) => [e.name, roleOf(e) ?? '', ...weeks.map((w) => String(cellValue(e.id, w) || ''))])];
  };

  // × on a resource row: take the person off this project. If the row carries a role, the role stays as an open
  // line with their hours left on it (a second × deletes it). With no role, their hours are simply deleted.
  const hasHours = (id: number) => allocs.some((a) => a.engineer_id === id) || weeks.some((w) => cellValue(id, w) > 0);
  function removeRow(e: Engineer) {
    const fr = filledRole.get(e.id);
    const roleName = fr?.role ?? allocRole.get(e.id) ?? null;
    const hours = hasHours(e.id);
    const drop = () => setExtraRows((p) => p.filter((id) => id !== e.id));
    if (roleName) {
      if (hours && !confirm(`Take ${e.name} off ${project?.name ?? 'this project'}?\n\nTheir hours stay on the row as an open "${roleName}" role, ready for someone else. Task names and notes on their bars are not kept.`)) return;
      enqueue(() => api.releaseToRoleLine(projectId!, e.id, roleName)).then(() => { drop(); load(); onChanged?.(); }).catch(fail);
      return;
    }
    if (!hours) { drop(); return; }
    if (!confirm(`Remove ${e.name} from ${project?.name ?? 'this project'}?\n\nThis deletes their allocations on this project. It can't be undone from here.`)) return;
    const cells = weeks.map((wk) => ({ engineer_id: e.id, project_id: projectId!, week_start: wk, percent: 0, role: null }));
    enqueue(() => api.setAllocationWeeks(cells)).then(() => { drop(); load(); onChanged?.(); }).catch(fail);
  }

  return (
    <div className="grid-page">
      <div className="grid-controls">
        <select value={projectId ?? ''} onChange={(e) => { const id = Number(e.target.value); setProjectId(id); onSelectProject?.(id); }}>
          {projects.slice().sort(compareProjects).map((p) => <option key={p.id} value={p.id}>{p.job_number ? p.job_number + ' · ' : ''}{p.name}</option>)}
        </select>
        {canEdit && (
          <select value={addPick} onChange={(e) => { const id = Number(e.target.value); if (id) { setExtraRows((p) => [...new Set([...p, id])]); setAddPick(''); } }} title="Add a resource row">
            <option value="">＋ Add resource…</option>
            {notYetRows.map((e) => <option key={e.id} value={e.id}>{e.name}{e.role_title ? ` — ${e.role_title}` : ''}</option>)}
          </select>
        )}
        {canEdit && (
          <select value={rolePick} onChange={(e) => { const role = e.target.value; if (role && projectId) { addRole(role); setRolePick(''); } }} title="Add a role line: enter the hours the role needs, and assign a resource whenever one is known">
            <option value="">＋ Add a role…</option>
            {roles.map((r) => <option key={r.id} value={r.name}>{r.name}</option>)}
          </select>
        )}
        {canEdit && project && <button className="btn" onClick={() => setPasteOpen(true)} title="Import a block copied from a spreadsheet laid out like this grid">⤒ Paste from spreadsheet</button>}
        {project && (
          <span className="btn-group" title="Show more weeks">
            <button onClick={extendEarlier} disabled={!canEarlier} title={`Add ${STEP_BEFORE} earlier weeks to the left`}>◂ Earlier</button>
            <button onClick={() => extendLater(true)} disabled={!canLater} title={`Add ${STEP_AFTER} more weeks to the right (scrolling to the right-hand edge does the same)`}>Later ▸</button>
          </span>
        )}
        <button className="btn" onClick={load} title="Reload from the database">↻ Refresh</button>
        <span className="hint">Drag to select · type / double-click to edit · <b>Ctrl+C/V</b> copy-paste · <b>Ctrl+D</b> fill down · <b>Ctrl+R</b> fill right · <b>Del</b> clear · paste from Excel · scroll right for more weeks.</span>
      </div>

      <div className="grid-scroll" tabIndex={0} ref={gridRef} onScroll={onGridScroll} onKeyDown={onGridKey} onCopy={copyToClipboard} onPaste={(e) => { if (editing === null) { e.preventDefault(); pasteFrom(e.clipboardData.getData('text')); } }}>
        {!project ? <div className="muted" style={{ padding: 20 }}>Pick a project.</div> : (
          <table className="alloc-grid">
            <thead>
              <tr>
                <th className="ag-name">Resource</th>
                <th className="ag-role">Role / discipline</th>
                {weeks.map((w) => <th key={w} className={`ag-wk${w === thisWeek ? ' now' : ''}`} title={w === thisWeek ? 'This week' : undefined}>{fmtWk(w)}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows === 0 && <tr><td colSpan={2 + cols} className="muted" style={{ padding: 12 }}>No resources on this project yet — use “Add resource…” or “Add a role…”.</td></tr>}
              {gridRows.map((row, r) => {
                const cells = weeks.map((w, c) => {
                  const v = rowValue(row, w);
                  const inSel = r >= rect.r1 && r <= rect.r2 && c >= rect.c1 && c <= rect.c2;
                  const isActive = active.r === r && active.c === c;
                  return (
                    <td key={w} data-r={r} data-c={c} className={`ag-cell ${v > 100 ? 'over' : v > 0 ? 'on' : ''} ${inSel ? 'sel' : ''} ${isActive ? 'active' : ''}`}
                      title={row.kind === 'need' && v > 0 ? `${v}% of a ${row.role === NO_ROLE ? 'person (any role)' : row.role} required in Project demand with nobody assigned` : undefined}
                      onMouseDown={(ev) => { if (ev.button !== 0) return; ev.preventDefault(); gridRef.current?.focus(); if (editing !== null) commit(editRef.current?.value ?? '', null); if (ev.shiftKey) setActive({ r, c }); else setSel(r, c, r, c); dragging.current = true; }}
                      onMouseEnter={() => { if (dragging.current) setActive({ r, c }); }}
                      onDoubleClick={() => canEdit && startEdit(r, c, String(v || ''))}>
                      {isActive && editing !== null
                        ? <input ref={editRef} className="ag-edit" type="text" inputMode="numeric" defaultValue={editing} onKeyDown={onEditKey} onBlur={(ev) => commit(ev.target.value, null)} />
                        : <span className="ag-val">{v || ''}</span>}
                    </td>
                  );
                });
                if (row.kind === 'eng') {
                  const e = row.e;
                  const planned = roleOf(e) ?? '';
                  // flag a person planned in a role that isn't their own discipline
                  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
                  const mismatch = !!planned && !!e.role_title && !same(planned, e.role_title);
                  return (
                    <tr key={row.id} className={`${filledRole.has(e.id) ? 'ag-filledrole' : ''}${mismatch ? ' ag-mismatch' : ''}`}>
                      <td className="ag-name" title={mismatch ? `${e.name} is a ${e.role_title}, planned here as ${planned}` : undefined}>
                        <span className="ag-nametxt">{e.name}{e.is_external ? <span className="ext">EXT</span> : null}</span>
                        {canEdit && (
                          <button className="ag-remove" title={(filledRole.has(e.id) || allocRole.has(e.id)) ? 'Take this resource off the project — the role stays open with its hours' : 'Remove resource from this project'} onClick={() => removeRow(e)}>×</button>
                        )}
                      </td>
                      <td className="ag-role">
                        {canEdit ? (
                          <select className="ag-rolesel" value={planned} onKeyDown={(ev) => ev.stopPropagation()}
                            onChange={(ev) => setRowRole(e, ev.target.value)}
                            title={mismatch ? `Planned as ${planned} — ${e.name}'s own discipline is ${e.role_title}` : 'The role this resource is planned as on this project — change it here'}>
                            {!planned && <option value="">— no role —</option>}
                            {planned && !roles.some((r) => r.name === planned) && <option value={planned}>{planned} (unlisted)</option>}
                            {roles.map((r) => <option key={r.id} value={r.name}>{r.name}</option>)}
                          </select>
                        ) : planned}
                      </td>
                      {cells}
                    </tr>
                  );
                }
                const rowRole = row.kind === 'need' ? row.role : row.line.role;
                const picks = [...notYetRows].sort((a, b) => {
                  const am = a.role_title === rowRole ? 0 : 1, bm = b.role_title === rowRole ? 0 : 1;
                  return am - bm || a.name.localeCompare(b.name);
                });
                if (row.kind === 'need') {
                  return (
                    <tr key={row.id} className="ag-rolerow ag-needrow">
                      <td className="ag-name">
                        <select className="ag-assign" value="" disabled={!canEdit}
                          onChange={(e) => { const id = Number(e.target.value); if (id) assignNeed(row, id); }}
                          title="Required in Project demand with nobody assigned — pick a resource to give them these hours">
                          <option value="">— unassigned · assign resource —</option>
                          {picks.map((e) => <option key={e.id} value={e.id}>{e.name}{e.role_title ? ` — ${e.role_title}` : ''}</option>)}
                        </select>
                      </td>
                      <td className="ag-role">
                        <span className="ag-roletag">{row.role === NO_ROLE ? 'Any role' : row.role}</span>
                        <span className="ag-needtag" title="This row is worked out from Project demand: a requirement that nobody on the grid covers yet. It goes when the hours are assigned, or when the requirement is changed in Project demand.">from demand</span>
                      </td>
                      {cells}
                    </tr>
                  );
                }
                const rr = row.line;
                return (
                  <tr key={row.id} className="ag-rolerow">
                    <td className="ag-name">
                      <select className="ag-assign" value="" disabled={!canEdit}
                        onChange={(e) => { const id = Number(e.target.value); if (id) assignRole(rr.id, id); }}
                        title="Unfilled role — enter the hours it needs now; assign a resource here when one is known">
                        <option value="">— unfilled · assign resource —</option>
                        {picks.map((e) => <option key={e.id} value={e.id}>{e.name}{e.role_title ? ` — ${e.role_title}` : ''}</option>)}
                      </select>
                    </td>
                    <td className="ag-role">
                      <span className="ag-roletag">{rr.role}</span>
                      {canEdit && <button className="ag-role-x" title="Delete this role line (and its hours)" onClick={() => deleteLine(row)}>×</button>}
                    </td>
                    {cells}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {pasteOpen && project && (
        <GridPasteModal
          projectLabel={`${project.job_number ? project.job_number + ' · ' : ''}${project.name}`}
          engineers={engineers} roles={roles}
          defaultRole={(id) => { const e = engineers.find((x) => x.id === id); return e ? roleOf(e) : null; }}
          template={pasteTemplate()}
          templateName={`allocation-grid-${(project.job_number || project.name).replace(/[^\w.-]+/g, '_')}.csv`}
          onClose={() => setPasteOpen(false)}
          onApply={applyPaste}
        />
      )}
    </div>
  );
}
