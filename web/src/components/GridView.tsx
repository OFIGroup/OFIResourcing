import { useEffect, useMemo, useRef, useState } from 'react';
import { Allocation, api, compareProjects, Engineer, Project, Role } from '../lib/api';
import { addDays, parseISO, startOfWeek, todayISO } from '../lib/dates';
import { GridPasteCell, GridPasteModal } from './GridPasteModal';

const WIDE_FROM = '2025-01-01';
const WIDE_TO = '2028-12-31';
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtWk = (iso: string) => { const d = parseISO(iso); return `${String(d.getUTCDate()).padStart(2, '0')}-${MON[d.getUTCMonth()]}-${String(d.getUTCFullYear()).slice(2)}`; };
const parsePct = (raw: string) => { const s = String(raw).replace('%', '').trim(); if (!s) return 0; const n = Number(s); return Number.isFinite(n) ? Math.max(0, Math.min(500, Math.round(n))) : 0; };
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

interface Props {
  projects: Project[]; engineers: Engineer[]; roles: Role[]; canEdit: boolean;
  initialProjectId?: number | null; flash: (m: string, err?: boolean) => void; onChanged?: () => void;
  onSelectProject?: (id: number) => void; // the user picked a project here — keep Project demand on the same one
}

// Spreadsheet-style allocation grid with range selection, fill, copy/paste and delete.
export function GridView({ projects, engineers, roles, canEdit, initialProjectId, flash, onChanged, onSelectProject }: Props) {
  const [projectId, setProjectId] = useState<number | null>(initialProjectId ?? projects[0]?.id ?? null);
  const [allocs, setAllocs] = useState<Allocation[]>([]);
  const [extraRows, setExtraRows] = useState<number[]>([]);
  const [addPick, setAddPick] = useState<number | ''>('');
  // "role lines" a PM adds to plan a discipline; engineer_id null = still open, else the resource filling it
  const [roleLines, setRoleLines] = useState<{ id: number; role: string; engineer_id: number | null }[]>([]);
  const roleSeq = useRef(0);
  const [rolePick, setRolePick] = useState<string>('');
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
    if (!projectId) { setAllocs([]); return; }
    api.allocations(WIDE_FROM, WIDE_TO).then((a) => { setAllocs(a.filter((x) => x.project_id === projectId && x.start_date && x.end_date)); setEdits({}); }).catch(() => {});
  };
  useEffect(load, [projectId]);
  useEffect(() => { setExtraRows([]); setAddPick(''); setRoleLines([]); setRolePick(''); }, [projectId]);

  const weeks = useMemo(() => {
    const dates = allocs.flatMap((a) => [a.start_date!, a.end_date!]);
    let start: string, end: string;
    if (dates.length) { start = startOfWeek(dates.reduce((a, b) => (a < b ? a : b))); end = dates.reduce((a, b) => (a > b ? a : b)); }
    else { start = startOfWeek(todayISO()); end = addDays(start, 7 * 15); }
    const out: string[] = [];
    for (let w = start; w <= addDays(end, 7); w = addDays(w, 7)) out.push(w);
    return out;
  }, [allocs]);

  // engineer → the role line they're filling (so the row shows the planned role and can be re-opened)
  const filledRole = useMemo(() => {
    const m = new Map<number, { lineId: number; role: string }>();
    for (const l of roleLines) if (l.engineer_id != null) m.set(l.engineer_id, { lineId: l.id, role: l.role });
    return m;
  }, [roleLines]);
  const openLines = useMemo(() => roleLines.filter((l) => l.engineer_id == null), [roleLines]);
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

  const rows = rowEngineers.length, cols = weeks.length;
  const key = (engId: number, wk: string) => `${engId}:${wk}`;
  const cellValue = (engId: number, wk: string) => {
    const k = key(engId, wk);
    if (k in edits) return edits[k];
    const wkEnd = addDays(wk, 6);
    let v = 0;
    for (const a of allocs) if (a.engineer_id === engId && a.start_date! <= wkEnd && a.end_date! >= wk) v = Math.max(v, a.percent);
    return v;
  };
  const val = (r: number, c: number) => cellValue(rowEngineers[r].id, weeks[c]);
  const rect = { r1: Math.min(anchor.r, active.r), r2: Math.max(anchor.r, active.r), c1: Math.min(anchor.c, active.c), c2: Math.max(anchor.c, active.c) };

  useEffect(() => { // keep selection in bounds when the grid changes
    setActive((a) => ({ r: clamp(a.r, 0, Math.max(0, rows - 1)), c: clamp(a.c, 0, Math.max(0, cols - 1)) }));
    setAnchor((a) => ({ r: clamp(a.r, 0, Math.max(0, rows - 1)), c: clamp(a.c, 0, Math.max(0, cols - 1)) }));
  }, [rows, cols]);
  useEffect(() => { if (editing !== null && editRef.current) { const el = editRef.current; el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, [editing]);
  useEffect(() => { const el = gridRef.current?.querySelector<HTMLElement>(`td[data-r="${active.r}"][data-c="${active.c}"]`); el?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [active]);
  useEffect(() => { const up = () => { dragging.current = false; }; window.addEventListener('mouseup', up); return () => window.removeEventListener('mouseup', up); }, []);

  function setCells(list: { r: number; c: number; val: number }[]) {
    const cells: { engineer_id: number; project_id: number; week_start: string; percent: number; role: string | null }[] = [];
    const ne: Record<string, number> = {};
    for (const { r, c, val } of list) {
      if (r < 0 || r >= rows || c < 0 || c >= cols) continue;
      const e = rowEngineers[r], wk = weeks[c];
      ne[key(e.id, wk)] = val;
      cells.push({ engineer_id: e.id, project_id: projectId!, week_start: wk, percent: val, role: roleOf(e) });
    }
    if (!cells.length) return;
    setEdits((p) => ({ ...p, ...ne }));
    api.setAllocationWeeks(cells).then(() => onChanged?.()).catch((err) => flash((err as Error).message, true));
  }

  const setSel = (ar: number, ac: number, fr: number, fc: number) => { setAnchor({ r: ar, c: ac }); setActive({ r: fr, c: fc }); };
  const moveActive = (r: number, c: number, extend: boolean) => { const nr = clamp(r, 0, rows - 1), nc = clamp(c, 0, cols - 1); setActive({ r: nr, c: nc }); if (!extend) setAnchor({ r: nr, c: nc }); };

  function startEdit(r: number, c: number, seed: string) { editCell.current = { r, c }; committed.current = false; setSel(r, c, r, c); setEditing(seed); }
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

  // role-line lifecycle: assign a resource → fills the line; remove a resource → re-opens it; delete an open line → gone
  function assignRole(lineId: number, engineerId: number) {
    setRoleLines((p) => p.map((l) => (l.id === lineId ? { ...l, engineer_id: engineerId } : l)));
  }
  function reopenRole(lineId: number) {
    setRoleLines((p) => p.map((l) => (l.id === lineId ? { ...l, engineer_id: null } : l)));
  }
  function deleteLine(lineId: number) {
    setRoleLines((p) => p.filter((l) => l.id !== lineId));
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

  // × on a resource row: take the person off this project. If the row carries a role, that role is left as an
  // open line (which a second × deletes). Saved hours are cleared first, after a confirm.
  const hasHours = (id: number) => weeks.some((w) => cellValue(id, w) > 0);
  function removeRow(e: Engineer) {
    const fr = filledRole.get(e.id);
    const roleName = fr?.role ?? allocRole.get(e.id) ?? null;
    const reopen = () => {
      if (fr) reopenRole(fr.lineId);
      else if (roleName) setRoleLines((p) => [...p, { id: ++roleSeq.current, role: roleName, engineer_id: null }]);
      setExtraRows((p) => p.filter((id) => id !== e.id));
    };
    if (!hasHours(e.id)) { reopen(); return; }
    if (!confirm(`Remove ${e.name} from ${project?.name ?? 'this project'}?\n\nThis deletes their allocations on this project${roleName ? ` and leaves the "${roleName}" role open` : ''}. It can't be undone from here.`)) return;
    const cells = weeks.map((wk) => ({ engineer_id: e.id, project_id: projectId!, week_start: wk, percent: 0, role: null }));
    api.setAllocationWeeks(cells)
      .then(() => { reopen(); load(); onChanged?.(); })
      .catch((err) => flash((err as Error).message, true));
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
          <select value={rolePick} onChange={(e) => { const role = e.target.value; if (role) { setRoleLines((p) => [...p, { id: ++roleSeq.current, role, engineer_id: null }]); setRolePick(''); } }} title="Add a role line to plan a discipline, then assign a resource to it">
            <option value="">＋ Add a role…</option>
            {roles.map((r) => <option key={r.id} value={r.name}>{r.name}</option>)}
          </select>
        )}
        {canEdit && project && <button className="btn" onClick={() => setPasteOpen(true)} title="Import a block copied from a spreadsheet laid out like this grid">⤒ Paste from spreadsheet</button>}
        <button className="btn" onClick={load} title="Reload from the database">↻ Refresh</button>
        <span className="hint">Drag to select · type / double-click to edit · <b>Ctrl+C/V</b> copy-paste · <b>Ctrl+D</b> fill down · <b>Ctrl+R</b> fill right · <b>Del</b> clear · paste from Excel.</span>
      </div>

      <div className="grid-scroll" tabIndex={0} ref={gridRef} onKeyDown={onGridKey} onCopy={copyToClipboard} onPaste={(e) => { if (editing === null) { e.preventDefault(); pasteFrom(e.clipboardData.getData('text')); } }}>
        {!project ? <div className="muted" style={{ padding: 20 }}>Pick a project.</div> : (
          <table className="alloc-grid">
            <thead>
              <tr>
                <th className="ag-name">Resource</th>
                <th className="ag-role">Role / discipline</th>
                {weeks.map((w) => <th key={w} className="ag-wk">{fmtWk(w)}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows === 0 && openLines.length === 0 && <tr><td colSpan={2 + cols} className="muted" style={{ padding: 12 }}>No resources on this project yet — use “Add resource…” or “Add a role…”.</td></tr>}
              {rowEngineers.map((e, r) => (
                <tr key={e.id} className={filledRole.has(e.id) ? 'ag-filledrole' : ''}>
                  <td className="ag-name">
                    <span className="ag-nametxt">{e.name}{e.is_external ? <span className="ext">EXT</span> : null}</span>
                    {canEdit && (
                      <button className="ag-remove" title={(filledRole.has(e.id) || allocRole.has(e.id)) ? 'Remove resource from this project — re-opens the role' : 'Remove resource from this project'} onClick={() => removeRow(e)}>×</button>
                    )}
                  </td>
                  <td className="ag-role">{filledRole.has(e.id) ? <span className="ag-roletag">{filledRole.get(e.id)!.role}</span> : (allocRole.get(e.id) ?? e.role_title ?? '')}</td>
                  {weeks.map((w, c) => {
                    const v = cellValue(e.id, w);
                    const inSel = r >= rect.r1 && r <= rect.r2 && c >= rect.c1 && c <= rect.c2;
                    const isActive = active.r === r && active.c === c;
                    return (
                      <td key={w} data-r={r} data-c={c} className={`ag-cell ${v > 100 ? 'over' : v > 0 ? 'on' : ''} ${inSel ? 'sel' : ''} ${isActive ? 'active' : ''}`}
                        onMouseDown={(ev) => { if (ev.button !== 0) return; ev.preventDefault(); gridRef.current?.focus(); if (editing !== null) commit(editRef.current?.value ?? '', null); if (ev.shiftKey) setActive({ r, c }); else setSel(r, c, r, c); dragging.current = true; }}
                        onMouseEnter={() => { if (dragging.current) setActive({ r, c }); }}
                        onDoubleClick={() => canEdit && startEdit(r, c, String(v || ''))}>
                        {isActive && editing !== null
                          ? <input ref={editRef} className="ag-edit" type="text" inputMode="numeric" defaultValue={editing} onKeyDown={onEditKey} onBlur={(ev) => commit(ev.target.value, null)} />
                          : <span className="ag-val">{v || ''}</span>}
                      </td>
                    );
                  })}
                </tr>
              ))}
              {openLines.map((rr) => {
                const picks = [...notYetRows].sort((a, b) => {
                  const am = a.role_title === rr.role ? 0 : 1, bm = b.role_title === rr.role ? 0 : 1;
                  return am - bm || a.name.localeCompare(b.name);
                });
                return (
                  <tr key={`role-${rr.id}`} className="ag-rolerow">
                    <td className="ag-name">
                      <select className="ag-assign" defaultValue="" disabled={!canEdit}
                        onChange={(e) => { const id = Number(e.target.value); if (id) assignRole(rr.id, id); }}
                        title="Assign a resource to fill this role">
                        <option value="">— assign resource —</option>
                        {picks.map((e) => <option key={e.id} value={e.id}>{e.name}{e.role_title ? ` — ${e.role_title}` : ''}</option>)}
                      </select>
                    </td>
                    <td className="ag-role">
                      <span className="ag-roletag">{rr.role}</span>
                      <button className="ag-role-x" title="Delete this role line" onClick={() => deleteLine(rr.id)}>×</button>
                    </td>
                    {weeks.map((w) => <td key={w} className="ag-cell ag-roleblank" title="Assign a resource to this role before allocating" />)}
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
